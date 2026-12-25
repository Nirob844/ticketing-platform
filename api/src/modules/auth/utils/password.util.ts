import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';

const SALT_BYTES = 16;
const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = scryptSync(password, salt, KEY_LENGTH).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) {
    return false;
  }
  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length !== KEY_LENGTH) {
    return false;
  }
  const derived = scryptSync(password, salt, expected.length);
  return timingSafeEqual(derived, expected);
}

// Precomputed once at module load so login takes consistent scrypt time even when email is not found
// (prevents timing-based user enumeration).
const DUMMY_HASH = hashPassword('__timing_safe_dummy_password__');

export function verifyDummyPassword(password: string): void {
  verifyPassword(password, DUMMY_HASH);
}
