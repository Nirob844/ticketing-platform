import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { ClockService } from '../../common/clock/clock.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { enqueueGatewayWebhookRetry } from '../../worker/gateway-retry.worker';
import {
  GATEWAY_RETRY_QUEUE,
  GatewayRetryJobData,
  createBullRedisConnection,
} from '../../worker/queues';
import { SimulatePaymentAction, SimulatePaymentDto } from './dto/simulate-payment.dto';

@Injectable()
export class GatewayService implements OnModuleDestroy {
  private readonly bullConnection: Redis;
  private readonly retryQueue: Queue<GatewayRetryJobData>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {
    this.bullConnection = createBullRedisConnection();
    this.retryQueue = new Queue<GatewayRetryJobData>(GATEWAY_RETRY_QUEUE, {
      connection: this.bullConnection,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.retryQueue.close();
    await this.bullConnection.quit();
  }

  private isTestHookEnabled(): boolean {
    return process.env.ENABLE_TEST_HOOKS === 'true' || process.env.NODE_ENV !== 'production';
  }

  async getGatewayInfo(paymentRef: string) {
    const now = this.clock.now();
    const booking = await this.prisma.booking.findUnique({
      where: { paymentRef: paymentRef.trim() },
      include: {
        event: { select: { id: true, title: true, slug: true, startsAt: true } },
        seats: { orderBy: { seatCode: 'asc' }, select: { seatCode: true, status: true } },
      },
    });

    if (!booking) {
      throw new NotFoundException({
        code: 'PAYMENT_REF_NOT_FOUND',
        message: 'Payment reference not found.',
      });
    }

    return {
      serverTime: now.toISOString(),
      paymentRef: booking.paymentRef,
      bookingId: booking.id,
      status: booking.status,
      payableBdt: booking.payableBdt,
      payablePoisha: booking.payablePoisha,
      holdExpiresAt: booking.holdExpiresAt.toISOString(),
      event: {
        ...booking.event,
        startsAt: booking.event.startsAt.toISOString(),
      },
      seats: booking.seats,
      testHooksEnabled: this.isTestHookEnabled(),
    };
  }

  async simulate(dto: SimulatePaymentDto) {
    const paymentRef = dto.paymentRef.trim();
    const booking = await this.prisma.booking.findUnique({
      where: { paymentRef },
      select: {
        id: true,
        paymentRef: true,
        payableBdt: true,
        status: true,
      },
    });

    if (!booking) {
      throw new NotFoundException({
        code: 'PAYMENT_REF_NOT_FOUND',
        message: 'Payment reference not found.',
      });
    }

    const amount = dto.amountOverride ?? booking.payableBdt;
    const eventId = `evt_${randomBytes(6).toString('hex')}`;
    const type: GatewayRetryJobData['type'] =
      dto.action === SimulatePaymentAction.FAIL ? 'payment.failed' : 'payment.succeeded';

    if (dto.action === SimulatePaymentAction.SUCCEED_LATE) {
      if (!this.isTestHookEnabled()) {
        throw new ForbiddenException({
          code: 'TEST_HOOKS_DISABLED',
          message: 'Late payment skip-wait hook is disabled in production.',
        });
      }

      // Skip the 9-minute wait by moving hold_expires_at 9 minutes into the past
      const expiredAt = new Date(this.clock.nowMs() - 9 * 60 * 1000);
      await this.prisma.booking.update({
        where: { id: booking.id },
        data: { holdExpiresAt: expiredAt },
      });
    }

    const deliveries = dto.action === SimulatePaymentAction.SUCCEED_DUPLICATE ? 2 : 1;
    for (let i = 0; i < deliveries; i += 1) {
      await enqueueGatewayWebhookRetry(this.retryQueue, {
        eventId,
        type,
        paymentRef,
        amount,
      });
    }

    return {
      ok: true,
      mode: 'queued',
      queue: GATEWAY_RETRY_QUEUE,
      action: dto.action,
      paymentRef,
      amountBdt: amount,
      eventId,
      type,
      queuedJobs: deliveries,
      maxAttemptsPerJob: 5,
      message: `Enqueued ${deliveries} signed webhook delivery job(s) with 5-attempt exponential backoff.`,
    };
  }
}
