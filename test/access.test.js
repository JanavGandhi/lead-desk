import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

function insertLead(db, { name, team, ownerId = null }) {
  const res = db
    .prepare('INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)')
    .run(name, `${name.toLowerCase().replace(/\s+/g, '.')}@mail.example`, 'Hello', team, ownerId);
  return Number(res.lastInsertRowid);
}

async function setup() {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  addUser(t.db, { id: 2, role: 'manager', team: 'sales' });
  addUser(t.db, { id: 3, role: 'manager', team: 'accounts' });
  addUser(t.db, { id: 4, role: 'member', team: 'sales' });
  addUser(t.db, { id: 5, role: 'member', team: 'accounts' });

  const ids = {
    salesOwn: insertLead(t.db, { name: 'Sales Own', team: 'sales', ownerId: 4 }),
    salesOther: insertLead(t.db, { name: 'Sales Other', team: 'sales', ownerId: 2 }),
    salesUnassigned: insertLead(t.db, { name: 'Sales Unassigned', team: 'sales', ownerId: null }),
    accountsOwn: insertLead(t.db, { name: 'Accounts Own', team: 'accounts', ownerId: 5 }),
  };

  return { t, ids };
}

test('admin can list, view, and add notes to all leads', async () => {
  const { t, ids } = await setup();
  try {
    const list = await t.request('/api/leads', { userId: 1 });
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 4);

    const detail = await t.request(`/api/leads/${ids.accountsOwn}`, { userId: 1 });
    assert.equal(detail.status, 200);

    const note = await t.request(`/api/leads/${ids.accountsOwn}/notes`, {
      method: 'POST',
      userId: 1,
      body: { text: 'Admin note' },
    });
    assert.equal(note.status, 201);
  } finally {
    await t.close();
  }
});

test('manager can only list, view, and add notes to their team leads', async () => {
  const { t, ids } = await setup();
  try {
    const list = await t.request('/api/leads', { userId: 2 });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((l) => l.name).sort(),
      ['Sales Other', 'Sales Own', 'Sales Unassigned'],
    );

    const allowedDetail = await t.request(`/api/leads/${ids.salesOwn}`, { userId: 2 });
    assert.equal(allowedDetail.status, 200);

    const blockedDetail = await t.request(`/api/leads/${ids.accountsOwn}`, { userId: 2 });
    assert.equal(blockedDetail.status, 404);

    const allowedNote = await t.request(`/api/leads/${ids.salesOwn}/notes`, {
      method: 'POST',
      userId: 2,
      body: { text: 'Manager note' },
    });
    assert.equal(allowedNote.status, 201);

    const blockedNote = await t.request(`/api/leads/${ids.accountsOwn}/notes`, {
      method: 'POST',
      userId: 2,
      body: { text: 'Should be blocked' },
    });
    assert.equal(blockedNote.status, 404);

    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1);
  } finally {
    await t.close();
  }
});

test('member can only list, view, and add notes to own or unassigned leads in their team', async () => {
  const { t, ids } = await setup();
  try {
    const list = await t.request('/api/leads', { userId: 4 });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((l) => l.name).sort(),
      ['Sales Own', 'Sales Unassigned'],
    );

    assert.equal((await t.request(`/api/leads/${ids.salesOwn}`, { userId: 4 })).status, 200);
    assert.equal((await t.request(`/api/leads/${ids.salesUnassigned}`, { userId: 4 })).status, 200);
    assert.equal((await t.request(`/api/leads/${ids.salesOther}`, { userId: 4 })).status, 404);
    assert.equal((await t.request(`/api/leads/${ids.accountsOwn}`, { userId: 4 })).status, 404);

    assert.equal(
      (await t.request(`/api/leads/${ids.salesOwn}/notes`, { method: 'POST', userId: 4, body: { text: 'My note' } })).status,
      201,
    );
    assert.equal(
      (await t.request(`/api/leads/${ids.salesOther}/notes`, { method: 'POST', userId: 4, body: { text: 'Blocked' } })).status,
      404,
    );
    assert.equal(
      (await t.request(`/api/leads/${ids.accountsOwn}/notes`, { method: 'POST', userId: 4, body: { text: 'Blocked' } })).status,
      404,
    );

    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1);
  } finally {
    await t.close();
  }
});
