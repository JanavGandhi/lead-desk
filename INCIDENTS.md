# Incidents

For each problem I read the code with help from AI, then confirmed it as described below.

## 1. Late-night leads missing from the summary

**How I found it:** I ran `digestWindow` with `TZ=UTC`. The day started at 05:30 IST instead of midnight.

**Cause:** The start time had no timezone. The code assumed Lambda in Mumbai runs on IST, but it runs on UTC.

**Fix:** Added `+05:30` to the start time and corrected the README.

**Test:** `test/digest.test.js` runs in UTC and checks leads at both ends of the IST day.

## 2. "Leads today" drops to zero

**How I found it:** I submitted a lead, restarted the server and the count went back to 0.

**Cause:** The count was kept in memory, so each Lambda copy had its own and lost it on shutdown. "Today" also followed the server's UTC date.

**Fix:** Count today's leads (IST) from the database.

**Test:** `test/stats.test.js` checks that two app copies agree and that the day changes at IST midnight.

## 3. Slow lead list

**How I found it:** The code queried inside a loop. With my data that is 670 queries, about 6.7 s at 10 ms each (calculated, not measured).

**Cause:** Separate queries for every lead's owner and note count.

**Fix:** One query with joins, plus an index on `notes(lead_id)` (migration `004`).

**Test:** `test/lead-list.test.js` checks that the number of queries stays the same as leads grow.

## 4. Manager sees another team's leads

**How I found it:** With `curl`, a sales manager could see 134 accounts leads. A sales member could also open an accounts lead by its ID.

**Cause:** Managers had the same access as admins. The detail and add-note routes had no access check at all.

**Fix:** Limited managers to their team and applied the same check to all three routes. Blocked requests get `404`, so they don't reveal that the lead exists.

**Test:** `test/access.test.js` covers admin, manager and member on list, detail and notes.

## 5. Notes empty after migration

**How I found it:** I ran migrations `001` to `003` on a test database. The text was still in `body`, but `content` was empty.

**Cause:** `003` copied only rows `WHERE content IS NOT NULL`, which matched nothing. The seed script also wrote only `body`.

**Fix:** New migration `005` copies the missing text. `003` is unchanged because it already ran in production. The seed now writes both columns.

**Test:** `test/notes-migration.test.js` checks old notes, existing content and seeded notes.

## 6. Duplicate leads and emails

**How I found it:** I sent the same submission twice at once and got 2 leads and 2 emails.

**Cause:** `submission_id` was saved but never checked, and the email was sent before saving.

**Fix:** Migration `006` makes `submission_id` unique without deleting old leads. The app saves first and emails only for a new lead. The Send button is disabled while sending.

**Trade-off:** If the email fails, the lead is kept and the error is logged, but the email is not retried.

**Test:** `test/duplicate-leads.test.js` covers simultaneous requests, blank IDs and existing duplicates.

## Other things I found

`npm test` failed on Node 22.24, which the README allows. I changed the test script so it works on Node 22 and 26.

## Noticed but not changed

- There is no real login: anyone can set `x-user-id` and act as an admin.
- The digest endpoint is unprotected and returns names and emails.
- The public form has no rate limit, and non-text input can cause a 500 error.
- Duplicate leads already in production still need a manual cleanup.