import { Global, Module } from '@nestjs/common';
import { SeatEventBusService } from './seat-event-bus.service';

@Global()
@Module({
  providers: [SeatEventBusService],
  exports: [SeatEventBusService],
})
export class SeatEventBusModule {}
