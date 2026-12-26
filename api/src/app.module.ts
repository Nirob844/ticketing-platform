import { Module } from '@nestjs/common';
import { ClockModule } from './common/clock/clock.module';
import { SeatEventBusModule } from './common/events-bus/seat-event-bus.module';
import { PrismaModule } from './common/prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { AuthModule } from './modules/auth/auth.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { EventsModule } from './modules/events/events.module';
import { GatewayModule } from './modules/gateway/gateway.module';
import { HealthModule } from './modules/health/health.module';
import { HoldsModule } from './modules/holds/holds.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { ReportsModule } from './modules/reports/reports.module';

@Module({
  imports: [
    ClockModule,
    PrismaModule,
    RedisModule,
    SeatEventBusModule,
    AuthModule,
    HealthModule,
    EventsModule,
    HoldsModule,
    PaymentsModule,
    GatewayModule,
    BookingsModule,
    ReportsModule,
    RealtimeModule,
  ],
})
export class AppModule {}
