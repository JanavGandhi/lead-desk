import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

function countQueries(db) {
  let count = 0;
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    for (const method of ['all', 'get', 'run']) {
      const orig = stmt[method].bind(stmt);
      stmt[method] = (...args) => {
        count += 1;
        return orig(...args);
      };
    }
    return stmt;
  };
  return {
    reset: () => { count = 0; },
    get value() { return count; },
  };
}

function seedLeads(db, count, startIdx = 0) {
  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < count; i++) {
    const idx = startIdx + i;
    const ownerId = idx % 2 === 0 ? 2 : null;
    const createdAt = new Date(Date.UTC(2026, 11, 1, 0, idx)).toISOString();
    const { lastInsertRowid } = insertLead.run(
      `Lead ${idx}`,
      `lead${idx}@mail.example`,
      'Hello',
      'sales',
      ownerId,
      createdAt,
    );
    const noteCount = idx % 3;
    for (let n = 0; n < noteCount; n++) {
      insertNote.run(lastInsertRowid, 2, `Note ${n}`, `Note ${n}`);
    }
  }
}

test('GET /api/leads runs a constant number of queries and returns owner_name and notes_count', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
    addUser(t.db, { id: 2, role: 'member', team: 'sales' });

    const queries = countQueries(t.db);

    seedLeads(t.db, 5, 0);
    queries.reset();
    const smallRes = await t.request('/api/leads', { userId: 1 });
    const smallCount = queries.value;
    assert.equal(smallRes.status, 200);
    assert.equal(smallRes.body.length, 5);

    const lead0 = smallRes.body.find((l) => l.name === 'Lead 0');
    const lead1 = smallRes.body.find((l) => l.name === 'Lead 1');
    const lead2 = smallRes.body.find((l) => l.name === 'Lead 2');
    assert.equal(lead0.owner_name, 'User 2');
    assert.equal(lead0.notes_count, 0);
    assert.equal(lead1.owner_name, null);
    assert.equal(lead1.notes_count, 1);
    assert.equal(lead2.owner_name, 'User 2');
    assert.equal(lead2.notes_count, 2);

    seedLeads(t.db, 20, 5);
    queries.reset();
    const largeRes = await t.request('/api/leads', { userId: 1 });
    const largeCount = queries.value;
    assert.equal(largeRes.status, 200);
    assert.equal(largeRes.body.length, 25);

    assert.equal(largeCount, smallCount, `Expected constant query count, got ${smallCount} for 5 leads and ${largeCount} for 25 leads`);
    assert.equal(largeCount, 2); // 1 for requireUser + 1 for the lead list
  } finally {
    await t.close();
  }
});

test('notes(lead_id) has an index', async () => {
  const t = await startTestServer();
  try {
    const indexes = t.db.prepare("PRAGMA index_list('notes')").all();
    const indexedCols = indexes.flatMap((idx) =>
      t.db.prepare(`PRAGMA index_info('${idx.name}')`).all().map((c) => c.name),
    );
    assert.ok(indexedCols.includes('lead_id'), 'Expected an index on notes(lead_id)');
  } finally {
    await t.close();
  }
});
