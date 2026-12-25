import { Injectable } from '@nestjs/common';

/**
 * Single injectable source of server time for the entire application.
 * Never read Date.now() / new Date() directly in domain logic so tests
 * can pin exact timestamps deterministically.
 */
@Injectable()
export class ClockService {
  private fixedTime: Date | null = null;

  constructor() {
    const allowFixed =
      process.env.NODE_ENV !== 'production' || process.env.ENABLE_TEST_HOOKS === 'true';
    const envFixed = process.env.FIXED_NOW_ISO?.trim();
    if (allowFixed && envFixed) {
      const parsed = new Date(envFixed);
      if (!Number.isNaN(parsed.getTime())) {
        this.fixedTime = parsed;
      }
    }
  }

  now(): Date {
    if (this.fixedTime) {
      return new Date(this.fixedTime.getTime());
    }
    return new Date();
  }

  nowMs(): number {
    return this.now().getTime();
  }

  nowUnixSeconds(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  setFixed(date: Date | string): void {
    const parsed = typeof date === 'string' ? new Date(date) : new Date(date.getTime());
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid fixed clock timestamp: ${String(date)}`);
    }
    this.fixedTime = parsed;
  }

  advanceMs(ms: number): void {
    const base = this.nowMs();
    this.fixedTime = new Date(base + ms);
  }

  reset(): void {
    this.fixedTime = null;
  }
}
