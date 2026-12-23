import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addUser } from './helpers.js';

test('migrating from 001-002 to latest preserves existing note text in content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-'));
  try {
    copyFileSync('server/migrations/001_init.sql', join(dir, '001_init.sql'));
    copyFileSync('server/migrations/002_notes.sql', join(dir, '002_notes.sql'));

    const db = openDb(':memory:');
    migrate(db, dir);

    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    const leadId = Number(
      db.prepare('INSERT INTO leads (name, email, message) VALUES (?, ?, ?)').run('A', 'a@mail.example', 'Hi')
        .lastInsertRowid,
    );
    db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, ?, ?)').run(
      leadId,
      1,
      'Called customer about proposal',
    );

    migrate(db);

    const row = db.prepare('SELECT body, content FROM notes WHERE lead_id = ?').get(leadId);
    assert.equal(row.content, 'Called customer about proposal');
    assert.equal(row.content, row.body);

    const t = await startTestServer({ db });
    try {
      const res = await t.request(`/api/leads/${leadId}`, { userId: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.body.notes[0].text, 'Called customer about proposal');
    } finally {
      await t.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backfill does not overwrite notes that already have content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-'));
  try {
    copyFileSync('server/migrations/001_init.sql', join(dir, '001_init.sql'));
    copyFileSync('server/migrations/002_notes.sql', join(dir, '002_notes.sql'));
    copyFileSync('server/migrations/003_notes_content.sql', join(dir, '003_notes_content.sql'));

    const db = openDb(':memory:');
    migrate(db, dir);

    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    const leadId = Number(
      db.prepare('INSERT INTO leads (name, email, message) VALUES (?, ?, ?)').run('A', 'a@mail.example', 'Hi')
        .lastInsertRowid,
    );
    db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(
      leadId,
      1,
      'old body',
      'new content',
    );

    migrate(db);

    const row = db.prepare('SELECT content FROM notes WHERE lead_id = ?').get(leadId);
    assert.equal(row.content, 'new content');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('seed.js populates notes.content as well as notes.body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-seed-'));
  try {
    const dbPath = join(dir, 'test.db');
    execFileSync(process.execPath, ['server/seed.js'], {
      env: { ...process.env, DB_PATH: dbPath },
      stdio: 'pipe',
    });
    const db = openDb(dbPath);
    const total = db.prepare('SELECT COUNT(*) AS n FROM notes').get().n;
    const empty = db.prepare('SELECT COUNT(*) AS n FROM notes WHERE content IS NULL').get().n;
    assert.ok(total > 0, 'Expected seeded notes');
    assert.equal(empty, 0, `Expected no notes with NULL content, found ${empty} of ${total}`);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
