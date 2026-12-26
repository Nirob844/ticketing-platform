import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { UserRole } from '@prisma/client';
import Redis from 'ioredis';
import { Server, Socket } from 'socket.io';
import { SeatEventBusService } from '../../common/events-bus/seat-event-bus.service';
import { SeatStateEventPayload } from '../../common/events-bus/seat-event.types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SEAT_EVENTS_REDIS_CHANNEL } from '../../worker/queues';
import { SessionData, SessionService } from '../auth';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

@WebSocketGateway({
  namespace: '/ws/seats',
})
export class RealtimeGateway
  implements OnModuleInit, OnModuleDestroy, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private unsubscribeBus: (() => void) | null = null;
  private redisSub: Redis | null = null;

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly sessions: SessionService,
    private readonly seatEventBus: SeatEventBusService,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    // 1. In-process post-commit events from API (HOLD, PAID, LATE_RECLAIM, CANCEL, inline EXPIRE)
    this.unsubscribeBus = this.seatEventBus.subscribe((payload) => {
      this.broadcastSeatEvent(payload);
    });

    // 2. Cross-process Redis pub/sub events from separate worker container (periodic EXPIRE)
    const url = process.env.REDIS_URL || 'redis://localhost:6379';
    this.redisSub = new Redis(url, { maxRetriesPerRequest: 3 });
    this.redisSub.on('message', (_channel, message) => {
      try {
        const parsed = JSON.parse(message) as SeatStateEventPayload;
        if (parsed && parsed.eventId && typeof parsed.seq === 'number') {
          this.broadcastSeatEvent(parsed);
        }
      } catch (err) {
        this.logger.warn(`Invalid seat event message on Redis pub/sub: ${String(err)}`);
      }
    });
    await this.redisSub.subscribe(SEAT_EVENTS_REDIS_CHANNEL);
    this.logger.log(`Subscribed to Redis channel ${SEAT_EVENTS_REDIS_CHANNEL}`);
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribeBus?.();
    if (this.redisSub) {
      await this.redisSub.unsubscribe(SEAT_EVENTS_REDIS_CHANNEL).catch(() => undefined);
      await this.redisSub.quit().catch(() => undefined);
    }
  }

  async handleConnection(client: Socket): Promise<void> {
    const cookies = parseCookies(client.handshake.headers.cookie);
    const token = cookies[this.sessions.getCookieName()];
    const session = await this.sessions.getSession(token);
    client.data.user = session;

    // Authenticated organizers automatically join their scoped organizer room
    if (session && session.role === UserRole.ORGANIZER) {
      await client.join(`organizer:${session.userId}`);
    }
  }

  handleDisconnect(_client: Socket): void {
    // Socket.IO cleans up room memberships automatically on disconnect
  }

  @SubscribeMessage('joinEvent')
  async handleJoinEvent(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { eventId?: string },
  ) {
    const rawId = payload?.eventId?.trim();
    if (!rawId) {
      return { ok: false, error: 'eventId is required' };
    }

    const where = UUID_REGEX.test(rawId) ? { id: rawId } : { slug: rawId };
    const event = await this.prisma.event.findFirst({
      where,
      select: { id: true, currentSeq: true, isTestEvent: true, organizerId: true },
    });

    if (!event) {
      return { ok: false, error: 'Event not found' };
    }

    // Enforce server-side WS authorization for private/test events
    const session = client.data.user as SessionData | null | undefined;
    if (event.isTestEvent && (!session || session.userId !== event.organizerId)) {
      return { ok: false, error: 'Forbidden' };
    }

    await client.join(`event:${event.id}`);
    return {
      ok: true,
      eventId: event.id,
      currentSeq: event.currentSeq,
    };
  }

  @SubscribeMessage('leaveEvent')
  async handleLeaveEvent(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { eventId?: string },
  ) {
    const rawId = payload?.eventId?.trim();
    if (!rawId) return { ok: false };
    await client.leave(`event:${rawId}`);
    return { ok: true };
  }

  /**
   * Broadcasts committed seat changes to all subscribers in room `event:<eventId>`.
   * Strips internal bookingId so one customer's booking ID never leaks to other browsers.
   */
  private broadcastSeatEvent(payload: SeatStateEventPayload): void {
    if (!this.server) return;
    const sanitized = {
      eventId: payload.eventId,
      seq: payload.seq,
      reason: payload.reason,
      createdAt: payload.createdAt,
      changes: payload.changes.map((c) => ({
        seatId: c.seatId,
        seatCode: c.seatCode,
        rowId: c.rowId,
        sectionId: c.sectionId,
        status: c.status,
      })),
    };
    this.server.to(`event:${payload.eventId}`).emit('seat_state_event', sanitized);
  }
}
