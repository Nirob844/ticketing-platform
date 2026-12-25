import { Module } from '@nestjs/common';
import { HoldsController } from './holds.controller';
import { HoldsService } from './holds.service';
import { HoldRateLimiterService } from './services/hold-rate-limiter.service';

@Module({
  controllers: [HoldsController],
  providers: [HoldsService, HoldRateLimiterService],
  exports: [HoldsService],
})
export class HoldsModule {}
