# Live Event Ticketing Platform

Ticketing app built with NestJS 10, Prisma `5.22.0`, PostgreSQL 16 (`pg_trgm`), Redis 7, BullMQ, Socket.IO, and Next.js 15. Main goals: never sell a seat twice, keep money exact in integer poisha, handle messy/late/duplicate webhooks without losing payments, sync seat maps live, and keep reports under 300 ms on 200,000 bookings.

## Live demo

- Web app: https://web.piggysmart.cloud
- API health: https://api.piggysmart.cloud/health

*(This is a review/demo instance with `ENABLE_TEST_HOOKS=true` so the fake gateway's late-payment skip-wait button works.)*

## Running it

`docker compose up` starts `postgres`, `redis`, `api`, `worker`, and `web`. Migrations and the Appendix A/B seed run automatically when `api` starts.

```bash
git clone https://github.com/Nirob844/ticketing-platform.git
cd ticketing-platform
docker compose up --build -d
```

You don't need to copy `.env.example` to `.env` just to boot Docker — `docker-compose.yml` has local dev defaults wired in. If you want to override values locally, copy `.env.example` (names only) to `.env`. Keep Prisma commands inside `api/` (`api` pins `5.22.0`; running `npx prisma` from the root pulls a newer major version that rejects `url = env("DATABASE_URL")`).

| Service | Address | Notes |
| :--- | :--- | :--- |
| Web (`web`) | http://localhost:3000 | Next.js 15 App Router, `360 px` mobile-first |
| API (`api`) | http://localhost:3001 | REST + Socket.IO namespace `/ws/seats` |
| Swagger | http://localhost:3001/docs | Cookie auth works directly from the UI |
| Postgres | `localhost:5433` | Maps to `5432` inside Docker |
| Redis | `localhost:6380` | Maps to `6379` inside Docker |

### Seeded accounts

| Role | Email | Password |
| :--- | :--- | :--- |
| Organizer | `organizer@ticketing.local` | `Organizer123!` |
| Customer 1 | `customer@ticketing.local` | `Customer123!` |
| Customer 2 | `customer2@ticketing.local` | `Customer123!` |

### Main routes

- `/` — published events loaded from Postgres
- `/login` — sign in or register (has quick-fill buttons for the seeded accounts)
- `/events/dhaka-winter-concert` — live seat map (section tabs, sticky row labels, Socket.IO delta sync)
- `/checkout/[bookingId]` — server-synced hold countdown and full price breakdown
- `/gateway/[paymentRef]` — fake payment gateway with the 4 required webhook buttons (+ optional BDT override for mismatch tests)
- `/bookings` and `/bookings/[id]` — booking list, active/void tickets, partial or full cancel with refund preview
- `/organizer` — daily revenue (`Asia/Dhaka`), occupancy + refunds, searchable keyset booking list, mismatch/late-refund alerts

## How it fits together

```mermaid
flowchart LR
  subgraph Browser
    UI["Next.js Pages"]
    Hooks["useSeatMapSocket + useServerClock"]
  end

  subgraph Docker
    Web["web :3000"]
    API["api :3001 (NestJS)"]
    Worker["worker (BullMQ)"]
    PG[("PostgreSQL 16 + pg_trgm")]
    Redis[("Redis 7")]
  end

  UI --> Web
  UI -- "REST + sid cookie" --> API
  Hooks -- "Socket.IO /ws/seats" --> API
  API --> PG
  API --> Redis
  Worker -- "outbox-ticket / hold-expiry / gateway-retry" --> PG
  Worker --> Redis
  Worker -- "signed POST /webhooks/payment" --> API
```

I kept `api/` and `web/` as independent `package.json` directories instead of npm workspaces so Docker builds stay small and decoupled. One root `.env` covers local host ports (`5433`, `6380`); `docker-compose.yml` overrides the internal hostnames (`postgres:5432`, `redis:6379`, `http://api:3001`).

A few rules enforced across the codebase:
- **No hardcoded venue data.** Sections, rows, prices, `max_seats_per_booking`, `hold_duration_seconds`, service fee min/max, VAT %, promotions, cutoffs, and refund tiers all live in Postgres.
- **One server clock.** `ClockService` (`api/src/common/clock/clock.service.ts`) is injected everywhere in domain logic and workers. Tests pin exact timestamps with `setFixed()` and `advanceMs()`.
- **Integer money only.** Amounts are safe JS integers in poisha (`1 BDT = 100 poisha`), rates are integer bps (`1% = 100 bps`), and percentage math uses `mulDivHalfUp()`.
- **Transactional seat deltas.** Every seat transition (`HOLD`, `EXPIRE`, `PAID`, `LATE_RECLAIM`, `CANCEL`) bumps `events.current_seq` and inserts a `seat_state_events` row in the same DB transaction. Events go out over Socket.IO / Redis pub/sub only after commit.

## Database schema, constraints, and indexes

Schema: [`api/prisma/schema.prisma`](./api/prisma/schema.prisma)  
Raw SQL migration: [`api/prisma/migrations/20261225173500_init/migration.sql`](./api/prisma/migrations/20261225173500_init/migration.sql)

Tables:
- Catalog: `venues`, `events`, `event_sections`, `event_rows`, `seats`, `event_pricing_configs`, `promotions`
- Booking flow: `users`, `bookings`, `booking_seats`, `tickets` (tickets are never deleted on cancel; they switch to `VOID` with `voided_at`)
- Safety / realtime: `idempotency_keys`, `webhook_events` (append-only, no unique constraint on `provider_event_id`), `processed_webhook_events`, `outbox_events`, `seat_state_events`

Key indexes and constraints:

| Name | What it does |
| :--- | :--- |
| `idx_booking_seats_active_seat` | Partial unique index on `(event_id, seat_id) WHERE status IN ('HELD', 'PAID')`. Hard stop against double sales even if app locking had a bug. |
| `idx_bookings_event_paid_at_covering` | Partial covering index `(event_id, paid_at) INCLUDE (payable_poisha) WHERE paid_at IS NOT NULL` for Report 1. |
| `idx_booking_seats_event_cancelled_at` | Partial covering index `INCLUDE (section_id, refund_poisha) WHERE cancelled_at IS NOT NULL` for Report 2 refunds. |
| `bookings_event_id_created_at_id_idx` | Powers Report 3 keyset pagination (`0.135 ms` at page 5,000). |
| `idx_bookings_customer_email_trgm` | `pg_trgm` GIN index for substring `ILIKE '%...%'` email search. |
| `processed_webhook_events_pkey` | PK on `provider_event_id` so duplicate webhooks drop atomically via `ON CONFLICT DO NOTHING`. |
| `tickets_booking_seat_id_key`, `tickets_ticket_code_key` | Stops duplicate ticket rows if the worker runs twice. |
| `idempotency_keys_user_id_key_key` | Scopes `Idempotency-Key` per `(user_id, key)`. |
| `chk_bookings_paid_at_when_confirmed` | Blocks `PAID` / `PARTIALLY_REFUNDED` without `paid_at`. |
| `chk_bookings_payable_bdt_exact` | Enforces `payable_poisha = payable_bdt * 100`. |
| `chk_bookings_non_negative_amounts`, `chk_booking_seats_non_negative_amounts` | Rejects negative money/refunds at the DB level. |
| `chk_outbox_events_non_negative_attempts` | Prevents negative retry counts. |

## Auth choice and access control

I went with **Redis-backed opaque sessions** (64-hex token) stored in an **`HttpOnly`, `SameSite=Lax` cookie (`sid`)**. Nothing touches `localStorage` or `sessionStorage`.

Why sessions instead of JWT:
- Logging out deletes the Redis key and kills the session right away.
- The browser sends the same `sid` cookie on both `fetch` (`credentials: 'include'`) and the Socket.IO handshake (`withCredentials: true`).
- Only a random hex ID leaves the server; role and user ID stay in Redis.

Permissions:
- Two roles: `CUSTOMER` and `ORGANIZER`.
- Reading or cancelling another customer's booking returns `404` (not `403`, so IDs aren't leaked).
- Calling `/reports/*` as a customer returns `403`.
- Organizers only see reports/bookings for their own events (`404` on someone else's event).
- Socket.IO `joinEvent` reads the cookie session server-side, blocks unauthorized access to `isTestEvent` rooms, and strips `bookingId` from every broadcast.
- `POST /holds` is rate-limited per account in Redis via an atomic Lua `INCR` + `EXPIRE` script (default `20` requests / `60 s`).

## Screenshots

| Desktop (`1440×950`) | Mobile (`360 px`) |
| :---: | :---: |
| ![Desktop seat map](./screenshots/seat-map-desktop.png) | ![Mobile seat map](./screenshots/seat-map-mobile.png) |

## Tests and checks

Integration tests hit real Postgres (`localhost:5433`). Seed the separate 200k performance event once before running `TC-22`.

```bash
npm run db:seed:large    # creates separate 200k test event (not in default seed)
npm run test:all         # 6 suites, 35 tests (unit + real-Postgres integration)
npm run test:unit        # unit tests only (no DB needed)
npm run test:integration # TC-05..07, TC-14..20, TC-22
npm run answers          # prints Q1-Q5 and Q7 from code
npm run lint             # tsc --noEmit on api/ and web/
npm run eslint           # ESLint on api/ and web/
npm run format:check     # Prettier check
```

Last full run of `npm run test:all` (28 Dec 2026): **6/6 suites, 35/35 tests passed in 9.98 s**.

## Other docs

- [`DECISIONS.md`](./DECISIONS.md) — `C1`–`C4` and `D1`–`D7`
- [`ANSWERS.md`](./ANSWERS.md) — `Q1`–`Q7` with exact commands, outputs, and the `Q6` proof
- [`PERFORMANCE.md`](./PERFORMANCE.md) — before/after `EXPLAIN ANALYZE` plans on 200,000 bookings
- [`REVIEW.md`](./REVIEW.md) — 18 issues found in Appendix D

## Trade-offs and bugs I ran into

- **Sorted `event_rows FOR UPDATE` over `SERIALIZABLE`:** Under 50 parallel holds on the same seats, `SERIALIZABLE` causes `40001` aborts and retry loops. Row locking + the partial unique index gives deterministic `409` responses with zero deadlocks.
- **Self-hosted `@fontsource` fonts over `next/font/google`:** During the Docker build, Next.js `15.5.31`'s `next/font/google` loader crashed parsing an extensionless Google Fonts URL (`TypeError: Cannot read properties of null (reading '1')`). Switching to `@fontsource` fixed the build and removed the external font fetch.
- **No `tsx watch` for NestJS:** `esbuild` drops `emitDecoratorMetadata`, which crashes `@nestjs/swagger` on startup. Use `npm run build && node --env-file=../.env --watch dist/main.js` or Docker.
- **Fake gateway goes through BullMQ:** Clicking a button on `/gateway/[paymentRef]` queues a job in `gateway-retry` instead of calling the webhook handler inline. That adds a few hundred ms, which actually exercises fresh `X-Timestamp` signing and exponential backoff retries.
- **Independent `api/` and `web/` folders:** Cleaner Dockerfiles, though `BookingDetailClient.tsx` duplicates the tiny `mulDivHalfUp` / refund-tier preview helper from `api/src/modules/pricing/` so the browser can preview refunds before confirmation.
- **Webhook header format:** Expects raw lowercase 64-hex in `X-Signature` (no `sha256=` prefix). I hit a `401 INVALID_SIGNATURE` in my own `TC-21` test script before stripping the prefix.

## Unfinished items

All mandatory parts (**A–G**), docs, screenshots, and `TC-01`–`TC-22` are done.

Left out on purpose (optional bonuses):
- Waiting list on hold expiry

CI/CD note:
- `.github/workflows/ci.yml` runs API (`tsc`, ESLint, Prettier, build, unit tests, real-Postgres `holds` + `payments` tests) and Web (`tsc`, ESLint, Prettier, `next build`), followed by an SSH deploy job that activates once `VPS_HOST` and `VPS_SSH_KEY` secrets are set. `TC-22` (200k seed) is left out of per-push CI to keep runs fast.

Small testing caveats:
- `TC-21` (`52 ms` live WS delivery + `30 s` offline reconnect replay matching `158/158` seats) was verified against the live Docker stack with a standalone Socket.IO script instead of a checked-in Jest suite.
- Fresh clean-clone `docker compose up` into a brand-new folder was not re-run at the end to avoid wiping the local DB volume; `docker compose config --quiet`, all 5 running containers, `/health`, and HTTP `200` on `web` were verified.

## Actual hours

Roughly **14–16 hours** of active work across **25–28 December 2026**.
