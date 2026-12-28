# Code Review — Appendix D (`REVIEW.md`)

Line numbers refer to the numbered copy below. Ordered most serious first; no style nitpicks.

```python
 1  @api_view(["POST"])
 2  def create_hold(request, event_id):
 3      user = User.objects.get(id=request.data["user_id"])
 4      seats = Seat.objects.filter(id__in=request.data["seats"])
 5      for seat in seats:
 6          if Hold.objects.filter(seat=seat, expires_at__gt=datetime.now()).exists():
 7              return Response({"error": "Seat taken"})
 8          Hold.objects.create(seat=seat, user=user,
 9                              expires_at=datetime.now() + timedelta(minutes=8))
10          broadcast_seat(event_id, seat.id, "HELD")
11      total = sum(float(s.section.price) for s in seats)
12      return Response({"total": round(total * 1.05, 2)})
13
14
15  @csrf_exempt
16  def payment_webhook(request):
17      body = json.loads(request.body)
18      expected = hmac.new(SECRET, json.dumps(body).encode(), hashlib.sha256).hexdigest()
19      if expected == request.headers["X-Signature"]:
20          booking = Booking.objects.get(payment_ref=body["payment_ref"])
21          booking.status = "PAID" if body["type"] == "payment.succeeded" else "FAILED"
22          booking.save()
23          send_ticket_email(booking)
24      return HttpResponse("ok")
25
26
27  @api_view(["GET"])
28  def sales_report(request, event_id):
29      day = request.GET["date"]
30      with connection.cursor() as cur:
31          cur.execute(f"SELECT id FROM booking WHERE event_id = {event_id} "
32                      f"AND created_at::date = '{day}'")
33          ids = [r[0] for r in cur.fetchall()]
34      rows = []
35      for booking in Booking.objects.filter(id__in=ids):
36          rows.append({"customer": booking.user.email,
37                       "seats": [s.seat.label for s in booking.seats.all()],
38                       "total": booking.total})
39      return Response(rows)
```

---

## 1. SQL injection in `sales_report` (Lines 31–32) — Critical / Security
`event_id` and `day` are dropped straight into raw SQL with an f-string. Calling `GET /sales_report/1?date=' OR '1'='1' --` dumps bookings across every event and date; a crafted payload can read arbitrary tables or destroy data.  
**Fix:** Validate `date` as `YYYY-MM-DD`, validate `event_id`, and pass values as query parameters (`%s`) or use the ORM.

## 2. No auth or ownership checks; user impersonation (Lines 1–3, 27–28) — Critical / Security
`create_hold` never authenticates the caller and reads `user_id` straight from the request body, so anyone can hold seats as another user. `sales_report` has no auth, no `organizer` role check, and no check that the caller owns `event_id`, exposing customer emails and revenue to anybody.  
**Fix:** Require authentication on both endpoints and use `request.user`. On `sales_report`, reject non-organizers with `403` and events owned by another organizer with `404`.

## 3. Double-sale TOCTOU race in `create_hold` (Lines 5–9) — Critical / Concurrency
`exists()` followed by `create()` runs with no transaction, no row lock, and no DB constraint. Two buyers hitting `C-1` at the same instant both see `exists() == False` and both create active holds. Even with seat-level locks, parallel holds on `E-1, E-2` and `E-4, E-5` can both pass and strand `E-3` lonely.  
**Fix:** Run inside `transaction.atomic()`, lock parent `event_rows` sorted by `id` (`ORDER BY id FOR UPDATE`), expire stale holds inside the lock, and add a partial unique index on active seat allocations (`WHERE status IN ('HELD', 'PAID')`).

## 4. Partial holds committed on conflict + HTTP `200` on failure (Lines 5–10) — Critical / Correctness
Each seat is saved one by one inside the loop. If `C-5` succeeds and `C-6` is already taken, line 7 returns HTTP `200 {"error": "Seat taken"}` while leaving `C-5` silently held (and without naming `C-6`).  
**Fix:** Hold all-or-nothing inside a single DB transaction so any conflict rolls back every seat, and return `409 Conflict` listing the exact taken seats.

## 5. Broken webhook signature check, no replay window, silent `200 ok` (Lines 17–24) — Critical / Security
- Line 18 signs `json.dumps(body).encode()` instead of exact `request.body` bytes, so whitespace/key order mismatches break verification and stop you from verifying the actual wire bytes.
- Line 19 uses `==` instead of `hmac.compare_digest` (timing side-channel).
- There is no `X-Timestamp` check (±5 min window), so a captured valid webhook can be replayed later.
- Line 24 returns `200 ok` even when the signature fails, hiding bad traffic instead of returning `401`. Also missing HTTP method restriction (`POST` only) and `SECRET` must be bytes.  
**Fix:** Accept `POST` only, validate `X-Timestamp` freshness against server time, verify `HMAC-SHA256(secret, f"{timestamp}.{raw_body}")` with `hmac.compare_digest`, return `401` on failure, and log every attempt.

## 6. No webhook deduplication, ordering guard, late-payment logic, or audit log (Lines 19–23) — Critical / Correctness & Concurrency
Every valid webhook blindly overwrites `booking.status`.
- **Out of order:** a late `payment.failed` arriving after `payment.succeeded` flips a paid booking back to `FAILED`.
- **Duplicate:** the same `payment.succeeded` delivered 3× runs 3× and triggers 3 ticket emails.
- **Late payment:** if the hold expired and someone else bought the seats, line 21 still sets the late booking to `PAID`, double-selling the seats instead of flagging a refund.
- There is no permanent `webhook_events` table to reconstruct what arrived.  
**Fix:** Append every received webhook to `webhook_events`; deduplicate atomically via `processed_webhook_events` (`provider_event_id` PK, `ON CONFLICT DO NOTHING`); lock `event_rows` + `booking FOR UPDATE`; ignore `payment.failed` once paid; handle expired holds with reclaim-or-flag-refund.

## 7. Ticket email sent even when payment fails (Lines 21–23) — Critical / Correctness
Line 23 calls `send_ticket_email(booking)` outside any check on `body["type"]`. On `payment.failed`, status becomes `"FAILED"` and the user still gets a ticket email.  
**Fix:** Only trigger ticket issuance on a confirmed `payment.succeeded` transition.

## 8. No webhook amount check (Lines 20–22) — Critical / Correctness
`body["amount"]` is never checked against the booking's payable total. If a `7,220 BDT` booking receives a webhook with `amount: 10` (bug or tampering), line 21 marks it `PAID`.  
**Fix:** Require `isinstance(amount, int) and amount * 100 == booking.payable_poisha`. On mismatch, leave it unconfirmed, mark `AMOUNT_MISMATCH` with the reason visible to the organizer, and release held seats.

## 9. Sending ticket email inline inside the webhook (Line 23) — Critical / Reliability
If the server crashes or SMTP times out right after `booking.save()`, the booking stays `PAID` with no ticket ever sent. Retrying the webhook risks duplicate emails.  
**Fix:** Insert an `outbox_events` row in the same DB transaction as `PAID`, and let an idempotent background worker (`UNIQUE(booking_seat_id)` / `skipDuplicates`) issue tickets safely.

## 10. WebSocket broadcast before commit (Line 10) — High / Correctness
`broadcast_seat(event_id, seat.id, "HELD")` fires inside the loop before the whole hold succeeds. If the next seat conflicts and rolls back, connected browsers stay stuck showing the first seat as held. There is also no monotonic sequence number for gap recovery.  
**Fix:** Bump `events.current_seq` and write `seat_state_events` in the same DB transaction; emit one sanitized delta only after commit.

## 11. Float money and hardcoded `* 1.05` pricing (Lines 11–12) — High / Correctness
Casting to `float` introduces binary rounding drift (`1.005 * 100` → `100.49999999999999`), and Python's `round()` uses round-half-to-even instead of half-up. Worse, `* 1.05` drops early bird, group, coupon (`STAGE15`), clamped service fee, proportional net prices per seat, and whole-BDT rounding — e.g. on `TC-11` (`Z`), this returns `5,355.00` instead of `4,444 BDT`.  
**Fix:** Use safe integer poisha + exact integer half-up math (`mulDivHalfUp`), reading all promotions and config from Postgres in a pure pricing function.

## 12. Missing core hold checks (Lines 4–10) — High / Correctness
`create_hold` never checks:
- that requested seats belong to `event_id` (line 4 omits `event_id`),
- whether a seat is already `PAID`/sold (line 6 only queries `Hold`, so sold seats can be re-held after hold expiry),
- `max_seats_per_booking` or the lonely-seat rule (and returning all violations together),
- duplicate or non-existent seat IDs in `request.data["seats"]`,
- `Idempotency-Key` (double-click fails with `"Seat taken"` instead of returning the original hold).  
**Fix:** Filter by `event_id`, reject duplicates/missing seats, check both unexpired `HELD` and `PAID` rows, run max-seat + lonely-seat validation returning all violations at once, and support user-scoped `Idempotency-Key` with an advisory lock + `idempotency_keys` table.

## 13. Wrong column, wrong timezone, and unindexed `::date` cast in `sales_report` (Lines 31–32) — High / Correctness & Performance
`created_at::date = '{day}'` has three bugs at once: it groups by hold-creation time instead of `paid_at`; it uses UTC/server date instead of `Asia/Dhaka` (putting `B2`, `B4`, and `B5` on the wrong day); and wrapping the column in `::date` stops Postgres from using a B-tree range index.  
**Fix:** Convert `Asia/Dhaka` start/end dates to UTC timestamps and filter `paid_at IS NOT NULL AND paid_at >= %s AND paid_at < %s`.

## 14. Unfiltered booking statuses, missing zero-sales days, no pagination (Lines 31–35) — High / Correctness & Performance
`sales_report` includes unpaid/expired/failed holds, returns nothing for zero-sales days instead of `0`, and loads every matching row into memory without pagination. On a 200k-booking event, this blows past `300 ms` and leaks memory.  
**Fix:** Filter revenue strictly to `paid_at IS NOT NULL`, left-join `generate_series` for zero-sales days, aggregate occupancy/refunds in SQL, and paginate booking lists with keyset cursors `(created_at DESC, id DESC)`.

## 15. N+1 queries in `sales_report` and `create_hold` (Lines 11, 35–38) — High / Performance
For 100 bookings of 4 seats each, `sales_report` runs `1` query for IDs + `1` for bookings + `100` for `booking.user.email` + `100` for `booking.seats.all()` + `400` for `s.seat.label` = **`602` SQL queries**. `create_hold` also lazy-loads `s.section.price` per seat on line 11 and runs `exists()` per seat on line 6.  
**Fix:** Use `select_related` / `prefetch_related` (or a single joined SQL query) and fetch seats with section prices in one query.

## 16. No rate limit and unbounded `seats` array (Lines 1–4) — Medium / Security
An abusive client can pass 10,000 seat IDs or hammer `create_hold` to lock up an entire venue for 8 minutes.  
**Fix:** Rate-limit hold creation per account in Redis (`429`) and cap the input array length (e.g. max 50 items) before hitting domain validation.

## 17. Repeated naive `datetime.now()` inside loop (Lines 6, 9) — Medium / Correctness
`datetime.now()` reads naive local OS time on every iteration, so seats in the same hold get different `expires_at` values, DST/timezone shifts break comparisons, and tests cannot pin exact timestamps.  
**Fix:** Inject one UTC server clock, capture `now = clock.now()` once at the start of the request, and reuse it everywhere.

## 18. Unhandled exceptions and missing input validation (Lines 3, 4, 17, 19, 20, 29) — Medium / Correctness
Missing dict keys, bad JSON, unknown `User` / `Booking` IDs (`DoesNotExist`), or unexpected `body["type"]` values trigger `500` errors or silently turn unknown webhook types into `"FAILED"`. Malformed webhooks also vanish instead of being audited.  
**Fix:** Validate payloads strictly with typed schemas, map not-found/malformed inputs to `400`/`401`/`404` cleanly, persist malformed webhooks to `webhook_events`, and allowlist `body["type"]` (`payment.succeeded` | `payment.failed`).
