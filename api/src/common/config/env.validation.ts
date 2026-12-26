/**
 * Lightweight startup environment validator (zero external package overhead).
 * Fails fast on missing/invalid required configuration before the server listens.
 */
export function validateEnv(): void {
  const required = ['DATABASE_URL', 'REDIS_URL'];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`);
  }

  const numericChecks: Array<{ key: string; min: number }> = [
    { key: 'API_PORT', min: 1 },
    { key: 'SESSION_TTL_SECONDS', min: 60 },
    { key: 'HOLD_RATE_LIMIT_MAX', min: 1 },
    { key: 'HOLD_RATE_LIMIT_WINDOW_SECONDS', min: 1 },
  ];

  for (const check of numericChecks) {
    const raw = process.env[check.key]?.trim();
    if (!raw) continue;
    const val = Number(raw);
    if (!Number.isFinite(val) || val < check.min) {
      throw new Error(
        `Invalid environment variable ${check.key}="${raw}" (expected >= ${check.min})`,
      );
    }
  }
}
