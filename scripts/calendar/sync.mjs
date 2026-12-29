import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stamp = value => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) && Number.isFinite(Date.parse(value));
const times = (start, end) => stamp(start) && stamp(end) && Date.parse(start) < Date.parse(end);
const managed = e => (!e.eventType || e.eventType === 'default') && !e.recurrence && !e.recurringEventId &&
  times(e.start?.dateTime, e.end?.dateTime);
const generatedId = id => `b${id.toLowerCase().replaceAll('-', '')}`;
const fields = e => ({ summary: e.title, start: { dateTime: e.start }, end: { dateTime: e.end } });
const pull = (e, g) => {
  if (!managed(g) || !g.etag) return;
  Object.assign(e, { title: g.summary ?? '', start: g.start.dateTime, end: g.end.dateTime, googleId: g.id, googleEtag: g.etag });
  delete e.dirty;
  delete e.deleted;
};

class Failure extends Error {
  constructor(operation, status) {
    super(`${operation} failed${status ? ` (HTTP ${status})` : ''}.`);
    this.status = status;
  }
}

async function request(operation, url, init) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Failure(operation, res.status);
  return res.status === 204 || init.method === 'DELETE' ? null : res.json();
}

export function googleApi(calendarId, accessToken) {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  const call = (path, method, data, etag) => request(`Calendar ${method}`, base + path, {
    method, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  return {
    async list() {
      const all = [];
      let token;
      do {
        const q = new URLSearchParams({ showDeleted: 'true', singleEvents: 'false', maxResults: '2500' });
        if (token) q.set('pageToken', token);
        const page = await call(`?${q}`, 'GET');
        if (!Array.isArray(page.items)) throw new Failure('Calendar event list');
        all.push(...page.items);
        token = page.nextPageToken;
      } while (token);
      return all;
    },
    get: id => call(`/${encodeURIComponent(id)}`, 'GET'),
    insert: data => call('', 'POST', data),
    patch: (id, data, etag) => call(`/${encodeURIComponent(id)}`, 'PATCH', data, etag),
    remove: (id, etag) => call(`/${encodeURIComponent(id)}`, 'DELETE', null, etag),
  };
}

async function lookup(api, id) {
  try { return await api.get(id); }
  catch (err) {
    if (![404, 410].includes(err.status)) throw err;
    return null; // Missing or inaccessible is not an explicit cancellation.
  }
}

export async function reconcile(planner, api) {
  if (!object(planner) || ('events' in planner && !object(planner.events))) throw new Failure('Invalid planner');
  const items = planner.events?.items ?? [];
  if (!Array.isArray(items) || (planner.events && 'items' in planner.events && planner.events.items == null)) throw new Failure('Invalid events.items');
  const localIds = new Set(), linked = new Set(), removed = new Set();
  for (const e of items) {
    if (!object(e) || !uuid.test(e.id) || localIds.has(e.id.toLowerCase()) ||
        (e.googleId !== undefined && (typeof e.googleId !== 'string' || !e.googleId || linked.has(e.googleId))) ||
        (e.deleted !== undefined && typeof e.deleted !== 'boolean') || (e.dirty !== undefined && typeof e.dirty !== 'boolean') ||
        (!e.deleted && (typeof e.title !== 'string' || !times(e.start, e.end)))) throw new Failure('Invalid or duplicate planner event');
    localIds.add(e.id.toLowerCase());
    if (e.googleId) linked.add(e.googleId);
  }
  const remote = new Map((await api.list()).map(g => [g.id, g]));
  const accept = (e, g) => {
    if (g?.status === 'cancelled') removed.add(e);
    else if (g) pull(e, g);
  };
  for (const e of items) {
    if (!e.googleId) {
      if (e.deleted) {
        // A failed SHA save may leave our POST visible after a concurrent local deletion.
        const id = generatedId(e.id);
        if (remote.get(id)?.extendedProperties?.private?.kortexId === e.id) linked.add(id);
        continue;
      }
      // Deterministic Google ID makes a POST safe to replay after a failed planner commit.
      const id = generatedId(e.id);
      if (linked.has(id)) throw new Failure('Google event ID collision');
      let g = remote.get(id);
      if (!g) {
        try {
          g = await api.insert({ ...fields(e), id, extendedProperties: { private: { kortexId: e.id } } });
        } catch (err) {
          if (err.status !== 409) throw err;
          g = await lookup(api, id);
        }
      }
      if (!g || g.extendedProperties?.private?.kortexId !== e.id) throw new Failure('Cannot safely link Google event');
      linked.add(id);
      accept(e, g);
      continue;
    }
    const g = remote.get(e.googleId) ?? await lookup(api, e.googleId);
    if (!g) continue;
    if (g.status === 'cancelled' || !managed(g) || !g.etag || g.etag !== e.googleEtag || (!e.dirty && !e.deleted)) {
      accept(e, g);
      continue;
    }
    try {
      if (e.deleted) {
        await api.remove(g.id, g.etag);
        removed.add(e);
      } else {
        pull(e, await api.patch(g.id, fields(e), g.etag));
      }
    } catch (err) {
      if (![404, 410, 412].includes(err.status)) throw err;
      accept(e, await lookup(api, e.googleId));
    }
  }
  const result = items.filter(e => !removed.has(e));
  for (const g of remote.values()) {
    if (linked.has(g.id) || g.status === 'cancelled' || !managed(g) || !g.etag) continue;
    const e = { id: randomUUID() };
    pull(e, g);
    result.push(e);
  }
  if (result.length || planner.events?.items) (planner.events ??= {}).items = result;
}

// Week blocks are what the planner page shows; events.items tracks their Google links.
const minute = 60_000;
const dayKey = ms => new Date(ms).toISOString().slice(0, 10);
const wallClock = (ms, timeZone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map(x => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
};
const instant = (wall, timeZone) => {
  const guess = wall - (wallClock(wall, timeZone) - wall);
  return wall - (wallClock(guess, timeZone) - guess);
};

function blockTimes(week, b, timeZone) {
  const wall = Date.parse(`${week}T00:00:00Z`) + (b.d * 1440 + b.s) * minute;
  const start = instant(wall, timeZone);
  return { title: b.t, start: new Date(start).toISOString(), end: new Date(start + b.l * minute).toISOString() };
}

// Only events within one day, from 05:00 (where the week grid starts), can be shown as blocks.
function blockPlace(e, timeZone) {
  const start = wallClock(Date.parse(e.start), timeZone), length = Math.round((Date.parse(e.end) - Date.parse(e.start)) / minute);
  const date = new Date(start), s = date.getUTCHours() * 60 + date.getUTCMinutes(), d = (date.getUTCDay() + 6) % 7;
  if (s < 300 || length < 1 || s + length > 1440) return null;
  return { week: dayKey(start - d * 1440 * minute), d, s, l: length };
}

const weekBlocks = planner => new Map(Object.entries(planner)
  .filter(([key, doc]) => /^week-\d{4}-\d\d-\d\d$/.test(key) && Array.isArray(doc?.b))
  .flatMap(([key, doc]) => doc.b
    .filter(b => object(b) && typeof b.id === 'string' && typeof b.t === 'string' && [b.d, b.s, b.l].every(Number.isFinite) && b.l > 0)
    .map(b => [`${key.slice(5)}/${b.id}`, b])));

export function blocksToEvents(planner, timeZone) {
  const blocks = weekBlocks(planner), items = planner.events?.items ?? [], known = new Set();
  for (const e of items) {
    if (!e.block) continue;
    known.add(e.block);
    const [week] = e.block.split('/'), b = blocks.get(e.block);
    if (b) {
      const next = blockTimes(week, b, timeZone);
      if (e.deleted || e.title !== next.title || Date.parse(e.start) !== Date.parse(next.start) || Date.parse(e.end) !== Date.parse(next.end)) {
        Object.assign(e, next, { dirty: true });
        delete e.deleted;
      }
    } else if (Array.isArray(planner[`week-${week}`]?.b) && !e.deleted) {
      // A missing week is not proof of deletion; a block removed from an existing week is.
      Object.assign(e, { deleted: true, dirty: true });
    }
  }
  for (const [ref, b] of blocks) {
    if (!known.has(ref)) items.push({ id: randomUUID(), block: ref, ...blockTimes(ref.split('/')[0], b, timeZone) });
  }
  if (items.length) (planner.events ??= {}).items = items;
}

function eventsToBlocks(planner, before, timeZone) {
  const blocks = weekBlocks(planner), items = planner.events?.items ?? [], kept = new Set(items);
  const take = ref => {
    const [week, id] = ref.split('/'), doc = planner[`week-${week}`];
    const found = doc?.b?.find(b => b.id === id);
    if (found) doc.b = doc.b.filter(b => b !== found);
    return found;
  };
  for (const e of before) if (!kept.has(e) && e.block) take(e.block);
  for (const e of items) {
    if (e.deleted) continue;
    const current = e.block && blocks.get(e.block);
    if (current) {
      const now = blockTimes(e.block.split('/')[0], current, timeZone);
      if (now.title === e.title && Date.parse(now.start) === Date.parse(e.start) && Date.parse(now.end) === Date.parse(e.end)) continue;
    }
    const old = e.block ? take(e.block) : undefined, place = blockPlace(e, timeZone);
    delete e.block;
    if (!place) continue;
    const { week, ...time } = place, id = old?.id ?? randomUUID().slice(0, 8);
    const doc = planner[`week-${week}`] ??= {};
    doc.b = [...(doc.b ?? []), { k: 4, ...old, ...time, id, t: e.title }];
    e.block = `${week}/${id}`;
  }
}

export async function sync(store, calendar, timeZone = 'Asia/Kolkata') {
  const { planner, sha } = await store.read();
  const before = JSON.stringify(planner);
  blocksToEvents(planner, timeZone);
  const held = [...(planner.events?.items ?? [])];
  await reconcile(planner, calendar);
  eventsToBlocks(planner, held, timeZone);
  if (before === JSON.stringify(planner)) return false;
  await store.write(planner, sha);
  return true;
}

export function githubStore(repository, branch, token) {
  const maxBytes = 3_000_000;
  const base = `https://api.github.com/repos/${repository}`;
  const url = `${base}/contents/planner.json`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' };
  return {
    async read() {
      const file = await request('Read planner', `${url}?ref=${encodeURIComponent(branch)}`, { headers });
      if (!file.sha) throw new Failure('Read planner SHA');
      if (file.size > maxBytes) throw new Failure('Planner exceeds 3,000,000 bytes');
      const blob = file.encoding === 'none' || !file.content
        ? await request('Read planner blob', `${base}/git/blobs/${encodeURIComponent(file.sha)}`, { headers })
        : file;
      if (blob.encoding !== 'base64' || !blob.content || blob.sha !== file.sha) throw new Failure('Read planner content');
      const content = Buffer.from(blob.content, 'base64');
      if (content.length > maxBytes) throw new Failure('Planner exceeds 3,000,000 bytes');
      return { planner: JSON.parse(content.toString('utf8')), sha: file.sha };
    },
    async write(planner, sha) {
      let content = Buffer.from(`${JSON.stringify(planner, null, 2)}\n`);
      if (content.length > maxBytes) content = Buffer.from(JSON.stringify(planner));
      if (content.length > maxBytes) throw new Failure('Planner exceeds 3,000,000 bytes');
      await request('Save planner; rerun from fresh data if the SHA changed', url, { method: 'PUT', headers,
        body: JSON.stringify({ branch, sha, message: 'Sync calendar events', content: content.toString('base64') }) });
    },
  };
}

async function main(env) {
  for (const key of ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'DATA_BRANCH', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID']) {
    if (!env[key]?.trim()) throw new Failure(`Missing ${key}`);
  }
  if (env.GOOGLE_CALENDAR_ID === 'primary') throw new Failure('Use an explicit calendar ID');
  const auth = await request('Google OAuth refresh', 'https://oauth2.googleapis.com/token', { method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  if (!auth.access_token) throw new Failure('Google OAuth access token');
  const changed = await sync(githubStore(env.GITHUB_REPOSITORY, env.DATA_BRANCH, env.GITHUB_TOKEN), googleApi(env.GOOGLE_CALENDAR_ID, auth.access_token), env.PLANNER_TIMEZONE || undefined);
  console.log(changed ? 'Planner updated.' : 'No planner changes.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(err => {
    console.error(err instanceof Failure ? err.message : 'Sync failed; check connectivity, JSON format and credentials.');
    process.exitCode = 1;
  });
}
