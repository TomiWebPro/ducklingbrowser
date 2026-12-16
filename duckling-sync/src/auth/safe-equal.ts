import { timingSafeEqual } from "node:crypto";

/** Constant-time string compare; false on length mismatch (no early return). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
