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

## Other things I found

- `npm test` ran `node --test test/`, which passes on Node `v26.15.1` but failed on Node `v22.24.0` (`Error: Cannot find module '.../test'`). Since `README.md` allows Node `22.13+`, I changed the script in `package.json` to `node --test "test/**/*.test.js"` and confirmed it passes on both Node `v22.24.0` and `v26.15.1`.
