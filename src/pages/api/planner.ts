import type { APIRoute } from 'astro';
import { getSession } from '../../lib/auth';

const ownerId = 96012516;
const repo = 'https://api.github.com/repos/curious04/focus-2027-data';
const file = `${repo}/contents/planner.json`;
const limit = 3_000_000;
const reply = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
});
const error = (message: string, status: number) => reply({ error: message }, status);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const documents = (value: unknown) =>
  record(value) && Object.values(value).every(record);

const handle: APIRoute = async ({ cookies, request }) => {
  const session = getSession(cookies);
  if (!session || typeof session.token !== 'string')
    return error('Sign in with GitHub to open your planner.', 401);
  const writing = request.method === 'PUT';
  if (writing && request.headers.get('origin') !== new URL(request.url).origin)
    return error('Save from the Kortex site.', 403);
  const headers = { Authorization: `Bearer ${session.token}`, Accept: 'application/vnd.github+json' };
  try {
    // Verify the token with GitHub rather than trusting identity fields in the cookie.
    const identity = await fetch('https://api.github.com/user', { headers });
    if (!identity.ok) return error('Could not verify GitHub sign-in.', identity.status === 401 ? 401 : 502);
    if ((await identity.json()).id !== ownerId) return error('This planner is private.', 403);
    const repository = await fetch(repo, { headers });
    if (!repository.ok) return error('Private planner repository is unavailable. Check GitHub access.', 503);
    const info = await repository.json();
    if (info.private !== true || info.owner?.id !== ownerId)
      return error('Storage must be a private repository owned by the planner owner.', 403);
    if (!writing) {
      const read = await fetch(`${file}?ref=main`, { headers });
      if (!read.ok) return error('Could not load planner.json from private storage.', 502);
      const item = await read.json();
      if (!item.sha || item.size > limit) return error('Stored planner exceeds the supported size.', 413);
      let encoded = item.content;
      if (item.encoding !== 'base64') {
        const blob = await fetch(`${repo}/git/blobs/${item.sha}`, { headers });
        if (!blob.ok) return error('Could not load planner contents.', 502);
        encoded = (await blob.json()).content;
      }
      const data: unknown = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
      if (!documents(data)) return error('Stored planner has an invalid format.', 502);
      return reply({ data, sha: item.sha });
    }
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return error('Expected JSON planner data.', 415);
    const text = await request.text();
    if (Buffer.byteLength(text) > limit + 100) return error('Planner too large. Reduce photo sizes.', 413);
    let body: unknown;
    try { body = JSON.parse(text); } catch { return error('Invalid JSON.', 400); }
    if (!record(body) || !documents(body.data) || typeof body.sha !== 'string' || !/^[0-9a-f]{40}$/.test(body.sha))
      return error('Expected planner records and their saved revision.', 400);
    const bytes = Buffer.from(JSON.stringify(body.data));
    if (bytes.length > limit) return error('Planner too large. Reduce photo sizes.', 413);
    const saved = await fetch(file, { method: 'PUT', headers, body: JSON.stringify({
      message: 'Save planner changes', branch: 'main', sha: body.sha, content: bytes.toString('base64'),
    }) });
    if (saved.status === 409 || saved.status === 422) return error('Planner changed on another device. Reload before saving.', 409);
    if (!saved.ok) return error('GitHub did not save your changes.', 502);
    return reply({ sha: (await saved.json()).content.sha });
  } catch (cause) {
    console.error('[planner] storage request failed:', cause instanceof Error ? cause.name : 'unknown error');
    return error('Could not access planner storage.', 502);
  }
};

export const GET = handle;
export const PUT = handle;
