import assert from 'node:assert/strict';
import test from 'node:test';
import { githubStore, googleApi, reconcile, sync } from './sync.mjs';

const start = '2027-01-03T08:00:00Z', end = '2027-01-03T09:00:00Z';
const id = 'a4d5ba50-fbd0-4798-ae09-459f0accd7cb';
const local = extra => ({ id, title: 'Local', start, end, ...extra });
const event = extra => ({ id: 'g1', etag: '"1"', summary: 'Google', start: { dateTime: start }, end: { dateTime: end }, ...extra });
const doc = (...items) => ({ notes: { pinned: true }, events: { revision: 3, items } });
const error = status => Object.assign(new Error(), { status });
const link = { googleId: 'g1', googleEtag: '"1"' };

test('create survives failed SHA write without a second insert, then no-op', async () => {
  let saved = doc(local({ dirty: true, colour: 'blue' })), remote = [], attempts = 0, inserts = 0;
  const api = { list: () => remote, insert: body => {
    inserts++;
    const g = { ...body, etag: '"1"' }; remote = [g]; return g;
  } };
  const store = { read: () => ({ planner: structuredClone(saved), sha: `sha${attempts}` }), write: (p, sha) => {
    assert.equal(sha, `sha${attempts}`);
    if (++attempts === 1) { saved.notes.concurrent = true; throw error(409); }
    saved = p;
  } };
  await assert.rejects(sync(store, api), { status: 409 });
  assert.equal(await sync(store, api), true);
  assert.equal(await sync(store, api), false);
  assert.equal(inserts, 1);
  assert.deepEqual(saved, { notes: { pinned: true, concurrent: true }, events: { revision: 3, items: [
    local({ colour: 'blue', googleId: `b${id.replaceAll('-', '')}`, googleEtag: '"1"', block: saved.events.items[0].block })] },
    'week-2026-12-28': saved['week-2026-12-28'] });
});

test('week blocks and Google events follow each other, with Google winning', async () => {
  const week = 'week-2027-01-04';
  let saved = { [week]: { b: [{ id: 'run', d: 0, s: 360, l: 45, t: 'Run', k: 1 }], note: 'keep' } }, remote = [], tag = 0;
  const removed = [];
  const save = g => { const next = { ...g, etag: `"${++tag}"` }; remote = [...remote.filter(x => x.id !== g.id), next]; return next; };
  const api = { list: () => remote, get: key => remote.find(g => g.id === key), insert: save,
    patch: (key, data) => save({ ...remote.find(g => g.id === key), ...data }),
    remove: key => { removed.push(key); remote = remote.filter(g => g.id !== key); } };
  const store = { read: () => ({ planner: structuredClone(saved), sha: 's' }), write: p => { saved = p; } };
  const run = () => sync(store, api, 'Asia/Kolkata');

  await run();
  assert.equal(remote[0].start.dateTime, '2027-01-04T00:30:00.000Z');
  assert.equal(await run(), false);

  save({ id: 'g1', summary: 'Dentist', start: { dateTime: '2027-01-12T10:00:00+05:30' }, end: { dateTime: '2027-01-12T11:00:00+05:30' } });
  save({ ...remote.find(g => g.summary === 'Run'), summary: 'Long run' });
  saved[week].b[0].t = 'Local rename';
  await run();
  assert.deepEqual(saved[week], { b: [{ id: 'run', d: 0, s: 360, l: 45, t: 'Long run', k: 1 }], note: 'keep' });
  const [dentist] = saved['week-2027-01-11'].b;
  assert.deepEqual([dentist.t, dentist.d, dentist.s, dentist.l], ['Dentist', 1, 600, 60]);

  delete saved['week-2027-01-11'];
  saved[week].b = [];
  await run();
  assert.equal(removed.length, 1);
  assert.deepEqual(remote.map(g => g.id), ['g1']);
  assert.deepEqual(saved[week].b, []);
});

test('imports timed events once, ignores unsupported and cancelled events', async () => {
  const p = doc(), api = { list: () => [event(), event({ id: 'x', status: 'cancelled' }), event({ id: 'y', start: { date: '2027-01-01' } }), event({ id: 'z', recurrence: ['RRULE:FREQ=DAILY'] })] };
  await reconcile(p, api);
  const snapshot = structuredClone(p);
  await reconcile(p, api);
  assert.deepEqual(p, snapshot);
  assert.equal(p.events.items.length, 1);
  assert.equal(p.events.items[0].title, 'Google');
  assert.match(p.events.items[0].id, /^[a-f\d-]{36}$/);
});

test('Google wins dirty edits and local tombstones when revision changed or unknown', async () => {
  for (const flags of [{ dirty: true }, { deleted: true }, { dirty: true, googleEtag: undefined }]) {
    const p = doc(local({ ...link, ...flags }));
    await reconcile(p, { list: () => [event({ etag: '"2"' })] });
    assert.deepEqual(p.events.items, [local({ ...link, googleEtag: '"2"', title: 'Google' })]);
  }
});

test('patches just managed fields conditionally, resolves racing changes from Google', async () => {
  for (const race of [false, true]) {
    const p = doc(local({ ...link, dirty: true, extra: 5 }));
    await reconcile(p, { list: () => [event()], patch: (id, patch, etag) => {
      assert.equal(id, 'g1'); assert.equal(etag, '"1"');
      assert.deepEqual(patch, { summary: 'Local', start: { dateTime: start }, end: { dateTime: end } });
      if (race) throw error(412);
      return event({ ...patch, etag: '"2"' });
    }, get: () => event({ summary: 'Concurrent Google edit', etag: '"3"' }) });
    assert.deepEqual(p.events.items, [local({ ...link, title: race ? 'Concurrent Google edit' : 'Local', googleEtag: race ? '"3"' : '"2"', extra: 5 })]);
  }
});

test('only explicit cancellations or successful linked deletes remove local records', async () => {
  const unlinked = local({ id: 'ba68bf52-9aca-4909-999e-103d951e9be3', deleted: true });
  for (const status of ['missing', 'inaccessible', 'cancelled', 'local delete', 'racing delete']) {
    const e = local({ ...link, deleted: status.endsWith('delete') });
    const p = doc(e, unlinked);
    const calls = [];
    await reconcile(p, {
      list: () => status === 'cancelled' ? [{ id: 'g1', status: 'cancelled' }] : status.endsWith('delete') ? [event()] : [],
      get: () => { if (status === 'racing delete') return event({ etag: '"2"' }); throw error(status === 'missing' ? 404 : 410); },
      remove: (...args) => { calls.push(args); if (status === 'racing delete') throw error(412); },
    });
    assert.deepEqual(calls, status.endsWith('delete') ? [['g1', '"1"']] : []);
    assert.deepEqual(p.events.items, ['cancelled', 'local delete'].includes(status) ? [unlinked] : status === 'racing delete'
      ? [local({ ...link, googleEtag: '"2"', title: 'Google' }), unlinked] : [e, unlinked]);
  }
});

test('rejects duplicate linkage and unsafe create collisions before changing calendar', async () => {
  await assert.rejects(reconcile(doc(local(link), local({ ...link, id: 'ba68bf52-9aca-4909-999e-103d951e9be3' })), {}), /duplicate/);
  await assert.rejects(reconcile(doc(local()), { list: () => [event({ id: `b${id.replaceAll('-', '')}` })] }), /safely link/);
});

test('a concurrent unlinked tombstone does not delete or re-import an interrupted export', async () => {
  const p = doc(local({ deleted: true })), snapshot = structuredClone(p);
  const g = event({ id: `b${id.replaceAll('-', '')}`, extendedProperties: { private: { kortexId: id } } });
  await reconcile(p, { list: () => [g] });
  assert.deepEqual(p, snapshot);
});

test('API follows calendar pagination, sends preconditions, uses original Contents SHA', async t => {
  const calls = [], responses = [
    { items: [event()], nextPageToken: 'next' }, { items: [] }, event(), null,
    { sha: 'original', encoding: 'base64', content: Buffer.from(JSON.stringify(doc())).toString('base64') }, {},
  ];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    return new Response(JSON.stringify(responses.shift()));
  });
  const api = googleApi('dedicated@test', 'fake'), store = githubStore('owner/focus-2027-data', 'main', 'fake');
  assert.equal((await api.list()).length, 1);
  await api.patch('g1', {}, '"1"'); await api.remove('g1', '"2"');
  const { planner, sha } = await store.read(); await store.write(planner, sha);
  assert.equal(calls[0].url.searchParams.get('showDeleted'), 'true');
  assert.equal(calls[1].url.searchParams.get('pageToken'), 'next');
  assert.equal(calls[2].headers['If-Match'], '"1"'); assert.equal(calls[3].headers['If-Match'], '"2"');
  assert.equal(calls[4].url.searchParams.get('ref'), 'main');
  assert.equal(JSON.parse(calls[5].body).sha, 'original');
});

test('reads large photos by immutable SHA; saves exactly 3,000,000 UTF-8 bytes and rejects excess', async t => {
  const p = { photo: '' };
  p.photo = 'é'.repeat(Math.floor((3_000_000 - Buffer.byteLength(JSON.stringify(p))) / 2));
  p.photo += 'x'.repeat(3_000_000 - Buffer.byteLength(JSON.stringify(p)));
  const content = Buffer.from(JSON.stringify(p)).toString('base64');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body);
      assert.equal(body.sha, 'snapshot');
      assert.equal(body.content, content);
      return Response.json({});
    }
    return Response.json(url.endsWith('/git/blobs/snapshot')
      ? { sha: 'snapshot', content, encoding: 'base64' }
      : { sha: 'snapshot', content: '', encoding: 'none', size: 3_000_000 });
  });
  const store = githubStore('owner/focus-2027-data', 'main', 'fake');
  const { planner, sha } = await store.read();
  assert.equal(planner.photo, p.photo);
  await store.write(planner, sha);
  planner.photo += 'x';
  await assert.rejects(store.write(planner, sha), /exceeds/);
  assert.equal(calls.length, 3);
});
