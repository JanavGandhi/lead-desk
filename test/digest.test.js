process.env.TZ = 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestWindow } from '../server/lib/digest.js';
import { startTestServer } from './helpers.js';

const NOW_9AM_IST = new Date('2026-12-23T09:00:00+05:30');

function insertLead(db, { name, createdAt }) {
  db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)').run(
    name,
    `${name.toLowerCase().replace(/\s+/g, '.')}@mail.example`,
    'Hello',
    new Date(createdAt).toISOString(),
  );
}

test('digestWindow uses IST midnight boundaries when server TZ is UTC', () => {
  const { ymd, start, end } = digestWindow(NOW_9AM_IST);
  assert.equal(ymd, '2026-12-22');
  assert.equal(start.toISOString(), '2026-12-21T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-12-22T18:29:59.999Z');
});

test('daily digest includes late-night IST leads and respects both day edges', async () => {
  const t = await startTestServer({ clock: () => NOW_9AM_IST });
  try {
    insertLead(t.db, { name: 'Before Start', createdAt: '2026-12-21T23:59:59.999+05:30' });
    insertLead(t.db, { name: 'At Start', createdAt: '2026-12-22T00:00:00.000+05:30' });
    insertLead(t.db, { name: 'Late Night', createdAt: '2026-12-22T00:30:00.000+05:30' });
    insertLead(t.db, { name: 'At End', createdAt: '2026-12-22T23:59:59.999+05:30' });
    insertLead(t.db, { name: 'After End', createdAt: '2026-12-23T00:00:00.000+05:30' });

    const res = await t.request('/api/internal/digest', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(res.body.date, '2026-12-22');
    assert.deepEqual(
      res.body.leads.map((l) => l.name),
      ['At Start', 'Late Night', 'At End'],
    );
  } finally {
    await t.close();
  }
});
