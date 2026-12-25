import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ClockService } from '../../common/clock/clock.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { ApiHealthCheckDoc } from './health.swagger';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly clock: ClockService,
  ) {}

  @Get()
  @ApiHealthCheckDoc()
  async check() {
    const checks: Record<string, 'ok' | 'error'> = {
      postgres: 'ok',
      redis: 'ok',
    };

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.postgres = 'error';
    }

    try {
      await this.redis.ping();
    } catch {
      checks.redis = 'error';
    }

    if (checks.postgres !== 'ok' || checks.redis !== 'ok') {
      throw new ServiceUnavailableException({
        status: 'degraded',
        checks,
        serverTime: this.clock.now().toISOString(),
      });
    }

    return {
      status: 'ok',
      checks,
      serverTime: this.clock.now().toISOString(),
    };
  }
}
