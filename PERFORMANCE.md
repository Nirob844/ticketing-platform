# Performance Notes (`200,000` Paid Bookings)

Benchmarks were run against a separate test event `bangabandhu-stadium-perf-test` generated via `npm run db:seed:large` (`250,000` seats across `VIP`/`GOLD`/`SILVER`, `200,000` paid bookings spanning `2026-12-01` to `2027-01-14` `Asia/Dhaka`, two intentional zero-sales days `2026-12-10` and `2026-12-22`, ~2% `PARTIALLY_REFUNDED`, ~1% `CANCELLED` = 2,000 refunds, followed by `ANALYZE`).

Database: PostgreSQL 16 (`postgres:16-alpine`).

## Summary

| Report / Query | Before | After | Plan / Index |
| :--- | ---: | ---: | :--- |
| Report 1: Daily Revenue (45 days, 200k rows) | `365.004 ms` | `121.677 ms` | Dropped redundant `status` filter + `VACUUM ANALYZE` |
| Report 1: Daily Revenue (7 days, 31,115 rows) | — | `42.660 ms` | `Index Only Scan` on `idx_bookings_event_paid_at_covering` (`Heap Fetches: 0`) |
| Report 2: Occupancy & Refunds (200k rows) | — | `27.854 ms` | `Parallel Index Only Scan` + `Index Only Scan` on `idx_booking_seats_event_cancelled_at` (`Heap Fetches: 0`) |
| Report 3: Page 5,000 (`OFFSET 125000` vs keyset) | `243.035 ms` | `0.135 ms` | `Index Scan` on `bookings_event_id_created_at_id_idx` |
| Report 3: Email Search (`ILIKE '%rahman.42%'`) | — | `8.592 ms` | `Bitmap Index Scan` on `idx_bookings_customer_email_trgm` (GIN) |

All three report endpoints stay under `300 ms` and run the same SQL query count for `limit=10` and `limit=100` (checked in `api/test/integration/reports.performance.spec.ts`).

---

## 1. Report 1 — Daily Revenue (`Asia/Dhaka`)

My first version included `AND b.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CANCELLED')`. That broke matching against our covering partial index (`WHERE paid_at IS NOT NULL`, with no `status` predicate), so Postgres fell back to a heap `Seq Scan` over all `200,000` rows (`365.004 ms`, over the `300 ms` limit).

Only confirmed paid bookings ever have `paid_at IS NOT NULL` (and `chk_bookings_paid_at_when_confirmed` enforces it in the other direction too). Dropping the redundant `status` predicate, keeping pre-converted UTC `[utcStart, utcEndExclusive)` bounds, and running `VACUUM ANALYZE bookings` brought the full 45-day scan down to `121.677 ms` and switched narrow ranges to a pure `Index Only Scan` with `Heap Fetches: 0`.

### Before (`365.004 ms` — `Seq Scan` with `status` filter)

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

### After — Full 45-day range (`121.677 ms`)

Postgres still picks a sequential scan when reading 100% of the event's rows (all 200k), just without the extra `status` filter overhead and on fresh stats:

```text
Merge Left Join (actual time=119.639..119.672 rows=45 loops=1)
  -> Function Scan on generate_series d (actual time=0.026..0.031 rows=45 loops=1)
  -> HashAggregate (actual time=119.242..119.469 rows=43 loops=1)
       -> Seq Scan on bookings b (actual time=0.246..99.486 rows=200000 loops=1)
Planning Time: 0.532 ms
Execution Time: 121.677 ms
```

### After — 7-day range (`42.660 ms` — `Index Only Scan`)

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

Instead of scanning `250,000` `seats` rows for capacities, this query sums `event_rows.seat_count` (`250` rows). Sold counts and refund totals both hit covering indexes with `Heap Fetches: 0`:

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

## 3. Report 3 — Deep Pagination (`C4`) & Email Search (`pg_trgm`)

With `OFFSET 125000 LIMIT 25`, even a composite index `(event_id, created_at DESC, id DESC)` has to walk and throw away `125,000` entries before returning 25 rows. Cost grows linearly with page depth.

Switching to keyset cursor pagination on `(b.created_at, b.id) < ($cursor_created_at, $cursor_id)` jumps straight to the cursor in the B-tree. Fetching `limit + 1` computes `hasNextPage` without running `COUNT(*)`.

### Before — `OFFSET 125000 LIMIT 25` (`243.035 ms`)

```text
Limit (actual time=242.972..242.993 rows=25 loops=1)
  -> Index Scan using bookings_event_id_created_at_id_idx on bookings
       (actual time=0.909..239.581 rows=125025 loops=1)
Planning Time: 1.296 ms
Execution Time: 243.035 ms
```

### After — Keyset cursor (`0.135 ms`)

```text
Limit (actual time=0.054..0.081 rows=25 loops=1)
  -> Index Scan using bookings_event_id_created_at_id_idx on bookings
       (actual time=0.053..0.079 rows=25 loops=1)
       Index Cond: ((event_id = 'c4ba0543-2095-4980-8376-00a3d0c62394'::uuid)
                    AND (ROW(created_at, id) < ROW('2026-12-20 00:00:00+00', 'ffffffff-ffff-ffff-ffff-ffffffffffff')))
Planning Time: 0.197 ms
Execution Time: 0.135 ms
```

### Leading-wildcard email search (`8.592 ms`)

Standard B-tree indexes cannot accelerate `ILIKE '%rahman.42%'`. Enabling `pg_trgm` with `idx_bookings_customer_email_trgm` turns it into a bitmap index scan:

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

## Decision D7 — 20,000 Viewers Opening the Seat Map in One Minute *(Write Only)*

What breaks first:
1. **Postgres pool and read CPU:** 20,000 `GET /events/:id/seats` calls hitting primary Postgres will drain the pool fast (default ~10–20 connections) and run the same query thousands of times.
2. **Single-node Socket.IO fan-out:** holding 20,000 open sockets and pushing every seat update individually on one Node event loop drives GC pauses and event-loop lag past the 1 s budget.
3. **Hot-row lock contention:** buyers piling onto the same front rows wait sequentially on `event_rows FOR UPDATE`.

What I would change, in order:
1. Put a Redis snapshot cache (1–2 s TTL or refreshed from `seat_state_events`) with singleflight coalescing in front of `GET /events/:id/seats`. That drops almost all primary DB reads for the seat map.
2. Add PgBouncer in transaction mode plus a read replica for reports and non-transactional reads.
3. Run multiple stateless API/WS nodes behind a load balancer using the Redis Socket.IO adapter that is already wired in.
4. Micro-batch delta broadcasts every 100–250 ms per event room instead of emitting one frame per hold.
5. Add a virtual waiting room / stricter per-account and per-IP rate limits at the edge if checkout traffic stacks up on hot rows.
