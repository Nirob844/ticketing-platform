# Engineering Decisions & Checkpoints

Short notes on the choices I made while building this system, what I skipped, and why.

---

## Checkpoints

### C1 — Concurrent Seat Holds & Locking

If you lock only the requested seats in an empty Row `E`, Customer A holding `[E-1, E-2]` and Customer B holding `[E-4, E-5]` lock disjoint rows, never block each other, and both commit — leaving `E-3` stranded as a lonely seat (classic write-skew under `READ COMMITTED`). A unique index on `(event_id, seat_id)` does not catch it either because the seat sets do not overlap.

Instead, I lock the parent `event_rows` rows in sorted `id` order (`SELECT id FROM event_rows WHERE event_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`). That forces A and B to queue on Row `E`, expire any stale holds in the locked rows first (`hold_expires_at <= server_now`), and then run the lonely-seat check against fresh committed data. Sorting `id` prevents AB/BA deadlocks when two callers send overlapping rows in opposite orders (`TC-07`).

---

### C2 — Floating-Point Money & `TC-11` Hand Rounding

IEEE-754 floats cannot represent base-10 money cleanly (`0.1 + 0.2 === 0.30000000000000004`, and `Math.round(1.005 * 100)` gives `100` instead of `101`). Across chained discounts, fees, taxes, and seat splits, drift breaks `sum(net_prices) === subtotal - discount` and causes exact webhook amount checks to fail.

I stored all money as safe integer JS `number` values in poisha (`1 BDT = 100 poisha`) and rates in integer bps (`1% = 100 bps`), skipping `BigInt` so Prisma/NestJS JSON serialization never crashes. Every percentage step goes through `mulDivHalfUp()` using `r * 2 >= denominator`, which stays exact for both even and odd denominators.

Hand rounding for **`TC-11`** (`Z = H-1..H-4`, `4 × 127,500` poisha, `at = 2026-12-31T17:59:59Z`, coupon `STAGE15`):
- **Gross:** `4 × 127,500 = 510,000` poisha (`5,100.00 BDT`).
- **Early Bird (12%):** `4 × 15,300 = 61,200` → **Subtotal:** `448,800` poisha (`4,488.00 BDT`).
- **Booking discount:** `STAGE15` needs `>= 500,000` poisha subtotal, so it is skipped. Group (8%) gives `448,800 × 800 / 10000 = 35,904` → **After discount:** `412,896` poisha (`4,128.96 BDT`).
- **Service Fee (2.5%, clamp `4,000`–`15,000`):** `412,896 × 250 = 103,224,000`; `/ 10,000` gives `q = 10,322, r = 4,000` (`10,322.4`). `4,000 * 2 = 8,000 < 10,000`, so it rounds down to **`10,322` poisha (`103.22 BDT`)**.
- **VAT (5% on `412,896 + 10,322 = 423,218`):** `423,218 × 500 = 211,609,000`; `/ 10,000` gives `q = 21,160, r = 9,000` (`21,160.9`). `9,000 * 2 = 18,000 >= 10,000`, so it rounds up to **`21,161` poisha (`211.61 BDT`)**.
- **Payable (nearest whole BDT):** `423,218 + 21,161 = 444,379` (`4,443.79 BDT`). `79 * 2 = 158 >= 100`, so it rounds up to **`4,444 BDT` (`444,400` poisha)**.

---

### C3 — Payment Commit Crash Recovery

If `api` commits `PAID` and crashes before answering HTTP `200` or pushing a BullMQ job, nothing is lost because `webhook_events`, `processed_webhook_events`, `bookings`, `booking_seats`, `events.current_seq`, `seat_state_events`, and a `PENDING` `outbox_events` row all commit inside the same PostgreSQL transaction (`api/src/modules/payments/payments.service.ts`). The gateway retries `POST /webhooks/payment` with the same `event_id` and a fresh `X-Timestamp` + signature; `webhook_events` records the retry (`is_duplicate = true`), `processed_webhook_events` drops it with `ON CONFLICT DO NOTHING`, and `api` returns `200 DUPLICATE_IGNORED` without double-charging.

Meanwhile, the worker's outbox sweeper (`api/src/worker/outbox-ticket.worker.ts`) picks up the `PENDING` row and enqueues it with `jobId = outbox-${row.id}`. Ticket creation uses `skipDuplicates: true` against `UNIQUE (booking_seat_id)` and `UNIQUE (ticket_code)`, so even a repeated job produces one ticket per paid seat. Any browser that missed the WebSocket frame catches up through `seat_state_events` (`D6`).

---

### C4 — Deep Pagination at Page 5,000

Even with a composite B-tree index on `(event_id, created_at DESC, id DESC)`, `OFFSET 125000 LIMIT 25` forces Postgres to walk and discard `125,000` index/heap entries before returning 25 rows — latency grows linearly with page number (`243.035 ms` on the 200k test event). I replaced `OFFSET` with keyset pagination on `(b.created_at, b.id) < ($cursor_created_at, $cursor_id)` and fetched `limit + 1` rows to calculate `hasNextPage` without a `COUNT(*)`. Page 5,000 dropped to **`0.135 ms`** (raw plans in [`PERFORMANCE.md`](./PERFORMANCE.md)).

---

## Architecture Decisions

### D1 — Preventing Double Sales

I picked a mix under Postgres `READ COMMITTED`: user-scoped `pg_advisory_xact_lock` for `Idempotency-Key` retries, sorted `event_rows FOR UPDATE` to serialize same-row contention, inline stale-hold expiry inside the lock (`TC-14`), and a partial unique index `idx_booking_seats_active_seat` on `(event_id, seat_id) WHERE status IN ('HELD', 'PAID')` as the final backstop.

I rejected `SERIALIZABLE` isolation alone. It does catch `TC-06` write-skew automatically, but under 50 parallel hits on `C-1, C-2` (`TC-05`) Postgres aborts losers with `40001 serialization_failure`, forcing retry loops and unpredictable tail latency instead of a clean `409 Conflict` listing the exact taken seats.

---

### D2 — Lonely-Seat Rule When Only Two Adjacent Free Seats Remain

I allowed a single-seat booking **only** when the entire row has `freeBefore.length === 2` and those two seats are adjacent (`|a - b| === 1`). Otherwise the last two seats in a row could never be sold to solo buyers, leaving valid inventory stuck forever; letting one buyer take either seat turns the last seat into an already-lonely seat that the next solo buyer can legally book.

I kept the exception tight — it does not fire for a 2-seat gap in the middle of a row that has more free seats elsewhere. That keeps `TC-02` (8 free seats in Row `C`) and `TC-03` (12 free seats in Row `D`) passing unchanged.

---

### D3 — Late Payment After Hold Expiry

When `payment.succeeded` lands after `hold_expires_at <= server_now`, `payments.service.ts` acquires the same sorted `event_rows FOR UPDATE` lock as `POST /holds`, locks the booking row, expires stale holds, and re-checks both seat availability and the lonely-seat rule. If the seats are still free and valid, it reclaims them to `PAID` (`LATE_RECLAIM`), writes `outbox_events`, and confirms the booking normally. If someone else bought any of those seats or reclaiming would leave a lonely seat, the new owner keeps their seats untouched, the late booking moves to `LATE_PAYMENT_REFUND_REQUIRED` with `failure_reason` set, and both `/bookings/[id]` and the organizer's `/organizer` alert strip surface it.

---

### D4 — Booking States & Enforcement

States: `HELD`, `EXPIRED`, `PAID`, `PARTIALLY_REFUNDED`, `CANCELLED`, `PAYMENT_FAILED`, `LATE_PAYMENT_REFUND_REQUIRED`, `AMOUNT_MISMATCH`.

| From | Trigger | To |
| :--- | :--- | :--- |
| *(new)* | `POST /holds` | `HELD` |
| `HELD` | `hold_expires_at <= server_now` | `EXPIRED` |
| `HELD` | On-time `payment.succeeded` (exact amount) | `PAID` |
| `HELD` | `payment.failed` | `PAYMENT_FAILED` |
| `HELD` / `EXPIRED` | `payment.succeeded` with wrong BDT amount | `AMOUNT_MISMATCH` |
| `HELD` (expired) / `EXPIRED` | Late `payment.succeeded`, seats free & valid | `PAID` |
| `HELD` (expired) / `EXPIRED` | Late `payment.succeeded`, seats taken / rule failed | `LATE_PAYMENT_REFUND_REQUIRED` |
| `PAID` / `PARTIALLY_REFUNDED` | Cancel subset of remaining `PAID` seats | `PARTIALLY_REFUNDED` |
| `PAID` / `PARTIALLY_REFUNDED` | Cancel all remaining `PAID` seats | `CANCELLED` |

Duplicate `payment.succeeded` and late `payment.failed` after `PAID`/`PARTIALLY_REFUNDED`/`CANCELLED` are ignored without changing state (`TC-16`, `TC-17`). Transitions are enforced by `event_rows` + `bookings FOR UPDATE` locks, guarded SQL (`WHERE status = 'HELD'` / `WHERE status = 'PAID'`), the partial unique index `idx_booking_seats_active_seat`, and DB `CHECK` constraints (`chk_bookings_paid_at_when_confirmed`, `chk_bookings_payable_bdt_exact`, `chk_bookings_non_negative_amounts`, `chk_booking_seats_non_negative_amounts`). Tickets and `webhook_events` are never deleted.

---

### D5 — Seat Map on Small Phones (`360 px`)

I put event details and the live status pill at the top, followed by DB-driven section tabs, a compact shape + text legend, a horizontally scrollable row grid with sticky row labels (`A`, `B`, ...) and `40×40 px` tap targets, and a sticky bottom selection drawer (turning into a ticket-stub summary on desktop). Every state uses a distinct symbol/border plus `aria-label` so color is never the only signal.

I dropped the idea of a zoomed-out SVG venue map with pinch-to-zoom. On a `360 px` screen seats shrink past usable tap sizes, row labels scroll out of sight, and keyboard navigation becomes awkward. Screenshots: [`screenshots/seat-map-desktop.png`](./screenshots/seat-map-desktop.png) and [`screenshots/seat-map-mobile.png`](./screenshots/seat-map-mobile.png).

---

### D6 — Catching Up After 20 Missed WebSocket Messages

Every seat mutation increments `events.current_seq` and inserts a `seat_state_events` row (`PRIMARY KEY (event_id, seq)`) inside the same DB transaction, emitting over Socket.IO / Redis pub/sub only after commit (with `bookingId` stripped). On the client, `useSeatMapSocket` tracks `lastSeq` from the initial snapshot. It applies `seq === lastSeq + 1` immediately, ignores `seq <= lastSeq`, and calls `GET /events/:id/seat-events?afterSeq=${lastSeq}` whenever it sees `seq > lastSeq + 1` or when a reconnect `joinEvent` ack reports a higher `currentSeq` — no page reload needed. If the gap exceeds `500` events, the endpoint returns `requiresSnapshot: true` and the client reloads one snapshot instead.

---

### D7 — 20,000 Viewers Opening the Seat Map in One Minute *(Write Only)*

What breaks first is the Postgres connection pool and primary read CPU from 20,000 identical `GET /events/:id/seats` queries, followed by single-node Socket.IO fan-out lag and `event_rows FOR UPDATE` queues on hot rows. In order, I would: (1) cache the seat-map snapshot in Redis (1–2 s TTL or event-driven refresh with singleflight coalescing), (2) add PgBouncer transaction pooling + a read replica for reads/reports, (3) run multiple stateless API/WS nodes behind a load balancer using the existing Redis Socket.IO adapter, (4) micro-batch WS deltas every 100–250 ms per event room, and (5) put a virtual waiting room / tighter rate limit in front of checkout bursts. Longer breakdown is in [`PERFORMANCE.md`](./PERFORMANCE.md).
