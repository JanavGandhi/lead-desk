import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

test('concurrent submissions with the same submission_id create one lead and one email', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const a = await startTestServer({ db });
  const b = await startTestServer({ db });
  try {
    const payload = {
      name: 'Priya Sharma',
      email: 'priya@mail.example',
      message: 'Need a quote',
      submission_id: 'sub-12345',
    };

    const [resA, resB] = await Promise.all([
      a.request('/api/leads', { method: 'POST', body: payload }),
      b.request('/api/leads', { method: 'POST', body: payload }),
    ]);

    assert.deepEqual([resA.status, resB.status].sort(), [200, 201]);
    assert.equal(resA.body.id, resB.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await a.close();
    await b.close();
  }
});

test('missing or empty submission_id values are stored as NULL and do not collide', async () => {
  const t = await startTestServer();
  try {
    const r1 = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'One', email: 'one@mail.example', message: 'Hi', submission_id: '' },
    });
    const r2 = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Two', email: 'two@mail.example', message: 'Hi', submission_id: '   ' },
    });
    const r3 = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Three', email: 'three@mail.example', message: 'Hi' },
    });

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r3.status, 201);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 3);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE submission_id IS NULL').get().n, 3);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 3);
  } finally {
    await t.close();
  }
});

test('migration handles existing duplicate submission_ids without deleting leads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-dup-'));
  try {
    for (const file of [
      '001_init.sql',
      '002_notes.sql',
      '003_notes_content.sql',
      '004_notes_lead_id_index.sql',
      '005_backfill_notes_content.sql',
    ]) {
      copyFileSync(`server/migrations/${file}`, join(dir, file));
    }

    const db = openDb(':memory:');
    migrate(db, dir);

    const insert = db.prepare('INSERT INTO leads (name, email, message, submission_id) VALUES (?, ?, ?, ?)');
    const firstId = Number(insert.run('Dup 1', 'dup@mail.example', 'Hi', 'dup-abc').lastInsertRowid);
    const secondId = Number(insert.run('Dup 2', 'dup@mail.example', 'Hi', 'dup-abc').lastInsertRowid);
    const thirdId = Number(insert.run('Dup 3', 'dup@mail.example', 'Hi', 'dup-abc').lastInsertRowid);
    const uniqueId = Number(insert.run('Unique', 'u@mail.example', 'Hi', 'uniq-xyz').lastInsertRowid);
    insert.run('Null 1', 'n1@mail.example', 'Hi', null);
    insert.run('Null 2', 'n2@mail.example', 'Hi', null);

    migrate(db);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 6);
    assert.equal(db.prepare('SELECT submission_id FROM leads WHERE id = ?').get(firstId).submission_id, 'dup-abc');
    assert.equal(db.prepare('SELECT submission_id FROM leads WHERE id = ?').get(secondId).submission_id, null);
    assert.equal(db.prepare('SELECT submission_id FROM leads WHERE id = ?').get(thirdId).submission_id, null);
    assert.equal(db.prepare('SELECT submission_id FROM leads WHERE id = ?').get(uniqueId).submission_id, 'uniq-xyz');

    assert.throws(() => {
      insert.run('Another Dup', 'dup@mail.example', 'Hi', 'dup-abc');
    }, /UNIQUE constraint failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
