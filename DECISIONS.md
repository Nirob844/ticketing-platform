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

### C1 — Concurrent Seat Holds & Locking
*(To be answered before building Step 3 — Part A)*

### C3 — Payment Commit Crash Recovery
*(To be answered in Step 4 — Part C)*

### C4 — Deep Pagination at Page 5,000
*(To be answered in Step 5 — Part F)*

---

## Architecture Decisions

*(D1–D7 will be completed as each corresponding step is implemented.)*
