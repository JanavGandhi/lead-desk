process.env.TZ = 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

function insertLead(db, { name, createdAt }) {
  db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)').run(
    name,
    `${name.toLowerCase().replace(/\s+/g, '.')}@mail.example`,
    'Hello',
    new Date(createdAt).toISOString(),
  );
}

test('two app instances on the same database report the same leadsToday count', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const a = await startTestServer({ db });
  const b = await startTestServer({ db });
  try {
    const create = await a.request('/api/leads', {
      method: 'POST',
      body: { name: 'Riya', email: 'riya@mail.example', message: 'Hi' },
    });
    assert.equal(create.status, 201);

    const statsA = await a.request('/api/stats');
    const statsB = await b.request('/api/stats');
    assert.equal(statsA.body.leadsToday, 1);
    assert.equal(statsB.body.leadsToday, 1);
  } finally {
    await a.close();
    await b.close();
  }
});

test('leadsToday counts the current IST day across the midnight boundary', async () => {
  const now = new Date('2026-12-22T00:30:00+05:30'); // 2026-12-21T19:00:00.000Z in UTC
  const t = await startTestServer({ clock: () => now });
  try {
    insertLead(t.db, { name: 'Before Start', createdAt: '2026-12-21T23:59:59.999+05:30' });
    insertLead(t.db, { name: 'At Start', createdAt: '2026-12-22T00:00:00.000+05:30' });
    insertLead(t.db, { name: 'Early IST', createdAt: '2026-12-22T00:29:00.000+05:30' });
    insertLead(t.db, { name: 'At End', createdAt: '2026-12-22T23:59:59.999+05:30' });
    insertLead(t.db, { name: 'After End', createdAt: '2026-12-23T00:00:00.000+05:30' });

    const res = await t.request('/api/stats');
    assert.equal(res.status, 200);
    assert.equal(res.body.leadsToday, 3);
  } finally {
    await t.close();
  }
});
