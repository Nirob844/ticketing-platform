import { Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { ClockService } from '../common/clock/clock.service';
import { computeWebhookSignature } from '../modules/payments/utils/webhook-signature.util';
import { GATEWAY_RETRY_QUEUE, GatewayRetryJobData } from './queues';

const logger = new Logger('GatewayRetryWorker');

function getWebhookUrl(): string {
  const base =
    process.env.API_INTERNAL_URL?.trim() ||
    `http://127.0.0.1:${process.env.API_PORT || '3001'}`;
  return `${base.replace(/\/$/, '')}/webhooks/payment`;
}

/**
 * Enqueues a signed payment webhook delivery with 5 exponential-backoff attempts (Appendix C).
 * Each attempt generates a fresh X-Timestamp and fresh HMAC-SHA256 signature with the same event_id.
 */
export async function enqueueGatewayWebhookRetry(
  queue: Queue<GatewayRetryJobData>,
  data: GatewayRetryJobData,
  options?: { delayMs?: number },
): Promise<void> {
  await queue.add('deliver-webhook', data, {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 1_000, // 1s, 2s, 4s, 8s, 16s
    },
    delay: options?.delayMs ?? 0,
    removeOnComplete: 100,
    removeOnFail: 200,
  });
}

export function createGatewayRetryWorker(
  clock: ClockService,
  connection: Redis,
): Worker<GatewayRetryJobData> {
  const worker = new Worker<GatewayRetryJobData>(
    GATEWAY_RETRY_QUEUE,
    async (job) => {
      const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
      if (!secret) {
        throw new Error('PAYMENT_WEBHOOK_SECRET is not configured in worker.');
      }

      // Generate fresh X-Timestamp & fresh HMAC-SHA256 signature on EVERY attempt (same event_id!)
      const timestamp = String(clock.nowUnixSeconds());
      const rawBody = JSON.stringify({
        event_id: job.data.eventId,
        type: job.data.type,
        payment_ref: job.data.paymentRef,
        amount: job.data.amount,
      });
      const signature = computeWebhookSignature(secret, timestamp, rawBody);

      const response = await fetch(getWebhookUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Timestamp': timestamp,
          'X-Signature': signature,
        },
        body: rawBody,
      });

      const bodyText = await response.text();
      if (!response.ok) {
        throw new Error(
          `Webhook delivery attempt ${job.attemptsMade + 1} failed with HTTP ${response.status}: ${bodyText.slice(0, 200)}`,
        );
      }

      logger.log(
        `Delivered webhook event=${job.data.eventId} ref=${job.data.paymentRef} attempt=${job.attemptsMade + 1} status=${response.status}`,
      );
      return { status: response.status, timestamp };
    },
    { connection, concurrency: 5 },
  );

  worker.on('failed', (job, err) => {
    logger.warn(
      `Gateway retry job ${job?.id ?? 'unknown'} attempt=${job?.attemptsMade ?? 0}/5 failed: ${err.message}`,
    );
  });

  return worker;
}
