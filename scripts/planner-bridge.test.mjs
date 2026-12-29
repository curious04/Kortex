import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/planner-bridge.js', import.meta.url), 'utf8');

test('a conflicting save keeps newer records and reapplies only the edited one', async () => {
  let stored = { setup: { name: 'A' }, events: { items: [] } }, revision = 1;
  const reply = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
  const fetch = async (_, { method, body }) => {
    if (method === 'GET') return reply({ data: structuredClone(stored), sha: String(revision) });
    const sent = JSON.parse(body);
    if (sent.sha !== String(revision)) return reply({}, 409);
    stored = sent.data;
    return reply({ sha: String(++revision) });
  };
  const window = {}, document = { addEventListener() {}, getElementById: () => null };
  vm.runInNewContext(source, { window, document, fetch, structuredClone, setTimeout });
  const db = await window.claude.use('db');
  const collection = db.collection('data/users/owner');
  const seen = await new Promise((resolve, reject) => collection.onSnapshot(resolve, reject));
  assert.deepEqual(Array.from(seen.docs, d => d.id), ['setup']);

  stored.goals = { g: ['from another device'] };
  revision++;
  await Promise.all([collection.doc('setup').set({ name: 'B' }), collection.doc('notes').set({ n: [] })]);

  assert.deepEqual(stored, {
    setup: { name: 'B' }, events: { items: [] }, goals: { g: ['from another device'] }, notes: { n: [] },
  });

  stored['week-2027-01-04'] = { b: [{ id: 'google' }] };
  revision++;
  await collection.doc('week-2027-01-04').set({ b: [{ id: 'mine' }] });
  await collection.doc('week-2027-01-04').set({ b: [{ id: 'mine' }] });
  assert.deepEqual(Array.from(stored['week-2027-01-04'].b, b => b.id), ['mine', 'google']);
});
