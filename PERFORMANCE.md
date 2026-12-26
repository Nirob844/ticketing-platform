# Performance Analysis & Benchmarks (`200,000` Paid Bookings)

> **Dataset:** Separate test stadium event `bangabandhu-stadium-perf-test` (`250,000` seats across `VIP`/`GOLD`/`SILVER`, `200,000` paid bookings spanning `2026-12-01` → `2027-01-14` `Asia/Dhaka` with `2` zero-sales days: `2026-12-10` and `2026-12-22`, ~2% `PARTIALLY_REFUNDED`, ~1% `CANCELLED` with refunds).  
> **Database:** PostgreSQL 16 (Docker `postgres:16-alpine`), generated via `npm run db:seed:large`.

---

## Summary Table (All Endpoints `< 300 ms`)

| Report / Query | Before | After | Speedup | Plan / Index Used |
| :--- | ---: | ---: | ---: | :--- |
| **Report 1:** Daily Revenue (45 days, 200k rows) | `365.004 ms` | `121.677 ms` | **3.0×** | `paid_at IS NOT NULL` + `VACUUM ANALYZE` |
| **Report 1:** Daily Revenue (7 days, 31,115 rows) | — | **`42.660 ms`** | — | `Index Only Scan` (`idx_bookings_event_paid_at_covering`, `Heap Fetches: 0`) |
| **Report 2:** Occupancy & Refunds (200k rows) | — | **`27.854 ms`** | — | `Parallel Index Only Scan` + `Index Only Scan` (`idx_booking_seats_event_cancelled_at`, `Heap Fetches: 0`) |
| **Report 3:** Page 5,000 (`OFFSET 125000` vs Keyset) | `243.035 ms` | **`0.135 ms`** | **1,800×** | `Index Scan` (`bookings_event_id_created_at_id_idx`) |
| **Report 3:** Email Search (`ILIKE '%rahman.42%'`) | — | **`8.592 ms`** | — | `Bitmap Index Scan` (`idx_bookings_customer_email_trgm` GIN) |

---

## 1. Report 1 — Daily Revenue (`Asia/Dhaka`) Before vs After

### Why the initial query was `365 ms` (over the `300 ms` budget)
Adding `AND b.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CANCELLED')` prevented PostgreSQL from matching our covering partial index predicate (`WHERE paid_at IS NOT NULL` without `status`), forcing a full heap `Seq Scan` touching all `200,000` rows.

Because **only** confirmed paid bookings ever have `paid_at IS NOT NULL` (enforced by app logic + DB `CHECK` constraint), filtering strictly on `b.paid_at IS NOT NULL` with pre-converted UTC `[utcStart, utcEndExclusive)` bounds keeps both `PARTIALLY_REFUNDED` and paid `CANCELLED` revenue included **and** enables covering index scans.

### Before (`365.004 ms` — `Seq Scan`)
```text
HashAggregate (actual time=361.854..362.115 rows=43 loops=1)
  Group Key: ((b.paid_at AT TIME ZONE 'Asia/Dhaka'::text))::date
  -> Seq Scan on bookings b (actual time=3.457..340.285 rows=200000 loops=1)
       Filter: ((paid_at IS NOT NULL) AND (paid_at >= '2026-11-30 18:00:00+00')
                AND (paid_at < '2027-01-14 18:00:00+00')
                AND (event_id = 'c4ba0543-2095-4980-8376-00a3d0c62394'::uuid)
                AND (status = ANY ('{PAID,PARTIALLY_REFUNDED,CANCELLED}'::"BookingStatus"[])))
       Rows Removed by Filter: 6
Planning Time: 2.366 ms
Execution Time: 365.004 ms
```

### After — Full 45-Day Range (`121.677 ms`)
```text
Merge Left Join (actual time=119.639..119.672 rows=45 loops=1)
  -> Function Scan on generate_series d (actual time=0.026..0.031 rows=45 loops=1)
  -> HashAggregate (actual time=119.242..119.469 rows=43 loops=1)
       -> Seq Scan on bookings b (actual time=0.246..99.486 rows=200000 loops=1)
Planning Time: 0.532 ms
Execution Time: 121.677 ms
```

### After — 7-Day Range (`42.660 ms` — True Index-Only Scan)
```text
HashAggregate (actual time=42.080..42.134 rows=6 loops=1)
  Group Key: ((paid_at AT TIME ZONE 'Asia/Dhaka'::text))::date
  -> Index Only Scan using idx_bookings_event_paid_at_covering on bookings b
       (actual time=2.876..38.683 rows=31115 loops=1)
       Index Cond: ((event_id = 'c4ba0543-2095-4980-8376-00a3d0c62394'::uuid)
                    AND (paid_at >= '2026-12-08 18:00:00+00')
                    AND (paid_at < '2026-12-15 18:00:00+00'))
       Heap Fetches: 0
Planning Time: 1.658 ms
Execution Time: 42.660 ms
```

---

## 2. Report 2 — Section Occupancy & Refunds (`27.854 ms`)

* Capacity totals sum `event_rows.seat_count` (`250` rows) instead of scanning `250,000` `seats` rows.
* Sold counts execute a `Parallel Index Only Scan` on `booking_seats_event_id_section_id_status_idx` (`Heap Fetches: 0`).
* Refund totals execute an `Index Only Scan` on `idx_booking_seats_event_cancelled_at` (`Heap Fetches: 0`).

```text
-> Parallel Index Only Scan using booking_seats_event_id_section_id_status_idx on booking_seats bs
     (actual time=0.035..6.719 rows=99000 loops=2)
     Heap Fetches: 0
-> Index Only Scan using idx_booking_seats_event_cancelled_at on booking_seats bs_1
     (actual time=0.415..2.392 rows=2000 loops=1)
     Heap Fetches: 0
Planning Time: 1.687 ms
Execution Time: 27.854 ms
```

---

## 3. Report 3 — Deep Pagination (`C4`) & Substring Email Search (`pg_trgm`)

### Checkpoint C4 — Why page `5,000` is slow even with an index, and how we solved it
With `OFFSET 125000 LIMIT 25`, even when PostgreSQL has a composite B-tree index on `(event_id, created_at DESC, id DESC)`, it must still **walk, count, and discard `125,000` index/heap entries** before returning the 25 requested rows (`O(offset + limit)`). Latency grows linearly with page depth and wastes buffer cache I/O.

**Solution:** **Keyset (cursor) pagination** using the deterministic composite tuple `(created_at DESC, id DESC)`:
```sql
WHERE b.event_id = $1::uuid
  AND (b.created_at, b.id) < ($cursor_created_at, $cursor_id)
ORDER BY b.created_at DESC, b.id DESC
LIMIT 26 -- fetch limit + 1 to compute hasNextPage without COUNT(*)
```
PostgreSQL jumps directly to the cursor position in the B-tree in **`O(log N + limit)`** constant time regardless of page depth!

### Before — `OFFSET 125000 LIMIT 25` (`243.035 ms`)
```text
Limit (actual time=242.972..242.993 rows=25 loops=1)
  -> Index Scan using bookings_event_id_created_at_id_idx on bookings
       (actual time=0.909..239.581 rows=125025 loops=1)
Planning Time: 1.296 ms
Execution Time: 243.035 ms
```

### After — Keyset Cursor (`0.135 ms` — 1,800× faster)
```text
Limit (actual time=0.054..0.081 rows=25 loops=1)
  -> Index Scan using bookings_event_id_created_at_id_idx on bookings
       (actual time=0.053..0.079 rows=25 loops=1)
       Index Cond: ((event_id = 'c4ba0543-2095-4980-8376-00a3d0c62394'::uuid)
                    AND (ROW(created_at, id) < ROW('2026-12-20 00:00:00+00', 'ffffffff-ffff-ffff-ffff-ffffffffffff')))
Planning Time: 0.197 ms
Execution Time: 0.135 ms
```

### Substring Email Search — `pg_trgm` GIN Index (`8.592 ms`)
Leading-wildcard `ILIKE '%rahman.42%'` cannot use a standard B-tree index. Enabling `pg_trgm` with `idx_bookings_customer_email_trgm` turns it into a fast `Bitmap Index Scan`:
```text
-> Sort (actual time=8.403..8.404 rows=25 loops=1)
     Sort Method: top-N heapsort  Memory: 30kB
     -> Bitmap Heap Scan on bookings (actual time=7.438..8.225 rows=888 loops=1)
          -> Bitmap Index Scan on idx_bookings_customer_email_trgm
               (actual time=7.416..7.417 rows=888 loops=1)
Planning Time: 7.836 ms
Execution Time: 8.592 ms
```

---

## Decision D7 — 20,000 Users Open the Seat Map in the Same Minute *(Write Only)*

### What breaks first
1. **PostgreSQL connection pool & read saturation (first bottleneck):** 20,000 simultaneous `GET /events/:id/seats` calls hitting the primary DB directly will exhaust the Prisma/PgBouncer pool (default ~10–20 connections) and saturate CPU running 20,000 identical layout + active-seat queries.
2. **Socket.IO fan-out & memory on a single Node.js process:** 20,000 concurrent WebSocket connections + broadcasting every single hold/expiry event sequentially on one event loop causes GC pauses, event-loop lag, and missed `< 1s` SLAs.
3. **Hot-row write contention on popular rows (`event_rows FOR UPDATE`):** When a fraction of those 20,000 users click seats in the same front rows simultaneously, transaction lock queues build up (and Node/Nginx keep-alive sockets spike).

### Mitigation order (highest leverage first)
1. **Cache the seat-map snapshot in Redis (1–2s TTL or event-driven update on `seat_state_events`):** Serve static layout + venue/pricing from CDN/Redis (or singleflight/coalescing on cache miss). This eliminates ~99% of `GET /events/:id/seats` primary DB reads immediately.
2. **Put PgBouncer (transaction pooling) + Read Replica in front of PostgreSQL:** Route reporting/read-only queries to replicas, keep the primary strictly for transactional holds/webhooks/cancels.
3. **Horizontally scale API & WebSocket gateways behind a Load Balancer (with Redis Socket.IO adapter):** Run multiple stateless NestJS API + WS nodes (e.g., 4–8 replicas handling ~3k–5k sockets each), keeping sticky sessions disabled via WebSocket-only transport or load-balancer upgrade support.
4. **Coalesce/batch delta broadcasts (100–250 ms micro-batch window per event):** Instead of pushing 200 individual WebSocket frames/sec to 20,000 sockets during a spike, flush a compact delta array per event room every ~100 ms — dramatically cutting egress bandwidth and CPU while staying well under the `< 1s` latency target.
5. **Virtual waiting room / admission control + per-IP/account rate limiting:** If checkout traffic overwhelms `POST /holds` on hot rows, gate entry at the edge (Cloudflare / Redis token queue) so only a steady rate enters checkout at once, keeping DB lock queues tiny and responsive.
