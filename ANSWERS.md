# Answers (`Q1`–`Q7`)

`Q1`–`Q5` and `Q7` come straight from `api/src/scripts/answers.ts` using the pure integer-poisha pricing engine and HMAC helper.

## Command

With Docker running:
```bash
npm run answers
```

Directly without Docker (no DB needed):
```bash
cd api && ./node_modules/.bin/tsx src/scripts/answers.ts
```

Output captured on 28 Dec 2026:
```text
=== Q1: Payable per Booking (B1-B6) ===
B1: 7508 BDT (pre-round: 7507.50)
B2: 7808 BDT (pre-round: 7808.22)
B3: 3623 BDT (pre-round: 3622.66)
B4: 4117 BDT (pre-round: 4116.66)
B5: 7910 BDT (pre-round: 7909.65)
B6: 20444 BDT (pre-round: 20443.50)
TOTAL: 51410 BDT

=== Q2: Revenue per Business Day (Asia/Dhaka vs UTC) ===
2026-12-30: 7508 BDT
2026-12-31: 11431 BDT
2027-01-01: 4117 BDT
2027-01-10: 28354 BDT
Wrong day if grouped by UTC: B2 (UTC 2026-12-30 -> Dhaka 2026-12-31), B4 (UTC 2026-12-31 -> Dhaka 2027-01-01), B5 (UTC 2027-01-09 -> Dhaka 2027-01-10)

=== Q3: B5 Step-by-Step Breakdown ===
{
  "gross": "8025.00",
  "earlyBird": "0.00",
  "subtotal": "8025.00",
  "discountCode": "P2_GROUP",
  "discount": "642.00",
  "afterDiscount": "7383.00",
  "serviceFee": "150.00",
  "vat": "376.65",
  "preRoundPayable": "7909.65",
  "payableBdt": 7910,
  "reasonStage15Skipped": "2027-01-09T18:00:00Z = 2027-01-10T00:00:00+06:00 (not < cutoff)"
}

=== Q4: B2 Cancels C-3 & C-4 at 2027-01-12T13:00:01Z ===
C-3 net=1821.60 refund=910.80 (50%) | C-4 net=1821.60 refund=910.80 (50%) | Total=1821.60 BDT

=== Q5: Occupancy per Section after Q4 ===
VIP: 8/20 (40.00%)
GOLD: 5/48 (10.42%)
SILVER: 7/90 (7.78%)

=== Q7: Appendix C Webhook Signature Verification & Example 2 ===
Example 1 valid=true signature=80b3d49b457bfe360e0575fcdb493bc3e406db312494266eddb9018c71d6d7d4
Example 2 (Q7) X-Timestamp=1798700300 X-Signature=122db64ebf4ce33508c07469890222bfa31bc97269f8592d17cc77e9f5589b88
```

## Q1 — Payable (`B1`–`B6`) and Total

| Booking | Seats | Pre-round (BDT) | Payable (BDT) |
| :--- | :--- | ---: | ---: |
| B1 | `A-1, A-2` | `7,507.50` | `7,508` |
| B2 | `C-1, C-2, C-3, C-4` | `7,808.22` | `7,808` |
| B3 | `G-1, G-2, G-3` | `3,622.66` | `3,623` |
| B4 | `G-4, G-5, G-6` | `4,116.66` | `4,117` |
| B5 | `D-5, D-6, D-7, H-8` | `7,909.65` | `7,910` |
| B6 | `A-3..A-8` | `20,443.50` | `20,444` |
| **Total** | **22 seats** | — | **`51,410`** |

## Q2 — Daily Revenue in `Asia/Dhaka`

- `2026-12-30`: `7,508 BDT` (B1)
- `2026-12-31`: `11,431 BDT` (B2, B3)
- `2027-01-01`: `4,117 BDT` (B4)
- `2027-01-10`: `28,354 BDT` (B5, B6)

Wrong day if grouped by UTC date: **B2** (`2026-12-30T18:15:00Z` = `Dec 31` in Dhaka), **B4** (`2026-12-31T18:00:00Z` = `Jan 1` in Dhaka), and **B5** (`2027-01-09T18:00:00Z` = `Jan 10` in Dhaka).

## Q3 — `B5` Working and Why `STAGE15` Is Skipped

`B5` holds `D-5, D-6, D-7` (`3 × 225,000`) and `H-8` (`1 × 127,500`) at `2027-01-09T18:00:00Z`. In `Asia/Dhaka` that is **`2027-01-10T00:00:00+06:00`**. `STAGE15` requires `at < 2027-01-10 00:00:00+06:00`, so it misses the cutoff by reaching `00:00:00`.

1. Gross: `675,000 + 127,500 = 802,500` poisha (`8,025.00 BDT`)
2. Early Bird: `0` (after `2027-01-01 00:00:00+06:00`) → Subtotal: `802,500`
3. Group discount (`P2_GROUP`, 8% for 4+ seats): `802,500 × 800 / 10000 = 64,200` (`642.00 BDT`, exact) → After discount: `738,300`
4. Service fee (2.5%): `738,300 × 250 / 10000 = 18,457.5` → rounds half-up to `18,458`, clamped to max **`15,000` poisha (`150.00 BDT`)**
5. VAT (5% of `738,300 + 15,000 = 753,300`): `753,300 × 500 / 10000 = 37,665` (`376.65 BDT`, exact)
6. Pre-round payable: `753,300 + 37,665 = 790,965` (`7,909.65 BDT`)
7. Rounded half-up to whole BDT: `65 × 2 = 130 >= 100` → **`7,910 BDT`** (`791,000` poisha)

## Q4 — `B2` Cancels `C-3` and `C-4` at `2027-01-12T13:00:01Z`

Event starts at `2027-01-15T13:00:00Z`, so cancellation happens **`71h 59m 59s`** before start — 1 second inside the `< 72h` window. That puts it in the **50%** tier (`5,000 bps`) of seat net price (service fee and VAT excluded). Each seat has net `1,821.60 BDT`, so refund is `910.80 + 910.80 =` **`1,821.60 BDT`**.

## Q5 — Section Occupancy After `Q4`

- **VIP:** `8/20` (`40.00%`)
- **GOLD:** `5/48` (`10.42%`)
- **SILVER:** `7/90` (`7.78%`)

## Q6 — Fewest Seats Sold in Empty 12-Seat Row `C` (Plain Lonely-Seat Rule, No `D2`)

**Answer: `4` seats.**

One valid arrangement reached purely by single-seat bookings: **`C-1, C-4, C-7, C-10`**.

```text
Row C:  [X] [ ] [ ] [X] [ ] [ ] [X] [ ] [ ] [X] [ ] [ ]
         1   2   3   4   5   6   7   8   9  10  11  12
```

Valid booking order: `C-1` → `C-4` → `C-7` → `C-10`. None of those four steps isolates a seat. Once `C-10` is sold, every remaining free run has length 2 (`{2,3}`, `{5,6}`, `{8,9}`, `{11,12}`), so buying either seat in any pair isolates the other.

**Proof that `k <= 3` is impossible:**

Suppose `k` seats are sold in a non-full 12-seat row and no single seat can legally be booked:
1. No free run can have length `1`, because an already-lonely seat is always allowed to be booked.
2. No free run can have length `>= 3`, because taking the end seat of a run `[a, a+1, ..., b]` leaves `a+1` next to free seat `a+2` and touches no other run — so `a` would still be bookable.
3. So every maximal contiguous free run must have length **exactly `2`**.
4. `k` sold seats partition the `12 - k` free seats into at most `k + 1` free runs. Therefore:
   $$12 - k \le 2(k + 1) = 2k + 2 \implies 3k \ge 10 \implies k \ge \frac{10}{3}$$
5. Since `k` is an integer, **`k >= 4`**. I also double-checked this with a small Node BFS over all $2^{12} = 4096$ states: both the minimum reachable deadlocked state and minimum arbitrary deadlocked state are `4`.

## Q7 — Appendix C Example 2 Signature

- Secret: `whsec_fullstack_test`
- `X-Timestamp`: `1798700300`
- Body: `{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}`
- `X-Signature`: `122db64ebf4ce33508c07469890222bfa31bc97269f8592d17cc77e9f5589b88`

Example 1 check in `npm run answers` matched `80b3d49b457bfe360e0575fcdb493bc3e406db312494266eddb9018c71d6d7d4` (`valid=true`).
