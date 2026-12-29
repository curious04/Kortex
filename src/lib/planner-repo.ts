import type { AstroCookies } from 'astro';
import { getSession } from './auth';

const ownerId = 96012516;
export const plannerRepo = 'https://api.github.com/repos/curious04/focus-2027-data';

type Access =
  | { headers: Record<string, string> }
  | { error: string; status: number };

/** The session token, checked with GitHub rather than trusting identity fields in the cookie. */
export async function plannerAccess(cookies: AstroCookies): Promise<Access> {
  const session = getSession(cookies);
  if (!session || typeof session.token !== 'string')
    return { error: 'Sign in with GitHub to open your planner.', status: 401 };
  const headers = { Authorization: `Bearer ${session.token}`, Accept: 'application/vnd.github+json' };
  const identity = await fetch('https://api.github.com/user', { headers });
  if (!identity.ok)
    return { error: 'Could not verify GitHub sign-in.', status: identity.status === 401 ? 401 : 502 };
  if ((await identity.json()).id !== ownerId) return { error: 'This planner is private.', status: 403 };
  const repository = await fetch(plannerRepo, { headers });
  if (!repository.ok)
    return { error: 'Private planner repository is unavailable. Check GitHub access.', status: 503 };
  const info = await repository.json();
  if (info.private !== true || info.owner?.id !== ownerId)
    return { error: 'Storage must be a private repository owned by the planner owner.', status: 403 };
  return { headers };
}
