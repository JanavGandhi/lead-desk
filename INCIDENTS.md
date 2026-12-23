# Incidents

## 1. Late-night leads missing from the daily summary

**Reported:** "Leads that come in late at night are missing from the next morning's summary."

**How I found it:** I read `server/lib/digest.js` with help from AI analysis, then ran `digestWindow` with `TZ=UTC` for 23 Dec at 9 AM IST. The window started at `2026-12-22T00:00Z` (05:30 IST) instead of `2026-12-21T18:30Z` (midnight IST).

**Cause:** `digestWindow` built `start` without a timezone offset (`new Date(`${ymd}T00:00:00`)`), while `end` included `+05:30`. Both the code comment and `README.md` wrongly assumed Lambda in `ap-south-1` (Mumbai) uses IST, whereas Lambda's clock is UTC by default. On UTC, the window began at 05:30 IST and dropped every lead from 00:00 to 05:29:59.999 IST.

**Fix:** Added `+05:30` to `start` in `server/lib/digest.js` and updated the misleading comment and the production note in `README.md`.

**Test:** Added `test/digest.test.js` with `process.env.TZ = 'UTC'` at the top of the file. It checks `digestWindow` bounds directly and calls `POST /api/internal/digest` with leads right before `00:00` IST, at `00:00` IST, at `00:30` IST, at `23:59:59.999` IST, and at `00:00` IST the next day. Before the fix both tests failed (`start` was `2026-12-22T00:00:00.000Z` and only `At End` was returned). After the fix both pass.

**Trade-offs / follow-up:** Using the fixed `+05:30` offset is safe here because India does not observe DST. In Problem 2 I can share the IST day-boundary helper between the digest and the dashboard counter.

## 2. "Leads today" counter drops to zero

**Reported:** "The Leads today counter sometimes drops back to zero on the live site. It works fine on the developer's laptop."

**How I found it:** I read `server/app.js` with help from AI analysis, then submitted a lead, saw it counted in `/api/stats`, restarted the server and saw the count drop to 0.

**Cause:** `leadsToday` and `counterDay` were stored in process memory inside `createApp`. On Lambda, each concurrent copy has its own counter, and every cold start or shutdown resets it to `0`. It also used `clock().toDateString()`, which depends on the server's local timezone (UTC on Lambda) instead of IST.

**Fix:** Extracted `istDayBounds(date)` in `server/lib/digest.js` and reused it in `digestWindow`. Removed the in-memory counter from `server/app.js` and changed `GET /api/stats` to run a `SELECT COUNT(*)` against `leads` between the current IST day's `start` and `end` (from the injected `clock`).

**Test:** Updated `startTestServer` in `test/helpers.js` to accept an existing `db`, then added `test/stats.test.js` with `process.env.TZ = 'UTC'`. It checks that two app instances sharing one database report the same `leadsToday` count after a lead is created on the first, and checks the IST midnight boundary (`2026-12-22T00:30:00+05:30`, still Dec 21 in UTC) with leads on both sides of `00:00` and `23:59:59.999` IST. Both tests failed before the fix (`0 !== 1` and `0 !== 3`) and pass after.

**Trade-offs / follow-up:** `GET /api/stats` now runs one query per request instead of reading memory; as the table grows, an index on `leads(created_at)` would keep this range count fast (and also help the daily digest).

## 3. Slow lead list

**Reported:** "The leads list takes several seconds to load now that we have a few hundred leads."

**How I found it:** I read `GET /api/leads` with help from AI analysis and saw it queries inside a loop. My local database has 401 leads, 267 with an owner, so one list load runs 670 queries, about 6.7 s at 10 ms each in production. This is calculated, not a measured load time.

**Cause:** `GET /api/leads` had an N+1 query pattern: it fetched all scoped leads, then inside `.map()` ran a separate query for the owner name (whenever `owner_id` was set) and another `SELECT COUNT(*)` for that lead's notes. Because each query is a ~10 ms network round trip in production, total latency grew linearly with the number of leads. `notes(lead_id)` also had no index.

**Fix:** Replaced the loop in `server/app.js` with a single query using a `LEFT JOIN users` for `owner_name` and a `LEFT JOIN` on a grouped `SELECT lead_id, COUNT(*) AS count FROM notes GROUP BY lead_id` subquery with `COALESCE(..., 0)` for `notes_count`, keeping the same response shape. Added `server/migrations/004_notes_lead_id_index.sql` to create `idx_notes_lead_id` on `notes(lead_id)`.

**Test:** Added `test/lead-list.test.js`. It wraps `db.prepare` to count executed statements (`.all`/`.get`/`.run`), checks `owner_name` and `notes_count` (including `null` owner and `0` notes), and asserts the query count stays constant when growing from 5 leads to 25 leads. It also checks via `PRAGMA` that `notes(lead_id)` is indexed. Before the fix, 5 leads ran 10 queries, 25 leads ran 40 queries, and the index check failed. After the fix, both sizes run 2 queries (1 for `requireUser`, 1 for the list) and the index exists.

**Trade-offs / follow-up:** The grouped subquery aggregates all rows in `notes`, which is fine at this scale and keeps it to one round trip. If `notes` grows very large while users only see a small slice of leads (or once pagination is added), filtering the subquery or using a correlated subquery backed by `idx_notes_lead_id` would avoid scanning unrelated notes.

## 4. Manager sees another team's leads (and missing scope on detail/note routes)

**Reported:** "A sales manager says she can see leads that belong to the Accounts team."

**How I found it:** I read `server/lib/access.js` and `server/app.js` with help from AI analysis, then used `curl`. Ravi (sales manager) could see 134 accounts leads, and Kabir (sales member) could open accounts lead 1 by its ID.

**Cause:** Two gaps existed. First, `leadScope` in `server/lib/access.js` returned `{ where: '1 = 1', params: [] }` for both `admin` and `manager`, even though the comment says managers should see only their team. Second, `GET /api/leads/:id` and `POST /api/leads/:id/notes` in `server/app.js` never applied `leadScope`, so any signed-in user could read or add notes to any lead by guessing its ID.

**Fix:** Updated `leadScope` in `server/lib/access.js` so `manager` gets `{ where: 'leads.team = ?', params: [user.team] }`. Applied `leadScope` to both `GET /api/leads/:id` and `POST /api/leads/:id/notes` in `server/app.js`, wrapped in parentheses (`WHERE leads.id = ? AND (${scope.where})`), returning `404` when out of scope.

**Test:** Added `test/access.test.js` covering list, detail, and add-note for admin, sales manager, and sales member across owned, same-team-other-owner, unassigned, and other-team leads. Before the fix, admin passed while manager failed (saw `Accounts Own` in list) and member failed (`200 !== 404` on `salesOther` detail). After the fix, all 3 tests pass and no unauthorized notes are written.

**Trade-offs / follow-up:** Returning `404` instead of `403` for out-of-scope IDs avoids confirming that a lead exists for another team. Note that access control still depends on the untrusted `x-user-id` header until real authentication is added (see below).

## 5. Notes empty after migration

**Reported:** "After the latest database migration, the notes on every lead show up empty."

**How I found it:** I read `server/migrations/003_notes_content.sql` with help from AI analysis, then ran migrations `001` and `002` on an in-memory database, added a note and ran `003`. `body` still had the text but `content` was `null`.

**Cause:** Migration `003_notes_content.sql` adds the nullable `content` column and immediately runs `UPDATE notes SET content = body WHERE content IS NOT NULL;`. Because every existing row starts with `content = NULL`, the `UPDATE` matches nothing and leaves `content` empty while `GET /api/leads/:id` reads `notes.content AS text`. Separately, `server/seed.js` runs after migrations and only inserted `body`, leaving all seeded notes with `content = NULL` too.

**Fix:** Left `003_notes_content.sql` untouched (already applied in production) and added `server/migrations/005_backfill_notes_content.sql` with `UPDATE notes SET content = body WHERE content IS NULL;`. Updated `server/seed.js` to write `content` alongside `body`.

**Test:** Added `test/notes-migration.test.js`. It copies migrations `001`–`002` to a temp directory, inserts a note into `body`, then runs all migrations and checks both `notes.content` and `GET /api/leads/:id`. It also checks that existing non-null `content` is not overwritten, and runs `server/seed.js` against a temp database checking that no note has `NULL` content. Before the fix, the migration test saw `null` instead of the note text and `seed.js` left `399` of `399` notes with `NULL` content. After the fix, all 3 tests pass.

**Trade-offs / follow-up:** `005` only backfills `NULL` rows, so any notes written with `content` after `003` are preserved. Keeping both `body` and `content` in sync is temporary until `body` is dropped in a future release. Existing local databases created by `seed.js` before this fix will get backfilled when `npm run migrate` runs.

## 6. Duplicate leads and emails

**Reported:** "Some people get our thank-you message twice, and their lead shows up twice in the list."

**How I found it:** I read `POST /api/leads` with help from AI analysis, then sent the same `submission_id` twice at once with `curl` and got 2 leads and 2 emails.

**Cause:** `leads.submission_id` had no unique constraint and was never checked before inserting. `POST /api/leads` also awaited `mailer.send` before inserting the row, so concurrent requests (or multiple Lambda copies handling retries/double-taps) both sent an email and inserted a lead. Even a "SELECT first, then INSERT" check would still race across concurrent instances. In `web/src/EnquiryForm.jsx`, the Send button stayed enabled while a request was in flight.

**Fix:**
- Added `server/migrations/006_unique_submission_id.sql`, which clears `submission_id` to `NULL` on all but the earliest (`MIN(id)`) row of each duplicate group without deleting any leads, then creates a unique index `idx_leads_submission_id` on `leads(submission_id)` (SQLite allows multiple `NULL` values in a unique index and matches `ON CONFLICT(submission_id) DO NOTHING`).
- Updated `POST /api/leads` in `server/app.js` to normalize missing, non-string, or blank `submission_id` values to `null`, insert first using `ON CONFLICT(submission_id) DO NOTHING`, and send the email only when `result.changes === 1`. Duplicate submissions return `200` with the existing lead's `id`.
- Wrapped `mailer.send` in `try`/`catch` (logging the error and still returning `201`) so a transient email failure after insert does not lose the lead or report failure for an enquiry that was saved.
- Updated `web/src/EnquiryForm.jsx` to disable the Send button while a request is in flight (the server constraint remains the real protection).

**Test:** Added `test/duplicate-leads.test.js` covering:
1. Two concurrent `POST /api/leads` requests with the same `submission_id` sent to two app instances sharing one database (expects `[200, 201]`, the same returned `id`, 1 lead, and 1 email).
2. Empty, whitespace-only, and missing `submission_id` values (stored as `NULL`, creating 3 separate leads and 3 emails).
3. Running migration `006` on a database that already has duplicate `submission_id` rows (keeps all 6 leads, keeps `submission_id` only on the earliest row of the group, sets the other duplicates to `NULL`, and rejects future duplicate inserts with a `UNIQUE constraint failed` error).

Before the fix, all 3 tests failed (`[201, 201]` instead of `[200, 201]`, only `1` of `3` rows had `NULL` `submission_id`, and duplicate `submission_id` rows remained `'dup-abc'`). After the fix, all 3 pass.

**Trade-offs / follow-up:** If `mailer.send` fails after the insert, the lead is preserved and the caller still gets `201`, but the thank-you email is only logged and not retried automatically. A production follow-up would record email delivery status or enqueue the email in an outbox/retry worker. Also, sending `email.trim()` fixes a minor mismatch where the raw untrimmed email was previously passed to `mailer.send`.

## Other things I found

- `npm test` ran `node --test test/`, which passes on Node `v26.15.1` but failed on Node `v22.24.0` (`Error: Cannot find module '.../test'`). Since `README.md` allows Node `22.13+`, I changed the script in `package.json` to `node --test "test/**/*.test.js"` and confirmed it passes on both Node `v22.24.0` and `v26.15.1`.

## Other things I noticed but did not change

- **No real authentication (`x-user-id`):** `currentUser` in `server/app.js` trusts the `x-user-id` header directly with no password, session, or signed token. Anyone can send `x-user-id: 1` and act as an admin, so the role/team scoping fixed in Problem 4 is only meaningful once real authentication is added.
- **Unprotected internal digest endpoint:** `POST /api/internal/digest` has no authentication or caller check, yet triggers an email and returns lead names and emails in the response body.
- **Public enquiry form hardening:** `POST /api/leads` has no rate limiting and uses weak input checks (`name?.trim()`, `email?.includes('@')`, `message?.trim()`). Non-string JSON values (e.g. numbers, objects, or booleans) throw a `TypeError` (500) instead of returning `400`.
- **Existing duplicate rows in production:** Migration `006` clears duplicate `submission_id` values so the unique index builds without deleting leads, but any duplicate lead rows already created in production still need a reviewed manual cleanup.
