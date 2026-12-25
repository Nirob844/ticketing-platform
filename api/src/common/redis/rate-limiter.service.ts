import { Injectable } from '@nestjs/common';
import { RedisService } from './redis.service';

const INCR_WITH_TTL_LUA = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
`;

/**
 * Shared atomic Redis fixed-window rate limiter using a Lua script
 * so INCR and EXPIRE execute atomically (never leaves TTL-less keys on crash).
 */
@Injectable()
export class RateLimiterService {
  constructor(private readonly redis: RedisService) {}

  async increment(key: string, windowSeconds: number): Promise<number> {
    const count = await this.redis
      .getClient()
      .eval(INCR_WITH_TTL_LUA, 1, key, windowSeconds);
    return Number(count);
  }

  async reset(key: string): Promise<void> {
    await this.redis.getClient().del(key);
  }
}
