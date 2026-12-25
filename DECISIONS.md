# Engineering Decisions & Checkpoints

---

## Checkpoints

### C2 — Why Floating-Point Money Is Risky & TC-11 Hand Rounding *(Answered before building Part B)*

#### Why money in a float is risky
IEEE-754 binary floating-point numbers (`float` / `double` / JS `number` used as decimals) cannot represent most base-10 fractions accurately in binary:
- `0.1 + 0.2 === 0.30000000000000004`
- `1.005 * 100 === 100.49999999999999` — naive `Math.round(1.005 * 100)` produces `100` instead of `101` (off by 1 poisha).
- Repeating discounts, taxes, and proportional splits accumulate rounding drift so the sum of individual seat net prices fails to equal `subtotal - discount`, and exact equality checks (such as payment webhook amount verification) silently fail.

**Our approach:**
- Represent **all** monetary amounts as **safe integer `number` values in poisha** (`1 BDT = 100 poisha`, exact up to `Number.MAX_SAFE_INTEGER` ≈ `9 × 10^15` poisha ≈ 90 trillion BDT).
- Avoid `BigInt` so NestJS/Prisma JSON serialization never crashes.
- Perform every percentage step with exact integer half-up arithmetic:
  ```ts
  export function mulDivHalfUp(value: number, numerator: number, denominator: number): number {
    const prod = value * numerator;
    const q = Math.floor(prod / denominator);
    const r = prod % denominator;
    return r * 2 >= denominator ? q + 1 : q;
  }
  ```
  Using `r * 2 >= denominator` is exact for **both even and odd denominators**.

#### Hand-worked rounding for TC-11
Scenario: `Z = H-1, H-2, H-3, H-4` (4 `SILVER` seats × `1,275.00 BDT` = `127,500` poisha each), `at = 2026-12-31 23:59:59 Asia/Dhaka` (`2026-12-31T17:59:59Z`), coupon `STAGE15`.

1. **Gross:** `4 × 127,500 = 510,000` poisha (`5,100.00 BDT`).
2. **P1 Early Bird (12% per `SILVER` seat, since `at < 2027-01-01 00:00:00 Asia/Dhaka`):**
   - Per seat: `127,500 × 1200 / 10000 = 15,300` poisha (remainder `0`).
   - Total early bird: `4 × 15,300 = 61,200` poisha (`612.00 BDT`).
   - **Subtotal:** `510,000 - 61,200 = 448,800` poisha (`4,488.00 BDT`).
3. **Booking Discount (pick larger; tie → P2):**
   - **P3 Coupon `STAGE15`:** requires `subtotal >= 500,000` poisha (`5,000.00 BDT`). Since `448,800 < 500,000`, `STAGE15` is **ineligible**.
   - **P2 Group (8% for 4+ seats):** `448,800 × 800 / 10000 = 35,904` poisha (`359.04 BDT`, remainder `0`).
   - **After discount (`subtotal - discount`):** `448,800 - 35,904 = 412,896` poisha (`4,128.96 BDT`).
4. **Service Fee (2.5% of `412,896`, clamped to `[4,000, 15,000]` poisha):**
   - `412,896 × 250 = 103,224,000`
   - Divide by `10,000`: quotient `q = 10,322`, remainder `r = 4,000` (exact value `10,322.4` poisha).
   - Half-up test: `r * 2 = 8,000 < 10,000` → rounds down to **`10,322` poisha (`103.22 BDT`)**.
   - Within clamp `[4,000, 15,000]`, so final fee = **`10,322` poisha**.
5. **VAT (5% of `afterDiscount + serviceFee`):**
   - Base: `412,896 + 10,322 = 423,218` poisha (`4,232.18 BDT`).
   - `423,218 × 500 = 211,609,000`
   - Divide by `10,000`: quotient `q = 21,160`, remainder `r = 9,000` (exact value `21,160.9` poisha).
   - Half-up test: `r * 2 = 18,000 >= 10,000` → rounds up to **`21,161` poisha (`211.61 BDT`)**.
6. **Payable (rounded half-up to whole BDT = `100` poisha):**
   - `423,218 + 21,161 = 444,379` poisha (`4,443.79 BDT`).
   - Divide by `100`: quotient `q = 4,443`, remainder `r = 79`.
   - Half-up test: `79 * 2 = 158 >= 100` → rounds up to **`4,444` BDT (`444,400` poisha)**.

---

### C1 — Concurrent Seat Holds & Locking *(Answered before building Part A)*

**Scenario:** Row `E` is completely empty (`E-1` through `E-12` free). Customer A requests `[E-1, E-2]` and Customer B simultaneously requests `[E-4, E-5]`.

#### What goes wrong if you lock only requested seats
- Customer A locks only rows/seats `{E-1, E-2}` and reads the rest of row `E` (`E-3..E-12` free). Holding `E-1, E-2` leaves `E-3` adjacent to `E-4` (free) → looks valid.
- Simultaneously, Customer B locks only `{E-4, E-5}` and reads the rest of row `E` (`E-1..E-3, E-6..E-12` free). Holding `E-4, E-5` leaves `E-3` adjacent to `E-2` (free) → also looks valid!
- **Neither transaction conflicts** on the locked seat sets, **nor** does a unique index on `(event_id, seat_id)` trigger (because the requested seat sets are disjoint!).
- Both commit, leaving **`E-3` permanently stranded as a lonely seat** — violating the no-lonely-seat invariant (classic write-skew anomaly under `READ COMMITTED`).

#### What we lock instead
We lock the **parent `event_rows` rows** covering all requested seats in **strictly sorted `event_row.id` order**:
```sql
SELECT id
FROM event_rows
WHERE event_id = $1 AND id = ANY($2::uuid[])
ORDER BY id
FOR UPDATE;
```
- Both Customer A and Customer B need the **same** row lock for Row `E`.
- The database serializes them on Row `E` (only one proceeds at a time).
- Inside the lock, we first expire any stale `HELD` seats in those locked rows (`hold_expires_at <= server_now`) so expired holds are freed immediately even when the background worker is stopped (TC-14), then validate the lonely-seat rule against fresh committed state, and finally insert the new `booking_seats`.
- Whichever request enters second sees the first customer's hold on `E-1, E-2` (or `E-4, E-5`) and rejects the request that would strand `E-3` (**TC-06**).
- Sorting `event_rows.id` before `FOR UPDATE` eliminates AB/BA lock-order deadlocks when two customers request `[C-1, C-2, C-3]` and `[C-3, C-2, C-1]` or cross-row selections in opposite orders (**TC-07**).

### C3 — Payment Commit Crash Recovery
*(To be answered in Step 4 — Part C)*

### C4 — Deep Pagination at Page 5,000
*(To be answered in Step 5 — Part F)*

---

## Architecture Decisions

### D1 — How PostgreSQL Makes Double Sales Impossible

**Chosen approach (Defense-in-Depth Mix under `READ COMMITTED`):**
1. **User-scoped advisory transaction lock for idempotency (TC-15):**
   First statement in `POST /holds` runs `pg_advisory_xact_lock(hashtextextended(user_id || ':' || idempotency_key, 0))` so parallel double-clicks serialize and replay the exact committed response.
2. **Sorted pessimistic row locks on `event_rows` (`SELECT ... FOR UPDATE ORDER BY id`):**
   Prevents both write-skew lonely-seat races (**TC-06**) and opposite-order deadlocks (**TC-07**).
3. **Inline stale-hold expiry inside the lock (TC-14):**
   Immediately updates `booking_seats` rows where `status = 'HELD' AND hold_expires_at <= server_now` to `EXPIRED` across the locked rows *before* running availability/lonely-seat checks and `INSERT`.
4. **Partial unique index backstop (TC-05):**
   ```sql
   CREATE UNIQUE INDEX idx_booking_seats_active_seat
     ON booking_seats (event_id, seat_id)
     WHERE status IN ('HELD', 'PAID');
   ```
   Even if application code ever bypassed locking, PostgreSQL itself makes two active (`HELD`/`PAID`) rows for the same seat **physically impossible**.

**Rejected alternative — `SERIALIZABLE` isolation alone:**
While `SERIALIZABLE` detects write-skew anomalies like TC-06 automatically, under heavy contention (e.g., 50 parallel customers hitting `C-1, C-2` in TC-05), PostgreSQL aborts losing transactions with `40001 serialization_failure`, forcing non-trivial retry loops, unpredictable latency spikes, and wasted DB work. Sorted `event_rows FOR UPDATE` + partial unique index gives deterministic serialization, zero deadlocks, zero retry storms, and clear `409 Conflict` responses listing exact taken seats.

---

### D2 — Lonely-Seat Rule When Only Two Adjacent Free Seats Remain

**Decision:** **Allow** a customer to book 1 seat **only when** the entire row has **`totalFreeSeatsInRow === 2` AND those two free seats are adjacent** (`|seatA.seatNumber - seatB.seatNumber| === 1`).

**Why:**
- Without this exception, once only two adjacent free seats remain in a row, **no solo customer can ever buy either seat** — even though both are completely valid revenue inventory. Allowing one solo buyer leaves the remaining seat as an *already-lonely* seat, which the next solo buyer is explicitly permitted to buy.
- **Tight scope prevents abuse:** This exception does **not** apply to an arbitrary 2-seat gap in the middle of a row when other seats in that same row are still free (`totalFreeSeatsInRow > 2`).
- **TC-02 & TC-03 stay 100% passing:**
  - In **TC-02**, `C-1..C-4` are sold leaving 8 free seats (`C-5..C-12`) → exception does not apply → selecting `C-6, C-7` is blocked (leaves `C-5` alone).
  - In **TC-03**, Row `D` is empty (12 free seats) → exception does not apply → selecting `D-2, D-3, D-5` is blocked (lists both `D-1` and `D-4`).
- *(Note: `ANSWERS.md` **Q6** is still solved under the plain lonely-seat rule without this D2 exception, as required.)*

*(D3–D7 will be completed as each corresponding step is implemented.)*
