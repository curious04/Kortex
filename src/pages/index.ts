import type { APIRoute } from 'astro';
import { plannerAccess, plannerRepo } from '../lib/planner-repo';

export const prerender = false;

// The planner page is kept in the private data repo and may only talk to this site.
const csp = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com data:',
  "img-src 'self' data: blob:",
  'media-src data: blob:',
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const html = (body: string, status = 200) => new Response(body, {
  status,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': csp,
    Vary: 'Cookie',
  },
});

const notice = (message: string, status: number) => html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Planner</title><style>
body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:16px;padding:24px;text-align:center;background:#0b0b10;color:#f4f4f5;font:16px system-ui,sans-serif}
a{color:#f4f4f5}a.go{background:#f4f4f5;color:#0b0b10;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:600}
</style></head><body><p>${message}</p><a class="go" href="/api/auth/login">Sign in with GitHub</a><a href="/notes">Browse notes</a></body></html>`, status);

export const GET: APIRoute = async ({ cookies }) => {
  try {
    const access = await plannerAccess(cookies);
    if ('error' in access) return notice(access.error, access.status);
    const file = await fetch(`${plannerRepo}/contents/app/planner.html?ref=main`, {
      headers: { ...access.headers, Accept: 'application/vnd.github.raw+json' },
    });
    if (!file.ok) return notice('Could not load the planner page from private storage.', 502);
    const page = await file.text();
    return html(page.replace(/<head[^>]*>/i, head =>
      `${head}<script src="/planner-bridge.js"></script><link rel="icon" href="/favicon.svg">`));
  } catch (cause) {
    console.error('[planner] page request failed:', cause instanceof Error ? cause.name : 'unknown error');
    return notice('Could not access planner storage.', 502);
  }
};
