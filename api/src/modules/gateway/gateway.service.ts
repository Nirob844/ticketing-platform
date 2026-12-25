import {
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ClockService } from '../../common/clock/clock.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { computeWebhookSignature } from '../payments/utils/webhook-signature.util';
import { SimulatePaymentAction, SimulatePaymentDto } from './dto/simulate-payment.dto';

interface DeliveryAttemptResult {
  attempt: number;
  eventId: string;
  type: 'payment.succeeded' | 'payment.failed';
  timestamp: string;
  signature: string;
  httpStatus: number;
  responseBody: unknown;
}

@Injectable()
export class GatewayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  private isTestHookEnabled(): boolean {
    return process.env.ENABLE_TEST_HOOKS === 'true' || process.env.NODE_ENV !== 'production';
  }

  private getWebhookSecret(): string {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!secret) {
      throw new InternalServerErrorException('PAYMENT_WEBHOOK_SECRET is not configured.');
    }
    return secret;
  }

  private getWebhookUrl(): string {
    const base =
      process.env.API_INTERNAL_URL?.trim() ||
      `http://127.0.0.1:${process.env.API_PORT || '3001'}`;
    return `${base.replace(/\/$/, '')}/webhooks/payment`;
  }

  private async postSignedWebhook(
    attempt: number,
    eventId: string,
    type: 'payment.succeeded' | 'payment.failed',
    paymentRef: string,
    amount: number,
  ): Promise<DeliveryAttemptResult> {
    const secret = this.getWebhookSecret();
    const timestamp = String(this.clock.nowUnixSeconds());
    const rawBody = JSON.stringify({
      event_id: eventId,
      type,
      payment_ref: paymentRef,
      amount,
    });
    const signature = computeWebhookSignature(secret, timestamp, rawBody);

    const response = await fetch(this.getWebhookUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Timestamp': timestamp,
        'X-Signature': signature,
      },
      body: rawBody,
    });

    const text = await response.text();
    let responseBody: unknown = text;
    try {
      responseBody = JSON.parse(text);
    } catch {
      // Keep raw text when response is not JSON
    }

    return {
      attempt,
      eventId,
      type,
      timestamp,
      signature,
      httpStatus: response.status,
      responseBody,
    };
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
    const deliveries: DeliveryAttemptResult[] = [];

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

      deliveries.push(
        await this.postSignedWebhook(1, eventId, 'payment.succeeded', paymentRef, amount),
      );
    } else if (dto.action === SimulatePaymentAction.SUCCEED_DUPLICATE) {
      // Send the exact same event_id twice with fresh timestamp & signature (Appendix C / TC-16)
      deliveries.push(
        await this.postSignedWebhook(1, eventId, 'payment.succeeded', paymentRef, amount),
      );
      deliveries.push(
        await this.postSignedWebhook(2, eventId, 'payment.succeeded', paymentRef, amount),
      );
    } else if (dto.action === SimulatePaymentAction.FAIL) {
      deliveries.push(
        await this.postSignedWebhook(1, eventId, 'payment.failed', paymentRef, amount),
      );
    } else {
      deliveries.push(
        await this.postSignedWebhook(1, eventId, 'payment.succeeded', paymentRef, amount),
      );
    }

    return {
      ok: true,
      action: dto.action,
      paymentRef,
      amountBdt: amount,
      deliveries,
    };
  }
}
