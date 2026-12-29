// Provides the `window.claude` storage the planner page expects, backed by /api/planner.
(() => {
  let data = {}, seen = {}, sha, listener, writes = 0, queue = Promise.resolve();

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Keep week blocks that calendar sync added or removed since this page last loaded them.
  function merge(id, mine) {
    const base = seen[id]?.b ?? [], theirs = data[id]?.b;
    if (!id.startsWith('week-') || !theirs || same(theirs, base)) return mine;
    const had = new Set(base.map(x => x.id)), has = new Set(theirs.map(x => x.id));
    const b = (mine.b ?? []).filter(x => has.has(x.id) || !had.has(x.id));
    const used = new Set(b.map(x => x.id));
    return { ...mine, b: [...b, ...theirs.filter(x => !had.has(x.id) && !used.has(x.id))] };
  }

  const fail = code => Object.assign(new Error('Planner storage is unavailable'), { code });

  function warn(text, link) {
    if (document.getElementById('kx-warn') || !document.body) return;
    const bar = document.createElement('div');
    bar.id = 'kx-warn';
    bar.setAttribute('role', 'alert');
    bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:99999;padding:14px;border-radius:14px;background:#7f1d1d;color:#fff;font:600 15px system-ui;text-align:center';
    bar.textContent = text + ' ';
    if (link) {
      const a = document.createElement('a');
      a.href = link;
      a.textContent = 'Sign in again';
      a.style.color = '#fff';
      bar.append(a);
    }
    document.body.append(bar);
  }

  async function call(method, body) {
    let res, json;
    try {
      res = await fetch('/api/planner', {
        method, cache: 'no-store',
        headers: body && { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      if (res.ok) json = await res.json();
    } catch { throw fail('unavailable'); }
    if (res.status === 401) warn('Your sign-in expired, so changes are not being saved.', '/api/auth/login');
    if (res.status === 409) throw fail('conflict');
    if (res.status === 413) {
      warn('Your planner is too large to save. Remove a photo, then reload.');
      throw fail('too_large');
    }
    if (!res.ok) throw fail('unavailable');
    return json;
  }

  const load = async () => ({ data, sha } = await call('GET'));

  const emit = () => {
    seen = structuredClone(data);
    listener?.({
      metadata: { fromCache: false },
      docs: Object.entries(data)
        .filter(([id]) => id !== 'events')
        .map(([id, value]) => ({ id, data: () => structuredClone(value) })),
    });
  };

  // Saves run one at a time. After a conflict, only this document is reapplied to the newer copy.
  function set(id, value) {
    writes++;
    const run = queue.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const merged = merge(id, value), next = { ...data, [id]: merged };
        try {
          ({ sha } = await call('PUT', { data: next, sha }));
          data = next;
          seen[id] = value;
          if (merged !== value) setTimeout(emit, 0);
          return;
        } catch (error) {
          if (error.code !== 'conflict') throw error;
          await load();
        }
      }
      throw fail('unavailable');
    }).finally(() => writes--);
    queue = run.catch(() => {});
    return run;
  }

  const db = {
    collection: () => ({
      doc: id => ({ set: value => set(id, value) }),
      onSnapshot(next, error) {
        listener = next;
        load().then(emit, error);
        return () => { listener = null; };
      },
    }),
  };

  const downloads = {
    async save({ filename, data: blob }) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },
  };

  const user = { id: async () => 'owner', isOwner: async () => true };
  const capabilities = { db, user, downloads };
  window.claude = { use: async name => capabilities[name] ?? null };

  // Pick up changes made on another device when this tab is opened again.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !listener || writes) return;
    const before = sha;
    queue = queue.then(load).then(() => { if (sha !== before && !writes) emit(); }).catch(() => {});
  });
})();
