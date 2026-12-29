import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';

async function setup(file, repo) {
  if (!file || !/^[\w.-]+\/focus-2027-data$/.test(repo ?? '')) throw new Error();
  const gh = (args, value) => {
    const r = spawnSync('gh', args, { input: value, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 30_000 });
    if (r.status !== 0) throw new Error();
    return r.stdout.trim();
  };
  if (gh(['repo', 'view', repo, '--json', 'visibility', '-q', '.visibility']) !== 'PRIVATE') throw new Error();
  const { installed } = JSON.parse(await readFile(file, 'utf8'));
  if (!installed?.client_id || !installed.client_secret) throw new Error();
  const state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  let origin, authUrl, used = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET' || req.headers.host !== new URL(origin).host) { res.writeHead(400).end(); return; }
    const url = new URL(req.url, origin);
    if (url.pathname === '/start') { res.writeHead(302, { Location: authUrl }).end(); return; }
    if (url.pathname !== '/callback' || used || url.searchParams.get('state') !== state) { res.writeHead(400).end(); return; }
    used = true;
    try {
      const code = url.searchParams.get('code');
      if (!code) throw new Error();
      const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        body: new URLSearchParams({ client_id: installed.client_id, client_secret: installed.client_secret,
          redirect_uri: `${origin}/callback`, grant_type: 'authorization_code', code, code_verifier: verifier }) });
      if (!response.ok) throw new Error();
      const { refresh_token } = await response.json();
      if (!refresh_token) throw new Error();
      for (const [name, value] of Object.entries({ GOOGLE_CLIENT_ID: installed.client_id, GOOGLE_CLIENT_SECRET: installed.client_secret, GOOGLE_REFRESH_TOKEN: refresh_token })) {
        gh(['secret', 'set', name, '--repo', repo], value);
      }
      res.end('OAuth secrets saved. Close this tab.');
      console.log('Three OAuth secrets saved to the private repository.');
    } catch {
      res.writeHead(400).end('Setup failed. Close this tab and retry.');
      console.error('OAuth setup failed; check consent, connectivity and GitHub permissions.');
      process.exitCode = 1;
    } finally { clearTimeout(timer); server.close(); }
  });
  const timer = setTimeout(() => { server.close(); console.error('Authorization timed out.'); process.exitCode = 1; }, 300_000);
  server.on('error', () => { clearTimeout(timer); console.error('Loopback listener failed.'); process.exitCode = 1; });
  server.listen(0, '127.0.0.1', () => {
    origin = `http://127.0.0.1:${server.address().port}`;
    const query = new URLSearchParams({ client_id: installed.client_id, redirect_uri: `${origin}/callback`,
      response_type: 'code', access_type: 'offline', prompt: 'consent', scope: 'https://www.googleapis.com/auth/calendar.events',
      state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
    console.log(`Open ${origin}/start in your local browser within five minutes.`);
  });
}

setup(...process.argv.slice(2)).catch(() => {
  console.error('Setup failed. Supply a Desktop OAuth JSON path and OWNER/focus-2027-data; verify gh login and private repository access.');
  process.exitCode = 1;
});
