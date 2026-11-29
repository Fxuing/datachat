import { randomInt } from "node:crypto";
import { Algorithm, hash, verify } from "@node-rs/argon2";

const ARGON2_PREFIX = "$argon2";
const UPPER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER_CHARS = "abcdefghijkmnopqrstuvwxyz";
const DIGIT_CHARS = "23456789";
const ALL_TEMP_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS;

export function hashPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}

/** Never throws for malformed/foreign hashes: an unverifiable hash is simply not a match. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  if (!passwordHash.startsWith(ARGON2_PREFIX)) return false;
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

function pickChar(alphabet: string): string {
  return alphabet[randomInt(0, alphabet.length)]!;
}

/** Generates an unambiguous random temporary password with mixed character classes. */
export function generateTemporaryPassword(length = 12): string {
  const targetLength = Math.max(8, length);
  const chars = [pickChar(UPPER_CHARS), pickChar(LOWER_CHARS), pickChar(DIGIT_CHARS)];
  while (chars.length < targetLength) {
    chars.push(pickChar(ALL_TEMP_CHARS));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join("");
}
