import { createHmac, timingSafeEqual } from 'crypto';

const HEX_64_REGEX = /^[a-f0-9]{64}$/i;
const DEFAULT_MAX_SKEW_SECONDS = 300; // 5 minutes (TC-19)

/**
 * Computes lowercase hex HMAC-SHA256 of "{timestamp}.{rawBody}" (Appendix C).
 */
export function computeWebhookSignature(
  secret: string,
  timestamp: string | number,
  rawBody: string,
): string {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.${rawBody}`, 'utf8')
    .digest('hex');
}

/**
 * Timing-safe verification of X-Signature header against computed HMAC-SHA256 hex digest.
 */
export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || !timestamp || !signatureHeader) {
    return false;
  }
  const provided = signatureHeader.trim().toLowerCase();
  if (!HEX_64_REGEX.test(provided)) {
    return false;
  }
  const expected = computeWebhookSignature(secret, timestamp, rawBody);
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Rejects webhook timestamps that are non-integer or more than maxSkewSeconds
 * away from the server clock (replay protection, TC-19).
 */
export function isWebhookTimestampFresh(
  timestampHeader: string | undefined,
  serverNowUnixSeconds: number,
  maxSkewSeconds = DEFAULT_MAX_SKEW_SECONDS,
): boolean {
  if (!timestampHeader || !/^\d+$/.test(timestampHeader.trim())) {
    return false;
  }
  const ts = Number(timestampHeader.trim());
  if (!Number.isSafeInteger(ts)) {
    return false;
  }
  return Math.abs(serverNowUnixSeconds - ts) <= maxSkewSeconds;
}
