import { generateKeyPairSync } from "node:crypto";
import { type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import * as jwt from "jsonwebtoken";
import { AuthGuard } from "./auth.guard.js";
import type { UserContext } from "./user-context.interface.js";

function makeContext(authorization?: string): {
  context: ExecutionContext;
  request: Record<string, unknown>;
} {
  const request: Record<string, unknown> = {
    headers: authorization ? { authorization } : {},
  };
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function mockConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: <T>(key: string) => values[key] as T,
  } as unknown as ConfigService;
}

describe("AuthGuard", () => {
  it("rejects missing or malformed Authorization headers", async () => {
    const guard = new AuthGuard(
      mockConfig({ SYNC_TOKEN: "test-token-with-sufficient-length-1234" }),
    );
    await expect(guard.canActivate(makeContext().context)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(makeContext("Basic abc").context),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("authenticates matching self-hosted SYNC_TOKEN and rejects mismatches", async () => {
    const guard = new AuthGuard(
      mockConfig({ SYNC_TOKEN: "test-token-with-sufficient-length-1234" }),
    );

    const { context, request } = makeContext(
      "Bearer test-token-with-sufficient-length-1234",
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      mode: "self-hosted",
      prefix: "",
      profileLimit: 0,
    } satisfies UserContext);

    await expect(
      guard.canActivate(makeContext("Bearer wrong-token").context),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("validates RS256 JWT claims and rejects unsafe prefix claims", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const guard = new AuthGuard(mockConfig({ SYNC_JWT_PUBLIC_KEY: publicKey }));

    const validJwt = jwt.sign(
      { sub: "user-123", prefix: "users/user-123/", profileLimit: 5 },
      privateKey,
      { algorithm: "RS256" },
    );
    const { context, request } = makeContext(`Bearer ${validJwt}`);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      mode: "cloud",
      prefix: "users/user-123/",
      profileLimit: 5,
      sub: "user-123",
    } satisfies UserContext);

    const badPrefixJwt = jwt.sign(
      { sub: "user-123", prefix: "users/" },
      privateKey,
      { algorithm: "RS256" },
    );
    await expect(
      guard.canActivate(makeContext(`Bearer ${badPrefixJwt}`).context),
    ).rejects.toThrow(UnauthorizedException);
  });
});
