(function () {
  const LOCAL_LOGS_KEY = 'scene-manager-local-edit-logs-v1';
  const LOCAL_USER_KEY = 'scene-manager-local-user-v1';

  const FULL_OWNER_PERMS = {
    role: 'owner',
    source: 'local',
    caps: {
      view: true,
      redline: true,
      sketch: true,
      editShots: true,
      branch: true,
      approve: true,
      publishCut: true,
      manageAccess: true
    }
  };

  const GUEST_VIEW_PERMS = {
    role: 'viewer',
    source: 'guest',
    caps: {
      view: true,
      redline: false,
      sketch: false,
      editShots: false,
      branch: false,
      approve: false,
      publishCut: false,
      manageAccess: false
    }
  };

  let mode = 'offline'; // 'sqlite' | 'offline'
  let currentUser = null;
  let accounts = [];
  let health = null;
  let permissionsMap = {};
  let pendingLogBatch = [];
  let batchTimer = null;
  let onAuthChangeCb = () => {};
  let onLogRecordedCb = () => {};

  function getLocalUser() {
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_USER_KEY));
      if (saved && saved.id) return { ...saved, isStudioAdmin: true };
    } catch (_) {
      // ignore
    }
    const fallback = {
      id: 'local-director',
      username: 'local-director',
      displayName: 'Local Director',
      role: 'Director',
      avatarColor: '#f0b44c',
      isStudioAdmin: true
    };
    try { localStorage.setItem(LOCAL_USER_KEY, JSON.stringify(fallback)); } catch (_) {}
    return fallback;
  }

  function loadLocalLogs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_LOGS_KEY));
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveLocalLogs(logs) {
    try {
      localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(logs.slice(0, 400)));
    } catch (_) {
      // ignore
    }
  }

  async function apiFetch(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function init(callbacks = {}) {
    onAuthChangeCb = callbacks.onAuthChange || (() => {});
    onLogRecordedCb = callbacks.onLogRecorded || (() => {});

    if (window.location.protocol === 'file:') {
      mode = 'offline';
      currentUser = getLocalUser();
      accounts = [currentUser];
      return { mode, user: currentUser, accounts, health: null };
    }

    try {
      const data = await apiFetch('/api/auth/me', { method: 'GET' });
      mode = 'sqlite';
      currentUser = data.user || null;
      accounts = data.accounts || [];
      health = data.health || null;
      return { mode, user: currentUser, accounts, health };
    } catch (_) {
      mode = 'offline';
      currentUser = getLocalUser();
      accounts = [currentUser];
      return { mode, user: currentUser, accounts, health: null };
    }
  }

  async function register(payload) {
    if (mode !== 'sqlite') {
      throw new Error('Start the local SQLite server (npm start) to create studio accounts.');
    }
    const data = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    currentUser = data.user;
    accounts = data.accounts || accounts;
    onAuthChangeCb(currentUser, accounts);
    return data;
  }

  async function login(payload) {
    if (mode !== 'sqlite') {
      throw new Error('Start the local SQLite server (npm start) to sign in.');
    }
    const data = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    currentUser = data.user;
    accounts = data.accounts || accounts;
    onAuthChangeCb(currentUser, accounts);
    return data;
  }

  async function logout() {
    if (mode !== 'sqlite') return;
    await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
    currentUser = null;
    permissionsMap = {};
    onAuthChangeCb(null, accounts);
  }

  async function updateProfile(payload) {
    if (mode !== 'sqlite') {
      currentUser = {
        ...getLocalUser(),
        displayName: payload.displayName || currentUser.displayName,
        role: payload.role || currentUser.role,
        avatarColor: payload.avatarColor || currentUser.avatarColor
      };
      accounts = [currentUser];
      try { localStorage.setItem(LOCAL_USER_KEY, JSON.stringify(currentUser)); } catch (_) {}
      onAuthChangeCb(currentUser, accounts);
      return { user: currentUser, accounts };
    }
    const data = await apiFetch('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    currentUser = data.user;
    accounts = data.accounts || accounts;
    onAuthChangeCb(currentUser, accounts);
    return data;
  }

  async function loadRemoteLibrary() {
    if (mode !== 'sqlite') return { library: null, permissions: {} };
    try {
      const data = await apiFetch('/api/library', { method: 'GET' });
      permissionsMap = data.permissions || {};
      return {
        library: data && data.library ? data.library : null,
        permissions: permissionsMap
      };
    } catch (_) {
      permissionsMap = {};
      return { library: null, permissions: {}, unavailable: true };
    }
  }

  async function saveRemoteLibrary(libraryObj, {initialize = false} = {}) {
    if (mode !== 'sqlite' || !currentUser) return { ok: false };
    try {
      const data = await apiFetch('/api/library', {
        method: 'PUT',
        ...(initialize && {headers: {'Content-Type': 'application/json', 'If-None-Match': '*'}}),
        body: JSON.stringify({ library: libraryObj })
      });
      if (data.permissions) permissionsMap = data.permissions;
      let slatesChanged = false;
      for (const update of data.slateUpdates || []) {
        const series = libraryObj.series.find(item => item.id === update.seriesId);
        const episode = series?.episodes.find(item => item.id === update.episodeId);
        if (episode) {
          window.SceneManager.slates.reconcile(episode, update.book);
          slatesChanged = true;
        }
      }
      return { ok: true, permissions: permissionsMap, slatesChanged };
    } catch (err) {
      console.warn('SQLite library save failed:', err.message);
      return { ok: false, error: err.message, status: err.status };
    }
  }

  function getEffectivePerms(seriesId, episodeId = null) {
    if (mode !== 'sqlite') return FULL_OWNER_PERMS;
    if (currentUser && currentUser.isStudioAdmin) {
      return { ...FULL_OWNER_PERMS, source: 'admin' };
    }
    const sEntry = seriesId ? permissionsMap[seriesId] : null;
    if (!sEntry) {
      return currentUser ? FULL_OWNER_PERMS : GUEST_VIEW_PERMS;
    }
    if (episodeId && sEntry.episodes && sEntry.episodes[episodeId]) {
      return sEntry.episodes[episodeId];
    }
    return sEntry.series || (currentUser ? GUEST_VIEW_PERMS : GUEST_VIEW_PERMS);
  }

  async function getSeriesAccess(seriesId) {
    if (mode !== 'sqlite') {
      throw new Error('Start the local SQLite server (npm start) to manage multi-user permissions.');
    }
    return apiFetch(`/api/permissions?seriesId=${encodeURIComponent(seriesId)}`, { method: 'GET' });
  }

  async function updateSeriesPolicy(payload) {
    const data = await apiFetch('/api/permissions/series', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    return data;
  }

  async function grantPermission(payload) {
    return apiFetch('/api/permissions/grant', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  }

  async function revokePermission(payload) {
    return apiFetch('/api/permissions/grant', {
      method: 'DELETE',
      body: JSON.stringify(payload)
    });
  }

  async function setStudioAdmin(userId, isStudioAdmin) {
    const data = await apiFetch('/api/permissions/admin', {
      method: 'PATCH',
      body: JSON.stringify({ userId, isStudioAdmin })
    });
    if (data.accounts) accounts = data.accounts;
    return data;
  }

  async function flushLogBatch(keepalive = false) {
    if (!pendingLogBatch.length) return;
    const toSend = pendingLogBatch.splice(0, 50);

    if (mode === 'sqlite') {
      if (!currentUser) return;
      try {
        const body = JSON.stringify({ entries: toSend });
        const res = await apiFetch('/api/logs', {
          method: 'POST',
          keepalive: keepalive && new Blob([body]).size < 64000,
          body
        });
        if (res.entries && res.entries.length) {
          onLogRecordedCb(res.entries);
        }
      } catch (err) {
        console.warn('SQLite log write failed:', err.message);
      }
      return;
    }

    const user = currentUser || getLocalUser();
    const existing = loadLocalLogs();
    const inserted = toSend.map((entry, idx) => ({
      id: Date.now() + idx,
      timestamp: entry.timestamp || Date.now(),
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      userRole: user.role,
      avatarColor: user.avatarColor,
      ...entry
    }));
    const merged = [...inserted.reverse(), ...existing];
    saveLocalLogs(merged);
    onLogRecordedCb(inserted);
  }

  function recordEdit(entry) {
    if (mode === 'sqlite' && !currentUser) return;
    pendingLogBatch.push({
      timestamp: Date.now(),
      ...entry
    });
    clearTimeout(batchTimer);
    batchTimer = setTimeout(flushLogBatch, 140);
  }

  async function queryLogs(filters = {}) {
    if (mode === 'sqlite') {
      const params = new URLSearchParams();
      if (filters.seriesId) params.set('seriesId', filters.seriesId);
      if (filters.episodeId) params.set('episodeId', filters.episodeId);
      if (filters.userId) params.set('userId', filters.userId);
      if (filters.category && filters.category !== 'all') params.set('category', filters.category);
      if (filters.q) params.set('q', filters.q);
      params.set('limit', String(filters.limit || 150));
      return apiFetch(`/api/logs?${params.toString()}`, { method: 'GET' });
    }

    const all = loadLocalLogs();
    const filtered = all.filter((l) => {
      if (filters.seriesId && l.seriesId !== filters.seriesId) return false;
      if (filters.episodeId && l.episodeId !== filters.episodeId) return false;
      if (filters.userId && l.userId !== filters.userId) return false;
      if (filters.category && filters.category !== 'all' && l.category !== filters.category) return false;
      if (filters.q) {
        const q = filters.q.trim().toLowerCase();
        const hay = `${l.summary} ${l.shotCode || ''} ${l.shotTitle || ''} ${l.displayName || ''} ${l.action || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const byCategory = {};
    filtered.forEach((l) => {
      byCategory[l.category] = (byCategory[l.category] || 0) + 1;
    });
    return {
      logs: filtered.slice(0, filters.limit || 150),
      total: filtered.length,
      stats: {
        totalLogs: filtered.length,
        activeUsers: new Set(filtered.map((l) => l.userId)).size,
        byCategory
      }
    };
  }

  function exportLogs(format, filters = {}) {
    if (mode === 'sqlite') {
      const params = new URLSearchParams({ format });
      if (filters.seriesId) params.set('seriesId', filters.seriesId);
      if (filters.episodeId) params.set('episodeId', filters.episodeId);
      if (filters.userId) params.set('userId', filters.userId);
      if (filters.category && filters.category !== 'all') params.set('category', filters.category);
      if (filters.q) params.set('q', filters.q);
      window.open(`/api/logs/export?${params.toString()}`, '_blank');
      return;
    }

    const logs = loadLocalLogs();
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scene-manager-edit-log.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.api = {
    init,
    getMode: () => mode,
    getUser: () => currentUser,
    getAccounts: () => accounts,
    getHealth: () => health,
    register,
    login,
    logout,
    updateProfile,
    loadRemoteLibrary,
    saveRemoteLibrary,
    getEffectivePerms,
    getSeriesAccess,
    updateSeriesPolicy,
    grantPermission,
    revokePermission,
    setStudioAdmin,
    recordEdit,
    flushLogBatch,
    queryLogs,
    exportLogs
  };
})();
