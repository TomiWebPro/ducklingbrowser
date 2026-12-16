//! Shared encrypted-at-rest vault for local secrets (`ai_keys.dat`, API/MCP/sync
//! tokens, cloud credentials, E2E sync password).
//!
//! Version 3 (current):
//!   `header(5) | 3u8 | nonce(12) | ciphertext_len(4 LE) | AES-256-GCM(master_key, plaintext)`
//! where `master_key` is a per-installation 256-bit CSPRNG key stored owner-only
//! at `<settings_dir>/.vault_key`.
//!
//! Legacy Version 1 (`DBE2E`) and Version 2 (all other vaults):
//!   `header(5) | ver(1) | salt_len(1) | salt | nonce(12) | ciphertext_len(4 LE) | ciphertext`
//! derived with Argon2 from `DUCKLING_BROWSER_VAULT_PASSWORD`, still supported
//! on read so existing user vaults migrate seamlessly on next write.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use aes_gcm::{
  aead::{Aead, KeyInit},
  Aes256Gcm, Key, Nonce,
};
use argon2::{password_hash::SaltString, Argon2, PasswordHasher};
use rand::RngExt;

pub const CURRENT_VERSION: u8 = 3;
const MASTER_KEY_FILE: &str = ".vault_key";

static MASTER_KEY_CACHE: LazyLock<Mutex<HashMap<PathBuf, [u8; 32]>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

fn legacy_vault_password() -> &'static str {
  env!("DUCKLING_BROWSER_VAULT_PASSWORD")
}

fn get_or_create_master_key(settings_dir: &Path) -> Result<[u8; 32], String> {
  let key_path = settings_dir.join(MASTER_KEY_FILE);
  {
    let cache = MASTER_KEY_CACHE
      .lock()
      .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(key) = cache.get(settings_dir) {
      return Ok(*key);
    }
  }

  let key = if key_path.exists() {
    let bytes = fs::read(&key_path).map_err(|e| format!("Failed to read vault key file: {e}"))?;
    if bytes.len() == 32 {
      let mut arr = [0u8; 32];
      arr.copy_from_slice(&bytes);
      arr
    } else {
      return Err("Invalid vault master key length".to_string());
    }
  } else {
    fs::create_dir_all(settings_dir).map_err(|e| format!("Failed to create settings dir: {e}"))?;
    let key: [u8; 32] = rand::rng().random();
    crate::app_dirs::write_owner_only(&key_path, &key)
      .map_err(|e| format!("Failed to write vault key file: {e}"))?;
    key
  };

  let mut cache = MASTER_KEY_CACHE
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner());
  cache.insert(settings_dir.to_path_buf(), key);
  Ok(key)
}

pub fn encrypt_for_dir(
  header: &[u8; 5],
  settings_dir: &Path,
  plaintext: &[u8],
) -> Result<Vec<u8>, String> {
  let key_bytes = get_or_create_master_key(settings_dir)?;
  let key = Key::<Aes256Gcm>::from(key_bytes);
  let cipher = Aes256Gcm::new(&key);
  let nonce_bytes: [u8; 12] = rand::rng().random();
  let nonce = Nonce::from(nonce_bytes);
  let ciphertext = cipher
    .encrypt(&nonce, plaintext)
    .map_err(|e| format!("Encryption failed: {e}"))?;

  let mut file_data = Vec::with_capacity(5 + 1 + 12 + 4 + ciphertext.len());
  file_data.extend_from_slice(header);
  file_data.push(CURRENT_VERSION);
  file_data.extend_from_slice(&nonce_bytes);
  file_data.extend_from_slice(&(ciphertext.len() as u32).to_le_bytes());
  file_data.extend_from_slice(&ciphertext);
  Ok(file_data)
}

pub fn encrypt(header: &[u8; 5], plaintext: &[u8]) -> Result<Vec<u8>, String> {
  encrypt_for_dir(header, &crate::app_dirs::settings_dir(), plaintext)
}

fn decrypt_v3(settings_dir: &Path, body: &[u8]) -> Result<Vec<u8>, String> {
  if body.len() < 12 + 4 {
    return Err("truncated vault payload".to_string());
  }
  let nonce_bytes: [u8; 12] = body[0..12]
    .try_into()
    .map_err(|_| "Invalid nonce length".to_string())?;
  let ct_len = u32::from_le_bytes(
    body[12..16]
      .try_into()
      .map_err(|_| "Invalid ciphertext length".to_string())?,
  ) as usize;
  if 16 + ct_len > body.len() {
    return Err("truncated vault ciphertext".to_string());
  }
  let ciphertext = &body[16..16 + ct_len];

  let key_bytes = get_or_create_master_key(settings_dir)?;
  let key = Key::<Aes256Gcm>::from(key_bytes);
  let cipher = Aes256Gcm::new(&key);
  let nonce = Nonce::from(nonce_bytes);
  cipher
    .decrypt(&nonce, ciphertext)
    .map_err(|_| "Decryption failed".to_string())
}

fn decrypt_legacy_argon2(body: &[u8]) -> Result<Vec<u8>, String> {
  if body.is_empty() {
    return Err("truncated vault".to_string());
  }
  let salt_len = body[0] as usize;
  let mut offset = 1;
  if offset + salt_len > body.len() {
    return Err("truncated vault salt".to_string());
  }
  let salt_str =
    std::str::from_utf8(&body[offset..offset + salt_len]).map_err(|_| "Invalid salt encoding")?;
  let salt = SaltString::from_b64(salt_str).map_err(|_| "Invalid salt format")?;
  offset += salt_len;

  if offset + 12 > body.len() {
    return Err("truncated vault nonce".to_string());
  }
  let nonce_bytes: [u8; 12] = body[offset..offset + 12]
    .try_into()
    .map_err(|_| "Invalid nonce length")?;
  let nonce = Nonce::from(nonce_bytes);
  offset += 12;

  if offset + 4 > body.len() {
    return Err("truncated vault length".to_string());
  }
  let ciphertext_len = u32::from_le_bytes(
    body[offset..offset + 4]
      .try_into()
      .map_err(|_| "Invalid ciphertext length")?,
  ) as usize;
  offset += 4;

  if offset + ciphertext_len > body.len() {
    return Err("truncated vault ciphertext".to_string());
  }
  let ciphertext = &body[offset..offset + ciphertext_len];

  let argon2 = Argon2::default();
  let password_hash = argon2
    .hash_password(legacy_vault_password().as_bytes(), &salt)
    .map_err(|e| format!("Argon2 key derivation failed: {e}"))?;
  let hash_value = password_hash
    .hash
    .ok_or_else(|| "Argon2 produced no hash".to_string())?;
  let hash_bytes = hash_value.as_bytes();
  let key_bytes: [u8; 32] = hash_bytes[..32]
    .try_into()
    .map_err(|_| "Invalid key length")?;
  let key = Key::<Aes256Gcm>::from(key_bytes);
  let cipher = Aes256Gcm::new(&key);
  cipher
    .decrypt(&nonce, ciphertext)
    .map_err(|_| "Decryption failed".to_string())
}

pub fn decrypt_for_dir(
  header: &[u8; 5],
  expected_legacy_version: u8,
  settings_dir: &Path,
  file_data: &[u8],
) -> Result<Vec<u8>, String> {
  if file_data.len() < 6 || &file_data[0..5] != header {
    return Err("invalid vault header".to_string());
  }
  let version = file_data[5];
  let body = &file_data[6..];
  if version == CURRENT_VERSION {
    decrypt_v3(settings_dir, body)
  } else if version == expected_legacy_version {
    decrypt_legacy_argon2(body)
  } else {
    Err("unsupported vault version".to_string())
  }
}

pub fn decrypt(
  header: &[u8; 5],
  expected_legacy_version: u8,
  file_data: &[u8],
) -> Result<Vec<u8>, String> {
  decrypt_for_dir(
    header,
    expected_legacy_version,
    &crate::app_dirs::settings_dir(),
    file_data,
  )
}

pub fn write_encrypted(path: &Path, header: &[u8; 5], plaintext: &[u8]) -> Result<(), String> {
  let settings_dir = path
    .parent()
    .map(Path::to_path_buf)
    .unwrap_or_else(crate::app_dirs::settings_dir);
  fs::create_dir_all(&settings_dir).map_err(|e| format!("Failed to create directory: {e}"))?;
  let encrypted = encrypt_for_dir(header, &settings_dir, plaintext)?;
  crate::app_dirs::write_owner_only(path, &encrypted)
    .map_err(|e| format!("Failed to write encrypted file: {e}"))?;
  Ok(())
}

pub fn read_encrypted(
  path: &Path,
  header: &[u8; 5],
  expected_legacy_version: u8,
) -> Result<Option<Vec<u8>>, String> {
  if !path.exists() {
    return Ok(None);
  }
  let file_data = fs::read(path).map_err(|e| format!("Failed to read encrypted file: {e}"))?;
  let settings_dir = path
    .parent()
    .map(Path::to_path_buf)
    .unwrap_or_else(crate::app_dirs::settings_dir);
  decrypt_for_dir(header, expected_legacy_version, &settings_dir, &file_data).map(Some)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn v3_roundtrip_and_tamper_rejection() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("secret.dat");
    write_encrypted(&path, b"DBTST", b"top-secret-payload").unwrap();
    let plain = read_encrypted(&path, b"DBTST", 2).unwrap().unwrap();
    assert_eq!(plain, b"top-secret-payload");

    // Wrong header fails
    assert!(read_encrypted(&path, b"WRONG", 2).is_err());

    // Tampered ciphertext fails
    let mut raw = fs::read(&path).unwrap();
    let last = raw.len() - 1;
    raw[last] ^= 0xFF;
    fs::write(&path, raw).unwrap();
    assert!(read_encrypted(&path, b"DBTST", 2).is_err());
  }

  #[test]
  fn legacy_v2_argon2_payload_still_decrypts() {
    let tmp = tempfile::tempdir().unwrap();
    let salt_bytes: [u8; 16] = rand::rng().random();
    let salt = SaltString::encode_b64(&salt_bytes).unwrap();
    let hash = Argon2::default()
      .hash_password(legacy_vault_password().as_bytes(), &salt)
      .unwrap();
    let hash_val = hash.hash.unwrap();
    let key_bytes: [u8; 32] = hash_val.as_bytes()[..32].try_into().unwrap();
    let cipher = Aes256Gcm::new(&Key::<Aes256Gcm>::from(key_bytes));
    let nonce_bytes: [u8; 12] = rand::rng().random();
    let ct = cipher
      .encrypt(&Nonce::from(nonce_bytes), b"legacy-token".as_slice())
      .unwrap();

    let mut legacy = Vec::new();
    legacy.extend_from_slice(b"DBAPI");
    legacy.push(2u8);
    let salt_str = salt.as_str();
    legacy.push(salt_str.len() as u8);
    legacy.extend_from_slice(salt_str.as_bytes());
    legacy.extend_from_slice(&nonce_bytes);
    legacy.extend_from_slice(&(ct.len() as u32).to_le_bytes());
    legacy.extend_from_slice(&ct);

    let decrypted = decrypt_for_dir(b"DBAPI", 2, tmp.path(), &legacy).unwrap();
    assert_eq!(decrypted, b"legacy-token");
  }
}
