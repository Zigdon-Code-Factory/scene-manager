const slates = require('../src/slates');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const {
  CAPABILITY_KEYS,
  ROLE_CAPABILITIES,
  sanitizeRole,
  sanitizeOverrides,
  resolveEffectivePermissions
} = require('./permissions');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'scene-manager.db');

const AVATAR_COLORS = ['#f0b44c', '#38bdf8', '#a78bfa', '#34d399', '#fb7185', '#fb923c', '#2dd4bf'];
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function safeJsonParse(str, fallback = null) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch (_) { return fallback; }
}

function initDatabase(customPath) {
  const dbFile = customPath || DB_PATH;
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Director',
      avatar_color TEXT NOT NULL DEFAULT '#f0b44c',
      is_studio_admin INTEGER NOT NULL DEFAULT 0,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS libraries (
      workspace_id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      updated_by TEXT,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS series_settings (
      series_id TEXT PRIMARY KEY,
      visibility TEXT NOT NULL DEFAULT 'studio',
      default_role TEXT NOT NULL DEFAULT 'viewer',
      owner_id TEXT,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS series_permissions (
      series_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      overrides_json TEXT,
      granted_by TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (series_id, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS episode_permissions (
      series_id TEXT NOT NULL,
      episode_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      overrides_json TEXT,
      granted_by TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (series_id, episode_id, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS edit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      series_id TEXT,
      series_title TEXT,
      episode_id TEXT,
      episode_title TEXT,
      branch TEXT,
      shot_id TEXT,
      shot_code TEXT,
      shot_title TEXT,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_logs_time ON edit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_user ON edit_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_logs_series ON edit_logs(series_id);
    CREATE INDEX IF NOT EXISTS idx_logs_scope ON edit_logs(series_id, episode_id);
    CREATE INDEX IF NOT EXISTS idx_logs_episode ON edit_logs(episode_id);
    CREATE INDEX IF NOT EXISTS idx_logs_category ON edit_logs(category);
    CREATE INDEX IF NOT EXISTS idx_series_perms_series ON series_permissions(series_id);
    CREATE INDEX IF NOT EXISTS idx_episode_perms_series ON episode_permissions(series_id, episode_id);
  `);

  // Safe migration for existing databases created before is_studio_admin existed
  const cols = db.prepare('PRAGMA table_info(users)').all();
  if (!cols.some((c) => c.name === 'is_studio_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_studio_admin INTEGER NOT NULL DEFAULT 0');
    db.prepare("UPDATE users SET is_studio_admin = 1 WHERE username = 'director'").run();
  }

  // Seed default Studio Admin Director account if DB is brand new
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (countRow.cnt === 0) {
    const id = 'usr-director-demo';
    const { salt, hash } = hashPassword('director123');
    const now = Date.now();
    db.prepare(`
      INSERT INTO users (id, username, display_name, role, avatar_color, is_studio_admin, password_salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(id, 'director', 'Lead Director', 'Director', AVATAR_COLORS[0], salt, hash, now);

    db.prepare(`
      INSERT INTO edit_logs (
        timestamp, user_id, username, display_name, user_role, avatar_color,
        category, action, summary, details_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      now, id, 'director', 'Lead Director', 'Director', AVATAR_COLORS[0],
      'account', 'account.seed', 'Created the studio and its first director account.',
      JSON.stringify({ username: 'director', isStudioAdmin: true })
    );
  } else {
    // Ensure at least one studio admin exists
    const adminRow = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_studio_admin = 1').get();
    if (adminRow.cnt === 0) {
      db.prepare('UPDATE users SET is_studio_admin = 1 WHERE id = (SELECT id FROM users ORDER BY created_at ASC LIMIT 1)').run();
    }
  }

  return createRepo(db, dbFile);
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    avatarColor: row.avatar_color,
    isStudioAdmin: Boolean(row.is_studio_admin),
    createdAt: row.created_at
  };
}

function formatLogRow(row) {
  return {
    id: row.id,
    timestamp: row.timestamp,
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    userRole: row.user_role,
    avatarColor: row.avatar_color,
    seriesId: row.series_id || '',
    seriesTitle: row.series_title || '',
    episodeId: row.episode_id || '',
    episodeTitle: row.episode_title || '',
    branch: row.branch || '',
    shotId: row.shot_id || '',
    shotCode: row.shot_code || '',
    shotTitle: row.shot_title || '',
    category: row.category,
    action: row.action,
    summary: row.summary,
    details: safeJsonParse(row.details_json, null)
  };
}

function createRepo(db, dbFile) {
  const stmts = {
    getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
    getUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
    listUsers: db.prepare('SELECT id, username, display_name, role, avatar_color, is_studio_admin, created_at FROM users ORDER BY created_at ASC'),
    insertUser: db.prepare(`
      INSERT INTO users (id, username, display_name, role, avatar_color, is_studio_admin, password_salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateProfile: db.prepare('UPDATE users SET display_name = ?, role = ?, avatar_color = ? WHERE id = ?'),
    setStudioAdmin: db.prepare('UPDATE users SET is_studio_admin = ? WHERE id = ?'),
    countAdmins: db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_studio_admin = 1'),

    insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    getSession: db.prepare(`
      SELECT s.token, s.expires_at, u.*
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ?
    `),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    purgeExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),

    getLibrary: db.prepare('SELECT workspace_id, payload_json, version, updated_at, updated_by FROM libraries WHERE workspace_id = ?'),
    upsertLibrary: db.prepare(`
      INSERT INTO libraries (workspace_id, payload_json, version, updated_at, updated_by)
      VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        version = libraries.version + 1,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `),

    getSeriesSetting: db.prepare('SELECT * FROM series_settings WHERE series_id = ?'),
    upsertSeriesSetting: db.prepare(`
      INSERT INTO series_settings (series_id, visibility, default_role, owner_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(series_id) DO UPDATE SET
        visibility = excluded.visibility,
        default_role = excluded.default_role,
        owner_id = COALESCE(series_settings.owner_id, excluded.owner_id),
        updated_at = excluded.updated_at
    `),
    getSeriesGrant: db.prepare('SELECT * FROM series_permissions WHERE series_id = ? AND user_id = ?'),
    listSeriesGrants: db.prepare(`
      SELECT sp.*, u.username, u.display_name, u.role AS job_role, u.avatar_color, u.is_studio_admin
      FROM series_permissions sp
      JOIN users u ON u.id = sp.user_id
      WHERE sp.series_id = ?
      ORDER BY sp.updated_at DESC
    `),
    upsertSeriesGrant: db.prepare(`
      INSERT INTO series_permissions (series_id, user_id, role, overrides_json, granted_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(series_id, user_id) DO UPDATE SET
        role = excluded.role,
        overrides_json = excluded.overrides_json,
        granted_by = excluded.granted_by,
        updated_at = excluded.updated_at
    `),
    deleteSeriesGrant: db.prepare('DELETE FROM series_permissions WHERE series_id = ? AND user_id = ?'),

    getEpisodeGrant: db.prepare('SELECT * FROM episode_permissions WHERE series_id = ? AND episode_id = ? AND user_id = ?'),
    listEpisodeGrantsForSeries: db.prepare(`
      SELECT ep.*, u.username, u.display_name, u.role AS job_role, u.avatar_color, u.is_studio_admin
      FROM episode_permissions ep
      JOIN users u ON u.id = ep.user_id
      WHERE ep.series_id = ?
      ORDER BY ep.episode_id ASC, ep.updated_at DESC
    `),
    upsertEpisodeGrant: db.prepare(`
      INSERT INTO episode_permissions (series_id, episode_id, user_id, role, overrides_json, granted_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(series_id, episode_id, user_id) DO UPDATE SET
        role = excluded.role,
        overrides_json = excluded.overrides_json,
        granted_by = excluded.granted_by,
        updated_at = excluded.updated_at
    `),
    deleteEpisodeGrant: db.prepare('DELETE FROM episode_permissions WHERE series_id = ? AND episode_id = ? AND user_id = ?'),

    insertLog: db.prepare(`
      INSERT INTO edit_logs (
        timestamp, user_id, username, display_name, user_role, avatar_color,
        series_id, series_title, episode_id, episode_title, branch,
        shot_id, shot_code, shot_title, category, action, summary, details_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    countUsers: db.prepare('SELECT COUNT(*) AS cnt FROM users'),
    logScopes: db.prepare('SELECT DISTINCT series_id, episode_id FROM edit_logs')
  };

  function normalizeUsername(raw) {
    return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '');
  }

  // ---------- AUTH ----------

  function registerUser({ username, displayName, role, password, avatarColor }) {
    const cleanUser = normalizeUsername(username);
    if (cleanUser.length < 2 || cleanUser.length > 32) {
      throw new Error('Username must be 2–32 letters, numbers, dots, underscores, or dashes.');
    }
    if (!password || String(password).length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }
    if (stmts.getUserByUsername.get(cleanUser)) {
      throw new Error(`Username "@${cleanUser}" is already taken.`);
    }

    const id = 'usr-' + crypto.randomUUID();
    const { salt, hash } = hashPassword(password);
    const count = stmts.countUsers.get().cnt;
    const color = avatarColor || AVATAR_COLORS[count % AVATAR_COLORS.length];
    const cleanName = String(displayName || cleanUser).trim().slice(0, 48) || cleanUser;
    const cleanRole = String(role || 'Storyboard Artist').trim().slice(0, 32) || 'Storyboard Artist';
    const now = Date.now();

    stmts.insertUser.run(id, cleanUser, cleanName, cleanRole, color, 0, salt, hash, now);
    const user = publicUser(stmts.getUserById.get(id));

    appendLog(user, {
      category: 'account',
      action: 'account.register',
      summary: `Created account @${user.username} (${user.role})`,
      details: { role: user.role }
    });

    const token = createSession(user.id);
    return { user, token };
  }

  function loginUser({ username, password }) {
    const cleanUser = normalizeUsername(username);
    const row = stmts.getUserByUsername.get(cleanUser);
    if (!row || !verifyPassword(password || '', row.password_salt, row.password_hash)) {
      throw new Error('Invalid username or password.');
    }
    const user = publicUser(row);
    const token = createSession(user.id);
    appendLog(user, {
      category: 'account',
      action: 'account.login',
      summary: `Signed in as ${user.displayName} (@${user.username})`
    });
    return { user, token };
  }

  function createSession(userId) {
    stmts.purgeExpiredSessions.run(Date.now());
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    stmts.insertSession.run(token, userId, now, now + SESSION_TTL_MS);
    return token;
  }

  function getUserByToken(token) {
    if (!token) return null;
    const row = stmts.getSession.get(token);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      stmts.deleteSession.run(token);
      return null;
    }
    return publicUser(row);
  }

  function logoutToken(token) {
    if (!token) return;
    const user = getUserByToken(token);
    stmts.deleteSession.run(token);
    if (user) {
      appendLog(user, {
        category: 'account',
        action: 'account.logout',
        summary: `Signed out (@${user.username})`
      });
    }
  }

  function updateUserProfile(userId, { displayName, role, avatarColor }) {
    const existing = stmts.getUserById.get(userId);
    if (!existing) throw new Error('Account not found.');
    const nextName = String(displayName || existing.display_name).trim().slice(0, 48) || existing.display_name;
    const nextRole = String(role || existing.role).trim().slice(0, 32) || existing.role;
    const nextColor = avatarColor || existing.avatar_color;
    stmts.updateProfile.run(nextName, nextRole, nextColor, userId);
    const updated = publicUser(stmts.getUserById.get(userId));
    appendLog(updated, {
      category: 'account',
      action: 'account.profile',
      summary: `Updated profile to ${updated.displayName} (${updated.role})`,
      details: {
        before: { displayName: existing.display_name, role: existing.role },
        after: { displayName: updated.displayName, role: updated.role }
      }
    });
    return updated;
  }

  function listAccounts() {
    return stmts.listUsers.all().map(publicUser);
  }

  // ---------- PROJECT & EPISODE AUTHORIZATION ----------

  function getSeriesPolicy(seriesId) {
    const row = stmts.getSeriesSetting.get(seriesId);
    if (!row) {
      return { seriesId, visibility: 'studio', defaultRole: 'viewer', ownerId: null };
    }
    return {
      seriesId: row.series_id,
      visibility: row.visibility,
      defaultRole: row.default_role,
      ownerId: row.owner_id
    };
  }

  function getEffectivePerms(user, seriesId, episodeId = null) {
    const seriesSetting = getSeriesPolicy(seriesId);
    let seriesGrant = null;
    let episodeGrant = null;

    if (user) {
      const sg = stmts.getSeriesGrant.get(seriesId, user.id);
      if (sg) {
        seriesGrant = {
          role: sg.role,
          overrides: safeJsonParse(sg.overrides_json, {})
        };
      }
      if (episodeId) {
        const eg = stmts.getEpisodeGrant.get(seriesId, episodeId, user.id);
        if (eg) {
          episodeGrant = {
            role: eg.role,
            overrides: safeJsonParse(eg.overrides_json, {})
          };
        }
      }
    }

    return resolveEffectivePermissions({ user, seriesSetting, seriesGrant, episodeGrant });
  }

  function assertCanManageAccess(actor, seriesId) {
    if (!actor) throw new Error('Forbidden: Sign in required.');
    const perms = getEffectivePerms(actor, seriesId, null);
    if (!perms.caps.manageAccess) {
      throw new Error('Forbidden: You do not have permission to manage access on this project.');
    }
  }

  function getSeriesAccessSummary(actor, seriesId) {
    const policy = getSeriesPolicy(seriesId);
    const callerPerms = getEffectivePerms(actor, seriesId, null);
    const seriesGrants = stmts.listSeriesGrants.all(seriesId).map((r) => ({
      seriesId: r.series_id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      jobRole: r.job_role,
      avatarColor: r.avatar_color,
      isStudioAdmin: Boolean(r.is_studio_admin),
      role: r.role,
      overrides: safeJsonParse(r.overrides_json, {}),
      updatedAt: r.updated_at
    }));
    const episodeGrants = stmts.listEpisodeGrantsForSeries.all(seriesId).map((r) => ({
      seriesId: r.series_id,
      episodeId: r.episode_id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      jobRole: r.job_role,
      avatarColor: r.avatar_color,
      isStudioAdmin: Boolean(r.is_studio_admin),
      role: r.role,
      overrides: safeJsonParse(r.overrides_json, {}),
      updatedAt: r.updated_at
    }));

    return {
      seriesId,
      policy,
      callerPerms,
      seriesGrants,
      episodeGrants,
      accounts: listAccounts(),
      roleMatrix: ROLE_CAPABILITIES,
      capabilityKeys: CAPABILITY_KEYS
    };
  }

  function updateSeriesPolicy(actor, { seriesId, seriesTitle, visibility, defaultRole }) {
    assertCanManageAccess(actor, seriesId);
    const vis = visibility === 'restricted' ? 'restricted' : 'studio';
    const defRole = sanitizeRole(defaultRole || 'viewer', false);
    const prev = getSeriesPolicy(seriesId);

    stmts.upsertSeriesSetting.run(seriesId, vis, defRole, actor.id, Date.now());
    const next = getSeriesPolicy(seriesId);

    appendLog(actor, {
      seriesId,
      seriesTitle: seriesTitle || seriesId,
      category: 'account',
      action: 'perm.series.policy',
      summary: `Updated project access policy on "${seriesTitle || seriesId}": ${vis === 'restricted' ? 'Restricted (Invite-Only)' : `Read-only guest previews (member role: ${defRole})`}`,
      details: {
        before: `${prev.visibility}/${prev.defaultRole}`,
        after: `${next.visibility}/${next.defaultRole}`
      }
    });
    return next;
  }

  function grantPermission(actor, { seriesId, seriesTitle, episodeId, episodeTitle, userId, role, overrides }) {
    assertCanManageAccess(actor, seriesId);
    const targetRow = stmts.getUserById.get(userId);
    if (!targetRow) throw new Error('Target account not found.');
    const target = publicUser(targetRow);

    const isEpisode = Boolean(episodeId);
    const cleanRole = sanitizeRole(role, isEpisode);
    const cleanOverrides = sanitizeOverrides(overrides);
    const overridesJson = Object.keys(cleanOverrides).length ? JSON.stringify(cleanOverrides) : null;
    const now = Date.now();

    if (isEpisode) {
      stmts.upsertEpisodeGrant.run(seriesId, episodeId, userId, cleanRole, overridesJson, actor.id, now);
    } else {
      stmts.upsertSeriesGrant.run(seriesId, userId, cleanRole, overridesJson, actor.id, now);
    }

    const scopeLabel = isEpisode
      ? `episode "${episodeTitle || episodeId}"`
      : `project "${seriesTitle || seriesId}"`;
    const overrideCount = Object.keys(cleanOverrides).length;
    appendLog(actor, {
      seriesId,
      seriesTitle: seriesTitle || '',
      episodeId: episodeId || '',
      episodeTitle: episodeTitle || '',
      category: 'account',
      action: isEpisode ? 'perm.episode.grant' : 'perm.series.grant',
      summary: `Assigned @${target.username} as "${cleanRole}"${overrideCount ? ` (+${overrideCount} custom perms)` : ''} on ${scopeLabel}`,
      details: { targetUser: target.username, role: cleanRole, overrides: cleanOverrides }
    });
    return getSeriesAccessSummary(actor, seriesId);
  }

  function revokePermission(actor, { seriesId, seriesTitle, episodeId, episodeTitle, userId }) {
    assertCanManageAccess(actor, seriesId);
    const targetRow = stmts.getUserById.get(userId);
    const targetName = targetRow ? `@${targetRow.username}` : userId;

    if (episodeId) {
      stmts.deleteEpisodeGrant.run(seriesId, episodeId, userId);
    } else {
      stmts.deleteSeriesGrant.run(seriesId, userId);
    }

    appendLog(actor, {
      seriesId,
      seriesTitle: seriesTitle || '',
      episodeId: episodeId || '',
      episodeTitle: episodeTitle || '',
      category: 'account',
      action: episodeId ? 'perm.episode.revoke' : 'perm.series.revoke',
      summary: `Removed ${episodeId ? 'episode override' : 'project grant'} for ${targetName}`,
      details: { targetUser: targetName, scope: episodeId ? 'episode' : 'series' }
    });
    return getSeriesAccessSummary(actor, seriesId);
  }

  function setUserStudioAdmin(actor, { userId, isStudioAdmin }) {
    if (!actor || !actor.isStudioAdmin) {
      throw new Error('Forbidden: Only Studio Admins can change Studio Admin status.');
    }
    const targetRow = stmts.getUserById.get(userId);
    if (!targetRow) throw new Error('Account not found.');
    const nextFlag = isStudioAdmin ? 1 : 0;
    if (!nextFlag && targetRow.is_studio_admin) {
      const adminCount = stmts.countAdmins.get().cnt;
      if (adminCount <= 1) {
        throw new Error('Cannot remove the last Studio Admin.');
      }
    }
    stmts.setStudioAdmin.run(nextFlag, userId);
    const updated = publicUser(stmts.getUserById.get(userId));
    appendLog(actor, {
      category: 'account',
      action: 'perm.studio_admin',
      summary: `${nextFlag ? 'Promoted' : 'Removed'} @${updated.username} ${nextFlag ? 'to' : 'from'} Studio Admin`,
      details: { targetUser: updated.username, isStudioAdmin: Boolean(nextFlag) }
    });
    return updated;
  }

  // ---------- AUTHORIZED LIBRARY READ & ENFORCED SAVE ----------

  function buildPermissionsMapForLibrary(user, libraryObj) {
    const map = {};
    if (!libraryObj || !Array.isArray(libraryObj.series)) return map;
    libraryObj.series.forEach((series) => {
      const seriesPerms = getEffectivePerms(user, series.id, null);
      const episodesMap = {};
      (series.episodes || []).forEach((ep) => {
        episodesMap[ep.id] = getEffectivePerms(user, series.id, ep.id);
      });
      map[series.id] = {
        series: seriesPerms,
        policy: getSeriesPolicy(series.id),
        episodes: episodesMap
      };
    });
    return map;
  }

  function getAuthorizedLibrary(user, workspaceId = 'default-studio') {
    const row = stmts.getLibrary.get(workspaceId);
    if (!row) {
      return { library: null, permissions: {}, version: 0, updatedAt: null };
    }
    const fullLib = JSON.parse(row.payload_json);
    const permissions = buildPermissionsMapForLibrary(user, fullLib);

    const visibleSeries = [];
    (fullLib.series || []).forEach((s) => {
      const sPerms = permissions[s.id];
      const visibleEpisodes = (s.episodes || []).filter((ep) => {
        const epPerms = sPerms.episodes[ep.id];
        return epPerms && epPerms.caps.view;
      });
      // Series is visible if series.view is true OR at least one episode was explicitly granted view
      if (sPerms.series.caps.view || visibleEpisodes.length > 0) {
        visibleSeries.push({
          ...s,
          episodes: visibleEpisodes
        });
      }
    });

    const filteredLib = {
      ...fullLib,
      series: visibleSeries
    };
    if (!visibleSeries.some((s) => s.id === filteredLib.activeSeriesId) && visibleSeries[0]) {
      filteredLib.activeSeriesId = visibleSeries[0].id;
    }

    return {
      workspaceId: row.workspace_id,
      library: filteredLib,
      permissions,
      version: row.version,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by
    };
  }

  function sanitizeEpisodeByCaps(oldEp, newEp, caps) {
    // If user can neither editShots nor sketch nor redline nor branch, preserve stored episode verbatim
    if (!oldEp) return newEp;
    if (!caps.editShots && !caps.sketch && !caps.redline && !caps.branch && !caps.approve && !caps.publishCut) {
      return oldEp;
    }

    // Reviewer mode (redline only, no sketch/editShots): allow ONLY redline canvas layer & director notes updates!
    if (caps.redline && !caps.sketch && !caps.editShots) {
      const newShotMap = new Map();
      (newEp.scenes || []).forEach((sc) => (sc.shots || []).forEach((sh) => newShotMap.set(sh.id, sh)));
      const mergedScenes = (oldEp.scenes || []).map((sc) => ({
        ...sc,
        shots: (sc.shots || []).map((sh) => {
          const incoming = newShotMap.get(sh.id);
          if (!incoming) return sh;
          const poseMap = new Map((incoming.poses || []).map((p) => [p.id, p]));
          const nextPoses = (sh.poses || []).map((p) => {
            const np = poseMap.get(p.id);
            if (!np) return p;
            return { ...p, redline: np.redline, thumb: np.thumb || p.thumb };
          });
          const nextStatus = incoming.status === 'notes' ? 'notes' : sh.status;
          return { ...sh, notes: incoming.notes, status: nextStatus, poses: nextPoses };
        })
      }));
      return { ...oldEp, scenes: mergedScenes };
    }

    // Artist / Director / Owner: enforce publishCut on main branch mutations if !caps.publishCut
    let finalEp = newEp;
    if (!caps.publishCut && oldEp.vcs && newEp.vcs) {
      const oldMainHead = oldEp.vcs.branches?.main?.headId;
      const newMainHead = newEp.vcs.branches?.main?.headId;
      const newHeadCommit = newMainHead ? newEp.vcs.commits?.[newMainHead] : null;
      const isRollbackOrMerge = newHeadCommit && (newHeadCommit.mergeParentId || /^Rollback to /i.test(newHeadCommit.message || ''));
      if (oldMainHead !== newMainHead && isRollbackOrMerge) {
        throw new Error('Forbidden: You do not have permission to rollback or promote cuts onto main.');
      }
    }

    // Enforce approve capability on 'locked' / 'cut' status transitions
    if (!caps.approve) {
      const oldShotMap = new Map();
      (oldEp.scenes || []).forEach((sc) => (sc.shots || []).forEach((sh) => oldShotMap.set(sh.id, sh)));
      finalEp = {
        ...finalEp,
        scenes: (finalEp.scenes || []).map((sc) => ({
          ...sc,
          shots: (sc.shots || []).map((sh) => {
            const prev = oldShotMap.get(sh.id);
            if ((sh.status === 'locked' || sh.status === 'cut') && (!prev || prev.status !== sh.status)) {
              return { ...sh, status: prev ? prev.status : 'rough' };
            }
            return sh;
          })
        }))
      };
    }

    // Enforce branch capability
    if (!caps.branch && oldEp.vcs) {
      finalEp = { ...finalEp, vcs: oldEp.vcs };
    }

    return finalEp;
  }

  function initializeAuthorizedLibrary(library, actor) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const exists = stmts.getLibrary.get('default-studio');
      let saved = null;
      if (!exists) {
        saved = saveAuthorizedLibrary(library, actor);
        appendLog(actor, { category: 'studio', action: 'library.create', summary: 'Set up the studio storyboard library.' });
      }
      db.exec('COMMIT');
      return saved;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function saveAuthorizedLibrary(incomingLib, actor, workspaceId = 'default-studio') {
    if (!actor) throw new Error('Forbidden: Sign in required to save.');
    const existingRow = stmts.getLibrary.get(workspaceId);
    const now = Date.now();

    const slateUpdates = [];
    function reconcileSlates(seriesId, episode, submittedBook, published) {
      const book = slates.reconcile(episode, published);
      if (JSON.stringify(submittedBook) !== JSON.stringify(book)) {
        slateUpdates.push({seriesId, episodeId: episode.id, book});
      }
    }

    // First-ever studio seed save
    if (!existingRow) {
      (incomingLib.series || []).forEach((s) => {
        for (const episode of s.episodes || []) reconcileSlates(s.id, episode, episode.slateBook);
        stmts.upsertSeriesSetting.run(s.id, 'studio', 'viewer', actor.id, now);
      });
      stmts.upsertLibrary.run(workspaceId, JSON.stringify(incomingLib), now, actor.id);
      const saved = stmts.getLibrary.get(workspaceId);
      return {
        version: saved.version,
        updatedAt: saved.updated_at,
        slateUpdates,
        permissions: buildPermissionsMapForLibrary(actor, incomingLib)
      };
    }

    const storedLib = JSON.parse(existingRow.payload_json);
    const storedSeriesMap = new Map((storedLib.series || []).map((s) => [s.id, s]));
    const incomingSeriesMap = new Map((incomingLib.series || []).map((s) => [s.id, s]));
    const mergedSeries = [];

    // 1. Reconcile existing series (preserve hidden series/episodes so restricted users never wipe them!)
    for (const oldS of (storedLib.series || [])) {
      const sPerms = getEffectivePerms(actor, oldS.id, null);
      const incS = incomingSeriesMap.get(oldS.id);

      // User couldn't see this series -> keep stored copy untouched
      const anyEpVisible = (oldS.episodes || []).some((ep) => getEffectivePerms(actor, oldS.id, ep.id).caps.view);
      if (!sPerms.caps.view && !anyEpVisible) {
        mergedSeries.push(oldS);
        continue;
      }

      // User deleted this series
      if (!incS) {
        if (!sPerms.caps.manageAccess) {
          throw new Error(`Forbidden: You do not have permission to delete series "${oldS.title}".`);
        }
        continue;
      }

      // Reconcile episodes inside series
      const incEpMap = new Map((incS.episodes || []).map((e) => [e.id, e]));
      const mergedEpisodes = [];

      for (const oldEp of (oldS.episodes || [])) {
        const epPerms = getEffectivePerms(actor, oldS.id, oldEp.id);
        const incEp = incEpMap.get(oldEp.id);

        if (!epPerms.caps.view) {
          // Hidden from this user -> preserve stored episode untouched
          mergedEpisodes.push(oldEp);
          continue;
        }
        if (!incEp) {
          if (!epPerms.caps.manageAccess) {
            throw new Error(`Forbidden: You do not have permission to delete episode "${oldEp.title}".`);
          }
          continue;
        }
        const published = oldEp.slateBook || slates.reconcile(oldEp);
        const accepted = sanitizeEpisodeByCaps(oldEp, incEp, epPerms.caps);
        reconcileSlates(oldS.id, accepted, incEp.slateBook, published);
        mergedEpisodes.push(accepted);
      }

      // Newly added episodes
      const oldEpIds = new Set((oldS.episodes || []).map((e) => e.id));
      for (const incEp of (incS.episodes || [])) {
        if (!oldEpIds.has(incEp.id)) {
          if (!sPerms.caps.editShots && !sPerms.caps.manageAccess) {
            throw new Error(`Forbidden: You cannot add episodes to "${oldS.title}".`);
          }
          reconcileSlates(oldS.id, incEp, incEp.slateBook);
          mergedEpisodes.push(incEp);
        }
      }

      mergedSeries.push({
        ...oldS,
        title: sPerms.caps.editShots || sPerms.caps.manageAccess ? incS.title : oldS.title,
        fps: sPerms.caps.editShots || sPerms.caps.manageAccess ? incS.fps : oldS.fps,
        activeEpisodeId: incS.activeEpisodeId || oldS.activeEpisodeId,
        activeShotId: incS.activeShotId || oldS.activeShotId,
        episodes: mergedEpisodes
      });
    }

    // 2. Newly created series -> auto-assign creator as owner!
    for (const incS of (incomingLib.series || [])) {
      if (!storedSeriesMap.has(incS.id)) {
        stmts.upsertSeriesSetting.run(incS.id, 'restricted', 'viewer', actor.id, now);
        stmts.upsertSeriesGrant.run(incS.id, actor.id, 'owner', null, actor.id, now);
        for (const ep of incS.episodes || []) reconcileSlates(incS.id, ep, ep.slateBook);
        mergedSeries.push(incS);
      }
    }

    const finalLib = {
      ...storedLib,
      version: incomingLib.version || storedLib.version || 3,
      activeSeriesId: storedLib.activeSeriesId,
      series: mergedSeries
    };

    stmts.upsertLibrary.run(workspaceId, JSON.stringify(finalLib), now, actor.id);
    const saved = stmts.getLibrary.get(workspaceId);
    return {
      version: saved.version,
      updatedAt: saved.updated_at,
      slateUpdates,
      permissions: buildPermissionsMapForLibrary(actor, finalLib)
    };
  }

  // ---------- EDITING LOGS ----------

  function appendLog(user, entry) {
    const now = Number(entry.timestamp) || Date.now();
    const res = stmts.insertLog.run(
      now,
      user.id,
      user.username,
      user.displayName,
      user.role,
      user.avatarColor,
      entry.seriesId || null,
      entry.seriesTitle || null,
      entry.episodeId || null,
      entry.episodeTitle || null,
      entry.branch || null,
      entry.shotId || null,
      entry.shotCode || null,
      entry.shotTitle || null,
      entry.category || 'shot',
      entry.action || 'edit',
      String(entry.summary || 'Edited storyboard').slice(0, 400),
      entry.details ? JSON.stringify(entry.details) : null
    );
    return {
      id: Number(res.lastInsertRowid),
      timestamp: now,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      userRole: user.role,
      avatarColor: user.avatarColor,
      ...entry
    };
  }

  function logScope(user) {
    if (user?.isStudioAdmin) return { where: [], params: [] };
    const visible = stmts.logScopes.all().filter(({series_id, episode_id}) => {
      // Studio-wide account activity is shared among signed-in members.
      if (!series_id) return Boolean(user) && !episode_id;
      return getEffectivePerms(user, series_id, episode_id).caps.view;
    }).map(({series_id, episode_id}) => [series_id || '', episode_id || '']);
    return {
      where: [`(COALESCE(series_id, ''), COALESCE(episode_id, '')) IN (
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
      )`],
      params: [JSON.stringify(visible)]
    };
  }

  function queryLogs(user, filters = {}) {
    const { where, params } = logScope(user);

    if (filters.seriesId) {
      where.push('series_id = ?');
      params.push(filters.seriesId);
    }
    if (filters.episodeId) {
      where.push('episode_id = ?');
      params.push(filters.episodeId);
    }
    if (filters.userId) {
      where.push('user_id = ?');
      params.push(filters.userId);
    }
    if (filters.category && filters.category !== 'all') {
      where.push('category = ?');
      params.push(filters.category);
    }
    if (filters.branch) {
      where.push('branch = ?');
      params.push(filters.branch);
    }
    if (filters.q) {
      const like = `%${String(filters.q).trim().toLowerCase()}%`;
      where.push("(LOWER(summary) LIKE ? OR LOWER(COALESCE(shot_code, '')) LIKE ? OR LOWER(COALESCE(shot_title, '')) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(action) LIKE ?)");
      params.push(like, like, like, like, like);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, Number(filters.limit) || 120));
    const offset = Math.max(0, Number(filters.offset) || 0);

    const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM edit_logs ${whereSql}`).get(...params);
    const rows = db.prepare(`
      SELECT * FROM edit_logs
      ${whereSql}
      ORDER BY timestamp DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const byCategoryRows = db.prepare(`
      SELECT category, COUNT(*) AS cnt FROM edit_logs ${whereSql} GROUP BY category
    `).all(...params);
    const byCategory = {};
    byCategoryRows.forEach((r) => { byCategory[r.category] = r.cnt; });

    const activeUsersRow = db.prepare(`
      SELECT COUNT(DISTINCT user_id) AS cnt FROM edit_logs ${whereSql}
    `).get(...params);

    return {
      logs: rows.map(formatLogRow),
      total: totalRow.cnt,
      stats: {
        totalLogs: totalRow.cnt,
        activeUsers: activeUsersRow.cnt,
        byCategory
      }
    };
  }

  function getHealth(user) {
    const { where, params } = logScope(user);
    const filter = where.length ? ' WHERE ' + where[0] : '';
    return {
      ok: true,
      db: 'sqlite',
      dbPath: path.relative(path.join(__dirname, '..'), dbFile),
      usersCount: stmts.countUsers.get().cnt,
      logsCount: db.prepare('SELECT COUNT(*) AS cnt FROM edit_logs' + filter).get(...params).cnt
    };
  }

  function close() {
    db.close();
  }

  return {
    registerUser,
    loginUser,
    getUserByToken,
    logoutToken,
    updateUserProfile,
    listAccounts,
    getSeriesPolicy,
    getEffectivePerms,
    getSeriesAccessSummary,
    updateSeriesPolicy,
    grantPermission,
    revokePermission,
    setUserStudioAdmin,
    getAuthorizedLibrary,
    saveAuthorizedLibrary,
    initializeAuthorizedLibrary,
    appendLog,
    queryLogs,
    getHealth,
    close
  };
}

module.exports = { initDatabase, AVATAR_COLORS };
