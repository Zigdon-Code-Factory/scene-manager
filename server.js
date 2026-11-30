const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { initDatabase } = require('./server/db');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3840;
const HOST = process.env.HOST || '127.0.0.1';
const COOKIE_NAME = 'sm_session';
const MAX_BODY_BYTES = 60 * 1024 * 1024; // 60 MB for large sketched series

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function setSessionCookie(res, token) {
  const maxAge = 60 * 60 * 24 * 30;
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function csvEscape(val) {
  const s = String(val == null ? '' : val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function createAppServer(customDbPath) {
  const repo = initDatabase(customDbPath);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    const currentUser = repo.getUserByToken(token);

    try {
      // ---------- API ROUTES ----------
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, repo.getHealth(currentUser));
      }

      if (pathname === '/api/auth/me' && req.method === 'GET') {
        return sendJson(res, 200, {
          user: currentUser,
          accounts: repo.listAccounts(),
          health: repo.getHealth(currentUser)
        });
      }

      if (pathname === '/api/auth/register' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { user, token: newToken } = repo.registerUser(body);
        setSessionCookie(res, newToken);
        return sendJson(res, 201, { user, accounts: repo.listAccounts() });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { user, token: newToken } = repo.loginUser(body);
        setSessionCookie(res, newToken);
        return sendJson(res, 200, { user, accounts: repo.listAccounts() });
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        repo.logoutToken(token);
        clearSessionCookie(res);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/auth/profile' && req.method === 'PATCH') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required.' });
        const body = await readJsonBody(req);
        const user = repo.updateUserProfile(currentUser.id, body);
        return sendJson(res, 200, { user, accounts: repo.listAccounts() });
      }

      if (pathname === '/api/library' && req.method === 'GET') {
        const record = repo.getAuthorizedLibrary(currentUser);
        return sendJson(res, 200, record || { library: null, permissions: {}, version: 0, updatedAt: null });
      }

      if (pathname === '/api/library' && req.method === 'PUT') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required to save to studio DB.' });
        const body = await readJsonBody(req);
        if (!body || !body.library || !Array.isArray(body.library.series)) {
          return sendJson(res, 400, { error: 'Invalid library payload.' });
        }
        const initialize = req.headers['if-none-match'] === '*';
        const meta = initialize
          ? repo.initializeAuthorizedLibrary(body.library, currentUser)
          : repo.saveAuthorizedLibrary(body.library, currentUser);
        if (!meta) return sendJson(res, 412, { error: 'Another session has already set up the studio.' });
        return sendJson(res, 200, { ok: true, ...meta });
      }

      if (pathname === '/api/permissions' && req.method === 'GET') {
        const seriesId = url.searchParams.get('seriesId');
        if (!seriesId) return sendJson(res, 400, { error: 'seriesId is required.' });
        const summary = repo.getSeriesAccessSummary(currentUser, seriesId);
        return sendJson(res, 200, summary);
      }

      if (pathname === '/api/permissions/series' && req.method === 'PUT') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required.' });
        const body = await readJsonBody(req);
        if (!body.seriesId) return sendJson(res, 400, { error: 'seriesId is required.' });
        const policy = repo.updateSeriesPolicy(currentUser, body);
        const summary = repo.getSeriesAccessSummary(currentUser, body.seriesId);
        return sendJson(res, 200, { ok: true, policy, summary });
      }

      if (pathname === '/api/permissions/grant' && req.method === 'PUT') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required.' });
        const body = await readJsonBody(req);
        if (!body.seriesId || !body.userId || !body.role) {
          return sendJson(res, 400, { error: 'seriesId, userId, and role are required.' });
        }
        const summary = repo.grantPermission(currentUser, body);
        return sendJson(res, 200, { ok: true, summary });
      }

      if (pathname === '/api/permissions/grant' && req.method === 'DELETE') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required.' });
        const body = await readJsonBody(req);
        if (!body.seriesId || !body.userId) {
          return sendJson(res, 400, { error: 'seriesId and userId are required.' });
        }
        const summary = repo.revokePermission(currentUser, body);
        return sendJson(res, 200, { ok: true, summary });
      }

      if (pathname === '/api/permissions/admin' && req.method === 'PATCH') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required.' });
        const body = await readJsonBody(req);
        if (!body.userId) return sendJson(res, 400, { error: 'userId is required.' });
        const updated = repo.setUserStudioAdmin(currentUser, body);
        return sendJson(res, 200, { ok: true, user: updated, accounts: repo.listAccounts() });
      }

      if (pathname === '/api/logs' && req.method === 'GET') {
        const result = repo.queryLogs(currentUser, {
          seriesId: url.searchParams.get('seriesId') || undefined,
          episodeId: url.searchParams.get('episodeId') || undefined,
          userId: url.searchParams.get('userId') || undefined,
          category: url.searchParams.get('category') || undefined,
          branch: url.searchParams.get('branch') || undefined,
          q: url.searchParams.get('q') || undefined,
          limit: url.searchParams.get('limit') || 150,
          offset: url.searchParams.get('offset') || 0
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/logs' && req.method === 'POST') {
        if (!currentUser) return sendJson(res, 401, { error: 'Sign in required to log edits.' });
        const body = await readJsonBody(req);
        const entries = Array.isArray(body.entries) ? body.entries : [body];
        const inserted = entries.slice(0, 50).map((entry) => repo.appendLog(currentUser, entry));
        return sendJson(res, 201, { ok: true, entries: inserted });
      }

      if (pathname === '/api/logs/export' && req.method === 'GET') {
        const format = (url.searchParams.get('format') || 'json').toLowerCase();
        const result = repo.queryLogs(currentUser, {
          seriesId: url.searchParams.get('seriesId') || undefined,
          episodeId: url.searchParams.get('episodeId') || undefined,
          userId: url.searchParams.get('userId') || undefined,
          category: url.searchParams.get('category') || undefined,
          q: url.searchParams.get('q') || undefined,
          branch: url.searchParams.get('branch') || undefined,
          limit: 500,
          offset: 0
        });

        if (format === 'csv') {
          const header = ['id', 'timestamp', 'user', 'role', 'series', 'episode', 'branch', 'shot_code', 'shot_title', 'category', 'action', 'summary', 'details'];
          const lines = [header.join(',')];
          result.logs.forEach((l) => {
            lines.push([
              l.id,
              new Date(l.timestamp).toISOString(),
              `${l.displayName} (@${l.username})`,
              l.userRole,
              l.seriesTitle,
              l.episodeTitle,
              l.branch,
              l.shotCode,
              l.shotTitle,
              l.category,
              l.action,
              l.summary,
              l.details ? JSON.stringify(l.details) : ''
            ].map(csvEscape).join(','));
          });
          const csv = lines.join('\r\n');
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="scene-manager-edit-log.csv"'
          });
          res.end(csv);
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="scene-manager-edit-log.json"'
        });
        res.end(JSON.stringify(result.logs, null, 2));
        return;
      }

      // ---------- STATIC FILES ----------
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Unknown API endpoint.' });
      }

      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(ROOT, relPath);
      if (!fullPath.startsWith(ROOT) || relPath.startsWith('data') || relPath.startsWith('server')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      const msg = err.message || 'Server error.';
      const status = /^Forbidden/i.test(msg)
        ? 403
        : (/invalid|taken|must be|required|not found|cannot remove/i.test(msg) ? 400 : 500);
      sendJson(res, status, { error: msg });
    }
  });

  server.repo = repo;
  return server;
}

if (require.main === module) {
  const server = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`Scene Manager Studio Server running at http://${HOST}:${PORT}`);
    console.log(`SQLite DB: ${path.join(ROOT, 'data', 'scene-manager.db')}`);
  });
}

module.exports = { createAppServer };
