import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RateLimiterService } from '../../../common/redis/rate-limiter.service';

@Injectable()
export class HoldRateLimiterService {
  constructor(private readonly rateLimiter: RateLimiterService) {}

  async assertAllowed(userId: string): Promise<void> {
    const maxRaw = Number(process.env.HOLD_RATE_LIMIT_MAX || '20');
    const winRaw = Number(process.env.HOLD_RATE_LIMIT_WINDOW_SECONDS || '60');
    const maxRequests = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : 20;
    const windowSeconds = Number.isFinite(winRaw) && winRaw > 0 ? Math.floor(winRaw) : 60;

    const count = await this.rateLimiter.increment(`rl:holds:${userId}`, windowSeconds);
    if (count > maxRequests) {
      throw new HttpException(
        {
          code: 'RATE_LIMIT_EXCEEDED',
          message: `Too many hold requests. Limit is ${maxRequests} per ${windowSeconds}s.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
