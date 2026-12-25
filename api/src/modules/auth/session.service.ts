import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from '../../common/redis/redis.service';
import { SessionData } from './interfaces/session.interface';

const TOKEN_HEX_REGEX = /^[a-f0-9]{64}$/;

@Injectable()
export class SessionService {
  private readonly keyPrefix = 'sess:';

  constructor(private readonly redis: RedisService) {}

  getCookieName(): string {
    return process.env.SESSION_COOKIE_NAME || 'sid';
  }

  getTtlSeconds(): number {
    const raw = Number(process.env.SESSION_TTL_SECONDS || '86400');
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 86400;
  }

  getCookieOptions() {
    const isProd = process.env.NODE_ENV === 'production';
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: isProd && process.env.COOKIE_SECURE === 'true',
      path: '/',
    };
  }

  async createSession(data: SessionData): Promise<string> {
    const token = randomBytes(32).toString('hex');
    const ttl = this.getTtlSeconds();
    await this.redis
      .getClient()
      .set(`${this.keyPrefix}${token}`, JSON.stringify(data), 'EX', ttl);
    return token;
  }

  async getSession(
    token: string | undefined,
    options?: { refresh?: boolean },
  ): Promise<SessionData | null> {
    if (!token || !TOKEN_HEX_REGEX.test(token)) {
      return null;
    }
    const key = `${this.keyPrefix}${token}`;
    const client = this.redis.getClient();
    const raw = await client.get(key);
    if (!raw) {
      return null;
    }
    if (options?.refresh) {
      // Sliding TTL keeps active users signed in without leaving stale sessions forever
      await client.expire(key, this.getTtlSeconds());
    }
    try {
      return JSON.parse(raw) as SessionData;
    } catch {
      return null;
    }
  }

  async deleteSession(token: string | undefined): Promise<void> {
    if (!token || !TOKEN_HEX_REGEX.test(token)) {
      return;
    }
    await this.redis.getClient().del(`${this.keyPrefix}${token}`);
  }
}
