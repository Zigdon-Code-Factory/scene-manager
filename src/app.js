(function () {
  const { storage, api, factory, vcs, slates, Stage, AnimaticPlayer, getCameraPreset } = window.SceneManager;
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const PROFILE_COLORS = ['#f0b44c', '#38bdf8', '#a78bfa', '#34d399', '#fb7185', '#fb923c', '#2dd4bf'];

  const STATUS_NAMES = storage.statusNames;
  const COLOR_NAMES = ['Amber', 'Sky blue', 'Violet', 'Mint', 'Rose', 'Orange', 'Teal'];

  function setPressed(button, pressed) {
    button.classList.toggle('active', pressed);
    button.setAttribute('aria-pressed', String(pressed));
  }

  const CAP_META = [
    { key: 'view', label: 'View' },
    { key: 'redline', label: 'Redline' },
    { key: 'sketch', label: 'Sketch' },
    { key: 'editShots', label: 'Edit Shots' },
    { key: 'branch', label: 'Branch' },
    { key: 'approve', label: 'Approve' },
    { key: 'publishCut', label: 'Publish Cut' },
    { key: 'manageAccess', label: 'Manage Access' }
  ];

  const ROLE_PRESETS = {
    none: { view: false, redline: false, sketch: false, editShots: false, branch: false, approve: false, publishCut: false, manageAccess: false },
    viewer: { view: true, redline: false, sketch: false, editShots: false, branch: false, approve: false, publishCut: false, manageAccess: false },
    reviewer: { view: true, redline: true, sketch: false, editShots: false, branch: false, approve: false, publishCut: false, manageAccess: false },
    artist: { view: true, redline: true, sketch: true, editShots: true, branch: true, approve: false, publishCut: false, manageAccess: false },
    director: { view: true, redline: true, sketch: true, editShots: true, branch: true, approve: true, publishCut: true, manageAccess: false },
    owner: { view: true, redline: true, sketch: true, editShots: true, branch: true, approve: true, publishCut: true, manageAccess: true }
  };

  let library = null;
  let libraryNeedsSetup = false;
  let project = null;
  let activeView = 'desk'; // 'desk' | 'board' | 'theater'
  const rangeNames = {episode: 'Episode', scene: 'Scene', shot: 'Shot'};
  let playbackScope = 'episode';
  let timelinePxPerSec = 64;
  let saveTimer = null;
  let currentSave = Promise.resolve();
  let savePhase = 'ready';
  let saveGeneration = 0;
  let stage = null;
  let player = null;
  let dragShotId = null;
  let deletedShot = null;
  const shotHistory = new WeakMap();
  let lastScreeningNoteShot = null;
  let historyOrder = 0;
  const nextHistoryOrder = () => ++historyOrder;
  let selectedVcsCommitId = null;
  let vcsDiffMode = 'parent'; // 'parent' | 'live'
  let selectedProfileColor = PROFILE_COLORS[0];

  let currentPermSummary = null;
  let permDraftCaps = { ...ROLE_PRESETS.artist };

  // Debounced trackers for clean editing log entries
  const fieldEditBuffers = new Map();
  let strokeLogBuffer = null;

  // ---------- DATA HELPERS ----------

  function getActiveEpisode() {
    let ep = project.episodes.find((e) => e.id === project.activeEpisodeId);
    if (!ep) {
      ep = project.episodes[0];
      project.activeEpisodeId = ep.id;
    }
    return ep;
  }

  function shotSearchQuery() {
    return $('#shotSearchInput').value.trim();
  }

  function updateSearchControls() {
    const query = Boolean(shotSearchQuery());
    const statusFilter = $('#boardStatusFilter').value !== 'all';
    const boardFilter = activeView !== 'theater' && statusFilter;
    $('#clearDeskSearch').hidden = !query;
    $('#keepSearchLabel').hidden = !query && !boardFilter;
    if (!query && !statusFilter) $('#keepShotSearch').checked = false;
  }

  function setShotSearch(value) {
    $('#noteChangeReceipt').hidden = true;
    $('#shotSearchInput').value = value;
    updateSearchControls();
    if (activeView === 'board') renderBoardView();
    else if (activeView === 'theater') {
      renderScreeningChapters();
      syncTheaterStaticFrame();
    } else {
      renderSceneTree();
      renderTimeline();
      revealSelectedClip();
    }
  }

  function finishShotSearch() {
    if ($('#keepShotSearch').checked || (!shotSearchQuery() && $('#boardStatusFilter').value === 'all')) return false;
    $('#boardStatusFilter').value = 'all';
    $('#shotSearchInput').value = '';
    $('#keepSearchLabel').hidden = $('#clearDeskSearch').hidden = true;
    return true;
  }

  function searchPattern(query) {
    if (!query) return null;
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(literal, 'giu');
  }

  function findShotMatch(shot, si, shi, pattern) {
    const code = slates.display(shot, si, shi);
    const shortAlias = code.slice(2).split('-').map(Number).join('.');
    const fields = [
      ['Title', shot.title], ['Slate', code], ['Slate', shortAlias],
      ['Action', shot.action], ['Speaker', shot.speaker], ['Dialogue', shot.dialogue], ['Sound', shot.sfx],
      ['Status', STATUS_NAMES[shot.status] || 'Rough'], ['Notes', shot.notes],
      ['Note purpose', shot.notes?.trim() && notePurpose(shot)],
      ['Note type', shot.notes?.trim() && (shot.status === 'notes' ? 'Review note' : 'Reference note')],
      ['Tags', shot.tags], ['Framing', shot.framing], ['Camera', shot.cameraMove]
    ];
    let best = null;
    for (const [label, raw] of fields) {
      const value = String(raw || '');
      const hit = value.matchAll(pattern).next().value;
      if (!hit) continue;
      let rank = 3;
      if (label === 'Title' || label === 'Slate') {
        rank = hit[0].length === value.length ? 0 : hit.index === 0 ? 1 : 2;
      }
      if (!best || rank < best.rank) best = {label, value, rank, start: hit.index, end: hit.index + hit[0].length};
      if (!rank || rank === 3) break;
    }
    return best;
  }

  function highlightText(value, pattern) {
    const text = String(value ?? '');
    if (!pattern) return storage.escHtml(text);
    let html = '';
    let offset = 0;
    for (const hit of text.matchAll(pattern)) {
      html += storage.escHtml(text.slice(offset, hit.index)) + '<mark>' + storage.escHtml(hit[0]) + '</mark>';
      offset = hit.index + hit[0].length;
    }
    return html + storage.escHtml(text.slice(offset));
  }

  function searchExcerpt(match, pattern) {
    if (!match || match.label === 'Title' || match.label === 'Slate') return '';
    const {value, start, end, label} = match;
    const from = Math.max(0, start - 24);
    const to = Math.min(value.length, end + 40);
    return `<small class="shot-search-match">${label} · ${from ? '…' : ''}${highlightText(value.slice(from, to), pattern)}${to < value.length ? '…' : ''}</small>`;
  }

  function boardPassage(value, field, pattern) {
    if (value.length <= 180) return highlightText(value, pattern);
    const hit = pattern && value.matchAll(pattern).next().value;
    const start = hit ? Math.max(0, hit.index - 36) : 0;
    const end = Math.min(value.length, Math.max(start + 150, hit ? hit.index + hit[0].length + 24 : 0));
    const excerpt = (start ? '…' : '') + value.slice(start, end).trim() + (end < value.length ? '…' : '');
    return `<details class="board-passage">
      <summary title="Read full ${field}"><span class="passage-preview">${highlightText(excerpt, pattern)}</span><span class="passage-title">Full ${field}</span></summary>
      <p>${highlightText(value, pattern)}</p>
    </details>`;
  }

  function passesShotFilter(shot, filter) {
    if (filter === 'overrun') return Boolean(shotDialogueOverrun(shot));
    return filter === 'all' || (shot.status || 'rough') === filter;
  }

  function sceneSearchResults(scene, si, pattern, filter) {
    return scene.shots.map((shot, shi) => ({
      shot, shi, match: pattern ? findShotMatch(shot, si, shi, pattern) : null
    })).filter(({shot, match}) => (!pattern || match) && passesShotFilter(shot, filter));
  }

  function getAllShotsInEpisode(ep = getActiveEpisode()) {
    const out = [];
    ep.scenes.forEach((scene, si) => {
      scene.shots.forEach((shot, shi) => {
        const code = slates.display(shot, si, shi);
        out.push({ scene, sceneIndex: si, shot, shotIndex: shi, code });
      });
    });
    return out;
  }

  function findShotContext(shotId) {
    const list = getAllShotsInEpisode();
    if (shotId !== undefined) return list.find(item => item.shot.id === shotId) || null;
    return list.find(item => item.shot.id === project.activeShotId) || list[0] || null;
  }

  function getActiveShot() {
    const ctx = findShotContext();
    if (ctx && project.activeShotId !== ctx.shot.id) {
      project.activeShotId = ctx.shot.id;
    }
    return ctx ? ctx.shot : null;
  }

  function getActivePose(shot = getActiveShot()) {
    if (!shot) return null;
    if (!shot.poses || !shot.poses.length) {
      shot.poses = [factory.createBlankPose('Pose 1')];
    }
    const idx = Math.max(0, Math.min(shot.poses.length - 1, shot.activePoseIndex || 0));
    shot.activePoseIndex = idx;
    return shot.poses[idx];
  }

  function getPreviousPoseForOnion(shot) {
    if (!shot) return null;
    const idx = shot.activePoseIndex || 0;
    if (idx > 0) {
      return shot.poses[idx - 1];
    }
    const all = getAllShotsInEpisode();
    const pos = all.findIndex((item) => item.shot.id === shot.id);
    if (pos > 0) {
      const prevShot = all[pos - 1].shot;
      return prevShot.poses[prevShot.poses.length - 1] || null;
    }
    return null;
  }

  function buildPlaylist() {
    const ep = getActiveEpisode();
    const activeCtx = findShotContext();
    const activeSceneId = activeCtx ? activeCtx.scene.id : null;

    const list = [];
    let t = 0;
    getAllShotsInEpisode(ep).forEach((entry) => {
      if (playbackScope === 'scene' && activeSceneId && entry.scene.id !== activeSceneId) return;
      if (playbackScope === 'shot' && entry.shot !== activeCtx?.shot) return;
      if (entry.shot.status === 'cut') return;
      const dur = Math.max(0.2, Number(entry.shot.duration) || 1.5);
      list.push({
        shot: entry.shot,
        scene: entry.scene,
        code: entry.code,
        startTime: t,
        duration: dur
      });
      t += dur;
    });
    return list;
  }

  function estimateDialogueSeconds(text) {
    const cleaned = (text || '').trim();
    if (!cleaned) return 0;
    const words = cleaned.split(/\s+/).filter(Boolean).length;
    return Math.round((words / 2.65 + 0.35) * 10) / 10;
  }

  function showSaveState(message) {
    for (const label of $$('#saveState, #drawingSaveState')) {
      if (label.textContent !== message) label.textContent = message;
    }
  }

  function scheduleSave() {
    if (api.getMode() === 'sqlite' && !api.getUser()) return;
    const dot = $('#saveDot');
    ++saveGeneration;
    savePhase = 'saving';
    showSaveState('Saving…');
    if (dot) dot.classList.add('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushLibrarySave, 240);
  }

  function flushLibrarySave() {
    if (saveTimer === null) return currentSave;
    clearTimeout(saveTimer);
    saveTimer = null;
    const generation = saveGeneration;
    const board = library;
    currentSave = currentSave.then(async () => {
      const localSaved = await storage.saveLibrary(board);
      const online = api.getMode() === 'sqlite' && api.getUser();
      const remote = online && await api.saveRemoteLibrary(board);
      const remoteSaved = remote && remote.ok;
      if (remote?.slatesChanged) {
        await storage.saveLibrary(board);
        renderAll(false);
      }
      if (generation !== saveGeneration) return;
      savePhase = remoteSaved ? 'saved' : localSaved ? 'local' : 'failed';
      $('#saveDot').classList.remove('saving');
      renderVcsTopBar();
      if ($('#vcsDrawer').open) {
        renderVcsDrawer();
      }
    });
    return currentSave;
  }

  async function finishAccountEdits() {
    for (const key of fieldEditBuffers.keys()) flushFieldEdit(key);
    flushStrokeLogBuffer();
    await Promise.all([flushLibrarySave(), api.flushLogBatch()]);
  }

  // ---------- EDITING LOG & ACCOUNTS ----------

  function logEdit(category, action, summary, details = null, explicitShotCtx = undefined) {
    if (!project) return;
    api.recordEdit({...editContext(explicitShotCtx), category, action, summary, details});
  }

  function editContext(explicitShotCtx) {
    const ep = getActiveEpisode();
    const epVcs = ep ? vcs.ensureEpisodeVcs(ep) : null;
    const shotCtx = explicitShotCtx === undefined ? findShotContext() : explicitShotCtx;
    return {
      seriesId: project.id,
      seriesTitle: project.title,
      episodeId: ep ? ep.id : '',
      episodeTitle: ep ? ep.title : '',
      branch: epVcs ? epVcs.currentBranch : 'main',
      shotId: shotCtx && shotCtx.shot ? shotCtx.shot.id : '',
      shotCode: shotCtx ? shotCtx.code : '',
      shotTitle: shotCtx && shotCtx.shot ? shotCtx.shot.title : ''
    };
  }

  function recordFieldEdit(context, fieldKey, before, after, historyAction) {
    if (String(before ?? '') === String(after ?? '')) return;
    const category = fieldKey === 'duration' ? 'timing' : (fieldKey === 'cameraMove' || fieldKey === 'framing' || fieldKey === 'angle' ? 'camera' : 'shot');
    const labelMap = {
      title: 'shot title',
      duration: 'timing',
      framing: 'framing',
      angle: 'camera angle',
      cameraMove: 'camera move',
      action: 'action notes',
      speaker: 'speaker',
      delivery: 'voice delivery',
      dialogue: 'dialogue',
      sfx: 'SFX cue',
      transition: 'cut transition',
      tags: 'tags',
      continuity: 'continuity note',
      notes: 'director redline note',
      status: 'approval status'
    };
    const label = labelMap[fieldKey] || fieldKey;
    const fmt = (value) => {
      if (fieldKey === 'status') return STATUS_NAMES[value] || value;
      if (fieldKey === 'duration') return `${Number(value).toFixed(1)}s`;
      return logExcerpt(value);
    };
    api.recordEdit({
      ...context, category, action: historyAction ? `shot.${fieldKey}.${historyAction}` : `shot.${fieldKey}`,
      summary: `${historyAction === 'undo' ? 'Undid' : historyAction === 'redo' ? 'Redid' : 'Updated'} ${label} on ${context.shotCode} (${context.shotTitle}): ${fmt(before)} → ${fmt(after)}`,
      details: {field: fieldKey, before, after}
    });
  }

  function flushFieldEdit(key) {
    const entry = fieldEditBuffers.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    fieldEditBuffers.delete(key);
    recordFieldEdit(entry.context, entry.field, entry.before, entry.after);
  }

  function logFieldEditDebounced(shotCtx, field, before, after) {
    if (!shotCtx) return;
    const context = editContext(shotCtx);
    const key = JSON.stringify([context.seriesId, context.episodeId, context.branch, context.shotId, field]);
    const entry = fieldEditBuffers.get(key) || {context, field, before};
    clearTimeout(entry.timer);
    entry.after = after;
    entry.timer = setTimeout(() => flushFieldEdit(key), 650);
    fieldEditBuffers.set(key, entry);
  }

  function logSketchStrokeBuffered(shotCtx, tool, poseIndex) {
    if (!shotCtx) return;
    const key = `${shotCtx.shot.id}:${poseIndex}:${tool}`;
    if (strokeLogBuffer && strokeLogBuffer.key === key) {
      strokeLogBuffer.count += 1;
      clearTimeout(strokeLogBuffer.timer);
    } else {
      if (strokeLogBuffer) flushStrokeLogBuffer();
      strokeLogBuffer = { key, shotCtx, tool, poseIndex, count: 1, timer: null };
    }
    strokeLogBuffer.timer = setTimeout(flushStrokeLogBuffer, 900);
  }

  function flushStrokeLogBuffer() {
    if (!strokeLogBuffer) return;
    const b = strokeLogBuffer;
    strokeLogBuffer = null;
    clearTimeout(b.timer);
    const toolNames = { rough: 'blue rough', ink: 'ink', marker: 'shade marker', redline: 'redline', eraser: 'eraser' };
    const tLabel = toolNames[b.tool] || b.tool;
    const sWord = b.count === 1 ? 'stroke' : 'strokes';
    logEdit(
      'sketch',
      'sketch.stroke',
      `Sketched ${b.count} ${tLabel} ${sWord} on ${b.shotCtx.code} (Pose ${b.poseIndex + 1})`,
      { tool: b.tool, strokes: b.count, pose: b.poseIndex + 1 },
      b.shotCtx
    );
  }

  function renderAccountRole(user, role) {
    $('#accountRole').textContent = user ? role : '';
    $('#menuAccountName').textContent = user ? `${user.displayName} · ${role}` : 'Sign in';
  }

  function renderAccountUi() {
    const mode = api.getMode();
    const user = api.getUser();
    const dbBadge = $('#dbModeBadge');
    const logDbTag = $('#logDbTag');
    $('#guestSignIn').hidden = mode !== 'sqlite' || Boolean(user);

    if (mode === 'sqlite') {
      dbBadge.textContent = 'Storage: studio server';
      dbBadge.classList.add('online');
      dbBadge.title = 'Connected to local SQLite database (data/scene-manager.db)';
      logDbTag.hidden = true;
    } else {
      dbBadge.textContent = 'Storage: this browser';
      dbBadge.classList.remove('online');
      dbBadge.title = 'Offline browser storage — run "npm start" for SQLite DB & multi-account server';
      logDbTag.hidden = false;
    }

    const avatarEl = $('#accountAvatar');
    const nameEl = $('#accountName');
    $('.studio-menu > summary').setAttribute('aria-description', user ? `Signed in as ${user.displayName || user.username}` : 'Signed out · read-only guest preview');
    if (user) {
      const initial = (user.displayName || user.username || '?').trim().charAt(0).toUpperCase();
      avatarEl.dataset.initial = initial;
      avatarEl.style.background = user.avatarColor || 'var(--accent)';
      nameEl.textContent = user.displayName;
      $('#accountBtn').dataset.signedIn = 'true';
      renderAccountRole(user, getActivePerms().role);
      $('#accountBtn').title = `${user.displayName} (@${user.username}) · ${user.role}`;
    } else {
      avatarEl.dataset.initial = '?';
      avatarEl.style.background = 'var(--muted)';
      nameEl.textContent = 'Guest';
      $('#menuAccountName').textContent = 'Sign in';
      $('#accountRole').textContent = '';
      $('#accountBtn').dataset.signedIn = 'false';
      $('#accountBtn').title = 'Read-only guest preview. Sign in to edit.';
    }
  }

  function showLogCount(count) {
    $('#topLogCount').textContent = count > 99 ? '99+' : String(count);
    $('#openLogBtn').title = 'Studio editing log (L), ' + count + ' entries';
  }

  async function refreshLogCount() {
    try {
      const res = await api.queryLogs({ limit: 1 });
      showLogCount(res.total || 0);
    } catch (_) {
      // ignore
    }
  }

  function getLogFilters() {
    const scope = $('#logScopeSelect').value;
    const ep = getActiveEpisode();
    return {
      seriesId: scope === 'series' || scope === 'episode' ? project.id : undefined,
      episodeId: scope === 'episode' && ep ? ep.id : undefined,
      userId: $('#logUserSelect').value || undefined,
      category: $('#logCategorySelect').value || 'all',
      q: $('#logSearchInput').value.trim() || undefined,
      limit: 160
    };
  }

  function showDrawer(drawer, triggers) {
    if (drawer.open) return;
    if (document.activeElement === document.body || document.activeElement?.matches('main') || !document.activeElement?.getClientRects().length) {
      for (const trigger of triggers) {
        trigger.focus({preventScroll: true});
        if (document.activeElement === trigger) break;
      }
    }
    drawer.showModal();
  }

  function openLogDrawer() {
    closeVcsDrawer();
    closePermDrawer();
    const logButton = $('#openLogBtn');
    const trigger = logButton.closest('details:not([open])')?.querySelector('summary') || logButton;
    if (!$('#logDrawer').open && trigger.getClientRects().length) trigger.focus({preventScroll:true});
    showDrawer($('#logDrawer'), [trigger]);
    populateLogUserFilter();
    renderLogDrawer();
  }

  function closeLogDrawer() {
    $('#logDrawer').close();
  }

  function populateLogUserFilter() {
    const sel = $('#logUserSelect');
    const current = sel.value;
    const accs = api.getAccounts();
    sel.innerHTML = `<option value="">All Accounts (${accs.length})</option>` +
      accs.map((a) => `<option value="${storage.escHtml(a.id)}" ${a.id === current ? 'selected' : ''}>${storage.escHtml(a.displayName)} (@${storage.escHtml(a.username)})</option>`).join('');
  }

  function logExcerpt(value, limit = 48) {
    const text = String(value ?? '').trim();
    if (!text) return '(empty)';
    if (text.length <= limit) return text;
    const prefix = text.slice(0, limit);
    const lastSpace = prefix.lastIndexOf(' ');
    return (lastSpace > limit * 0.65 ? prefix.slice(0, lastSpace) : prefix).trimEnd() + '…';
  }

  function formatLogDetailsChips(details) {
    if (!details || typeof details !== 'object') return '';
    const format = value => {
      if (value === null || value === undefined || value === '') return '∅';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    };
    const chip = (label, value) => {
      const full = storage.escHtml(value);
      const field = storage.escHtml(label);
      if (value.length <= 56) return `<span class="change-chip mono">${field}: ${full}</span>`;
      const preview = storage.escHtml(logExcerpt(value, 52));
      return `<details class="log-long-change"><summary class="change-chip mono">${field}: ${preview}</summary><p>${full}</p></details>`;
    };
    if (details.before !== undefined && details.after !== undefined) {
      if (details.field === 'status') return chip('Status', `${STATUS_NAMES[details.before] || format(details.before)} → ${STATUS_NAMES[details.after] || format(details.after)}`);
      return chip(details.field || 'Change', `${format(details.before)} → ${format(details.after)}`);
    }
    return Object.entries(details).filter(([, v]) => v != null && v !== '').slice(0, 4)
      .map(([k, v]) => chip(k, format(v))).join('');
  }

  async function renderLogDrawer() {
    const feedEl = $('#logFeedList');
    const statsEl = $('#logStatsBar');
    try {
      const filters = getLogFilters();
      const data = await api.queryLogs(filters);
      if (!filters.seriesId && !filters.userId && filters.category === 'all' && !filters.q) showLogCount(data.total);
      else refreshLogCount();
      const st = data.stats || { totalLogs: data.logs.length, activeUsers: 0, byCategory: {} };
      const byCat = st.byCategory || {};
      const timingCam = (byCat.timing || 0) + (byCat.camera || 0);

      statsEl.innerHTML = `
        <div class="log-stat-card"><strong class="mono">${st.totalLogs}</strong><span>${st.totalLogs === 1 ? 'Log entry' : 'Log entries'}</span></div>
        <div class="log-stat-card"><strong class="mono">${st.activeUsers}</strong><span>${st.activeUsers === 1 ? 'Contributor' : 'Contributors'}</span></div>
        <div class="log-stat-card"><strong class="mono">${byCat.sketch || 0}</strong><span>${byCat.sketch === 1 ? 'Sketch edit' : 'Sketch edits'}</span></div>
        <div class="log-stat-card"><strong class="mono">${timingCam}</strong><span>Timing &amp; Cam</span></div>
        <div class="log-stat-card"><strong class="mono">${byCat.vcs || 0}</strong><span>Branch / Rollback</span></div>
      `;

      if (!data.logs.length) {
        feedEl.innerHTML = '<div class="empty-state">No editing log entries match the current filters yet. Sketch a stroke, re-time a shot, or create a branch to see live entries!</div>';
        return;
      }

      const episodeShots = new Map();
      function shotLink(row) {
        if (!row.shotId || !row.shotCode) return '';
        const ep = library.series.find(series => series.id === row.seriesId)?.episodes.find(item => item.id === row.episodeId);
        const historical = storage.escHtml(row.shotCode);
        if (ep && !episodeShots.has(ep)) {
          episodeShots.set(ep, new Map(getAllShotsInEpisode(ep).map(entry => [entry.shot.id, entry])));
        }
        const live = episodeShots.get(ep)?.get(row.shotId);
        if (!live) return `<span class="historical-slate mono">${historical} · outside live cut</span>`;
        const label = live.code === row.shotCode ? historical : `${historical} → now ${live.code}`;
        return `<button class="log-shot-link mono" data-jump-log-series="${storage.escHtml(row.seriesId)}" data-jump-log-ep="${storage.escHtml(row.episodeId)}" data-jump-log-shot="${storage.escHtml(row.shotId)}" aria-label="Open ${storage.escHtml(live.code)} in Desk">${label}<span aria-hidden="true"> ↗</span></button>`;
      }

      feedEl.innerHTML = data.logs.map((row) => {
        const initial = (row.displayName || row.username || '?').trim().charAt(0).toUpperCase();
        const timeStr = new Date(row.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const relStr = vcs.formatRelativeTime(row.timestamp);
        const detailHtml = formatLogDetailsChips(row.details);
        let summary = row.action === 'account.seed' ? 'Created the studio and its first director account.' : row.summary;
        if (row.action === 'shot.theater_note') summary = summary.replace(/^Dropped theater note on /, 'Added screening note to ');
        if (row.details?.field === 'status') {
          const {before, after} = row.details;
          const oldSuffix = `${before} → ${after}`;
          if (summary.endsWith(oldSuffix)) summary = summary.slice(0, -oldSuffix.length) + `${STATUS_NAMES[before] || before} → ${STATUS_NAMES[after] || after}`;
        }
        return `
          <article class="log-row cat-${storage.escHtml(row.category)}">
            <span class="avatar-dot" aria-hidden="true" style="background:${row.avatarColor || 'var(--accent)'}">${storage.escHtml(initial)}</span>
            <div class="log-row-body">
              <div class="log-row-top">
                <div class="log-row-who">
                  <strong>${storage.escHtml(row.displayName)}</strong>
                  <span class="muted-meta mono">@${storage.escHtml(row.username)}</span>
                  ${row.userRole ? `<span class="log-role-tag">${storage.escHtml(row.userRole)}</span>` : ''}
                  <span class="log-cat-tag">${storage.escHtml(row.category)}</span>
                </div>
                <span class="tiny-val mono" title="${new Date(row.timestamp).toLocaleString()}">${timeStr} · ${relStr}</span>
              </div>
              <div class="log-row-summary">${storage.escHtml(summary)}</div>
              <div class="log-row-context">
                ${shotLink(row)}
                <span class="log-location">
                  ${row.branch ? `<span class="mono">⎇ ${storage.escHtml(row.branch)}</span>` : ''}
                  ${row.seriesTitle ? `<span>${storage.escHtml(row.seriesTitle)}</span>` : ''}
                  ${row.episodeTitle ? `<span>${storage.escHtml(row.episodeTitle)}</span>` : ''}
                </span>
              </div>
              ${detailHtml ? `<div class="log-detail-chips">${detailHtml}</div>` : ''}
            </div>
          </article>
        `;
      }).join('');
    } catch (err) {
      feedEl.innerHTML = `<div class="empty-state">Could not load editing log: ${storage.escHtml(err.message)}</div>`;
    }
  }

  function openAuthModal(forceAuthTab = null, noticeText = '') {
    const user = api.getUser();
    const mode = api.getMode();
    const errEl = $('#authError');
    const noticeEl = $('#authNotice');
    $('#previewStudioBtn').hidden = Boolean(user) || !stage || mode !== 'sqlite';
    const preview = $('#authPreview');
    const context = !$('#previewStudioBtn').hidden && project && findShotContext();
    const thumbnail = context && storage.previewPose(context.shot)?.thumb;
    preview.hidden = !thumbnail;
    const image = $('#authPreviewFrame');
    if (thumbnail) {
      image.src = thumbnail;
      image.alt = context.shot.action || context.shot.title;
      $('#authPreviewEpisode').textContent = getActiveEpisode().title;
      $('#authPreviewShot').textContent = context.code + ' · ' + context.shot.title;
    } else {
      image.removeAttribute('src');
      image.alt = '';
      $('#authPreviewEpisode').textContent = $('#authPreviewShot').textContent = '';
    }
    errEl.hidden = true;
    errEl.textContent = '';

    if (noticeText) {
      noticeEl.textContent = noticeText;
      noticeEl.hidden = false;
    } else if (!user && libraryNeedsSetup) {
      noticeEl.textContent = 'First sign-in sets up the studio with the storyboards saved on this device or the sample projects.';
      noticeEl.hidden = false;
    } else if (mode !== 'sqlite') {
      noticeEl.textContent = 'Running in browser offline mode. Run "npm start" in the project folder to enable SQLite DB persistence & multi-user studio accounts.';
      noticeEl.hidden = false;
    } else {
      noticeEl.hidden = true;
    }

    const showProfile = !!user && !forceAuthTab;
    $('#authFormsPanel').hidden = showProfile;
    $('#profilePanel').hidden = !showProfile;

    if (showProfile) {
      $('#authModalTitle').textContent = 'Studio Account & Profile';
      const initial = (user.displayName || user.username).trim().charAt(0).toUpperCase();
      $('#profileAvatarBig').textContent = initial;
      $('#profileAvatarBig').style.background = user.avatarColor || 'var(--accent)';
      $('#profileDisplayNameHero').textContent = user.displayName;
      $('#profileMetaHero').textContent = `@${user.username} · ${user.role}`;
      $('#profileDisplayNameInput').value = user.displayName;
      $('#profileRoleSelect').value = user.role || 'Director';
      selectedProfileColor = user.avatarColor || PROFILE_COLORS[0];
      renderProfileColorSwatches();

      const accs = api.getAccounts();
      $('#studioAccountsList').innerHTML = accs.map((a) => `
        <span class="studio-account-chip ${a.id === user.id ? 'is-self' : ''}">
          <span class="avatar-dot" style="width:16px;height:16px;font-size:9px;background:${a.avatarColor}">${storage.escHtml(a.displayName.charAt(0).toUpperCase())}</span>
          <span>${storage.escHtml(a.displayName)}</span>
          <span class="muted-meta mono">@${storage.escHtml(a.username)}</span>
        </span>
      `).join('');

      $('#switchAccountBtn').hidden = mode !== 'sqlite';
      $('#logoutBtn').hidden = mode !== 'sqlite';
    } else {
      $('#authModalTitle').textContent = forceAuthTab === 'register' ? 'Create Studio Account' : 'Sign in to your studio';
      setAuthTab(forceAuthTab === 'register' ? 'register' : 'login');
    }

    if (!$('#authModal').open) $('#authModal').showModal();
    if (!showProfile) $(forceAuthTab === 'register' ? '#regUsername' : '#loginUsername').focus();
  }

  function setAuthTab(tab) {
    for (const button of $$('.auth-tabs [role="tab"]')) {
      const active = button.dataset.authTab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    $('#authModalTitle').textContent = tab === 'register' ? 'Create a studio account' : 'Sign in to your studio';
    $('#loginPanel').hidden = tab !== 'login';
    $('#registerPanel').hidden = tab !== 'register';
    $('#authError').hidden = true;
    $('#loginPassword').removeAttribute('aria-invalid');
    $('#loginPassword').removeAttribute('aria-describedby');
  }

  function renderProfileColorSwatches() {
    $('#profileColorSwatches').innerHTML = PROFILE_COLORS.map((c, idx) => `
      <button type="button" class="color-swatch-btn ${c === selectedProfileColor ? 'active' : ''}" data-profile-color="${c}" style="background:${c}" aria-label="${COLOR_NAMES[idx]} avatar" aria-pressed="${c === selectedProfileColor}" title="${COLOR_NAMES[idx]}"></button>
    `).join('');
  }

  // ---------- PROJECT & EPISODE PERMISSIONS ----------

  function getActivePerms() {
    if (!project) return { role: 'owner', source: 'local', caps: { ...ROLE_PRESETS.owner } };
    const ep = project.episodes && project.episodes.length ? getActiveEpisode() : null;
    return api.getEffectivePerms(project.id, ep ? ep.id : null);
  }

  function getActiveSeriesPerms() {
    if (!project) return { role: 'owner', source: 'local', caps: { ...ROLE_PRESETS.owner } };
    return api.getEffectivePerms(project.id, null);
  }

  function applyPermissionLocks() {
    if (!project) return;
    const epPerms = getActivePerms();
    const sPerms = getActiveSeriesPerms();
    const caps = epPerms.caps;

    const badge = $('#topRoleBadge');
    badge.textContent = epPerms.role;
    badge.dataset.role = epPerms.role;
    renderAccountRole(api.getUser(), epPerms.role);
    $('#openPermBtn').title = `Your access: ${epPerms.role} (${epPerms.source}) — Click to view or manage permissions (A)`;

    if (stage) {
      stage.setPermissions(caps);
      syncBrushSummary();
      // Keep active tool UI synced if stage auto-switched Reviewer to redline
      $$('.tool-btn').forEach((b) => setPressed(b, b.dataset.tool === stage.tool));
    }

    // Drawing tools
    $$('.tool-btn').forEach((btn) => {
      const t = btn.dataset.tool;
      if (t === 'camera') btn.disabled = !caps.editShots;
      else if (t === 'redline') btn.disabled = !caps.redline;
      else if (t === 'eraser') btn.disabled = !(caps.sketch || caps.redline);
      else btn.disabled = !caps.sketch;
    });
    updateClearLayer();
    $('#refImageInput').disabled = !caps.sketch;
    $('#addPoseBtn').disabled = !caps.editShots;
    $('#dupPoseBtn').disabled = !caps.editShots;
    $('#resetCamBoxBtn').disabled = !caps.editShots;
    $('#quickAddShotBtn').disabled = !caps.editShots;

    $('#delPoseBtn').disabled = !caps.editShots || (getActiveShot()?.poses.length || 0) <= 1;

    // Top bar & scene controls
    $('#moveShotBtn').disabled = !caps.editShots || !getActiveShot();
    $('#showTitleInput').readOnly = !(sPerms.caps.editShots || sPerms.caps.manageAccess);
    $('#fpsToggleBtn').disabled = !(sPerms.caps.editShots || sPerms.caps.manageAccess);
    $('#addEpisodeBtn').disabled = !(sPerms.caps.editShots || sPerms.caps.manageAccess);
    $('#editEpisodeBtn').disabled = !(caps.editShots || caps.manageAccess);
    $('#addSceneBtn').disabled = !caps.editShots;
    $('#boardAddSceneBtn').disabled = !caps.editShots;

    // Inspector fields
    const editFields = [
      '#shotTitleInput', '#shotDurationInput', '#shotFramingSelect', '#shotAngleSelect',
      '#shotMoveSelect', '#shotActionInput', '#shotSpeakerInput', '#shotDeliveryInput',
      '#shotDialogueInput', '#shotSfxInput', '#shotTransitionSelect', '#shotTagsInput',
      '#shotContinuityInput', '#duplicateShotBtn', '#deleteShotBtn'
    ];
    editFields.forEach((sel) => {
      const el = $(sel);
      if (el) el.disabled = !caps.editShots;
    });
    $$('.nudge-btn').forEach((b) => { b.disabled = !caps.editShots; });
    updateHistoryControls();

    // Director Notes & Theater Drop Note allowed for redline OR editShots
    const canNote = caps.redline || caps.editShots;
    $('#shotNotesInput').disabled = !canNote;
    $('#theaterDropNoteBtn').disabled = !canNote;

    // Status approval control
    const statusSel = $('#shotStatusSelect');
    if (statusSel) {
      statusSel.disabled = !(caps.editShots || caps.approve || caps.redline);
      Array.from(statusSel.options).forEach((opt) => {
        opt.disabled = !canSetStatus(opt.value, caps);
      });
    }

    // VCS controls
    $('#quickCommitBtn').disabled = !caps.branch;
    $('#vcsCommitBtn').disabled = !caps.branch;
    $('#vcsCommitMsg').disabled = !caps.branch;
    $('#vcsCreateBranchBtn').disabled = !caps.branch;
    $('#vcsNewBranchName').disabled = !caps.branch;
  }

  function openPermDrawer() {
    closeVcsDrawer();
    closeLogDrawer();
    showDrawer($('#permDrawer'), [$('.studio-menu summary')]);
    renderPermDrawer();
  }

  function closePermDrawer() {
    $('#permDrawer').close();
  }

  function renderPermCapsCheckboxes() {
    const role = $('#permGrantRoleSelect').value;
    const preset = ROLE_PRESETS[role] || ROLE_PRESETS.viewer;
    const boxEl = $('#permGrantCapsCheckboxes');
    const overrides = [];

    boxEl.innerHTML = CAP_META.map(({ key, label }) => {
      const val = !!permDraftCaps[key];
      const isDiff = val !== !!preset[key];
      if (isDiff) overrides.push(`${val ? '+' : '−'}${label}`);
      return `
        <label class="cap-check-item ${isDiff ? 'is-override' : ''}">
          <input type="checkbox" data-cap-key="${key}" ${val ? 'checked' : ''} ${role === 'none' && key !== 'view' ? 'disabled' : ''}>
          <span>${label}</span>
        </label>
      `;
    }).join('');

    $('#permOverrideHint').textContent = overrides.length
      ? `Custom overrides: ${overrides.join(', ')}`
      : `Using standard "${role}" preset capabilities`;
  }

  function computeGrantOverridesFromDraft() {
    const role = $('#permGrantRoleSelect').value;
    const preset = ROLE_PRESETS[role] || ROLE_PRESETS.viewer;
    const overrides = {};
    CAP_META.forEach(({ key }) => {
      if (!!permDraftCaps[key] !== !!preset[key]) {
        overrides[key] = !!permDraftCaps[key];
      }
    });
    return overrides;
  }

  function syncRoleSelectToScope() {
    const scope = $('#permGrantScopeSelect').value;
    const roleSel = $('#permGrantRoleSelect');
    const noneOpt = roleSel.querySelector('option[value="none"]');
    if (noneOpt) noneOpt.hidden = scope === 'series';
    if (scope === 'series' && roleSel.value === 'none') {
      roleSel.value = 'viewer';
      permDraftCaps = { ...ROLE_PRESETS.viewer };
    }
    renderPermCapsCheckboxes();
  }

  async function renderPermDrawer() {
    const ep = getActiveEpisode();
    const epPerms = getActivePerms();
    const errEl = $('#permError');
    const noticeEl = $('#permNotice');
    errEl.hidden = true;

    $('#permDrawerTitle').textContent = `${project.title} — Access & Permissions`;
    $('#permPolicySeriesLabel').textContent = project.title;

    const selfPill = $('#permSelfRolePill');
    selfPill.textContent = `${epPerms.role} (${epPerms.source})`;
    selfPill.dataset.role = epPerms.role;

    $('#permSelfCaps').innerHTML = CAP_META.map(({ key, label }) => `
      <span class="cap-pill ${epPerms.caps[key] ? 'on' : ''}">${epPerms.caps[key] ? '✓' : '✕'} ${label}</span>
    `).join('');

    if (api.getMode() !== 'sqlite') {
      noticeEl.textContent = 'Running in offline browser mode (full local owner access). Start the SQLite server with "npm start" to assign multi-account project & episode permissions.';
      noticeEl.hidden = false;
      $('#permPolicyCard').hidden = true;
      $('#permAssignCard').hidden = true;
      $('#permSeriesGrantList').innerHTML = '<div class="empty-state">Requires SQLite studio server (npm start).</div>';
      $('#permEpisodeGrantList').innerHTML = '<div class="empty-state">Requires SQLite studio server (npm start).</div>';
      $('#permAdminSection').hidden = true;
      return;
    }

    try {
      const summary = await api.getSeriesAccess(project.id);
      currentPermSummary = summary;
      const canManage = summary.callerPerms && summary.callerPerms.caps.manageAccess;
      const me = api.getUser();

      if (!canManage) {
        noticeEl.textContent = `You have "${summary.callerPerms.role}" access on this project. Only Project Owners or Studio Admins can change permissions.`;
        noticeEl.hidden = false;
      } else {
        noticeEl.hidden = true;
      }

      // Policy card
      $('#permPolicyCard').hidden = false;
      $('#permVisibilitySelect').value = summary.policy.visibility;
      $('#permDefaultRoleSelect').value = summary.policy.defaultRole;
      $('#permDefaultRoleWrap').hidden = summary.policy.visibility === 'restricted';
      $('#permVisibilitySelect').disabled = !canManage;
      $('#permDefaultRoleSelect').disabled = !canManage;
      $('#savePolicyBtn').disabled = !canManage;

      // Assign form
      $('#permAssignCard').hidden = !canManage;
      if (canManage) {
        const userSel = $('#permGrantUserSelect');
        const prevU = userSel.value;
        userSel.innerHTML = summary.accounts.map((a) => `
          <option value="${storage.escHtml(a.id)}" ${a.id === prevU ? 'selected' : ''}>
            ${storage.escHtml(a.displayName)} (@${storage.escHtml(a.username)})${a.isStudioAdmin ? ' ★ Admin' : ''}
          </option>
        `).join('');

        const scopeSel = $('#permGrantScopeSelect');
        const prevScope = scopeSel.value;
        scopeSel.innerHTML = `<option value="series" ${prevScope === 'series' ? 'selected' : ''}>Whole Project (${storage.escHtml(project.title)})</option>` +
          project.episodes.map((e) => `
            <option value="${storage.escHtml(e.id)}" ${prevScope === e.id ? 'selected' : ''}>Episode: ${storage.escHtml(e.title)}</option>
          `).join('');
        syncRoleSelectToScope();
      }

      // Series grants list
      $('#permSeriesGrantCount').textContent = `${summary.seriesGrants.length} explicit`;
      $('#permSeriesGrantList').innerHTML = summary.seriesGrants.length
        ? summary.seriesGrants.map((g) => {
          const ovChips = Object.entries(g.overrides || {}).map(([k, v]) => {
            const label = (CAP_META.find((m) => m.key === k) || {}).label || k;
            return `<span class="change-chip mono">${v ? '+' : '−'}${storage.escHtml(label)}</span>`;
          }).join('');
          return `
            <div class="perm-row">
              <div class="perm-row-left">
                <span class="avatar-dot" style="background:${g.avatarColor}">${storage.escHtml(g.displayName.charAt(0).toUpperCase())}</span>
                <div class="perm-row-meta">
                  <div><strong>${storage.escHtml(g.displayName)}</strong> <span class="muted-meta mono">@${storage.escHtml(g.username)}</span></div>
                  <div class="log-detail-chips">${ovChips || '<span class="muted-meta">Standard role preset</span>'}</div>
                </div>
              </div>
              <div class="perm-row-right">
                <span class="role-badge mono" data-role="${storage.escHtml(g.role)}">${storage.escHtml(g.role)}</span>
                ${canManage ? `<button class="btn-chip" data-edit-grant-series="${storage.escHtml(g.userId)}">Edit</button>` : ''}
                ${canManage ? `<button class="btn-chip danger-text" data-revoke-series-user="${storage.escHtml(g.userId)}">Remove</button>` : ''}
              </div>
            </div>
          `;
        }).join('')
        : '<div class="empty-state">No explicit project grants yet — studio accounts follow the Project Visibility policy above.</div>';

      // Episode overrides list
      const epTitleMap = new Map(project.episodes.map((e) => [e.id, e.title]));
      $('#permEpisodeGrantCount').textContent = `${summary.episodeGrants.length} overrides`;
      $('#permEpisodeGrantList').innerHTML = summary.episodeGrants.length
        ? summary.episodeGrants.map((g) => {
          const epTitle = epTitleMap.get(g.episodeId) || g.episodeId;
          const ovChips = Object.entries(g.overrides || {}).map(([k, v]) => {
            const label = (CAP_META.find((m) => m.key === k) || {}).label || k;
            return `<span class="change-chip mono">${v ? '+' : '−'}${storage.escHtml(label)}</span>`;
          }).join('');
          return `
            <div class="perm-row">
              <div class="perm-row-left">
                <span class="avatar-dot" style="background:${g.avatarColor}">${storage.escHtml(g.displayName.charAt(0).toUpperCase())}</span>
                <div class="perm-row-meta">
                  <div><strong>${storage.escHtml(g.displayName)}</strong> <span class="muted-meta mono">@${storage.escHtml(g.username)}</span> · <span style="color:var(--accent)">${storage.escHtml(epTitle)}</span></div>
                  <div class="log-detail-chips">${ovChips || '<span class="muted-meta">Episode role override</span>'}</div>
                </div>
              </div>
              <div class="perm-row-right">
                <span class="role-badge mono" data-role="${storage.escHtml(g.role)}">${storage.escHtml(g.role === 'none' ? 'No Access' : g.role)}</span>
                ${canManage ? `<button class="btn-chip" data-edit-grant-ep="${storage.escHtml(g.episodeId)}" data-edit-grant-user="${storage.escHtml(g.userId)}">Edit</button>` : ''}
                ${canManage ? `<button class="btn-chip danger-text" data-revoke-ep="${storage.escHtml(g.episodeId)}" data-revoke-user="${storage.escHtml(g.userId)}">Remove</button>` : ''}
              </div>
            </div>
          `;
        }).join('')
        : '<div class="empty-state">No episode-specific overrides — episodes inherit from Project grants.</div>';

      // Studio admins section
      const showAdmins = !!(me && me.isStudioAdmin);
      $('#permAdminSection').hidden = !showAdmins;
      if (showAdmins) {
        const soleAdmin = summary.accounts.filter(a => a.isStudioAdmin).length === 1;
        $('#permAdminList').innerHTML = summary.accounts.map((a) => `
          <div class="perm-row">
            <div class="perm-row-left">
              <span class="avatar-dot" style="background:${a.avatarColor}">${storage.escHtml(a.displayName.charAt(0).toUpperCase())}</span>
              <div class="perm-row-meta">
                <div><strong>${storage.escHtml(a.displayName)}</strong> <span class="muted-meta mono">@${storage.escHtml(a.username)}</span> · <span class="muted-meta">${storage.escHtml(a.role)}</span></div>
              </div>
            </div>
            <div class="perm-row-right">
              ${a.isStudioAdmin ? '<span class="role-badge mono" data-role="owner">Studio Admin</span>' : '<span class="muted-meta">Member</span>'}
              <button class="btn-chip ${a.isStudioAdmin ? 'danger-text' : ''}" ${soleAdmin && a.isStudioAdmin ? 'disabled aria-describedby="adminMinimum"' : ''} data-toggle-admin-user="${storage.escHtml(a.id)}" data-next-admin="${a.isStudioAdmin ? '0' : '1'}">
                ${a.isStudioAdmin ? 'Demote' : 'Make Admin'}
              </button>
            </div>
          </div>
        `).join('');
      }
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  }

  function setActiveSeries(seriesId) {
    const available = library.series.filter(series => series.episodes?.length);
    const found = available.find(series => series.id === seriesId) || available[0];
    library.activeSeriesId = found.id;
    project = found;
    if (!project.fps) project.fps = 24;
    for (const ep of project.episodes || []) slates.reconcile(ep);
    vcs.seedDemoVcsIfNeeded(project);
    (project.episodes || []).forEach((ep) => vcs.ensureEpisodeVcs(ep));
  }

  // ---------- VERSION CONTROL UI ----------

  function renderVcsTopBar() {
    if (!project) return;
    const ep = getActiveEpisode();
    if (!ep) return;
    const epVcs = vcs.ensureEpisodeVcs(ep);
    const branch = epVcs.branches[epVcs.currentBranch];
    const dirty = vcs.isDirty(ep);

    $('#topBranchName').textContent = branch ? branch.name : 'main';
    const branchName = branch?.name || 'main';
    $('#compactCutName').textContent = branchName;
    $('#topBranchName').title = $('#compactCutName').title = `Current cut: ${branchName}`;
    $('#compactCutState').setAttribute('aria-label', `Versions ${branchName}, open version history`);
    $('#drawingBranch').textContent = branchName;
    const messages = {
      ready: 'Ready', saving: 'Saving…', failed: 'Save failed',
      saved: dirty ? 'Edits saved' : 'Up to date',
      local: 'Saved on this device'
    };
    const preview = api.getMode() === 'sqlite' && !api.getUser();
    showSaveState(preview ? 'Read-only preview' : messages[savePhase]);
    $('.save-indicator').classList.toggle('read-only', preview);
    $('#saveMessage').classList.toggle('draft-state', dirty && !preview);
    let help = 'This cut matches its latest snapshot.';
    if (dirty) help = 'A snapshot keeps this version in cut history.';
    if (savePhase === 'saved' && dirty) help = 'Edits are saved to the studio. Open Version history to save a named snapshot.';
    if (savePhase === 'local') help = 'This version is saved on this device.';
    if (savePhase === 'failed') help = 'Saving failed. Check the connection to the studio.';
    if (savePhase === 'saving') help = 'Saving edits to the draft.';
    if (preview) help = 'Read-only preview of this cut.';
    $('#cutSaveHelp').textContent = help;
    $('#branchQuickBtn').title = `Version history (H). ${help}`;
    $('#compactCutState').title = `Open version history for ${branchName}. ${help}`;
    $('#drawingCut').title = $('#branchQuickBtn').title;
    $('#branchQuickBtn').classList.toggle('dirty', dirty);
  }

  function openVcsDrawer(focusCommitInput = false) {
    $('#snapshotFeedback').textContent = '';
    if (player && player.isPlaying) player.pause();
    if (!$('#vcsDrawer').open) {
      $('#vcsDrawer').classList.remove('inspecting-snapshot');
      showDrawer($('#vcsDrawer'), [$('#branchQuickBtn'), $('#compactCutState'), $('.project-menu summary')]);
    }
    const ep = getActiveEpisode();
    const head = vcs.getHeadCommit(ep);
    selectedVcsCommitId = head ? head.id : null;
    renderVcsDrawer();
    if (focusCommitInput) {
      setTimeout(() => $('#vcsCommitMsg').focus(), 20);
    }
  }

  function closeVcsDrawer() {
    $('#vcsDrawer').close();
  }

  function renderVcsDrawer() {
    const ep = getActiveEpisode();
    const epVcs = vcs.ensureEpisodeVcs(ep);
    const activeBranch = epVcs.branches[epVcs.currentBranch];
    const workDiff = vcs.getWorkingDiff(ep);
    const history = vcs.getCommitHistory(ep);

    $('#vcsEpisodeTitle').textContent = ep.title;
    $('#vcsActiveDot').style.background = activeBranch.color;
    $('#vcsActiveBranchLabel').textContent = activeBranch.name;

    const sumEl = $('#vcsWorkingSummary');
    $('#snapshotHelp').hidden = !workDiff.hasChanges;
    if (workDiff.hasChanges) {
      const parts = [];
      if (workDiff.added.length) parts.push(`+${workDiff.added.length} added`);
      if (workDiff.removed.length) parts.push(`−${workDiff.removed.length} removed`);
      if (workDiff.modified.length) parts.push(`~${workDiff.modified.length} modified`);
      if (!parts.length) parts.push('Metadata edited');
      if (workDiff.runtimeDelta !== 0) {
        parts.push(`${workDiff.runtimeDelta > 0 ? '+' : ''}${workDiff.runtimeDelta.toFixed(1)}s`);
      }
      sumEl.textContent = 'Since latest snapshot · ' + parts.join(' · ');
      sumEl.className = 'vcs-status-chip dirty';
    } else {
      sumEl.textContent = 'Clean — matches latest snapshot';
      sumEl.className = 'vcs-status-chip';
    }

    const discard = $('#vcsDiscardBtn');
    discard.hidden = !workDiff.hasChanges;
    discard.disabled = !workDiff.hasChanges || !getActivePerms().caps.branch;

    // Branches list
    const canPublish = getActivePerms().caps.publishCut;
    const branchListEl = $('#vcsBranchList');
    branchListEl.innerHTML = Object.values(epVcs.branches).map((b) => {
      const isActive = b.name === epVcs.currentBranch;
      const headCommit = epVcs.commits[b.headId];
      const hasStash = !!epVcs.workingTrees[b.name];
      const seconds = isActive ? workDiff.targetStats.runtime : headCommit?.stats.runtime || 0;
      const runtime = `${seconds.toFixed(1)}s · ${isActive ? 'live' : 'snapshot'}`;
      return `
        <div class="vcs-branch-card ${isActive ? 'active' : ''}">
          <button class="vcs-branch-switch" aria-current="${isActive}" data-switch-branch="${storage.escHtml(b.name)}" title="Switch to ${storage.escHtml(b.name)}">
            <span class="branch-dot" style="background:${b.color}"></span>
            <span class="mono">${storage.escHtml(b.name)}</span>
          </button>
          <span class="tiny-val mono">${runtime}</span>
          ${hasStash ? '<span class="vcs-stash-pill" title="Has stashed unsaved edits">draft</span>' : ''}
          ${b.name !== 'main' && canPublish ? `<div class="branch-actions">
            <button class="vcs-mini-act" data-promote-branch="${storage.escHtml(b.name)}" aria-label="Merge ${storage.escHtml(b.name)} into main" title="Merge this branch cut into main">Merge</button>
            ${!isActive ? `<button class="vcs-mini-act danger-text" data-delete-branch="${storage.escHtml(b.name)}" aria-label="Delete branch ${storage.escHtml(b.name)}" title="Delete branch">Delete</button>` : ''}
          </div>` : ''}
        </div>
      `;
    }).join('');

    // History timeline
    $('#vcsCommitCount').textContent = `${history.length} snapshot${history.length === 1 ? '' : 's'}`;
    if (!selectedVcsCommitId || !epVcs.commits[selectedVcsCommitId]) {
      selectedVcsCommitId = history[0] ? history[0].id : null;
    }

    const histEl = $('#vcsHistoryList');
    histEl.innerHTML = history.map((c, idx) => {
      const isSelected = c.id === selectedVcsCommitId;
      const refTags = c.heads.map((h) => `<span class="vcs-ref-tag mono" style="background:${h.color}">${storage.escHtml(h.name)}</span>`).join('');
      return `
        <button class="vcs-commit-item ${isSelected ? 'selected' : ''} ${c.inActiveLineage ? '' : 'off-lineage'}" aria-current="${isSelected}" aria-description="Inspect snapshot changes" data-select-commit="${c.id}">
          <div class="vcs-rail">
            <span class="vcs-node ${c.isCurrentHead ? 'is-head' : ''}" style="border-color:${c.color};${c.isCurrentHead ? `background:${c.color};` : ''}"></span>
            ${idx < history.length - 1 ? '<span class="vcs-rail-line"></span>' : ''}
          </div>
          <div class="vcs-commit-content">
            <div class="vcs-commit-msg">${storage.escHtml(c.message)}</div>
            <div class="vcs-commit-meta">
              ${refTags}
              <span class="mono">${c.stats.activeShots} shots · ${c.stats.runtime.toFixed(1)}s</span>
              <span>${vcs.formatRelativeTime(c.timestamp)}</span>
            </div>
          </div>
          <span class="snapshot-chevron" aria-hidden="true">›</span>
        </button>
      `;
    }).join('');

    renderVcsCommitDetail();
  }

  function renderVcsCommitDetail() {
    const ep = getActiveEpisode();
    const epVcs = vcs.ensureEpisodeVcs(ep);
    const detailEl = $('#vcsCommitDetail');
    const commit = selectedVcsCommitId ? epVcs.commits[selectedVcsCommitId] : null;

    setPressed($('#vcsDiffParentBtn'), vcsDiffMode === 'parent');
    setPressed($('#vcsDiffLiveBtn'), vcsDiffMode === 'live');

    if (!commit) {
      detailEl.innerHTML = '<div class="empty-state">Select a snapshot to inspect changes, branch, or rollback.</div>';
      return;
    }

    const isHead = epVcs.branches[epVcs.currentBranch]?.headId === commit.id;
    const canRestore = getActivePerms().caps.publishCut && (!isHead || vcs.getWorkingDiff(ep).hasChanges);
    let diff;
    let diffSubtitle;

    if (vcsDiffMode === 'live') {
      const livePacked = vcs.packEpisodeState(ep, epVcs.blobs);
      diff = vcs.computeDiff(epVcs.blobs, commit.snapshot, livePacked);
      diffSubtitle = `Changes from this snapshot → your current live cut (${epVcs.currentBranch})`;
    } else {
      const parent = commit.parentId ? epVcs.commits[commit.parentId] : null;
      const base = parent ? parent.snapshot : { title: '', intent: '', scenes: [] };
      diff = vcs.computeDiff(epVcs.blobs, base, commit.snapshot);
      diffSubtitle = parent
        ? `Changes introduced vs parent "${parent.message}"`
        : 'Initial baseline snapshot (all shots created)';
    }

    const describeChange = (change) => change.replace(/^Status → (.+)$/, (label, status) => `Status → ${STATUS_NAMES[status] || status}`);
    const deltaSign = diff.runtimeDelta > 0 ? '+' : '';
    const diffCards = [];
    const liveSlates = new Map(getAllShotsInEpisode(ep).map(({shot, code}) => [shot.id, code]));
    function slateContext(sh) {
      const live = liveSlates.get(sh.id);
      const labels = [];
      if (sh.previousCode && sh.previousCode !== sh.code) {
        labels.push(`${vcsDiffMode === 'live' ? 'Snapshot' : 'Parent'} ${sh.previousCode}`);
      }
      if (!live) labels.push('Outside live cut');
      else if (live !== sh.code) labels.push(`Live ${live}`);
      return labels.length ? `<div class="slate-context mono">${labels.join(' · ')}</div>` : '';
    }

    diff.added.forEach((sh) => {
      diffCards.push(`
        <div class="vcs-diff-card add">
          <img class="vcs-diff-thumb" src="${sh.thumb || ''}" alt="${storage.escHtml(sh.title)}">
          <div class="vcs-diff-info">
            <div><strong class="mono" style="color:var(--green)">+ ${sh.code}</strong> <strong>${storage.escHtml(sh.title)}</strong></div>
            ${slateContext(sh)}
            <div class="vcs-diff-chips"><span class="change-chip">Added (${Number(sh.duration).toFixed(1)}s)</span></div>
          </div>
        </div>
      `);
    });

    diff.modified.forEach((sh) => {
      diffCards.push(`
        <div class="vcs-diff-card mod">
          <img class="vcs-diff-thumb" src="${sh.thumb || ''}" alt="${storage.escHtml(sh.title)}">
          <div class="vcs-diff-info">
            <div><strong class="mono" style="color:var(--accent)">~ ${sh.code}</strong> <strong>${storage.escHtml(sh.title)}</strong></div>
            ${slateContext(sh)}
            <div class="vcs-diff-chips">${sh.changes.map((ch) => `<span class="change-chip">${storage.escHtml(describeChange(ch))}</span>`).join('')}</div>
          </div>
        </div>
      `);
    });

    diff.removed.forEach((sh) => {
      diffCards.push(`
        <div class="vcs-diff-card rem">
          <img class="vcs-diff-thumb" src="${sh.thumb || ''}" alt="${storage.escHtml(sh.title)}">
          <div class="vcs-diff-info">
            <div><strong class="mono" style="color:var(--red)">− ${sh.code}</strong> <strong>${storage.escHtml(sh.title)}</strong></div>
            ${slateContext(sh)}
            <div class="vcs-diff-chips"><span class="change-chip">Removed (${Number(sh.duration).toFixed(1)}s)</span></div>
          </div>
        </div>
      `);
    });

    detailEl.innerHTML = `
      <div class="vcs-detail-banner">
        <div>
          <span class="eyebrow mono">${storage.escHtml(commit.branch)} · ${commit.id.slice(0, 10)} · ${new Date(commit.timestamp).toLocaleString()}</span>
          <h4>${storage.escHtml(commit.message)}</h4>
          <div class="muted-meta mono">${commit.stats.scenes} scenes · ${commit.stats.activeShots}/${commit.stats.shots} active shots · ${commit.stats.runtime.toFixed(1)}s</div>
        </div>
        <div class="vcs-detail-actions">
          <button class="btn-ghost" data-rollback-commit="${commit.id}" ${canRestore ? '' : 'disabled'} title="${getActivePerms().caps.publishCut ? 'Restore current branch to this snapshot' : 'Requires Publish Cut permission'}">
            ↶ Rollback Here
          </button>
          <button class="btn-ghost" data-branch-from-commit="${commit.id}" ${getActivePerms().caps.branch ? '' : 'disabled'} title="${getActivePerms().caps.branch ? 'Create a new alternate cut branch starting from this snapshot' : 'Requires Branch permission'}">
            ⎇ Branch From Here
          </button>
          ${isHead ? '<span class="snapshot-caption">Latest on this branch</span>' : ''}
        </div>
      </div>

      <div class="muted-meta">${storage.escHtml(diffSubtitle)}</div>

      <div class="vcs-diff-summary mono">
        ${diff.added.length ? `<span class="diff-pill add">+${diff.added.length} added</span>` : ''}
        ${diff.modified.length ? `<span class="diff-pill mod">~${diff.modified.length} modified</span>` : ''}
        ${diff.removed.length ? `<span class="diff-pill rem">−${diff.removed.length} removed</span>` : ''}
        ${diff.unchangedCount ? `<span class="diff-pill same">${diff.unchangedCount} unchanged</span>` : ''}
        ${Math.abs(diff.runtimeDelta) >= 0.05 ? `<span class="diff-pill same">Δ ${deltaSign}${diff.runtimeDelta.toFixed(1)}s</span>` : ''}
      </div>

      <div class="vcs-diff-list">
        ${diffCards.length ? diffCards.join('') : '<div class="empty-state">No shot-level differences.</div>'}
      </div>
    `;
  }

  // ---------- RENDERERS ----------

  let searchSeriesId, searchEpisodeId;
  function renderTopBar() {
    if (searchSeriesId !== project.id || searchEpisodeId !== project.activeEpisodeId) {
      $('#shotSearchInput').value = '';
      $('#keepShotSearch').checked = false;
      $('#keepSearchLabel').hidden = $('#clearDeskSearch').hidden = true;
      $('#boardStatusFilter').value = 'all';
      $('#noteChangeReceipt').hidden = true;
      lastScreeningNoteShot = null;
      searchSeriesId = project.id;
      searchEpisodeId = project.activeEpisodeId;
    }
    $('#projectName').textContent = project.title || 'Untitled project';
    const episodeName = $('#episodeName');
    const title = String(getActiveEpisode().title || 'Untitled episode');
    const prefix = title.match(/^(Ep(?:isode)?\.?\s+\d+\s*[–—-]\s*)(?=\S)/i);
    episodeName.textContent = title;
    if (prefix) {
      const number = document.createElement('span');
      number.className = 'episode-prefix';
      number.textContent = prefix[0];
      episodeName.replaceChildren(number, title.slice(prefix[0].length));
    }
    $('.project-menu summary').title = `Switch project or episode · ${$('#projectName').textContent} / ${$('#episodeName').textContent}`;
    $('#showTitleInput').value = project.title;

    const seriesSelect = $('#seriesSelect');
    seriesSelect.innerHTML = library.series.filter(series => series.episodes?.length)
      .map((s) => `<option value="${s.id}" ${s.id === project.id ? 'selected' : ''}>${storage.escHtml(s.title)}</option>`)
      .join('');

    const ep = getActiveEpisode();

    const epSelect = $('#episodeSelect');
    epSelect.innerHTML = project.episodes
      .map((e) => `<option value="${e.id}" ${e.id === ep.id ? 'selected' : ''}>${storage.escHtml(e.title)}</option>`)
      .join('');

    const totalSec = getAllShotsInEpisode(ep)
      .filter((x) => x.shot.status !== 'cut')
      .reduce((sum, x) => sum + (Number(x.shot.duration) || 0), 0);

    const runtimeLabel = `${Number(totalSec.toFixed(1))}s`;
    $('#runtimeDisplay').textContent = runtimeLabel;
    $('#compactProjectTiming').textContent = `Runtime ${runtimeLabel}`;
    $('#fpsToggleBtn').textContent = `${project.fps} fps`;
    const nextFps = project.fps === 24 ? 12 : 24;
    $('#fpsToggleBtn').setAttribute('aria-label', `${project.fps} fps. Switch to ${nextFps} frames per second`);
    $('#fpsToggleBtn').title = `Switch project frame rate to ${nextFps} fps`;
    renderVcsTopBar();
    applyPermissionLocks();
  }

  function updateRailScrollCue() {
    const list = $('#sceneList');
    list.classList.toggle('scrolled', list.scrollTop > 1);
    const shots = list.querySelectorAll('.shot-tree-item');
    const last = shots[shots.length - 1];
    const button = $('#moreRailShots');
    // A small tolerance accommodates fractional pixels at browser zoom levels.
    button.hidden = !last || !list.clientHeight || last.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1;
  }

  function renderSceneTree() {
    const ep = getActiveEpisode();
    const activeShot = getActiveShot();
    const container = $('#sceneList');
    const editShots = getActivePerms().caps.editShots;

    let activeCount = 0;
    const totalShots = ep.scenes.reduce((sum, scene) => sum + scene.shots.length, 0);
    let notesCount = 0;
    const query = shotSearchQuery();
    const filter = $('#boardStatusFilter').value;
    const filtered = Boolean(query) || filter !== 'all';
    const pattern = searchPattern(query);
    container.classList.toggle('search-results', filtered);
    let groups = ep.scenes.map((scene, si) => ({scene, si, entries: sceneSearchResults(scene, si, pattern, filter)}));
    const matches = groups.reduce((sum, group) => sum + group.entries.length, 0);
    if (pattern) {
      const ranked = groups.flatMap(({scene, si, entries}) => entries.map(entry => ({scene, si, entry})));
      ranked.sort((a, b) => a.entry.match.rank - b.entry.match.rank);
      groups = [];
      for (const {scene, si, entry} of ranked) {
        if (groups.at(-1)?.scene !== scene) groups.push({scene, si, entries: []});
        groups.at(-1).entries.push(entry);
      }
    }
    container.innerHTML = groups.map(({scene, si, entries}) => {
      if (filtered && !entries.length) return '';
      const sceneDur = shotRuntime(scene.shots);
      const shotsHtml = entries.map(({shot, shi, match}) => {
        const thumb = filtered && storage.previewPose(shot)?.thumb;
        if (shot.status !== 'cut') activeCount++;
        if (shot.notes?.trim()) notesCount++;
        const code = slates.display(shot, si, shi);
        const isActive = activeShot && activeShot.id === shot.id;
        return `
          <button class="shot-tree-item ${isActive ? 'active' : ''} ${shot.status === 'cut' ? 'is-cut' : ''}" aria-current="${isActive}" data-select-shot="${shot.id}" title="${storage.escHtml(shot.title)} · ${STATUS_NAMES[shot.status] || 'Rough'}">
            ${filtered ? `<img class="find-shot-frame" alt="" loading="lazy" ${thumb ? `src="${storage.escHtml(thumb)}"` : 'hidden'}>` : ''}
            <span aria-hidden="true" class="status-dot ${shot.status || 'rough'}"></span>
            <span class="shot-tree-title"><span class="rail-shot-name">${highlightText(shot.title, pattern)}</span><small class="rail-shot-meta"><span><span class="mono">${highlightText(code, pattern)}</span> · <span class="rail-status">${STATUS_NAMES[shot.status] || 'Rough'}</span></span><span class="open-shot-label" aria-hidden="true">Open</span></small>${searchExcerpt(match, pattern)}</span>
            <span class="shot-tree-dur mono">${Number(shot.duration).toFixed(1)}s</span>
          </button>
        `;
      }).join('');

      const sceneActions = `<div class="scene-rail-meta"><span class="scene-runtime mono">${storage.escHtml(scene.slate)} · ${sceneDur.toFixed(1)}s${filtered ? ' full scene' : ''}</span>
        <button class="scene-edit" data-edit-scene="${scene.id}" aria-haspopup="dialog" aria-label="Edit scene: ${storage.escHtml(scene.title)}" ${editShots ? '' : 'disabled'}>Edit</button>
        <button class="scene-add" ${editShots ? '' : 'disabled'} data-add-shot-scene="${scene.id}" aria-label="Add shot to ${storage.escHtml(scene.title)}">+ Shot</button>
      </div>`;
      if (filtered) {
        return `<div class="scene-group" data-scene-id="${scene.id}">
          <details class="search-scene"><summary><h3 class="search-scene-heading">${storage.escHtml(scene.title)}</h3><span class="search-actions-label">Actions</span></summary>${sceneActions}</details>
          ${shotsHtml}
        </div>`;
      }
      return `
        <div class="scene-group" data-scene-id="${scene.id}">
          <div class="scene-group-head">
            <h3 class="scene-rail-title">${storage.escHtml(scene.title)}</h3>
            ${sceneActions}
          </div>
          ${shotsHtml}
        </div>
      `;
    }).join('');

    const count = $('#deskSearchCount');
    const resultCount = filtered ? `${matches} of ${totalShots} shots match` : '';
    if (count.textContent !== resultCount) count.textContent = resultCount;
    if (filtered && !matches) container.innerHTML = '<p class="empty-state">No matching shots</p>';
    const noteCount = `${notesCount} ${notesCount === 1 ? 'note' : 'notes'}`;
    $('#episodeStats').textContent = filtered
      ? `${matches} shown · ${activeCount} in cut · ${noteCount}`
      : `${ep.scenes.length} ${ep.scenes.length === 1 ? 'scene' : 'scenes'} · ${activeCount}/${totalShots} in cut · ${noteCount}`;
    updateRailScrollCue();
  }

  function renderPoseStrip() {
    const shot = getActiveShot();
    const listEl = $('#poseList');
    if (!shot) {
      listEl.innerHTML = '';
      return;
    }
    const activeIdx = shot.activePoseIndex || 0;
    listEl.innerHTML = shot.poses.map((pose, idx) => `
      <button class="pose-thumb-btn ${idx === activeIdx ? 'active' : ''}" aria-pressed="${idx === activeIdx}" aria-label="${storage.escHtml(pose.label || `Pose ${idx + 1}`)}" data-select-pose="${idx}" title="${storage.escHtml(pose.label || `Pose ${idx + 1}`)}">
        <img src="${pose.thumb || ''}" alt="">
        <span class="pose-badge">${storage.escHtml(pose.label || `Pose ${idx + 1}`)}</span>
      </button>
    `).join('');

    const selected = listEl.querySelector('.active');
    if (selected && (listEl.scrollWidth > listEl.clientWidth || listEl.scrollHeight > listEl.clientHeight)) {
      const pose = selected.getBoundingClientRect();
      const strip = listEl.getBoundingClientRect();
      if (pose.right > strip.right) listEl.scrollLeft += pose.right - strip.right;
      else if (pose.left < strip.left) listEl.scrollLeft += pose.left - strip.left;
      if (pose.bottom > strip.bottom) listEl.scrollTop += pose.bottom - strip.bottom;
      else if (pose.top < strip.top) listEl.scrollTop += pose.top - strip.top;
    }
    $('#delPoseBtn').disabled = !getActivePerms().caps.editShots || shot.poses.length <= 1;
  }

  function renderStageMeta() {
    const ctx = findShotContext();
    $('#activeSceneLabel').textContent = ctx ? ctx.scene.title : 'Sketch stage';
    $('#activeShotTitle').textContent = ctx ? ctx.shot.title : 'No shot selected';
    $('#activeShotStatus').dataset.status = ctx?.shot.status || 'rough';
    $('#activeShotStatus').textContent = ctx ? STATUS_NAMES[ctx.shot.status] || 'Rough' : '';
    syncBrushSummary();
    const artwork = $('#canvasStack');
    const action = ctx?.shot.action?.trim();
    const dialogue = ctx?.shot.dialogue?.trim();
    const sound = ctx?.shot.sfx?.trim() || '';
    $('#stageBriefSound').hidden = !sound;
    $('#stageBriefSound').lastElementChild.textContent = sound;
    $('#stageScriptBrief').hidden = !action && !dialogue && !sound;
    const add = $('#quickAddShotBtn');
    $('#insertShotLabel').textContent = ctx ? ' after ' + ctx.code : '';
    add.title = ctx ? 'Insert a shot after ' + ctx.code + ', ' + ctx.shot.title + ' (N)' : 'Insert a shot (N)';
    add.setAttribute('aria-description', add.title.replace(' (N)', ''));
    $('#openBriefScript').hidden = !ctx;
    $('#stageBriefAction').textContent = action || '';
    $('#stageBriefDialogue').textContent = dialogue ? `${ctx.shot.speaker || 'Voice'}: ${dialogue}` : '';
    artwork.setAttribute('aria-label', ctx ? `${ctx.code}, ${ctx.shot.title}. ${ctx.shot.action || ''}`.trim() : 'Empty storyboard');
    if (!ctx) {
      artwork.removeAttribute('aria-description');
      $('#stageSlate').textContent = 'No shot selected';
      $('#stageShotDetails').textContent = '';
      $('#stagePoseNumber').textContent = '';
      $('#stageShotTag').removeAttribute('title');
      return;
    }
    const { shot, code } = ctx;
    const poseNum = (shot.activePoseIndex || 0) + 1;
    artwork.setAttribute('aria-description', `Pose ${poseNum} of ${shot.poses.length}. ${shot.framing}, ${shot.cameraMove}. ${Number(shot.duration).toFixed(1)} seconds.`);
    const poseLabel = shot.poses.length > 1 ? ` · POSE ${poseNum}/${shot.poses.length}` : '';
    const details = ` · ${shot.framing} · ${shot.cameraMove} · ${Number(shot.duration).toFixed(1)}s`;
    $('#stageSlate').textContent = code;
    $('#stageShotDetails').textContent = details;
    $('#stagePoseNumber').textContent = poseLabel;
    $('#stageShotTag').title = code + details + poseLabel;
  }

  function notePurpose(shot) {
    return shot.status === 'notes' ? 'Review requested' : 'For reference';
  }

  function dialogueOverrun(estimate, duration) {
    return estimate > duration + 0.15 ? (estimate - duration).toFixed(1) : '';
  }

  function shotDialogueOverrun(shot) {
    return dialogueOverrun(estimateDialogueSeconds(shot.dialogue), Number(shot.duration) || 0);
  }

  function updatePhoneSheetBadge(shot, excess = shotDialogueOverrun(shot)) {
    const badge = $('#phoneSheetBadge');
    const over = excess ? `Dialogue ${excess}s over` : '';
    const note = shot.notes?.trim() ? (shot.status === 'notes' ? 'Review note' : 'Reference note') : '';
    $('#phoneSheetOverrun').textContent = over;
    const noteLabel = $('#phoneSheetNote');
    noteLabel.textContent = note;
    noteLabel.classList.toggle('review-note', Boolean(note && shot.status === 'notes'));
    $('#phoneSheetSeparator').hidden = !(over && note);
    badge.hidden = !(over || note);
  }

  function updateSheetNoteFlag(shot) {
    updatePhoneSheetBadge(shot);
    const purpose = notePurpose(shot);
    const flag = $('#sheetNoteFlag');
    flag.textContent = shot.status === 'notes' ? '⚑' : '•';
    $('#noteTabDescription').textContent = shot.notes?.trim() ? ' — Director note: ' + purpose : '';
    $('#sheetNotePurpose').hidden = !shot.notes?.trim();
    $('#sheetNotePurpose').textContent = purpose;
    $('#sheetPage-notes .redline-box').classList.toggle('reference-notes', shot.status !== 'notes');
    $('#sheetNoteFlag').hidden = !shot.notes?.trim();
    $('#sheetNoteFlag').classList.toggle('info-note', shot.status !== 'notes');
  }

  function canSetStatus(value, caps) {
    if (value === 'locked' || value === 'cut') return caps.approve;
    if (value === 'notes') return caps.editShots || caps.redline || caps.approve;
    return caps.editShots;
  }

  function rememberShotEdit(shot, before) {
    const values = Object.fromEntries(Object.entries(before).filter(([key, value]) => {
      if ((key === 'cameraStart' || key === 'cameraEnd') && value && shot[key]) {
        return ['x','y','w','h'].some(axis => value[axis] !== shot[key][axis]);
      }
      return value !== shot[key];
    }));
    if (!Object.keys(values).length) return null;
    return pushShotEdit(shot, values);
  }

  function rememberPoseEdit(shot, label) {
    // Keep the pose objects so their artwork and individual drawing histories follow them.
    pushShotEdit(shot, {poses: shot.poses.slice(), activePoseIndex: shot.activePoseIndex}, label);
  }

  function pushShotEdit(shot, values, label) {
    const history = shotHistory.get(shot) || {undo: [], redo: []};
    const entry = {values, label, order: nextHistoryOrder()};
    history.undo.push(entry);
    if (history.undo.length > 60) history.undo.shift();
    history.redo.length = 0;
    shotHistory.set(shot, history);
    for (const pose of shot.poses) stage.discardRedo(pose);
    updateHistoryControls();
    return entry;
  }

  function nextShotEdit(direction, shot = getActiveShot()) {
    const entry = shotHistory.get(shot)?.[direction].at(-1);
    if (!entry) return null;
    const caps = getActivePerms().caps;
    const values = entry.values;
    if (!caps.editShots && Object.keys(values).some(key => key !== 'status' && key !== 'notes')) return null;
    if ('notes' in values && !(caps.editShots || caps.redline)) return null;
    if ('status' in values && !canSetStatus(values.status, caps)) return null;
    return entry;
  }

  function editLabel(entry) {
    if (entry.label) return entry.label;
    if ('duration' in entry.values) return 'timing';
    if ('notes' in entry.values) return 'status' in entry.values ? 'note and status' : 'note';
    if ('cameraMove' in entry.values || 'cameraStart' in entry.values || 'cameraEnd' in entry.values) return 'camera';
    const key = Object.keys(entry.values)[0];
    return key === 'sfx' ? 'sound' : key;
  }

  function nextEditKind(direction) {
    if (!stage || stage.restoringHistory || stage.loadingPose || stage.isDrawing) return null;
    const drawing = stage.currentShot === getActiveShot() && stage.currentPose === getActivePose() ? stage.historyOrder(direction) : 0;
    const entry = nextShotEdit(direction);
    if (entry && entry.order > drawing) return editLabel(entry);
    return drawing ? 'drawing' : null;
  }

  async function restoreLatestEdit(direction) {
    const kind = nextEditKind(direction);
    if (!kind) return;
    if (kind === 'drawing') {
      const origin = document.activeElement;
      await stage.restoreHistory(direction);
      const partner = direction === 'undo' ? $('#redoBtn') : $('#undoBtn');
      if (origin === $('#' + direction + 'Btn') && origin.disabled && !partner.disabled &&
          (document.activeElement === origin || document.activeElement === document.body)) {
        partner.focus({preventScroll:true});
      }
    } else {
      await restoreShotEdit(direction);
    }
  }

  function updateHistoryControls() {
    const slate = project && getActiveShot()?.slate;
    $('#historyScope').textContent = slate ? `${slate} history` : 'Shot history';
    for (const direction of ['undo', 'redo']) {
      const action = direction === 'undo' ? 'Undo' : 'Redo';
      const kind = nextEditKind(direction);
      const tool = $('#' + direction + 'Btn');
      const label = kind ? action + ' ' + kind : action;
      tool.disabled = !kind;
      tool.textContent = label;
      tool.setAttribute('aria-label', label);
      tool.title = kind ? label + ' on this shot' + (direction === 'undo' ? ' (Ctrl+Z)' : ' (Ctrl+Shift+Z)') :
        `No edits to ${direction} on this shot`;
    }
  }

  function renderDuration(ctx, keepInput = false) {
    const {shot} = ctx;
    if (shot === getActiveShot()) {
      if (!keepInput) $('#shotDurationInput').value = Number(shot.duration).toFixed(1);
      $('#frameCountLabel').textContent = `${Math.round(shot.duration * project.fps)}f @ ${project.fps}fps`;
      updateDialogueMeter(shot);
      renderStageMeta();
    }
    renderTopBar();
    renderSceneTree();
    renderTimeline();
  }

  async function restoreShotEdit(direction, ctx = findShotContext()) {
    const entry = ctx && nextShotEdit(direction, ctx.shot);
    if (!entry) return;
    const {shot} = ctx;
    const history = shotHistory.get(shot);
    const origin = document.activeElement;
    const focusedClip = origin?.closest('[data-tl-shot]')?.dataset.tlShot;
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    const previous = {};
    const cameraEdit = editLabel(entry) === 'camera';
    const poseEdit = 'poses' in entry.values;
    for (const key of fieldEditBuffers.keys()) flushFieldEdit(key);
    for (const [field, value] of Object.entries(entry.values)) {
      previous[field] = shot[field];
      shot[field] = value;
      if (!cameraEdit && !poseEdit) recordFieldEdit(editContext(ctx), field, previous[field], value, direction);
    }
    if (poseEdit) {
      logEdit('shot', 'pose.' + direction, `${ctx.code}, ${direction} ${entry.label}`, {
        before: previous.poses.map(pose => pose.label),
        after: shot.poses.map(pose => pose.label)
      }, ctx);
    }
    if (cameraEdit) logEdit('camera', 'camera.' + direction, ctx.code + ', camera ' + (direction === 'undo' ? 'undone' : 'redone'), {before:previous, after:entry.values}, ctx);
    history[direction].pop();
    history[opposite].push({values: previous, label: entry.label, order: nextHistoryOrder()});
    scheduleSave();
    const timing = 'duration' in previous;
    if (timing) renderDuration(ctx);
    else {
      const loading = renderAll(poseEdit);
      if (poseEdit) {
        const pose = getActivePose(shot);
        await loading;
        if (activeView !== 'desk' || getActiveShot() !== shot || getActivePose(shot) !== pose) return;
      }
      if (cameraEdit) stage.redrawOverlay();
    }
    updateHistoryControls();
    let message = timing ? `${shot.title}, ${shot.duration} seconds` : `${ctx.code}, ${editLabel(entry)} ${direction === 'undo' ? 'undone' : 'redone'}.`;
    if ('status' in previous) message += ' Status: ' + STATUS_NAMES[shot.status] + '.' + explainNoteChange(ctx, previous.status);
    $('#shotAnnouncement').textContent = message;
    if (focusedClip) $(`[data-tl-shot="${CSS.escape(focusedClip)}"]`)?.focus({preventScroll: true});
    else if (origin?.disabled && (document.activeElement === origin || document.activeElement === document.body)) {
      const partner = origin === $('#' + direction + 'TheaterNote') ? $('#' + opposite + 'TheaterNote') : $('#' + opposite + 'Btn');
      if (!partner.disabled) partner.focus({preventScroll: true});
    } else if (poseEdit && origin === $('#' + direction + 'Btn') && document.activeElement === document.body) {
      origin.focus({preventScroll:true});
    }
  }

  function updateDialogueMeter(shot) {
    const meter = $('#dialogueMeter');
    const est = estimateDialogueSeconds(shot.dialogue);
    const dur = Number(shot.duration) || 0;
    const excess = dialogueOverrun(est, dur);
    updatePhoneSheetBadge(shot, excess);
    const estimate = $('#dialogueEstimate');
    estimate.hidden = !est;
    estimate.textContent = est ? `Estimated read ${est.toFixed(1)}s · Shot duration ${dur.toFixed(1)}s` : '';
    const over = $('#scriptOverrun');
    over.hidden = !excess;
    $('#scriptWarningMark').hidden = over.hidden;
    over.textContent = over.hidden ? '' : `Dialogue ${excess}s over · View script`;
    const scriptTab = $('#sheetTab-script');
    scriptTab.setAttribute('aria-label', excess ? `Script, dialogue exceeds this shot by ${excess} seconds` : 'Script');
    over.title = over.hidden ? '' : `Dialogue read time exceeds the shot by ${excess}s`;
    meter.title = est ? `Estimated dialogue: ${est.toFixed(1)}s. Shot duration: ${dur.toFixed(1)}s.` : 'No dialogue in this shot';
    if (!est) {
      meter.textContent = 'No dialogue';
      meter.className = 'meter-badge';
      return;
    }
    if (excess) {
      meter.textContent = `Dialogue ${excess}s over`;
      meter.className = 'meter-badge over';
    } else if (est > dur * 0.82) {
      meter.textContent = 'Dialogue near shot length';
      meter.className = 'meter-badge tight';
    } else {
      meter.textContent = 'Dialogue fits';
      meter.className = 'meter-badge ok';
    }
  }

  function renderCameraPlacement(shot) {
    const frame = shot[$('#cameraEndpoint').value] || { x: 0, y: 0, w: 1, h: 1 };
    const editable = getActivePerms().caps.editShots;
    $$('[data-camera-axis]').forEach((input) => {
      const axis = input.dataset.cameraAxis;
      input.value = Math.round(frame[axis] * 100);
      input.max = axis === 'x' ? Math.round((1 - frame.w) * 100)
        : axis === 'y' ? Math.round((1 - frame.h) * 100) : 100;
      input.disabled = !editable;
    });
  }

  function updateSheetPoster(shot) {
    const image = $('#sheetPoster');
    const thumb = storage.previewPose(shot)?.thumb;
    if (thumb && image.getAttribute('src') !== thumb) image.src = thumb;
    if (!thumb) image.removeAttribute('src');
    image.hidden = !thumb;
  }

  function renderInspector() {
    const ctx = findShotContext();
    const restorable = canRestoreShot();
    $('#deletedShotNotice').hidden = !restorable;
    if (restorable) $('#deletedShotMessage').textContent = `${deletedShot.shot.slate} · ${deletedShot.shot.title} deleted`;
    const emptyEl = $('#inspectorEmpty');
    const bodyEl = $('#inspectorBody');
    if (!ctx) {
      emptyEl.hidden = false;
      bodyEl.hidden = true;
      $('#phoneSheetBadge').hidden = true;
      return;
    }
    emptyEl.hidden = true;
    bodyEl.hidden = false;
    updateSheetPoster(ctx.shot);

    const { shot, code } = ctx;
    updateSheetNoteFlag(shot);
    $('#moveShotBtn').disabled = !getActivePerms().caps.editShots;
    $('#inspectorCode').textContent = code;
    $('#inspectorCode').title = 'Permanent shot slate. Moving this shot keeps its slate.';
    $('#shotTitleInput').value = shot.title || '';
    const statusSel = $('#shotStatusSelect');
    statusSel.value = shot.status || 'rough';
    statusSel.dataset.status = shot.status || 'rough';

    updateHistoryControls();
    $('#shotDurationInput').value = Number(shot.duration).toFixed(1);
    $('#frameCountLabel').textContent = `${Math.round(Number(shot.duration) * project.fps)}f @ ${project.fps}fps`;
    $('#shotFramingSelect').value = shot.framing || 'MS';
    $('#shotAngleSelect').value = shot.angle || 'Eye';
    $('#shotMoveSelect').value = shot.cameraMove || 'Static';
    renderCameraPlacement(shot);
    $('#shotActionInput').value = shot.action || '';
    $('#shotSpeakerInput').value = shot.speaker || '';
    $('#shotDeliveryInput').value = shot.delivery || '';
    $('#shotDialogueInput').value = shot.dialogue || '';
    $('#shotSfxInput').value = shot.sfx || '';
    $('#shotTransitionSelect').value = shot.transition || 'Cut';
    $('#shotTagsInput').value = shot.tags || '';
    $('#shotContinuityInput').value = shot.continuity || '';
    $('#shotNotesInput').value = shot.notes || '';

    updateDialogueMeter(shot);
  }

  function showTimelinePosition() {
    const clips = [...$('#timelineTrack').querySelectorAll('[data-tl-shot]')];
    const index = clips.findIndex(clip => clip.dataset.tlShot === project.activeShotId);
    const filtered = Boolean(shotSearchQuery()) || $('#boardStatusFilter').value !== 'all';
    const shot = getActiveShot();
    const outside = Boolean(filtered && shot && index < 0);
    $('#stageSearchStatus').hidden = !outside;
    $('#filterOutside').hidden = !outside;
    $('#outsideShotSearch').hidden = !outside;
    if (outside) $('#outsideShotName').textContent = `Open shot outside results · ${shot.title}`;
    if (filtered) {
      $('#timelinePosition').textContent = outside ? `${clips.length} ${clips.length === 1 ? 'match' : 'matches'}` : index >= 0 ? `Match ${index + 1} of ${clips.length}` : 'No matches';
      return;
    }
    $('#timelinePosition').textContent = index >= 0
      ? `Shot ${index + 1} of ${clips.length}`
      : `${clips.length} ${clips.length === 1 ? 'shot' : 'shots'}`;
  }

  function formatPlaybackTime(seconds) {
    return $('#deskTimeUnit').value === 'seconds' ? Number(seconds).toFixed(1) + 's' : storage.formatTimecode(seconds, project.fps);
  }

  function showShotRange(playlist, activeShot, rebuild = false) {
    const currentEntry = playlist.find(entry => entry.shot === activeShot);
    $('#shotRange').hidden = !currentEntry;
    if (currentEntry) {
      const scope = rangeNames[playbackScope];
      $('#rangeHeading').textContent = scope + ($('#deskTimeUnit').value === 'seconds' ? ' range' : ' timecode');
      $('#rangeIn').textContent = formatPlaybackTime(currentEntry.startTime);
      $('#rangeOut').textContent = formatPlaybackTime(currentEntry.startTime + currentEntry.duration);
    }
    const bar = $('#shotRangeBar');
    if (currentEntry) {
      const total = playlist.reduce((sum, entry) => sum + entry.duration, 0);
      bar.setAttribute('aria-label', `${activeShot.title}, ${currentEntry.duration.toFixed(1)} of ${total.toFixed(1)} seconds in the ${rangeNames[playbackScope].toLowerCase()} range`);
      const selected = bar.querySelector(`[data-range-shot="${CSS.escape(activeShot.id)}"]`);
      if (!rebuild && selected) {
        bar.querySelector('.current')?.classList.remove('current');
        selected.classList.add('current');
        return currentEntry;
      }
      bar.replaceChildren(...playlist.map(({shot, duration, code}) => {
        const segment = document.createElement('span');
        segment.style.flexGrow = duration;
        segment.classList.toggle('current', shot === activeShot);
        segment.title = code + ' · ' + duration.toFixed(1) + 's';
        segment.dataset.rangeShot = shot.id;
        const thumb = storage.previewPose(shot)?.thumb;
        const frame = document.createElement('img');
        frame.alt = '';
        frame.loading = 'lazy';
        frame.hidden = !thumb;
        if (thumb) frame.src = thumb;
        segment.append(frame);
        return segment;
      }));
    } else bar.replaceChildren();
    return currentEntry;
  }

  function renderTimeline() {
    const ep = getActiveEpisode();
    const activeShot = getActiveShot();
    const track = $('#timelineTrack');
    track.dataset.editable = String(Boolean(getActivePerms().caps.editShots));
    const playlist = buildPlaylist();
    const total = player ? player.getTotalDuration(playlist) : 0;

    $('#playPauseBtn').disabled = !playlist.length;
    $('#totalTimecode').textContent = formatPlaybackTime(total);
    const currentEntry = showShotRange(playlist, activeShot, true);
    if (!player || !player.isPlaying) {
      const frame = player?.getFrameAtTime(player.currentTime);
      const playhead = frame && frame.shot === activeShot ? frame.globalTime : currentEntry?.startTime || 0;
      $('#playheadTimecode').textContent = formatPlaybackTime(playhead);
    }

    const htmlParts = [];
    const query = shotSearchQuery();
    const pattern = searchPattern(query);
    const filter = $('#timelineSearchSummary');
    const status = $('#boardStatusFilter');
    const filtered = Boolean(query) || status.value !== 'all';
    filter.hidden = !filtered;
    if (filtered) {
      const description = [query && `“${query}”`, status.value !== 'all' && status.selectedOptions[0].text].filter(Boolean).join(' · ');
      $('#timelineQuery').textContent = description;
      $('#timelineSearchTerm').title = `Showing ${description}`;
    }
    let sceneColumn = 1;
    const durationColumns = [];
    ep.scenes.forEach((scene, si) => {
      const results = sceneSearchResults(scene, si, pattern, status.value);
      if (filtered && !results.length) return;
      htmlParts.push(`
        <div class="tl-scene-divider${results.length ? '' : ' empty-scene'}" style="--scene-column:${sceneColumn};--scene-span:${Math.max(results.length, 1)}">
          <strong>${storage.escHtml(scene.slate || ('SC' + String(si + 1).padStart(2, '0')))}</strong>
          <span title="${storage.escHtml(scene.title)}">${storage.escHtml(scene.title.replace(/^Scene\s*\d+\s*[—–-]\s*/i, ''))}</span>
        </div>
      `);

      if (!results.length) durationColumns.push('minmax(135px,1fr)');
      results.forEach(({shot, shi}, resultIndex) => {
        const duration = Math.max(0.2, Number(shot.duration) || 1);
        durationColumns.push(`minmax(${shot.poses.length > 1 ? 172 : 135}px,${duration}fr)`);
        const code = slates.display(shot, si, shi);
        const pose = storage.previewPose(shot);
        const isActive = activeShot && activeShot.id === shot.id;
        const hasNote = Boolean(shot.notes?.trim());
        const needsReview = shot.status === 'notes';
        const noteLabel = hasNote ? (needsReview ? 'Review note' : 'Reference note') : '';
        const clipDetail = STATUS_NAMES[shot.status] || 'Rough';
        const overrun = shotDialogueOverrun(shot);
        const widthPx = Math.round((Number(shot.duration) || 1) * timelinePxPerSec);
        const poseBadge = shot.poses.length > 1 ? `<span class="tl-badge mono">${shot.poses.length} poses</span>` : '';

        htmlParts.push(`
          <button class="tl-clip ${isActive ? 'active' : ''} ${shot.status === 'cut' ? 'is-cut' : ''}"
               aria-current="${isActive}"
               aria-keyshortcuts="Space ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight Shift+ArrowLeft Shift+ArrowRight"
               title="${storage.escHtml(`${code} · ${shot.title} · ${shot.framing} · ${shot.duration}s`)}"
               style="--clip-duration-width:${widthPx}px;--clip-column:${sceneColumn + resultIndex}"
               draggable="true"
               data-tl-shot="${shot.id}"
               data-scene-id="${scene.id}">
            <span class="tl-labels">
              <span class="mono clip-number">${code}<span class="clip-framing"> · ${storage.escHtml(shot.framing)}</span></span>
              ${poseBadge}
            </span>
            <span class="tl-thumb-wrap"><img src="${pose ? pose.thumb : ''}" alt="" draggable="false"></span>
            <span class="tl-clip-meta">
              <span class="tl-clip-title">${storage.escHtml(shot.title)}</span>
              <span class="mono"><span class="tl-duration">${Number(shot.duration).toFixed(1)}s</span>
                <span class="tl-clip-detail${needsReview ? ' has-notes' : ''}">${storage.escHtml(clipDetail)}</span>
              </span>
            </span>
            ${overrun || hasNote ? `<span class="tl-cues">
              ${overrun ? `<span class="tl-overrun">Dialogue ${overrun}s over</span>` : ''}
              ${hasNote ? `<span class="tl-note" title="${noteLabel}">${overrun ? '<span class="screen-reader-only">' + (needsReview ? 'Review ' : 'Reference ') + '</span>Note' : noteLabel}</span>` : ''}
            </span>` : ''}
            <span class="tl-resize-handle" aria-hidden="true" data-resize-shot="${shot.id}" title="Drag to trim, or focus the clip and use Shift + Left or Right"></span>
          </button>
        `);
      });
      sceneColumn += Math.max(1, results.length);
    });

    track.style.setProperty('--duration-columns', durationColumns.join(' ') || 'auto');
    track.style.setProperty('--timeline-columns', durationColumns.length || 1);
    track.innerHTML = htmlParts.join('') || '<span class="muted-meta empty-track">No shots in this view</span>';
    updateTimelineSceneHeading();
    showTimelinePosition();
  }

  function boardStatusControl(shot, caps) {
    const status = shot.status || 'rough';
    if (!(caps.editShots || caps.approve || caps.redline)) {
      return `<span class="board-status" data-status="${storage.escHtml(status)}">${STATUS_NAMES[status] || 'Rough'}</span>`;
    }
    const options = Object.entries(STATUS_NAMES).map(([value, label]) =>
      `<option value="${value}" ${value === status ? 'selected' : ''} ${canSetStatus(value, caps) ? '' : 'disabled'}>${label}</option>`);
    return `<select class="board-status" data-board-status="${storage.escHtml(shot.id)}" data-status="${storage.escHtml(status)}" aria-label="Status for ${storage.escHtml(shot.title)}">${options.join('')}</select>`;
  }

  function explainNoteChange(ctx, previousStatus) {
    const receipt = $('#noteChangeReceipt');
    const {shot} = ctx;
    const changed = (previousStatus === 'notes') !== (shot.status === 'notes');
    if (!changed || !shot.notes?.trim()) {
      receipt.hidden = true;
      return '';
    }
    const message = shot.status === 'notes' ? 'Existing note marked for review.' : 'Review cleared. Note kept for reference.';
    const anchor = activeView === 'board' ? $('#boardMeta').parentElement :
      activeView === 'theater' ? $('#screeningNoteText') : $('.inspector-header');
    anchor.after(receipt);
    receipt.textContent = activeView === 'board' ? ctx.code + ' · ' + message : message;
    receipt.dataset.shot = shot.id;
    receipt.hidden = false;
    return ' ' + message;
  }

  function changeShotStatus(ctx, status) {
    if (!ctx || !Object.hasOwn(STATUS_NAMES, status) || !canSetStatus(status, getActivePerms().caps)) return;
    const previous = ctx.shot.status;
    if (previous === status) return;
    ctx.shot.status = status;
    rememberShotEdit(ctx.shot, {status: previous});
    logFieldEditDebounced(ctx, 'status', previous, status);
    scheduleSave();
    if (activeView === 'board') {
      renderTopBar();
      updateBoardStatus(ctx, previous);
    } else renderAll(false);
    $('#shotAnnouncement').textContent = `${ctx.code}, status changed to ${STATUS_NAMES[status]}.` + explainNoteChange(ctx, previous);
  }

  function shotRuntime(shots) {
    return shots.reduce((sum, shot) => sum + (shot.status === 'cut' ? 0 : Number(shot.duration) || 0), 0);
  }

  function boardTotals(episode) {
    const shots = episode.scenes.flatMap(scene => scene.shots);
    return `${episode.scenes.length} scenes · ${shots.length} shots · ${Number(shotRuntime(shots).toFixed(1))}s`;
  }

  function boardShotDescription(shot, isActive, index, count) {
    const status = STATUS_NAMES[shot.status] || 'Rough';
    return `${isActive ? 'Current shot. ' : ''}${status}. Shot ${index + 1} of ${count} in this scene. Open in Desk.`;
  }

  function updateBoardStatus({shot, scene, shotIndex}, previous) {
    const filter = $('#boardStatusFilter').value;
    const card = $(`[data-board-shot="${CSS.escape(shot.id)}"]`);
    if (!card || shotSearchQuery() || (filter !== 'all' && filter !== 'overrun' && filter !== shot.status)) {
      renderBoardView();
      return;
    }
    const status = card.querySelector('[data-board-status]');
    status.value = shot.status;
    status.dataset.status = shot.status;
    card.querySelector('.board-open').setAttribute('aria-description', boardShotDescription(shot, shot.id === project.activeShotId, shotIndex, scene.shots.length));
    const note = card.querySelector('.board-card-note');
    if (note) {
      note.classList.toggle('info-note', shot.status !== 'notes');
      note.querySelector('strong').textContent = notePurpose(shot);
      card.querySelector('.board-compact-note').textContent = '⚑ ' + notePurpose(shot);
    }
    if (previous === 'cut' || shot.status === 'cut') {
      card.classList.toggle('is-cut', shot.status === 'cut');
      const section = card.closest('.board-scene');
      section.querySelector('[data-play-scene]').disabled = scene.shots.every(item => item.status === 'cut');
      if (filter === 'all' && !$('#shotSearchInput').value.trim()) {
        section.querySelector('.board-scene-left .muted-meta').textContent = `${shotRuntime(scene.shots).toFixed(1)}s · ${scene.shots.length} shots`;
        $('#boardMeta').textContent = boardTotals(getActiveEpisode());
      }
    }
  }

  function renderBoardView() {
    if (activeView !== 'board') return;
    const ep = getActiveEpisode();
    const activeShot = getActiveShot();
    const caps = getActivePerms().caps;
    const editShots = caps.editShots;
    const statusFilter = $('#boardStatusFilter').value;
    const search = $('#shotSearchInput').value.trim();
    const pattern = searchPattern(search);

    $('#boardEpisodeTitle').textContent = ep.title;
    const all = getAllShotsInEpisode(ep);
    const filtered = !!search || statusFilter !== 'all';
    $('#boardOrderHint').hidden = !editShots || !(all.length > 1 || (all.length && ep.scenes.length > 1));
    $('#clearBoardFilters').disabled = statusFilter === 'all';
    $('#clearBoardFilters').hidden = statusFilter === 'all';
    let matchCount = 0;
    const visibleScenes = [];

    const container = $('#boardScenesContainer');
    container.classList.toggle('filtered-board', filtered);
    container.innerHTML = ep.scenes.map((scene, si) => {
      const sceneDur = shotRuntime(scene.shots);

      const matches = sceneSearchResults(scene, si, pattern, statusFilter)
        .map(entry => ({...entry, dialogueExcess: shotDialogueOverrun(entry.shot)}));
      matchCount += matches.length;
      if (filtered && !matches.length) return '';
      visibleScenes.push(scene);
      const cards = matches.map(({shot, shi, match, dialogueExcess}) => {
          const code = slates.display(shot, si, shi);
          const pose = storage.previewPose(shot);
          const isActive = activeShot && activeShot.id === shot.id;
          const inlineMatch = match && (['Action','Dialogue','Notes','Sound'].includes(match.label) ||
            (match.label === 'Speaker' && shot.dialogue));
          return `
            <article aria-label="${storage.escHtml(shot.title)}" aria-current="${Boolean(isActive)}" class="board-card ${isActive ? 'active' : ''} ${shot.status === 'cut' ? 'is-cut' : ''}"
                     draggable="${editShots}"
                     data-board-shot="${shot.id}"
                     data-scene-id="${scene.id}">
              <h4 class="board-card-heading" aria-label="${storage.escHtml(shot.title || code)}">
                <button class="board-open" data-match-rank="${match?.rank ?? 3}" id="board-open-${storage.escHtml(shot.id)}" aria-label="${storage.escHtml(shot.title ? shot.title + ' · ' + code : code)}" aria-description="${boardShotDescription(shot, isActive, shi, scene.shots.length)}" aria-keyshortcuts="ArrowLeft ArrowRight" aria-current="${isActive}" title="Open ${storage.escHtml(shot.title)} in Desk">
                  <span class="board-card-thumb">
                    <img src="${pose ? pose.thumb : ''}" alt="${storage.escHtml(shot.action || shot.title)}" draggable="false">
                  </span>
                  <span class="board-card-title-row">
                    <span class="card-heading">${highlightText(shot.title, pattern)}</span>
                    <span class="board-open-arrow" aria-hidden="true">↗</span>
                  </span>
                </button>
                <span class="card-order" title="Position in scene">${shi + 1} of ${scene.shots.length}</span>
              </h4>
              ${isActive ? '<span class="board-current">Current shot</span>' : ''}
              <div class="board-card-actions">
                <div class="board-slate">
                  <div class="board-slate-line"><span class="board-slate-code mono">${highlightText(code, pattern)}</span><span class="board-slate-time mono">${Number(shot.duration).toFixed(1)}s${shot.poses.length > 1 ? ` · ${shot.poses.length} poses` : ''}</span></div>
                  <span class="board-camera">${highlightText(shot.framing, pattern)} · ${highlightText(shot.cameraMove, pattern)}</span>
                </div>
                <button class="move-card" data-move-board-shot="${shot.id}" aria-haspopup="dialog" aria-label="Move ${storage.escHtml(shot.title)}" ${editShots ? '' : 'disabled'}>Move…</button>
                ${boardStatusControl(shot, caps)}
              </div>
              <div class="board-card-content">
                <div class="board-card-body">
                  ${dialogueExcess ? `<span class="board-overrun" title="Estimated dialogue read time exceeds the shot duration">Dialogue ${dialogueExcess}s over</span>` : ''}
                  ${shot.notes?.trim() ? `<span class="board-compact-note">⚑ ${notePurpose(shot)}</span>` : ''}
                  ${inlineMatch ? `<div class="compact-search-excerpt">${searchExcerpt(match, pattern)}</div>` : searchExcerpt(match, pattern)}
                  ${shot.action ? `<p class="board-card-action">${highlightText(shot.action, pattern)}</p>` : ''}
                  ${shot.dialogue ? `<div class="board-card-dialogue"><b>${highlightText(shot.speaker || 'VOICE', pattern)}:</b> ${boardPassage(shot.dialogue, 'dialogue', pattern)}</div>` : ''}
                  ${shot.notes?.trim() ? `<div class="board-card-note ${shot.status === 'notes' ? '' : 'info-note'}"><strong>${notePurpose(shot)}</strong> ${boardPassage(shot.notes, 'note', pattern)}</div>` : ''}
                </div>
                <div class="board-card-foot">
                  <span>${highlightText(shot.sfx || shot.transition || 'Cut', pattern)}</span>
                  <span class="mono">${Math.round(shot.duration * project.fps)} frames</span>
                </div>
              </div>
            </article>
          `;
        }).join('');

      return `
        <section class="board-scene" data-board-scene="${scene.id}">
          <div class="board-scene-head">
            <div class="board-scene-left">
              <span class="eyebrow mono">${storage.escHtml(scene.slate || ('SC' + String(si + 1).padStart(2, '0')))}</span>
              <h3 class="board-scene-heading" tabindex="-1">${storage.escHtml(scene.title)}</h3>
              <span class="muted-meta mono">${filtered ? `${matches.length} of ${scene.shots.length} shots` : `${sceneDur.toFixed(1)}s · ${scene.shots.length} shots`}</span>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn-ghost" aria-label="+ Shot in ${storage.escHtml(scene.title)}" data-add-shot-scene="${scene.id}" ${editShots ? '' : 'disabled'}>+ Shot</button>
              <button class="btn-ghost" aria-label="Screen scene: ${storage.escHtml(scene.title)}" data-play-scene="${scene.id}" ${scene.shots.some(shot => shot.status !== 'cut') ? '' : 'disabled'}>▶ Screen Scene</button>
              <button class="btn-ghost" data-edit-scene="${scene.id}" aria-haspopup="dialog" aria-label="Edit scene: ${storage.escHtml(scene.title)}" ${editShots ? '' : 'disabled'}>Edit scene</button>
            </div>
          </div>
          <div class="board-grid" data-board-grid-scene="${scene.id}">
            ${cards || '<p class="muted-meta">No shots in this scene yet.</p>'}
          </div>
        </section>
      `;
    }).join('');
    $('#boardMeta').textContent = filtered
      ? `${matchCount} of ${all.length} shots match`
      : boardTotals(ep);
    const jump = $('#boardJumpScene');
    jump.replaceChildren(new Option('Jump to scene…', ''), ...visibleScenes.map(scene => new Option(scene.title, scene.id)));
    jump.parentElement.hidden = visibleScenes.length < 2;
    if (filtered && !matchCount) container.innerHTML = '<p class="empty-state">No shots match these filters.</p>';
  }

  function loadActiveShotIntoStage() {
    const shot = getActiveShot();
    const pose = getActivePose(shot);
    const prevPose = getPreviousPoseForOnion(shot);
    const loading = stage.loadPose(shot, pose, prevPose);
    renderStageMeta();
    renderPoseStrip();
    renderInspector();
    return loading;
  }

  function renderAll(reloadCanvas = true) {
    renderTopBar();
    renderSceneTree();
    renderTimeline();
    renderBoardView();
    const receipt = $('#noteChangeReceipt');
    if (!receipt.hidden && (activeView !== 'board' && receipt.dataset.shot !== project.activeShotId || !findShotContext(receipt.dataset.shot)?.shot.notes?.trim())) receipt.hidden = true;
    let loading;
    if (reloadCanvas) {
      loading = loadActiveShotIntoStage();
    } else {
      renderStageMeta();
      renderPoseStrip();
      renderInspector();
    }
    if (activeView === 'theater') {
      renderScreeningChapters();
      syncTheaterStaticFrame();
    }
    return loading;
  }

  // ---------- VIEW SWITCHING ----------

  function switchView(view) {
    if (activeView !== view) {
      finishShotSearch();
      $('#noteChangeReceipt').hidden = true;
      $('#shotAnnouncement').textContent = '';
    }
    if (view === 'board') $('#boardSearchHome').before($('#boardFilterControls'));
    else $('#deskFilterHome').append($('#boardFilterControls'));
    const searchHome = $('#' + view + 'SearchHome');
    if ($('#shotSearch').parentNode !== searchHome) searchHome.append($('#shotSearch'));
    const keepLabel = $('#keepSearchLabel');
    if (view === 'board') $('#boardFilterControls').append(keepLabel);
    else $('#clearDeskSearch').before(keepLabel);
    keepLabel.title = view === 'board' ? 'Keep the Board filter and search when switching workspaces' :
      'Keep matching shots when you open a shot or switch workspaces';
    const results = view === 'desk' ? 'sceneList' : view === 'board' ? 'boardScenesContainer' : 'theaterChapters';
    $('#shotSearchInput').setAttribute('aria-controls', results);
    $('#shotSearchInput').setAttribute('aria-describedby', view === 'desk' ? 'deskSearchCount' : view === 'board' ? 'boardMeta' : 'screeningFilterScope');
    activeView = view;
    updateSearchControls();
    $$('.view-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
      if (btn.dataset.view === view) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    $('.skip-link').href = `#${view}View`;
    $('#deskView').hidden = view !== 'desk';
    $('#boardView').hidden = view !== 'board';
    $('#theaterView').hidden = view !== 'theater';
    if (view !== 'theater' && $('#theaterQuickNote').open) $('#theaterQuickNote').close();

    if (view === 'board') {
      player.pause();
      renderBoardView();
    } else if (view === 'theater') {
      renderScreeningChapters();
      const shot = getActiveShot();
      if (shot && (player.getFrameAtTime(player.currentTime)?.shot.id !== shot.id ||
          (playbackScope === 'shot' && player.lastShotId !== shot.id))) player.seekToShot(shot.id);
      syncTheaterStaticFrame();
    } else {
      loadActiveShotIntoStage();
      renderSceneTree();
      renderTimeline();
      revealSelectedClip();
    }
  }

  // ---------- PLAYBACK UI SYNC ----------

  function applyBurnIn(prefix, frame) {
    const { shot, code, globalTime, totalDuration } = frame;

    if (prefix === 'stage') {
      $('#burnShotCode').textContent = `${code} · ${shot.framing} · ${shot.title}`;
      $('#burnTimecode').textContent = `${formatPlaybackTime(globalTime)} / ${formatPlaybackTime(totalDuration)}`;
      const sfxEl = $('#burnSfx');
      sfxEl.hidden = !shot.sfx;
      sfxEl.textContent = shot.sfx || '';
      const dialEl = $('#burnDialogue');
      dialEl.hidden = !shot.dialogue;
      dialEl.innerHTML = shot.dialogue
        ? `<strong>${storage.escHtml(shot.speaker || 'VOICE')}:</strong> ${storage.escHtml(shot.dialogue)}`
        : '';
    } else {
      renderScreeningState(shot);
      const label = `${code}, ${shot.title}. ${shot.action || ''}`;
      if ($('#theaterCanvas').getAttribute('aria-label') !== label) $('#theaterCanvas').setAttribute('aria-label', label);
      const pose = shot.poses.length > 1 ? ` · Pose ${frame.poseIndex + 1}/${shot.poses.length}` : '';
      const slate = `${code} · ${shot.framing}${pose}`;
      if ($('#theaterShotSlate').textContent !== slate) $('#theaterShotSlate').textContent = slate;
      if ($('#theaterShotTitle').textContent !== shot.title) $('#theaterShotTitle').textContent = shot.title;
      $('#theaterTimecode').textContent = `${formatPlaybackTime(globalTime)} / ${formatPlaybackTime(totalDuration)}`;
      const sfxEl = $('#theaterSfx');
      sfxEl.hidden = !shot.sfx;
      sfxEl.textContent = shot.sfx || '';
      const dialEl = $('#theaterDialogue');
      dialEl.hidden = !shot.dialogue;
      dialEl.innerHTML = shot.dialogue
        ? `<strong>${storage.escHtml(shot.speaker || 'VOICE')}:</strong> ${storage.escHtml(shot.dialogue)}`
        : '';
      const pct = totalDuration > 0 ? Math.round((globalTime / totalDuration) * 1000) : 0;
      $('#theaterScrub').value = pct;
      $('#theaterScrub').setAttribute('aria-valuetext', `${globalTime.toFixed(1)} of ${totalDuration.toFixed(1)} seconds · ${code}, ${shot.title}`);
    }
  }

  function renderScreeningChapters() {
    const playlist = buildPlaylist();
    const searchNote = $('#screeningFilterScope');
    const pattern = searchPattern(shotSearchQuery());
    const matches = pattern && new Map(getAllShotsInEpisode().map(({shot, sceneIndex, shotIndex}) =>
      [shot.id, findShotMatch(shot, sceneIndex, shotIndex, pattern)]));
    const shown = matches ? playlist.filter(({shot}) => matches.get(shot.id)) : playlist;
    searchNote.hidden = !pattern;
    const scope = $('#theaterScopeBtn').selectedOptions[0].textContent;
    searchNote.textContent = pattern ? `${shown.length} of ${playlist.length} ${playlist.length === 1 ? 'shot matches' : 'shots match'} · Playback: ${scope}` : '';
    if (lastScreeningNoteShot && findShotContext(lastScreeningNoteShot.id)?.shot !== lastScreeningNoteShot) lastScreeningNoteShot = null;
    const noted = shown.filter(({shot}) => shot.notes?.trim());
    const notePicker = $('#screeningNotedShots');
    notePicker.hidden = noted.length === 0;
    $('#noScreeningNotes').hidden = noted.length > 0;
    $('#noScreeningNotes').textContent = pattern ? 'No matching shots with notes' : 'No shots with notes';
    const count = `${noted.length} ${noted.length === 1 ? 'shot' : 'shots'} with notes`;
    notePicker.replaceChildren(new Option('View ' + count, ''), ...noted.map(({shot, code}) =>
      new Option(`${code} · ${shot.title} · ${notePurpose(shot)}`, shot.id)));
    notePicker.firstElementChild.disabled = true;
    $('#theaterScrub').disabled = $('#theaterPlayBtn').disabled = !playlist.length;
    const canStep = (playbackScope === 'shot' ? screeningNavigation() : playlist).some(entry => entry.shot.id !== project.activeShotId);
    $('#theaterPrevBtn').disabled = $('#theaterNextBtn').disabled = !canStep;
    const caps = getActivePerms().caps;
    $('#theaterDropNoteBtn').disabled = !playlist.length || !(caps.editShots || caps.redline);
    const picker = $('#screeningShotPicker');
    picker.replaceChildren(...shown.map(({shot, code}) => new Option(`${code} · ${shot.title}`, shot.id)));
    picker.parentElement.hidden = shown.length <= 8;
    const chapters = $('#theaterChapters');
    const ruler = $('#screeningRuler');
    ruler.hidden = !playlist.length;
    const sceneRuns = [];
    for (const {scene, duration} of playlist) {
      if (sceneRuns.at(-1)?.scene !== scene) sceneRuns.push({scene, duration: 0});
      sceneRuns.at(-1).duration += duration;
    }
    const captions = $('#screeningScenes');
    captions.hidden = !sceneRuns.length;
    captions.replaceChildren(...sceneRuns.map(({scene, duration}) => {
      const span = document.createElement('span');
      span.style.flexGrow = duration;
      span.title = scene.title;
      const label = document.createElement('b');
      label.textContent = scene.slate;
      span.append(label);
      return span;
    }));
    ruler.replaceChildren(...playlist.map(({shot, code, duration, scene}, index) => {
      const segment = document.createElement('span');
      segment.dataset.shot = shot.id;
      segment.title = code + ' · ' + shot.title;
      segment.classList.toggle('scene-start', !index || playlist[index - 1].scene !== scene);
      segment.style.flexGrow = duration;
      return segment;
    }));
    chapters.replaceChildren(...playlist.map(({shot, scene, code, duration}, index) => {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'screening-marker';
      marker.setAttribute('aria-keyshortcuts', 'Enter Space ArrowDown ArrowUp');
      marker.dataset.shot = shot.id;
      const match = matches?.get(shot.id);
      marker.hidden = Boolean(matches && !match);
      marker.dataset.matchRank = match?.rank ?? 3;
      const hasNote = Boolean(shot.notes?.trim());
      const slate = document.createElement('span');
      slate.className = 'marker-slate mono';
      slate.textContent = code;
      const name = document.createElement('span');
      name.className = 'marker-name';
      const position = document.createElement('span');
      position.className = 'screening-position';
      position.textContent = String(index + 1).padStart(2, '0');
      const title = document.createElement('span');
      title.innerHTML = highlightText(shot.title, pattern);
      name.append(position, ' ', title);
      const timing = document.createElement('span');
      timing.className = 'marker-time mono';
      timing.textContent = `${duration.toFixed(1)}s`;
      const status = document.createElement('span');
      status.className = 'marker-status';
      const statusName = STATUS_NAMES[shot.status] || 'Rough';
      status.dataset.status = shot.status || 'rough';
      status.textContent = statusName;
      const heading = document.createElement('span');
      heading.className = 'marker-heading';
      heading.append(name, ' ', timing);
      const metadata = document.createElement('span');
      metadata.className = 'marker-metadata';
      metadata.append(slate, ' ', status);
      const excess = shotDialogueOverrun(shot);
      if (excess) {
        const warning = document.createElement('span');
        warning.className = 'dialogue-warning';
        warning.textContent = `Dialogue ${excess}s over`;
        metadata.append(' ', warning);
      }
      const image = document.createElement('img');
      image.className = 'cue-thumbnail';
      image.alt = '';
      image.loading = 'lazy';
      const poster = storage.previewPose(shot)?.thumb;
      if (poster) image.src = poster;
      else image.hidden = true;
      marker.append(image, heading, ' ', metadata);
      if (match) metadata.insertAdjacentHTML('beforeend', searchExcerpt(match, pattern));
      if (hasNote) {
        const flag = document.createElement('span');
        flag.className = 'screening-flag';
        flag.textContent = shot.status === 'notes' ? 'Review note' : 'Reference note';
        metadata.append(' ', flag);
      }
      marker.dataset.noted = String(hasNote);
      marker.dataset.review = String(shot.status === 'notes');
      const label = `Shot ${index + 1} of ${playlist.length}, ${shot.title}, ${timing.textContent}, ${code}, ${statusName}, ${scene.title}${hasNote ? ', director notes · ' + notePurpose(shot) : ''}`;
      marker.title = excess ? `${label}, dialogue ${excess}s over` : label;
      marker.setAttribute('aria-description', `Shot ${index + 1} of ${playlist.length}, ${scene.title}`);
      return marker;
    }));
  }

  function revealScreeningMarker(marker) {
    if (!marker || marker.hidden) return;
    const list = $('.screening-track-wrap');
    const box = marker.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (box.top < bounds.top + 3) list.scrollTop += box.top - bounds.top - 3;
    else if (box.bottom > bounds.bottom - 3) list.scrollTop += box.bottom - bounds.bottom + 3;
    if (box.left < bounds.left) list.scrollLeft += box.left - bounds.left;
    else if (box.right > bounds.right) list.scrollLeft += box.right - bounds.right;
  }

  function screeningNoteTarget(direction, viewed) {
    if (lastScreeningNoteShot && nextShotEdit(direction, lastScreeningNoteShot)?.values.notes !== undefined) return lastScreeningNoteShot;
    if (viewed && viewed !== lastScreeningNoteShot && nextShotEdit(direction, viewed)?.values.notes !== undefined) return viewed;
    return null;
  }

  function renderScreeningState(shot) {
    const notes = shot.notes?.trim() || '';
    const current = $('#theaterChapters [aria-current="true"]');
    if (current?.dataset.shot !== shot.id) {
      const receipt = $('#noteChangeReceipt');
      if (!receipt.hidden && receipt.dataset.shot !== shot.id) receipt.hidden = true;
      const warning = $('#screeningDialogueWarning');
      const excess = shotDialogueOverrun(shot);
      warning.textContent = excess ? `Dialogue ${excess}s over` : '';
      warning.hidden = !excess;
      $('#screeningShotPicker').value = shot.id;
      const ruler = $('#screeningRuler');
      ruler.querySelector('.current')?.classList.remove('current');
      ruler.querySelector(`[data-shot="${CSS.escape(shot.id)}"]`)?.classList.add('current');
      current?.removeAttribute('aria-current');
      const marker = $(`#theaterChapters [data-shot="${CSS.escape(shot.id)}"]`);
      if (marker) {
        marker.setAttribute('aria-current', 'true');
        revealScreeningMarker(marker);
      }
    }
    for (const direction of ['undo', 'redo']) {
      const target = screeningNoteTarget(direction, shot);
      const button = $('#' + direction + 'TheaterNote');
      button.hidden = !target;
      button.disabled = button.hidden;
      if (!button.hidden) {
        const label = (direction === 'undo' ? 'Undo ' : 'Redo ') + editLabel(nextShotEdit(direction, target)) + ' · ' + target.slate;
        if (button.textContent !== label) button.textContent = label;
        const title = (player.isPlaying ? 'Pause and ' : '') + label + ' on ' + target.title;
        if (button.title !== title) button.title = title;
      }
    }
    $('#screeningNotes').hidden = false;
    $('#screeningNotes').classList.toggle('has-notes', Boolean(notes));
    $('#screeningNotes').classList.toggle('info-note', Boolean(notes) && shot.status !== 'notes');
    const status = STATUS_NAMES[shot.status] || 'Rough';
    const badge = $('#screeningStatus');
    if (badge.textContent !== status) {
      badge.textContent = status;
      badge.dataset.status = shot.status || 'rough';
      badge.title = 'Shot status: ' + status;
    }
    const purpose = notes ? notePurpose(shot) : '';
    const notePurposeEl = $('#screeningNotePurpose');
    notePurposeEl.hidden = !notes;
    if (notePurposeEl.textContent !== purpose) notePurposeEl.textContent = purpose;
    const message = notes || 'No notes on this shot.';
    if ($('#screeningNoteText').textContent !== message) $('#screeningNoteText').textContent = message;
  }

  function renderTheaterArtwork(frame) {
    const mode = $('#screeningLayers').value;
    const pose = frame.shot.poses[frame.poseIndex];
    const flattened = pose?.thumb && !pose.ink && !pose.rough && !pose.redline && pose.thumb !== storage.blankPoseThumbnail();
    $('#flattenedPoseNotice').hidden = !flattened || mode === 'all';
    player.renderFrameToCanvas($('#theaterCanvas'), frame.shot, frame.poseIndex, frame.localProgress, mode);
  }

  function syncTheaterStaticFrame() {
    const frame = player.getFrameAtTime(player.currentTime) || player.getFrameAtTime(0);
    if (!frame) {
      $('#flattenedPoseNotice').hidden = true;
      $('#theaterShotSlate').textContent = '';
      $('#theaterShotTitle').textContent = playbackScope === 'shot' && getActiveShot()?.status === 'cut' ? 'Selected shot is cut' : 'No active shots';
      $('#screeningDialogueWarning').hidden = true;
      $('#theaterTimecode').textContent = formatPlaybackTime(0) + ' / ' + formatPlaybackTime(0);
      $('#screeningStatus').textContent = '';
      $('#screeningNotes').hidden = true;
      $('#theaterDialogue').hidden = true;
      $('#theaterSfx').hidden = true;
      $('#theaterScrub').value = 0;
      $('#theaterScrub').setAttribute('aria-valuetext', '0 of 0 seconds');
      const canvas = $('#theaterCanvas');
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      canvas.setAttribute('aria-label', 'No active shots to screen');
      return;
    }
    renderTheaterArtwork(frame);
    applyBurnIn('theater', frame);
  }

  function updateScopeButtons() {
    $('#loopScopeBtn').value = playbackScope;
    $('#theaterScopeBtn').value = playbackScope;
    const range = $('#timelineRangeValue');
    range.textContent = rangeNames[playbackScope];
  }

  // ---------- CRUD ACTIONS ----------

  function selectShot(shotId, switchToDesk = false) {
    const changed = project.activeShotId !== shotId;
    if (player?.isPlaying) player.pause();
    project.activeShotId = shotId;
    if (player && playbackScope === 'shot' && changed) player.seekToTime(0);
    if (switchToDesk && activeView !== 'desk') switchView('desk');
    if (switchToDesk) setSidebarPanel('sheet');
    renderAll(true);
    const clip = $(`.tl-clip[data-tl-shot="${shotId}"]`);
    if (clip) revealTimelineClip(clip);
  }

  function revealSelectedClip() {
    const clip = $('#timelineTrack [aria-current=true]');
    if (clip?.getClientRects().length) revealTimelineClip(clip);
  }

  function updateTimelineSceneHeading() {
    const heading = $('#timelineSceneHeading');
    const viewport = $('#timelineTrackWrap');
    const shown = matchMedia('(max-width:900px)').matches && viewport.clientWidth && $('.timeline-dock').classList.contains('expanded');
    heading.hidden = !shown;
    if (!shown) return;
    const bounds = viewport.getBoundingClientRect();
    const visible = new Set();
    for (const clip of viewport.querySelectorAll('[data-tl-shot]')) {
      const rect = clip.getBoundingClientRect();
      if (rect.left >= bounds.right - 1) break;
      if (rect.right > bounds.left + 1) visible.add(clip.dataset.sceneId);
    }
    const scenes = getActiveEpisode().scenes.filter(scene => visible.has(scene.id));
    heading.hidden = !scenes.length;
    if (!scenes.length) return;
    const code = scenes.map(scene => scene.slate).join(' · ');
    const title = scenes.length === 1 ? scenes[0].title.replace(/^Scene\s*\d+\s*[—–-]\s*/i, '') : '';
    if (heading.querySelector('strong').textContent !== code) heading.querySelector('strong').textContent = code;
    if (heading.lastElementChild.textContent !== title) heading.lastElementChild.textContent = title;
  }

  function revealTimelineClip(clip) {
    const track = $('#timelineTrackWrap');
    const bounds = track.getBoundingClientRect();
    const item = clip.getBoundingClientRect();
    if (!bounds.width) return;
    if (item.width > bounds.width || item.left < bounds.left) track.scrollLeft += item.left - bounds.left - 4;
    else if (item.right > bounds.right) track.scrollLeft += item.right - bounds.right + 4;
  }

  function screeningNavigation() {
    return playbackScope === 'shot' ? getAllShotsInEpisode().filter(entry => entry.shot.status !== 'cut') : buildPlaylist();
  }

  function stepShot(delta, all = activeView === 'theater' ? screeningNavigation() : getAllShotsInEpisode()) {
    if (!all.length) return;
    const idx = all.findIndex((x) => x.shot.id === project.activeShotId);
    const nextIdx = idx < 0 ? (delta > 0 ? 0 : all.length - 1) : (idx + delta + all.length) % all.length;
    selectShot(all[nextIdx].shot.id);
    $('#shotAnnouncement').textContent = `Shot ${all[nextIdx].code}, ${all[nextIdx].shot.title}`;
    if (activeView === 'theater') {
      player.seekToShot(all[nextIdx].shot.id);
      syncTheaterStaticFrame();
    }
  }

  function addShotToScene(sceneId, afterShotId = null) {
    if (!getActivePerms().caps.editShots) return;
    const ep = getActiveEpisode();
    const scene = ep.scenes.find((s) => s.id === sceneId) || ep.scenes[0];
    if (!scene) return;
    const newShot = factory.createBlankShot(`Shot ${scene.shots.length + 1}`);
    if (afterShotId) {
      const idx = scene.shots.findIndex((s) => s.id === afterShotId);
      scene.shots.splice(idx >= 0 ? idx + 1 : scene.shots.length, 0, newShot);
    } else {
      scene.shots.push(newShot);
    }
    slates.reconcile(ep);
    project.activeShotId = newShot.id;
    const newCtx = findShotContext(newShot.id);
    logEdit('shot', 'shot.add', `Added shot ${newCtx ? newCtx.code : ''} "${newShot.title}" in ${scene.title}`, { scene: scene.title }, newCtx);
    scheduleSave();
    const trigger = document.activeElement;
    renderAll(true);
    $('#shotAnnouncement').textContent = `Added and opened ${newCtx.code}, ${newShot.title}, in ${scene.title}.`;
    if (!trigger.isConnected) {
      const current = activeView === 'board' ? $('.board-open[aria-current=true]') : $('#sceneList [aria-current=true]');
      const fallback = $('#shotSearchInput');
      (current || fallback).focus({preventScroll: true});
    }
  }

  function addShotAfterCurrent() {
    const ctx = findShotContext();
    if (!ctx) {
      const ep = getActiveEpisode();
      if (!ep.scenes.length) {
        addScene();
        return;
      }
      addShotToScene(ep.scenes[0].id);
      return;
    }
    addShotToScene(ctx.scene.id, ctx.shot.id);
  }

  function duplicateActiveShot() {
    if (!getActivePerms().caps.editShots) return;
    const ctx = findShotContext();
    if (!ctx) return;
    const copy = JSON.parse(JSON.stringify(ctx.shot));
    copy.id = factory.uid();
    delete copy.slate;
    copy.title = `${copy.title} (Copy)`;
    copy.poses = copy.poses.map((p) => ({ ...p, id: factory.uid() }));
    ctx.scene.shots.splice(ctx.shotIndex + 1, 0, copy);
    slates.reconcile(getActiveEpisode());
    project.activeShotId = copy.id;
    const copyCtx = findShotContext(copy.id);
    logEdit('shot', 'shot.duplicate', `Duplicated ${ctx.code} "${ctx.shot.title}" → ${copyCtx ? copyCtx.code : ''}`, { sourceShotId: ctx.shot.id }, copyCtx);
    scheduleSave();
    renderAll(true);
  }

  function deleteActiveShot() {
    if (!getActivePerms().caps.editShots) return;
    const ctx = findShotContext();
    if (!ctx) return;
    const dialog = $('#deleteShotDialog');
    dialog.dataset.shot = ctx.shot.id;
    dialog.returnValue = '';
    $('#deleteShotDescription').textContent = `Remove ${ctx.code} · ${ctx.shot.title} from ${ctx.scene.title}? You can undo this in the shot sheet.`;
    dialog.showModal();
  }

  function confirmShotDeletion() {
    const dialog = $('#deleteShotDialog');
    const ctx = findShotContext(dialog.dataset.shot);
    if (dialog.returnValue !== 'delete' || !ctx || !getActivePerms().caps.editShots) return;
    const shots = ctx.scene.shots;
    deletedShot = {
      shot: ctx.shot, scene: ctx.scene, index: ctx.shotIndex,
      before: shots[ctx.shotIndex - 1]?.id, after: shots[ctx.shotIndex + 1]?.id,
      episode: getActiveEpisode().id, branch: getActiveEpisode().vcs.currentBranch, user: api.getUser()?.id
    };
    logEdit('shot', 'shot.delete', `Deleted shot ${ctx.code} "${ctx.shot.title}"`, {scene: ctx.scene.title, position: ctx.shotIndex + 1}, ctx);
    shots.splice(ctx.shotIndex, 1);
    project.activeShotId = (shots[ctx.shotIndex] || shots[ctx.shotIndex - 1] || getAllShotsInEpisode()[0]?.shot)?.id || null;
    scheduleSave();
    renderAll(true);
    $('#shotAnnouncement').textContent = `${ctx.shot.title} deleted. Undo is available in the shot sheet.`;
    $('#restoreShotBtn').focus();
  }

  function canRestoreShot() {
    if (!deletedShot || !getActivePerms().caps.editShots) return false;
    const ep = getActiveEpisode();
    return deletedShot.user === api.getUser()?.id && ep.id === deletedShot.episode &&
      ep.vcs.currentBranch === deletedShot.branch && ep.scenes.includes(deletedShot.scene) &&
      !findShotContext(deletedShot.shot.id);
  }

  function restoreDeletedShot() {
    if (!canRestoreShot()) return;
    const {shot, scene, before, after, index} = deletedShot;
    const next = scene.shots.findIndex(item => item.id === after);
    const prev = scene.shots.findIndex(item => item.id === before);
    const position = next >= 0 ? next : prev >= 0 ? prev + 1 : Math.min(index, scene.shots.length);
    scene.shots.splice(position, 0, shot);
    deletedShot = null;
    project.activeShotId = shot.id;
    logEdit('shot', 'shot.restore', `Restored ${shot.slate} "${shot.title}"`, {scene: scene.title, position: position + 1});
    scheduleSave();
    renderAll(true);
    $('#shotAnnouncement').textContent = `${shot.title} restored at position ${position + 1}.`;
    $('#shotActions summary').focus();
  }

  function addScene() {
    if (!getActivePerms().caps.editShots) return;
    const ep = getActiveEpisode();
    const firstShot = factory.createBlankShot('Establishing Beat');
    const scene = {
      id: factory.uid(),
      title: `Scene ${ep.scenes.length + 1} — New Location`,
      note: '',
      shots: [firstShot]
    };
    ep.scenes.push(scene);
    slates.reconcile(ep);
    project.activeShotId = firstShot.id;
    logEdit('scene', 'scene.add', `Added scene "${scene.title}"`, { sceneId: scene.id }, findShotContext(firstShot.id));
    scheduleSave();
    renderAll(true);
  }

  function deleteScene(sceneId) {
    if (!getActivePerms().caps.editShots) return;
    const ep = getActiveEpisode();
    if (ep.scenes.length <= 1) {
      alert('An episode needs at least one scene.');
      return;
    }
    const scene = ep.scenes.find((s) => s.id === sceneId);
    if (!scene) return;
    if (!confirm(`Delete "${scene.title}" and all ${scene.shots.length} shots inside it?`)) return;
    logEdit('scene', 'scene.delete', `Deleted scene "${scene.title}" (${scene.shots.length} shots)`, { shotsRemoved: scene.shots.length }, null);
    ep.scenes = ep.scenes.filter((s) => s.id !== sceneId);
    const all = getAllShotsInEpisode(ep);
    project.activeShotId = all[0] ? all[0].shot.id : null;
    scheduleSave();
    renderAll(true);
    return true;
  }

  function moveShot(sourceShotId, targetShotId, targetSceneId) {
    if (!getActivePerms().caps.editShots) return;
    if (!sourceShotId || sourceShotId === targetShotId) return;
    const ep = getActiveEpisode();
    const prevCtx = findShotContext(sourceShotId);
    const destScene = ep.scenes.find(scene => scene.id === targetSceneId);
    if (!prevCtx || !destScene) return;
    const nextShotId = prevCtx.scene.shots[prevCtx.shotIndex + 1]?.id;
    if (prevCtx.scene === destScene && (targetShotId || undefined) === nextShotId) return;
    const [moved] = prevCtx.scene.shots.splice(prevCtx.shotIndex, 1);
    if (targetShotId) {
      const destIdx = destScene.shots.findIndex((s) => s.id === targetShotId);
      destScene.shots.splice(destIdx >= 0 ? destIdx : destScene.shots.length, 0, moved);
    } else {
      destScene.shots.push(moved);
    }

    const nextCtx = findShotContext(sourceShotId);
    logEdit(
      'shot',
      'shot.reorder',
      `Moved ${nextCtx.code} "${moved.title}" to position ${nextCtx.shotIndex + 1} in ${destScene.title}`,
      {from: `${prevCtx.scene.title} · position ${prevCtx.shotIndex + 1}`, to: `${destScene.title} · position ${nextCtx.shotIndex + 1}`},
      nextCtx
    );
    scheduleSave();
    renderAll(false);
    $('#shotAnnouncement').textContent = `${moved.title} moved to position ${nextCtx.shotIndex + 1} of ${destScene.shots.length} in ${destScene.title}.`;
  }

  // ---------- EVENT BINDING ----------

  const tallPhone = matchMedia('(max-width: 480px) and (min-height: 780px) and (max-aspect-ratio: 1/2)');
  let timelinePreference = null;
  function layoutTimeline() {
    const desk = $('#deskView');
    const expanded = timelinePreference ?? (tallPhone.matches && desk.dataset.panel === 'stage' && !desk.classList.contains('drawing-tools-open'));
    const toggle = $('#toggleTimeline');
    if (expanded === (toggle.getAttribute('aria-expanded') === 'true')) return;
    toggle.setAttribute('aria-expanded', String(expanded));
    $('#timelineAction').textContent = expanded ? 'Hide timeline' : 'Show timeline';
    toggle.querySelector('i').textContent = expanded ? '▾' : '▴';
    $('.timeline-dock').classList.toggle('expanded', expanded);
    updateTimelineSceneHeading();
    if (expanded) revealSelectedClip();
    else $('#timelineOptions').open = false;
  }

  function setDrawingToolsOpen(open) {
    $('#deskView').classList.toggle('drawing-tools-open', open);
    $('#drawingToolsToggle').setAttribute('aria-expanded', String(open));
    localStorage.setItem('studio.drawingToolsOpen', String(open));
    if (!open) {
      $('#drawingOptions').open = false;
      $('#poseActions').open = false;
    }
    placeDeskActions();
    layoutTimeline();
  }

  function placeDeskActions() {
    const desk = $('#deskView');
    const compact = matchMedia('(max-width:900px)').matches;
    const expanded = desk.classList.contains('stage-expanded');
    const add = $('#quickAddShotBtn');
    let shotControls = $('.shot-position-actions');
    if (compact && desk.classList.contains('drawing-tools-open')) shotControls = $('.pose-tools');
    else if (expanded) shotControls = $('.pose-strip-right');
    else if ((!compact && desk.dataset.sidebar === 'scenes') || (compact && desk.dataset.panel === 'scenes')) shotControls = $('#scenesPanel .rail-head');
    if (add.parentNode !== shotControls) {
      if (shotControls.matches('.shot-position-actions')) shotControls.prepend(add);
      else shotControls.append(add);
    }
    const scriptButton = $('#openBriefScript');
    const scriptTools = compact && !desk.classList.contains('drawing-tools-open') ? $('#stageToolsBar') : $('#stageScriptBrief > div');
    if (scriptButton.parentNode !== scriptTools) scriptTools.append(scriptButton);
    let parent = $('#deskSidebarHead');
    if (compact || expanded) parent = $('.stage-toolbar');
    if (compact && desk.dataset.panel === 'stage' && !desk.classList.contains('drawing-tools-open')) parent = $('#stageToolsBar');
    if (compact && desk.dataset.panel === 'sheet') parent = $('#inspectorBody');
    if (compact && desk.dataset.panel === 'scenes') parent = $('#scenesPanel .rail-foot');
    const history = $('#deskHistoryControls');
    if (parent.matches('.stage-toolbar')) {
      const anchor = matchMedia('(max-width:680px)').matches
        ? parent.querySelector(':scope > .drawing-options')
        : parent.querySelector(':scope > [aria-label="Drawing tools"]');
      if (anchor && anchor.nextElementSibling !== history) anchor.after(history);
    } else if (history.parentNode !== parent) {
      if (parent.id === 'deskSidebarHead') parent.append(history);
      else if (parent.id === 'inspectorBody') $('#scriptOverrun').after(history);
      else if (parent.id === 'stageToolsBar' || (desk.dataset.panel === 'scenes' && compact)) parent.append(history);
      else parent.prepend(history);
    }
    updateHistoryControls();
  }

  function revealCurrentSceneShot() {
    const shot = $('#sceneList [aria-current=true]');
    if (shot?.getClientRects().length) shot.scrollIntoView({block:'nearest', inline:'nearest'});
  }

  function setSidebarPanel(panel) {
    const desk = $('#deskView');
    desk.dataset.sidebar = panel;
    placeDeskActions();
    for (const tab of $$('#deskSidebarTabs [role=tab]')) {
      const selected = tab.dataset.sidebar === panel;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    if (panel === 'scenes') revealCurrentSceneShot();
  }

  function setDeskPanel(panel) {
    const desk = $('#deskView');
    desk.dataset.panel = panel;
    placeDeskActions();
    layoutTimeline();
    if (matchMedia('(max-width:900px)').matches) {
      desk.querySelector('.desk-upper').scrollTop = 0;
      document.getElementById(panel + 'Panel').scrollTop = 0;
      desk.scrollTop = 0;
      if (panel === 'scenes') revealCurrentSceneShot();
    }
    for (const tab of $$('.desk-panels [role=tab]')) {
      const selected = tab.dataset.panel === panel;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
  }

  function bindEvents() {
    const sheetTabs = $$('.sheet-tabs [role=tab]');
    const activateSheetTab = (tab) => {
      sheetTabs.forEach((button) => {
        const active = button === tab;
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        document.getElementById(button.getAttribute('aria-controls')).hidden = !active;
      });
    };
    function bindTabNavigation(tabs, activate) {
      tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => activate(tab));
        tab.addEventListener('keydown', event => {
          const destinations = {Home: 0, End: tabs.length - 1, ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length};
          if (!(event.key in destinations)) return;
          event.preventDefault();
          event.stopPropagation();
          const next = tabs[destinations[event.key]];
          activate(next);
          next.focus();
        });
      });
    }
    bindTabNavigation(sheetTabs, activateSheetTab);
    $('#openCameraSettings').addEventListener('click', () => {
      if (player.isPlaying) player.pause();
      if ($('#deskView').classList.contains('stage-expanded')) setStageExpanded(false);
      if (matchMedia('(max-width:900px)').matches) setDeskPanel('sheet');
      else setSidebarPanel('sheet');
      const tab = $('#sheetTab-camera');
      activateSheetTab(tab);
      tab.focus();
    });
    $('#scriptOverrun').addEventListener('click', () => {
      const tab = $('#sheetTab-script');
      activateSheetTab(tab);
      tab.focus();
    });
    bindTabNavigation($$('.desk-panels [role=tab]'), tab => setDeskPanel(tab.dataset.panel));
    bindTabNavigation($$('#deskSidebarTabs [role=tab]'), tab => setSidebarPanel(tab.dataset.sidebar));
    $('#openBriefScript').addEventListener('click', () => {
      if (player.isPlaying) player.pause();
      if (matchMedia('(max-width:900px)').matches) setDeskPanel('sheet');
      else setSidebarPanel('sheet');
      const tab = $('#sheetTab-script');
      activateSheetTab(tab);
      tab.focus();
    });
    const expandStage = $('#expandStageBtn');
    const toggleDrawing = $('#drawingToolsToggle');
    setDrawingToolsOpen(localStorage.getItem('studio.drawingToolsOpen') === 'true');
    toggleDrawing.addEventListener('click', () => {
      setDrawingToolsOpen(toggleDrawing.getAttribute('aria-expanded') !== 'true');
      toggleDrawing.focus({preventScroll: true});
    });
    function setStageExpanded(expanded) {
      $('#deskView').classList.toggle('stage-expanded', expanded);
      arrangeTimelineTools();
      expandStage.setAttribute('aria-pressed', String(expanded));
      expandStage.textContent = expanded ? 'Restore Desk' : 'Expand canvas';
      expandStage.title = expanded ? 'Restore Desk panels (Escape)' : 'Draw with the side panels and filmstrip hidden';
    }
    expandStage.addEventListener('click', () => setStageExpanded(expandStage.getAttribute('aria-pressed') !== 'true'));
    $('#toggleTimeline').addEventListener('click', () => {
      timelinePreference = $('#toggleTimeline').getAttribute('aria-expanded') !== 'true';
      layoutTimeline();
    });
    tallPhone.addEventListener('change', layoutTimeline);
    layoutTimeline();
    $$('.vcs-drawer').forEach((drawer) => drawer.addEventListener('click', (event) => {
      const rect = drawer.getBoundingClientRect();
      if (event.target === drawer && (event.clientX < rect.left || event.clientX > rect.right)) drawer.close();
    }));
    $('#studioCommands').addEventListener('click', (event) => {
      if (event.target.closest('button')) {
        const menu = $('.studio-menu');
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    }, true);
    document.addEventListener('click', (event) => {
      $$('.menu[open]').forEach((menu) => {
        if (!menu.contains(event.target)) menu.open = false;
      });
    });
    $$('#stagePanel button.toggle-chip').forEach((button) => setPressed(button, button.classList.contains('active')));
    const compactTools = matchMedia('(max-width: 900px)');
    const options = $('#drawingOptions');
    const brushSizeGroup = $('#brushSizeGroup');
    const phoneTools = matchMedia('(max-width:680px)');
    const screeningTransport = $('.theater-controls');
    const screeningSeek = $('.screening-seek');
    function placeScreeningTransport() {
      const frame = $('.theater-screen-wrap');
      const playback = $('.screening-transport');
      if (phoneTools.matches) {
        frame.after(screeningSeek, playback);
      } else {
        screeningTransport.prepend(playback);
        screeningTransport.after(screeningSeek);
      }
    }
    phoneTools.addEventListener('change', placeScreeningTransport);
    placeScreeningTransport();
    const wideTools = matchMedia('(min-width:1240px)');
    const wideStage = matchMedia('(min-width:1100px) and (min-height:660px)');
    const brushPanel = options.querySelector('.drawing-options-body');
    const stageViewport = $('#stageViewport');
    const poseStrip = $('.pose-strip-bar');
    const placeBrushPanel = () => {
      if (!options.open || (!compactTools.matches && !options.classList.contains('in-tool-shelf'))) return;
      const trigger = options.querySelector('summary').getBoundingClientRect();
      const desk = $('#deskView .desk-upper').getBoundingClientRect();
      const top = Math.max(6, desk.top + 4);
      const bottom = Math.min(innerHeight - 6, desk.bottom - 4);
      const above = trigger.top - top - 6;
      const below = bottom - trigger.bottom - 6;
      const upwards = above > below;
      const space = Math.max(44, upwards ? above : below);
      brushPanel.style.setProperty('--brush-height', `${space}px`);
      const y = upwards ? trigger.top - 6 - brushPanel.offsetHeight : trigger.bottom + 6;
      brushPanel.style.setProperty('--brush-top', `${Math.max(6, Math.min(y, innerHeight - brushPanel.offsetHeight - 6))}px`);
      const left = Math.min(trigger.left, innerWidth - brushPanel.offsetWidth - 8);
      brushPanel.style.setProperty('--brush-left', `${Math.max(8, left)}px`);
    };
    options.addEventListener('toggle', placeBrushPanel);
    window.addEventListener('scroll', placeBrushPanel, {passive:true, capture:true});
    window.addEventListener('resize', placeBrushPanel);
    const timelineOptions = $('#timelineOptions');
    const playRange = $('#loopScopeBtn').closest('label');
    const timecode = $('.timecode-readout');
    const timelinePosition = $('.timeline-position-info');
    const clipHint = $('.clip-edit-hint');
    const fineControls = $('#timelineFineControls');
    const timelineBar = $('.timeline-controls');
    const settingsBody = timelineOptions.querySelector('.timeline-options-body');
    const zoomControl = fineControls.querySelector('.zoom-control');
    const toolbar = $('.stage-toolbar');
    const tools = toolbar.querySelector('[aria-label="Drawing tools"]');
    const poseMenu = $('#poseActions');
    poseMenu.addEventListener('click', event => {
      if (!event.target.closest('button')) return;
      poseMenu.open = false;
      poseMenu.querySelector('summary').focus({preventScroll:true});
    });
    function arrangeTimelineTools() {
      const directing = !compactTools.matches && !$('#deskView').classList.contains('stage-expanded');
      options.open = false;
      poseMenu.open = false;
      poseMenu.hidden = !(directing || compactTools.matches);
      if (!poseMenu.hidden) {
        $('#addPoseBtn').after(poseMenu);
        poseMenu.querySelector('.menu-panel').append($('#dupPoseBtn'), $('#delPoseBtn'));
      } else {
        $('#addPoseBtn').after($('#dupPoseBtn'), $('#delPoseBtn'));
      }
      toolbar.prepend(tools);
      if (wideTools.matches || compactTools.matches) toolbar.append(brushSizeGroup);
      else brushPanel.prepend(brushSizeGroup);
      options.classList.toggle('in-tool-shelf', directing && wideStage.matches);
      if (options.classList.contains('in-tool-shelf')) toolbar.append(options);
      else if (directing) expandStage.before(options);
      else if (phoneTools.matches) tools.after(options);
      else toolbar.append(options);
      const line = $('#placeLineBtn');
      if (phoneTools.matches) tools.after(brushSizeGroup, line);
      else toolbar.append(line);
      const poseTools = $('.pose-tools');
      if (directing) poseTools.after($('#onionToggleBtn'));
      else poseTools.before($('#onionToggleBtn'));
      if (compactTools.matches) {
        const bar = $('#stageToolsBar');
        if (toggleDrawing.parentNode !== bar) bar.prepend(toggleDrawing);
      } else {
        if (toggleDrawing.nextElementSibling !== expandStage) expandStage.before(toggleDrawing);
      }
      if (directing && wideStage.matches) {
        stageViewport.after(poseStrip, toolbar);
      } else if (compactTools.matches) {
        stageViewport.after($('#stageToolsBar'), toolbar, poseStrip);
      } else {
        stageViewport.before(toolbar);
        stageViewport.after(poseStrip);
      }
      placeDeskActions();
      syncBrushSummary();
    }
    const matchToolLayout = () => {
      if (compactTools.matches && expandStage.getAttribute('aria-pressed') === 'true') {
        setStageExpanded(false);
      }
      for (const tab of $$('.desk-panels [role=tab]')) {
        const panel = document.getElementById(tab.getAttribute('aria-controls'));
        if (compactTools.matches) {
          panel.setAttribute('role', 'tabpanel');
          panel.setAttribute('aria-labelledby', tab.id);
        } else if (tab.dataset.panel === 'stage') {
          panel.setAttribute('role', 'region');
          panel.removeAttribute('aria-labelledby');
        } else {
          panel.setAttribute('role', 'tabpanel');
          panel.setAttribute('aria-labelledby', 'sidebar-' + tab.dataset.panel);
        }
      }
      const notes = $('#screeningNotes');
      const runningOrder = $('.screening-timeline');
      if (compactTools.matches) {
        runningOrder.before(notes);
        $('#theaterJumpDeskBtn').before($('#theaterDropNoteBtn'));
      } else {
        runningOrder.after(notes);
        notes.querySelector('.screening-note-history').append($('#theaterDropNoteBtn'));
      }
      const search = $('#deskSearchHome');
      const count = $('#deskSearchCount');
      const filterHome = $('#deskFilterHome');
      if (compactTools.matches) {
        $('#scenesPanel .rail-head').after(search, count, filterHome);
        $('#scenesPanel .rail-foot').append($('#moreRailShots'));
      } else {
        $('#deskSidebarHead').prepend(search, count);
        $('#scenesPanel .rail-head').prepend(filterHome);
        $('#sidebarShotHistory').append($('#moreRailShots'));
      }
      timelineOptions.open = false;
      timelineOptions.hidden = false;
      if (compactTools.matches) {
        timelineBar.append(timelineOptions);
        timelineBar.after(clipHint);
        fineControls.prepend(zoomControl, $('#headerShortcutToggle'));
        settingsBody.append(timecode, playRange, fineControls);
        $('#timelineSettingsLabel').textContent = 'Loop';
        $('#timelineRangeValue').hidden = false;
      } else {
        $('.transport-group').append(playRange);
        timelineBar.append(timelinePosition, fineControls);
        timelinePosition.append(timecode);
        timelineBar.after(clipHint);
        settingsBody.append(zoomControl, $('#headerShortcutToggle'));
        fineControls.prepend(timelineOptions);
        $('#timelineSettingsLabel').textContent = 'Timeline settings';
        $('#timelineRangeValue').hidden = true;
      }
      updateScopeButtons();
      $('.layer-actions').prepend($('#resetCamBoxBtn'));
      arrangeTimelineTools();
      if (compactTools.matches) {
        $('.desk-panel-bar').after($('#timelineSearchSummary'));
      } else {
        $('.timeline-filmstrip').prepend($('#timelineSearchSummary'));
      }
    };
    wideStage.addEventListener('change', arrangeTimelineTools);
    wideTools.addEventListener('change', arrangeTimelineTools);
    phoneTools.addEventListener('change', arrangeTimelineTools);
    compactTools.addEventListener('change', matchToolLayout);
    matchToolLayout();
    const narrowHeader = matchMedia('(max-width: 680px)');
    const phoneNav = $('#phoneNavigation');
    const wideHeader = matchMedia('(min-width: 1240px)');
    const arrangeHeader = () => {
      const closeLog = $('#closeLogBtn');
      const logActions = $('#logActions');
      if (narrowHeader.matches) closeLog.parentNode.after(logActions);
      else closeLog.before(logActions);
      const toolbar = $('.topbar');
      const accountTools = $('.topbar-right');
      const projectMenu = $('.project-menu');
      const views = $('.view-tabs');
      const context = $('.context-bar');
      const cuts = $('.vcs-bar');
      const runtime = $('.runtime-pill');
      const timing = $('#runtimeSettings');
      const saveIndicator = $('.save-indicator');
      const wordmark = $('.studio-header .wordmark');
      toolbar.after(context);
      phoneNav.hidden = !narrowHeader.matches;
      if (narrowHeader.matches) phoneNav.append(views, accountTools);
      else toolbar.append(views, accountTools);
      toolbar.prepend(wordmark);
      context.append(runtime);
      runtime.prepend($('#compactCutState'));
      if (wideHeader.matches) {
        toolbar.insertBefore(projectMenu, views);
        toolbar.insertBefore(cuts, accountTools);
        cuts.append($('#openLogBtn'));
        $('.cut-overview').append(saveIndicator);
        $('.project-fields').append(timing);
      } else {
        $('#guestSignIn').after($('#openLogBtn'));
        $('#compactCutState').after(saveIndicator);
        if (narrowHeader.matches) {
          toolbar.append(projectMenu, runtime);
        } else {
          context.prepend(projectMenu);
        }
        if (narrowHeader.matches) context.append(cuts);
        else context.append(cuts, runtime);
        if (narrowHeader.matches) $('.project-fields').append(timing);
        else runtime.append(timing);
      }
    };
    narrowHeader.addEventListener('change', arrangeHeader);
    wideHeader.addEventListener('change', arrangeHeader);
    arrangeHeader();

    // Reparenting a focused control on a breakpoint change can leave focus on body.
    // Remember its identity so keyboard users stay in the same task after reflow.
    let lastControl = null;
    document.addEventListener('focusin', event => { lastControl = event.target; });
    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('input, textarea, button, select, summary, a, [tabindex]')) lastControl = null;
    }, {capture:true});
    function restoreLayoutFocus() {
      const before = lastControl;
      if (!before?.isConnected || before === document.body) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if ((active !== document.body && active !== before) || lastControl !== before) return;
        if (active === before && before.getClientRects().length) return;
        const modal = document.querySelector('dialog:modal');
        if (modal && !modal.contains(before)) return;
        const desk = $('#deskView');
        const panel = before.closest('#sheetPanel, #scenesPanel, #stagePanel');
        if (activeView === 'desk' && panel && !panel.getClientRects().length) {
          const name = panel.id.replace('Panel', '');
          if (compactTools.matches) setDeskPanel(name);
          else if (name !== 'stage') setSidebarPanel(name);
        }
        const tabName = before.dataset.sidebar || before.dataset.panel;
        const alternateTab = tabName && document.getElementById((compactTools.matches ? 'deskTab-' : 'sidebar-') + tabName);
        const fallback = modal || (activeView === 'desk' && compactTools.matches ? desk.querySelector('.desk-panels [aria-selected=true]') : $('#' + activeView + 'View'));
        const candidates = [before, before.closest('details:not([open])')?.querySelector('summary'), alternateTab];
        if (before === expandStage) candidates.push(toggleDrawing);
        if (before.closest('.timeline-dock')) candidates.push($('#toggleTimeline'));
        if (before.matches('#compactCutState, #branchQuickBtn')) candidates.push($('#compactCutState'), $('#branchQuickBtn'));
        candidates.push(fallback);
        const next = candidates.find(el => el && !el.disabled && el.getClientRects().length);
        next?.focus({preventScroll:true});
      });
    }
    for (const breakpoint of [compactTools, phoneTools, wideTools, wideStage, narrowHeader, wideHeader]) {
      breakpoint.addEventListener('change', restoreLayoutFocus);
    }
    window.addEventListener('focus', refreshLogCount);
    // Top bar
    $('#showTitleInput').addEventListener('input', (e) => {
      project.title = e.target.value;
      $('#projectName').textContent = project.title || 'Untitled project';
      const opt = $(`#seriesSelect option[value="${project.id}"]`);
      if (opt) opt.textContent = project.title || 'Untitled Series';
      scheduleSave();
    });
    $('#showTitleInput').addEventListener('change', (e) => {
      logEdit('episode', 'series.rename', `Renamed series to "${e.target.value}"`, { title: e.target.value }, null);
    });

    $('#seriesSelect').addEventListener('change', (e) => {
      player.pause();
      setActiveSeries(e.target.value);
      scheduleSave();
      renderAll(true);
    });

    $('#addSeriesBtn').addEventListener('click', () => {
      const name = prompt('New cartoon series title:', `Untitled Series ${library.series.length + 1}`);
      if (!name || !name.trim()) return;
      player.pause();
      const created = factory.createBlankSeries(name.trim());
      library.series.push(created);
      setActiveSeries(created.id);
      logEdit('episode', 'series.add', `Created new cartoon series "${created.title}"`, { seriesId: created.id }, null);
      scheduleSave();
      renderAll(true);
    });

    $('#episodeSelect').addEventListener('change', (e) => {
      player.pause();
      project.activeEpisodeId = e.target.value;
      const all = getAllShotsInEpisode();
      project.activeShotId = all[0] ? all[0].shot.id : null;
      scheduleSave();
      renderAll(true);
    });

    $('#addEpisodeBtn').addEventListener('click', () => {
      player.pause();
      const firstShot = factory.createBlankShot('Cold Open Establisher');
      const ep = {
        id: factory.uid(),
        title: `Ep ${String(project.episodes.length + 1).padStart(2, '0')} — Untitled`,
        intent: '',
        scenes: [{ id: factory.uid(), title: 'Scene 1 — Opening', note: '', shots: [firstShot] }]
      };
      project.episodes.push(ep);
      project.activeEpisodeId = ep.id;
      project.activeShotId = firstShot.id;
      vcs.ensureEpisodeVcs(ep);
      logEdit('episode', 'episode.add', `Created episode "${ep.title}"`, { episodeId: ep.id }, null);
      scheduleSave();
      renderAll(true);
    });

    $('#editEpisodeBtn').addEventListener('click', () => {
      const ep = getActiveEpisode();
      $('#modalEpisodeTitle').value = ep.title || '';
      $('#modalEpisodeIntent').value = ep.intent || '';
      $('#modalDeleteEpisodeBtn').disabled = project.episodes.length <= 1;
      $('#episodeModal').showModal();
    });

    $('#modalSaveEpisodeBtn').addEventListener('click', () => {
      const ep = getActiveEpisode();
      const prevTitle = ep.title;
      const title = $('#modalEpisodeTitle').value.trim();
      if (title) ep.title = title;
      ep.intent = $('#modalEpisodeIntent').value.trim();
      logEdit('episode', 'episode.update', `Updated episode settings for "${ep.title}"`, { before: prevTitle, after: ep.title }, null);
      scheduleSave();
      renderTopBar();
      renderBoardView();
    });

    $('#modalDeleteEpisodeBtn').addEventListener('click', () => {
      if (project.episodes.length <= 1) return;
      const ep = getActiveEpisode();
      if (!confirm(`Delete episode "${ep.title}"?`)) return;
      logEdit('episode', 'episode.delete', `Deleted episode "${ep.title}"`, { episodeId: ep.id }, null);
      project.episodes = project.episodes.filter((e) => e.id !== ep.id);
      project.activeEpisodeId = project.episodes[0].id;
      const all = getAllShotsInEpisode();
      project.activeShotId = all[0] ? all[0].shot.id : null;
      $('#episodeModal').close();
      scheduleSave();
      renderAll(true);
    });

    $$('.view-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.view);
        $(`#${activeView}View`).focus({preventScroll: true});
      });
    });

    $('#fpsToggleBtn').addEventListener('click', () => {
      const prevFps = project.fps;
      project.fps = project.fps === 24 ? 12 : 24;
      logEdit('timing', 'fps.change', `Switched show frame rate: ${prevFps}fps → ${project.fps}fps`, { before: prevFps, after: project.fps }, null);
      scheduleSave();
      renderTopBar();
      renderInspector();
      renderTimeline();
      renderBoardView();
      if (activeView === 'theater' && !player.isPlaying) syncTheaterStaticFrame();
    });

    $('#printSheetBtn').addEventListener('click', () => {
      storage.openPrintStoryboardSheet(project, getActiveEpisode());
    });

    $('#exportBtn').addEventListener('click', () => storage.exportSeriesJson(project));

    $('#importFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        player.pause();
        const incomingSeries = Array.isArray(parsed.series) ? parsed.series : [parsed];
        for (const series of incomingSeries) {
          const previous = library.series.find(item => item.id === series.id);
          for (const episode of series.episodes || []) {
            const prior = previous?.episodes.find(item => item.id === episode.id);
            slates.reconcile(episode, prior?.slateBook);
          }
        }
        if (parsed.series && Array.isArray(parsed.series) && parsed.series.length) {
          library = parsed;
          setActiveSeries(library.activeSeriesId);
        } else if (parsed.episodes && parsed.episodes.length) {
          const imported = { ...parsed, id: parsed.id || factory.uid(), fps: parsed.fps || 24 };
          const existingIdx = library.series.findIndex((s) => s.id === imported.id);
          if (existingIdx >= 0) library.series[existingIdx] = imported;
          else library.series.push(imported);
          setActiveSeries(imported.id);
        } else {
          throw new Error('Invalid');
        }
        logEdit('episode', 'series.import', `Imported board file "${file.name}"`, { fileName: file.name }, null);
        scheduleSave();
        renderAll(true);
      } catch (_) {
        alert('That file does not look like a valid Scene Manager board JSON.');
      }
      e.target.value = '';
    });

    for (const button of $$('#shortcutsBtn, #timelineKeys, #theaterKeys')) {
      button.addEventListener('click', () => $('#shortcutsModal').showModal());
    }
    $('#closeShortcutsBtn').addEventListener('click', () => $('#shortcutsModal').close());

    const searchDesk = $('#shotSearchInput');
    const clearDeskSearch = () => {
      setShotSearch('');
      searchDesk.focus();
    };
    searchDesk.addEventListener('input', () => {
      if (activeView === 'desk' && !compactTools.matches && $('#deskView').dataset.sidebar !== 'scenes') setSidebarPanel('scenes');
      setShotSearch(searchDesk.value);
    });
    function resetShotFilters() {
      $('#boardStatusFilter').value = 'all';
      setShotSearch('');
    }
    function showUnfilteredTimeline() {
      resetShotFilters();
      const clip = $('.tl-clip[aria-current=true]');
      if (clip?.getClientRects().length) {
        clip.focus({preventScroll: true});
        revealTimelineClip(clip);
      } else {
        const fallback = compactTools.matches ? $('.desk-panels [aria-selected=true]') : searchDesk;
        (fallback?.getClientRects().length ? fallback : $('#deskView')).focus({preventScroll: true});
      }
    }
    $('#clearTimelineSearch').addEventListener('click', showUnfilteredTimeline);
    $('#stageSearchStatus').addEventListener('click', showUnfilteredTimeline);
    $('#revealOpenShot').addEventListener('click', () => {
      resetShotFilters();
      $('#sceneList [aria-current=true]')?.focus();
    });
    $('#clearDeskSearch').addEventListener('click', clearDeskSearch);
    searchDesk.addEventListener('keydown', event => {
      if (!['Escape', 'Enter', 'ArrowDown'].includes(event.key)) return;
      if (activeView !== 'desk') {
        event.preventDefault();
        const selector = activeView === 'board' ? '.board-open' : '.screening-marker:not([hidden])';
        const best = [...$$(selector)].sort((a, b) => a.dataset.matchRank - b.dataset.matchRank)[0];
        if (event.key === 'Escape') {
          setShotSearch('');
          searchDesk.focus();
        } else if (event.key === 'Enter') best?.click();
        else best?.focus();
        return;
      }
      if (!compactTools.matches && ['Escape','Enter','ArrowDown'].includes(event.key)) setSidebarPanel('scenes');
      if (event.key === 'Escape') {
        event.preventDefault();
        setShotSearch('');
        ($('#sceneList [aria-current=true]') || $('#deskView')).focus();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        $('#sceneList [data-select-shot]')?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        $('#sceneList [data-select-shot]')?.focus();
      }
    });

    // Left rail delegation
    $('#addSceneBtn').addEventListener('click', addScene);
    const sceneList = $('#sceneList');
    const sheet = $('#sheetPanel');
    const moreFields = $('#moreShotFields');
    function nextSheetField() {
      if (!sheet.clientHeight) return null;
      const page = sheet.querySelector('[role=tabpanel]:not([hidden])');
      const bottom = sheet.getBoundingClientRect().bottom;
      const fields = page?.querySelectorAll('input, select, textarea, button, dd, p') || [];
      return Array.from(fields).find(field => field.getClientRects().length && field.getBoundingClientRect().bottom > bottom + 1);
    }
    const sheetEdge = () => {
      const more = Boolean(nextSheetField());
      sheet.parentElement.classList.toggle('more-sheet-fields', more);
      moreFields.hidden = !more;
    };
    moreFields.addEventListener('click', () => {
      const next = nextSheetField();
      if (!next) return;
      const focus = next.matches('input:enabled, select:enabled, textarea:enabled, button:enabled') ? next : sheet;
      focus.focus({preventScroll:true});
      next.scrollIntoView({block:'center'});
    });
    const sheetObserver = new ResizeObserver(sheetEdge);
    sheetObserver.observe(sheet);
    sheetObserver.observe($('#inspectorBody'));
    sheet.addEventListener('scroll', sheetEdge, {passive:true});
    sceneList.addEventListener('scroll', updateRailScrollCue, {passive: true});
    sceneList.addEventListener('toggle', updateRailScrollCue, true);
    new ResizeObserver(updateRailScrollCue).observe(sceneList);
    document.fonts.ready.then(updateRailScrollCue);
    $('#moreRailShots').addEventListener('click', () => {
      const edge = sceneList.getBoundingClientRect().bottom;
      const next = [...sceneList.querySelectorAll('.shot-tree-item')].find(shot => shot.getBoundingClientRect().bottom > edge + 1);
      if (next) {
        next.focus({preventScroll: true});
        next.scrollIntoView({block: 'center', inline: 'nearest'});
      } else sceneList.scrollTop = sceneList.scrollHeight;
    });
    $('#sceneList').addEventListener('keydown', (e) => {
      const disclosure = e.target.closest('.search-scene[open]');
      if (e.key === 'Escape' && disclosure) {
        e.preventDefault();
        disclosure.open = false;
        disclosure.querySelector('summary').focus();
        return;
      }
      const button = e.target.closest('[data-select-shot]');
      if (!button || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft'].includes(e.key)) return;
      e.preventDefault();
      const visible = [...$('#sceneList').querySelectorAll('[data-select-shot]')];
      const step = ['ArrowDown','ArrowRight'].includes(e.key) ? 1 : -1;
      const next = visible[(visible.indexOf(button) + step + visible.length) % visible.length];
      selectShot(next.dataset.selectShot);
      const selected = findShotContext();
      $('#shotAnnouncement').textContent = `Shot ${selected.code}, ${selected.shot.title}`;
      $('#sceneList [aria-current="true"]')?.focus();
    });
    $('#sceneList').addEventListener('click', (e) => {
      const sel = e.target.closest('[data-select-shot]');
      if (sel) {
        finishShotSearch();
        selectShot(sel.dataset.selectShot);
        const ctx = findShotContext();
        $('#shotAnnouncement').textContent = `Opened ${ctx.code}, ${ctx.shot.title}`;
        if (matchMedia('(max-width: 900px)').matches) {
          setDeskPanel('stage');
          $('[data-panel="stage"][aria-controls]').focus();
        } else {
          setSidebarPanel('sheet');
          $('#sidebar-sheet').focus({preventScroll: true});
        }
        return;
      }
      const addBtn = e.target.closest('[data-add-shot-scene]');
      if (addBtn) {
        addShotToScene(addBtn.dataset.addShotScene);
        return;
      }
      const edit = e.target.closest('[data-edit-scene]');
      if (edit) openSceneSettings(edit.dataset.editScene);
    });

    const sceneDialog = $('#sceneSettingsDialog');
    const sceneName = $('#sceneNameField');
    const currentSceneSetting = () => getActiveEpisode().scenes.find(scene => scene.id === sceneDialog.dataset.scene);
    function openSceneSettings(id) {
      const ep = getActiveEpisode();
      const scene = ep.scenes.find(item => item.id === id);
      if (!scene || !getActivePerms().caps.editShots) return;
      sceneDialog.dataset.scene = id;
      sceneName.setCustomValidity('');
      sceneName.value = scene.title;
      $('#sceneSettingsTitle').textContent = `Scene settings · ${scene.slate}`;
      const remove = $('#removeSceneBtn');
      remove.disabled = ep.scenes.length < 2;
      remove.title = remove.disabled ? 'An episode needs at least one scene' : 'Delete this scene and its shots';
      sceneDialog.showModal();
      sceneName.select();
    }
    function focusSceneSettings(id) {
      const view = activeView === 'desk' ? $('#sceneList') : $('#boardScenesContainer');
      const trigger = view.querySelector(`[data-edit-scene="${CSS.escape(id)}"]`) || view.querySelector('[data-edit-scene]');
      (trigger || $(`#${activeView}View`)).focus();
    }
    sceneDialog.querySelector('form').addEventListener('submit', event => {
      if (event.submitter?.value !== 'save') return;
      event.preventDefault();
      const scene = currentSceneSetting();
      const title = sceneName.value.trim();
      if (!title) {
        sceneName.setCustomValidity('Enter a scene title.');
        sceneName.reportValidity();
        return;
      }
      sceneDialog.close();
      if (!scene || !getActivePerms().caps.editShots || title === scene.title) return;
      const before = scene.title;
      scene.title = title;
      logEdit('scene', 'scene.rename', `Renamed scene: "${before}" → "${title}"`, {before, after: title}, null);
      scheduleSave();
      renderAll(false);
      $('#shotAnnouncement').textContent = `Renamed scene to ${title}.`;
      focusSceneSettings(scene.id);
    });
    $('#cancelSceneSettings').addEventListener('click', () => sceneDialog.close());
    sceneName.addEventListener('input', () => sceneName.setCustomValidity(''));
    $('#removeSceneBtn').addEventListener('click', () => {
      const id = sceneDialog.dataset.scene;
      if (deleteScene(id)) {
        sceneDialog.close();
        focusSceneSettings(id);
      }
    });

    $('#cameraPlacement').addEventListener('change', (e) => {
      const shot = getActiveShot();
      if (!shot) return;
      const axis = e.target.dataset.cameraAxis;
      if (!axis || !getActivePerms().caps.editShots || !Number.isFinite(e.target.valueAsNumber)) {
        renderCameraPlacement(shot);
        return;
      }
      const key = $('#cameraEndpoint').value;
      const frame = { x: 0, y: 0, w: 1, h: 1, ...shot[key] };
      frame[axis] = Math.max(Number(e.target.min), Math.min(Number(e.target.max), e.target.valueAsNumber)) / 100;
      frame.x = Math.min(frame.x, 1 - frame.w);
      frame.y = Math.min(frame.y, 1 - frame.h);
      const full = { x: 0, y: 0, w: 1, h: 1 };
      stage.onCameraChange(key === 'cameraStart' ? frame : shot.cameraStart || full, key === 'cameraEnd' ? frame : shot.cameraEnd || full);
      stage.redrawOverlay();
    });

    // Stage toolbar
    $$('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveTool(btn.dataset.tool);
      });
    });

    const lineDialog = $('#lineDialog');
    const lineForm = $('#lineForm');
    const readPoint = name => ({
      x: lineForm.elements[name + 'X'].valueAsNumber / 100,
      y: lineForm.elements[name + 'Y'].valueAsNumber / 100
    });
    function previewLine() {
      const canvas = $('#linePreview');
      const ctx = canvas.getContext('2d');
      const {width, height} = canvas;
      stage.drawComposite(canvas);
      if (!lineForm.matches(':valid')) return;
      const start = readPoint('start'), end = readPoint('end');
      ctx.beginPath();
      ctx.moveTo(start.x * width, start.y * height);
      ctx.lineTo(end.x * width, end.y * height);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = '#71390e';
      ctx.lineWidth = 2;
      ctx.stroke();
      for (const point of [start, end]) {
        ctx.beginPath();
        ctx.arc(point.x * width, point.y * height, 4, 0, 2 * Math.PI);
        ctx.fillStyle = '#ffce70';
        ctx.fill();
        ctx.stroke();
      }
    }
    let linePose;
    $('#placeLineBtn').addEventListener('click', () => {
      if (player.isPlaying) player.pause();
      linePose = stage.currentPose;
      if (!linePose || !stage.activeLayerName || !stage.canUseCurrentTool()) return;
      const ctx = findShotContext();
      $('#lineContext').textContent = `${ctx.code} · ${linePose.label || 'Pose'} · ${stage.tool} · ${stage.brushSize} px`;
      lineForm.reset();
      $('#lineError').hidden = true;
      lineDialog.showModal();
      lineForm.elements.startX.select();
      previewLine();
    });
    lineForm.addEventListener('input', previewLine);
    $('#cancelLine').addEventListener('click', () => lineDialog.close());
    lineDialog.addEventListener('close', () => {
      if (!$('dialog[open]') && activeView === 'desk') $('#placeLineBtn').focus({preventScroll: true});
    });
    lineForm.addEventListener('submit', e => {
      e.preventDefault();
      if (stage.currentPose === linePose && stage.placeLine(readPoint('start'), readPoint('end'))) {
        $('#shotAnnouncement').textContent = `Line placed with the ${stage.tool} tool on ${findShotContext().code}, ${linePose.label || 'current pose'}.`;
        lineDialog.close();
      } else {
        const error = $('#lineError');
        error.textContent = stage.loadingPose ? 'Loading this pose. Try again in a moment.' : 'This pose is no longer available for drawing.';
        error.hidden = false;
      }
    });

    options.addEventListener('click', syncBrushSummary);
    $('#brushSizeInput').addEventListener('input', (e) => {
      stage.setBrushSize(e.target.value);
      $('#brushSizeVal').textContent = `${e.target.value} px`;
      e.target.setAttribute('aria-valuetext', `${e.target.value} pixels`);
      syncBrushSummary();
    });

    $('#undoBtn').addEventListener('click', () => restoreLatestEdit('undo'));
    $('#redoBtn').addEventListener('click', () => restoreLatestEdit('redo'));
    $('#clearLayerBtn').addEventListener('click', () => {
      if (stage.activeLayerName && confirm(`Clear the ${stage.activeLayerName} layer of ${getActivePose()?.label || 'this pose'}? You can undo this change.`)) {
        stage.clearActiveLayer();
      }
    });

    $('#onionToggleBtn').addEventListener('click', (e) => {
      const next = !stage.showOnion;
      setPressed(e.currentTarget, next);
      stage.setLayerVisibility({ onion: next });
      $('#shotAnnouncement').textContent = next ? 'Onion skin on.' : 'Onion skin off.';
    });

    $('#guidesToggleBtn').addEventListener('click', (e) => {
      const next = !stage.showGuides;
      setPressed(e.currentTarget, next);
      stage.setLayerVisibility({ guides: next });
    });

    $('#redlineVisBtn').addEventListener('click', (e) => {
      const next = !stage.showRedline;
      setPressed(e.currentTarget, next);
      stage.setLayerVisibility({ redline: next });
    });

    $('#roughVisBtn').addEventListener('click', (e) => {
      const next = !stage.showRough;
      setPressed(e.currentTarget, next);
      stage.setLayerVisibility({ rough: next });
    });

    $('#refImageInput').addEventListener('change', (e) => {
      if (e.target.files[0]) {
        stage.placeReferenceImage(e.target.files[0]);
        stage.setLayerVisibility({ rough: true });
        setPressed($('#roughVisBtn'), true);
        syncBrushSummary();
      }
      e.target.value = '';
    });

    // Pose strip
    $('#poseList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-select-pose]');
      if (!btn) return;
      const shot = getActiveShot();
      if (!shot) return;
      const index = btn.dataset.selectPose;
      shot.activePoseIndex = Number(index);
      scheduleSave();
      loadActiveShotIntoStage();
      renderTimeline();
      $(`[data-select-pose="${index}"]`)?.focus({preventScroll: true});
    });

    $('#addPoseBtn').addEventListener('click', () => {
      const shot = getActiveShot();
      if (!shot) return;
      const pose = factory.createBlankPose(`Pose ${shot.poses.length + 1}`);
      rememberPoseEdit(shot, 'add pose');
      shot.poses.push(pose);
      shot.activePoseIndex = shot.poses.length - 1;
      const ctx = findShotContext(shot.id);
      $('#shotAnnouncement').textContent = `Added and selected ${pose.label} on ${ctx.code}.`;
      logEdit('shot', 'pose.add', `Added Pose ${shot.poses.length} on ${ctx ? ctx.code : shot.title}`, { poseCount: shot.poses.length }, ctx);
      scheduleSave();
      loadActiveShotIntoStage();
      renderTimeline();
    });

    $('#dupPoseBtn').addEventListener('click', () => {
      const shot = getActiveShot();
      const pose = getActivePose(shot);
      if (!shot || !pose) return;
      const copy = { ...pose, id: factory.uid(), label: `Pose ${shot.poses.length + 1}` };
      rememberPoseEdit(shot, 'duplicate pose');
      shot.poses.splice(shot.activePoseIndex + 1, 0, copy);
      shot.activePoseIndex += 1;
      const ctx = findShotContext(shot.id);
      $('#shotAnnouncement').textContent = `Duplicated ${pose.label} and selected ${copy.label} on ${ctx.code}.`;
      logEdit('shot', 'pose.duplicate', `Duplicated Pose ${shot.activePoseIndex} on ${ctx ? ctx.code : shot.title}`, { poseCount: shot.poses.length }, ctx);
      scheduleSave();
      loadActiveShotIntoStage();
      renderTimeline();
    });

    $('#delPoseBtn').addEventListener('click', () => {
      const shot = getActiveShot();
      if (!shot || shot.poses.length <= 1) return;
      const removedNum = shot.activePoseIndex + 1;
      rememberPoseEdit(shot, 'delete pose');
      shot.poses.splice(shot.activePoseIndex, 1);
      shot.activePoseIndex = Math.max(0, shot.activePoseIndex - 1);
      const ctx = findShotContext(shot.id);
      $('#shotAnnouncement').textContent = `Deleted pose ${removedNum}. Selected ${getActivePose(shot).label} on ${ctx.code}.`;
      logEdit('shot', 'pose.delete', `Deleted Pose ${removedNum} on ${ctx ? ctx.code : shot.title}`, { poseCount: shot.poses.length }, ctx);
      scheduleSave();
      loadActiveShotIntoStage();
      renderTimeline();
    });

    $('#resetCamBoxBtn').addEventListener('click', () => {
      const shot = getActiveShot();
      if (!shot) return;
      const before = {cameraMove: shot.cameraMove, cameraStart: shot.cameraStart, cameraEnd: shot.cameraEnd};
      shot.cameraMove = 'Static';
      shot.cameraStart = { x: 0, y: 0, w: 1, h: 1 };
      shot.cameraEnd = { x: 0, y: 0, w: 1, h: 1 };
      const ctx = findShotContext(shot.id);
      rememberShotEdit(shot, before);
      logEdit('camera', 'camera.reset', `Reset camera box to Static on ${ctx ? ctx.code : shot.title}`, { before: before.cameraMove, after: 'Static' }, ctx);
      scheduleSave();
      renderInspector();
      renderStageMeta();
      stage.redrawOverlay();
    });

    $('#quickAddShotBtn').addEventListener('click', addShotAfterCurrent);

    // Inspector fields
    let textEdit = null;
    function finishTextEdit() {
      if (!textEdit) return;
      const {key, before, after, context} = textEdit;
      textEdit = null;
      if (after === before) return;
      if (key !== 'notes') {
        if (key === 'title') context.shotTitle = after;
        recordFieldEdit(context, key, before, after);
        return;
      }
      api.recordEdit({
        ...context, category: 'shot', action: 'shot.notes',
        summary: `Edited director notes on ${context.shotCode} (${context.shotTitle})`,
        details: {field:'notes', before, after}
      });
      $('#shotAnnouncement').textContent = `${context.shotCode}, director note ${after.trim() ? 'updated' : 'cleared'}.`;
    }
    window.addEventListener('pagehide', () => {
      finishTextEdit();
      finishTypedTiming();
      for (const key of fieldEditBuffers.keys()) flushFieldEdit(key);
      api.flushLogBatch(true);
    });
    const bindShotField = (selector, key, opts = {}) => {
      const el = $(selector);
      if (!opts.event) {
        el.addEventListener('blur', finishTextEdit);
        el.addEventListener('change', finishTextEdit);
      }
      el.addEventListener(opts.event || 'input', (e) => {
        const ctx = findShotContext();
        if (!ctx) return;
        const shot = ctx.shot;
        const prevVal = shot[key];
        const val = e.target.value;
        const before = key === 'cameraMove' ? {cameraMove: prevVal, cameraStart: shot.cameraStart, cameraEnd: shot.cameraEnd} : {[key]: prevVal};
        shot[key] = val;
        if (key === 'notes') updateSheetNoteFlag(shot);
        if (key === 'cameraMove' && val !== 'Custom Box') {
          const preset = getCameraPreset(val);
          shot.cameraStart = preset.cameraStart;
          shot.cameraEnd = preset.cameraEnd;
          stage.redrawOverlay();
          renderCameraPlacement(shot);
        }
        if (key === 'dialogue') {
          updateDialogueMeter(shot);
        }
        if (opts.event) {
          rememberShotEdit(shot, before);
          logFieldEditDebounced(ctx, key, prevVal, val);
        } else {
          if (textEdit && (textEdit.ctx.shot !== shot || textEdit.key !== key)) finishTextEdit();
          if (!textEdit) textEdit = {ctx, key, before: prevVal || '', context: editContext(ctx), entry: null};
          textEdit.after = val;
          if (textEdit.before !== val && !textEdit.entry) {
            textEdit.entry = rememberShotEdit(shot, {[key]: textEdit.before});
          } else if (textEdit.before === val && textEdit.entry) {
            const history = shotHistory.get(shot);
            history.undo = history.undo.filter(entry => entry !== textEdit.entry);
            textEdit.entry = null;
            updateHistoryControls();
          }
        }
        scheduleSave();
        renderTopBar();
        renderSceneTree();
        renderStageMeta();
        renderTimeline();
      });
    };

    bindShotField('#shotTitleInput', 'title');
    $('#shotStatusSelect').addEventListener('change', event => changeShotStatus(findShotContext(), event.target.value));
    bindShotField('#shotFramingSelect', 'framing', { event: 'change' });
    bindShotField('#shotAngleSelect', 'angle', { event: 'change' });
    bindShotField('#shotMoveSelect', 'cameraMove', { event: 'change' });
    bindShotField('#shotActionInput', 'action');
    bindShotField('#shotSpeakerInput', 'speaker');
    bindShotField('#shotDeliveryInput', 'delivery');
    bindShotField('#shotDialogueInput', 'dialogue');
    bindShotField('#shotSfxInput', 'sfx');
    bindShotField('#shotTransitionSelect', 'transition', { event: 'change' });
    bindShotField('#shotTagsInput', 'tags');
    bindShotField('#shotContinuityInput', 'continuity');
    bindShotField('#shotNotesInput', 'notes');

    const timeUnit = $('#deskTimeUnit');
    function labelDeskTime() {
      const seconds = timeUnit.value === 'seconds';
      const timer = $('.timecode-readout');
      const units = seconds ? 'seconds' : 'minutes, seconds, frames';
      timer.title = units;
      timer.setAttribute('aria-label', 'Playhead and total runtime in ' + units);
      const format = seconds ? 'Seconds' : 'MM:SS:FF';
      timer.querySelector('.tc-format').textContent = format;
      $('#rangeTimeFormat').textContent = $('#theaterTimeFormat').textContent = format;
    }
    timeUnit.value = localStorage.getItem('studio.deskTimeUnit') === 'timecode' ? 'timecode' : 'seconds';
    labelDeskTime();
    timeUnit.addEventListener('change', () => {
      localStorage.setItem('studio.deskTimeUnit', timeUnit.value);
      labelDeskTime();
      renderTimeline();
    });

    const durationInput = $('#shotDurationInput');
    let typedTiming = null;
    const clampDuration = value => Math.max(0.2, Math.min(60, Math.round(value * 10) / 10));
    durationInput.addEventListener('input', () => {
      const ctx = findShotContext();
      if (!ctx || !getActivePerms().caps.editShots) return;
      if (!typedTiming || typedTiming.shot !== ctx.shot) {
        finishTypedTiming();
        for (const key of fieldEditBuffers.keys()) flushFieldEdit(key);
        typedTiming = {shot: ctx.shot, context: editContext(ctx), before: Number(ctx.shot.duration), entry: null};
      }
      const value = durationInput.valueAsNumber;
      if (!Number.isFinite(value)) return;
      ctx.shot.duration = clampDuration(value);
      if (!typedTiming.entry) typedTiming.entry = rememberShotEdit(ctx.shot, {duration: typedTiming.before});
      renderDuration(ctx, true);
      scheduleSave();
    });
    function finishTypedTiming() {
      if (!typedTiming) return;
      const {shot, context, before, entry} = typedTiming;
      typedTiming = null;
      const ctx = findShotContext(shot.id);
      if (ctx?.shot === shot && shot === getActiveShot() && !Number.isFinite(durationInput.valueAsNumber)) {
        shot.duration = before;
        renderDuration(ctx);
        scheduleSave();
      }
      if (entry && shot.duration === before) {
        const history = shotHistory.get(shot);
        if (history) history.undo = history.undo.filter(edit => edit !== entry);
        updateHistoryControls();
      }
      recordFieldEdit(context, 'duration', before, shot.duration);
      if (shot === getActiveShot()) durationInput.value = Number(shot.duration).toFixed(1);
    }
    // Native steppers emit change after every arrow press. Commit the focused edit as one timing change.
    durationInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') finishTypedTiming();
    });
    durationInput.addEventListener('blur', finishTypedTiming);
    document.addEventListener('pointerdown', event => {
      if (typedTiming && event.target !== durationInput) finishTypedTiming();
    }, true);

    $$('.nudge-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const ctx = findShotContext();
        if (!ctx || !getActivePerms().caps.editShots) return;
        const {shot} = ctx;
        const before = Number(shot.duration);
        shot.duration = clampDuration(before + Number(btn.dataset.nudge));
        if (shot.duration === before) return;
        rememberShotEdit(shot, {duration: before});
        logFieldEditDebounced(ctx, 'duration', before, shot.duration);
        scheduleSave();
        renderDuration(ctx);
        $('#shotAnnouncement').textContent = `${shot.title}, ${shot.duration} seconds`;
      });
    });

    $('#shotActions').addEventListener('click', event => {
      if (!event.target.closest('button')) return;
      $('#shotActions').open = false;
      $('#shotActions summary').focus();
    }, true);
    $('#duplicateShotBtn').addEventListener('click', duplicateActiveShot);
    $('#deleteShotBtn').addEventListener('click', deleteActiveShot);
    $('#deleteShotDialog').addEventListener('close', confirmShotDeletion);
    $('#restoreShotBtn').addEventListener('click', restoreDeletedShot);

    // Resume at the playhead when it is already inside the selected shot.
    const togglePlayback = () => {
      const frame = player.getFrameAtTime(player.currentTime);
      const cueSelected = activeView === 'desk' && frame?.shot.id !== project.activeShotId;
      const changedShotLoop = playbackScope === 'shot' && player.lastShotId !== project.activeShotId;
      const startShot = cueSelected || changedShotLoop
        ? project.activeShotId : undefined;
      player.toggle(startShot);
    };
    $('#playPauseBtn').addEventListener('click', togglePlayback);
    $('#prevShotBtn').addEventListener('click', () => stepShot(-1));
    $('#nextShotBtn').addEventListener('click', () => stepShot(1));

    const changeRange = (e) => {
      player.pause();
      playbackScope = e.target.value;
      const selected = buildPlaylist().find(entry => entry.shot.id === project.activeShotId);
      player.seekToTime(selected?.startTime || 0);
      updateScopeButtons();
      renderTimeline();
      if (activeView === 'theater') {
        renderScreeningChapters();
        syncTheaterStaticFrame();
      }
    };
    $('#loopScopeBtn').addEventListener('change', changeRange);
    $('#theaterScopeBtn').addEventListener('change', changeRange);

    $('#timelineZoomInput').addEventListener('input', (e) => {
      timelinePxPerSec = Number(e.target.value) || 64;
      $('.timeline-dock').classList.toggle('custom-zoom', timelinePxPerSec !== 64);
      e.target.setAttribute('aria-valuetext', timelinePxPerSec === 64 ? 'Shot overview' : `${timelinePxPerSec} pixels per second`);
      renderTimeline();
    });

    // Timeline click, drag-reorder, and right-edge duration trim
    const track = $('#timelineTrack');
    const strip = $('.timeline-filmstrip');
    const viewport = $('#timelineTrackWrap');
    const earlier = $('#pageEarlierShots');
    const later = $('#pageLaterShots');
    function syncFilmstripPaging() {
      const style = getComputedStyle(viewport);
      const contentWidth = track.offsetWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const filterWidth = strip.querySelector('#timelineSearchSummary')?.offsetWidth || 0;
      const overflow = !compactTools.matches && viewport.clientWidth > 0 && contentWidth > strip.clientWidth - filterWidth + 1;
      earlier.hidden = later.hidden = !overflow;
      const atStart = viewport.scrollLeft <= 1;
      const atEnd = viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 1;
      for (const [button, atEdge] of [[earlier, atStart], [later, atEnd]]) {
        button.setAttribute('aria-disabled', String(atEdge));
        button.tabIndex = atEdge ? -1 : 0;
      }
    }
    for (const [button, direction] of [[earlier, -1], [later, 1]]) {
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') === 'true') return;
        viewport.scrollBy({left: direction * viewport.clientWidth * 0.8});
      });
    }
    viewport.addEventListener('scroll', () => {
      syncFilmstripPaging();
      updateTimelineSceneHeading();
    }, {passive:true});
    const stripObserver = new ResizeObserver(() => {
      syncFilmstripPaging();
      updateTimelineSceneHeading();
      if (activeView === 'desk' && viewport.clientWidth) revealSelectedClip();
    });
    for (const element of [strip, viewport, track]) stripObserver.observe(element);
    track.addEventListener('keydown', (e) => {
      const clip = e.target.closest('[data-tl-shot]');
      if (clip && e.code === 'Space' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && $('#letterShortcuts').checked) {
        e.preventDefault();
        if (e.repeat) return;
        if (!player.isPlaying && clip.dataset.tlShot !== project.activeShotId) {
          selectShot(clip.dataset.tlShot);
          track.querySelector('[aria-current="true"]')?.focus({preventScroll: true});
        }
        togglePlayback();
        return;
      }
      if (!clip || !['ArrowLeft', 'ArrowRight'].includes(e.key) || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const delta = e.key === 'ArrowLeft' ? -1 : 1;
      const id = clip.dataset.tlShot;
      const ctx = findShotContext(id);
      if (!ctx) return;
      if (project.activeShotId !== id) selectShot(id);
      if (e.altKey && getActivePerms().caps.editShots) {
        const shots = ctx.scene.shots;
        const dest = ctx.shotIndex + delta;
        if (dest >= 0 && dest < shots.length) {
          const before = shots[delta < 0 ? dest : dest + 1];
          moveShot(id, before?.id, ctx.scene.id);
        }
        $('#shotAnnouncement').textContent = `${ctx.shot.title}, position ${findShotContext(id).shotIndex + 1} of ${shots.length}`;
      } else if (e.shiftKey && getActivePerms().caps.editShots) {
        $(`button[data-nudge="${delta / 10}"]`).click();
      } else if (!e.altKey && !e.shiftKey) {
        const pattern = searchPattern(shotSearchQuery());
        const filter = $('#boardStatusFilter').value;
        const results = getAllShotsInEpisode().filter(({shot, sceneIndex, shotIndex}) =>
          passesShotFilter(shot, filter) && (!pattern || findShotMatch(shot, sceneIndex, shotIndex, pattern)));
        stepShot(delta, results);
      }
      const current = track.querySelector('[aria-current="true"]');
      current?.focus({preventScroll: true});
      if (current) revealTimelineClip(current);
    });
    track.addEventListener('click', (e) => {
      if (e.target.closest('.tl-resize-handle')) return;
      const clip = e.target.closest('[data-tl-shot]');
      if (clip) {
        finishShotSearch();
        selectShot(clip.dataset.tlShot);
        $('#timelineTrack [aria-current="true"]')?.focus({preventScroll: true});
      }
    });

    track.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('[data-resize-shot]');
      if (!handle || !getActivePerms().caps.editShots) return;
      e.preventDefault();
      e.stopPropagation();
      const shotId = handle.dataset.resizeShot;
      const ctx = findShotContext(shotId);
      if (!ctx) return;
      if (project.activeShotId !== shotId) selectShot(shotId);
      const startX = e.clientX;
      const origDur = Number(ctx.shot.duration) || 1.5;

      const onMove = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const dx = ev.clientX - startX;
        const nextDur = clampDuration(origDur + dx / timelinePxPerSec);
        if (nextDur !== ctx.shot.duration) {
          ctx.shot.duration = nextDur;
          renderDuration(ctx);
        }
      };
      const onUp = ev => {
        if (ev.pointerId !== e.pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (ev.type === 'pointercancel') {
          ctx.shot.duration = origDur;
          renderDuration(ctx);
          return;
        }
        if (ctx.shot.duration !== origDur) {
          rememberShotEdit(ctx.shot, {duration: origDur});
          logEdit(
            'timing',
            'shot.trim',
            `Trimmed ${ctx.code} (${ctx.shot.title}) on timeline: ${origDur.toFixed(1)}s → ${Number(ctx.shot.duration).toFixed(1)}s`,
            { field: 'duration', before: `${origDur.toFixed(1)}s`, after: `${Number(ctx.shot.duration).toFixed(1)}s` },
            ctx
          );
        }
        scheduleSave();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    track.addEventListener('dragstart', (e) => {
      const clip = e.target.closest('[data-tl-shot]');
      if (!clip || !getActivePerms().caps.editShots) return;
      dragShotId = clip.dataset.tlShot;
      e.dataTransfer.effectAllowed = 'move';
    });
    track.addEventListener('dragover', (e) => {
      const clip = e.target.closest('[data-tl-shot]');
      if (!clip || !dragShotId) return;
      e.preventDefault();
      clip.classList.add('drag-over');
    });
    track.addEventListener('dragleave', (e) => {
      const clip = e.target.closest('[data-tl-shot]');
      if (clip) clip.classList.remove('drag-over');
    });
    track.addEventListener('drop', (e) => {
      const clip = e.target.closest('[data-tl-shot]');
      if (!clip || !dragShotId) return;
      e.preventDefault();
      clip.classList.remove('drag-over');
      moveShot(dragShotId, clip.dataset.tlShot, clip.dataset.sceneId);
      dragShotId = null;
    });

    // Storyboard Wall interactions
    $('#boardAddSceneBtn').addEventListener('click', addScene);
    $('#boardJumpScene').addEventListener('change', event => {
      const id = event.target.value;
      if (!id) return;
      const section = $('#boardScenesContainer').querySelector(`[data-board-scene="${CSS.escape(id)}"]`);
      section?.querySelector('.board-scene-heading').focus({preventScroll:true});
      section?.scrollIntoView({block:'start'});
      event.target.value = '';
    });
    $('#boardStatusFilter').addEventListener('change', () => {
      setShotSearch(shotSearchQuery());
    });
    $('#boardShowDetails').addEventListener('change', event => {
      $('#boardView').classList.toggle('full-cards', event.target.checked);
    });
    $('#clearBoardFilters').addEventListener('click', () => {
      resetShotFilters();
      $('#shotSearchInput').focus();
    });

    const boardContainer = $('#boardScenesContainer');
    function browseBoardShots(delta, origin) {
      const buttons = [...boardContainer.querySelectorAll('.board-open')];
      if (!buttons.length) return;
      const focused = origin.closest('[data-board-shot]')?.querySelector('.board-open');
      const index = buttons.indexOf(focused || boardContainer.querySelector('.board-open[aria-current=true]'));
      const next = index < 0 ? (delta > 0 ? 0 : buttons.length - 1) : (index + delta + buttons.length) % buttons.length;
      buttons[next].focus();
    }
    boardContainer.addEventListener('keydown', event => {
      if (!event.target.matches('.board-open') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      browseBoardShots(event.key === 'ArrowRight' ? 1 : -1, event.target);
    });

    const moveDialog = $('#boardMoveDialog');
    const destination = $('#boardMoveScene');
    const position = $('#boardMovePosition');
    function updateMovePositions() {
      const ctx = findShotContext(moveDialog.dataset.shot);
      const scene = getActiveEpisode().scenes.find(item => item.id === destination.value);
      const placeholder = new Option('Choose a position…', '');
      placeholder.disabled = true;
      position.replaceChildren(placeholder);
      if (ctx && scene) {
        const sameScene = ctx.scene === scene;
        const next = sameScene && scene.shots[ctx.shotIndex + 1];
        for (const target of scene.shots) {
          if (target !== ctx.shot && target !== next) position.add(new Option(`Before ${target.title}`, 'before:' + target.id));
        }
        if (!sameScene || next) position.add(new Option('End of scene', 'end'));
      }
      position.value = '';
      position.disabled = position.options.length === 1;
      updateMoveFeedback();
    }

    function updateMoveFeedback() {
      const ctx = findShotContext(moveDialog.dataset.shot);
      const scene = getActiveEpisode().scenes.find(item => item.id === destination.value);
      const choice = position.value;
      $('#boardMoveConfirm').disabled = !choice || !ctx || !scene;
      const hint = $('#boardMoveSlate');
      if (!ctx || !scene) {
        hint.textContent = 'The shot or destination is unavailable.';
        return;
      }
      let message = position.disabled ? 'No other positions in this scene.' : 'Choose a position.';
      if (choice) {
        const others = scene.shots.filter(shot => shot !== ctx.shot);
        const index = choice === 'end' ? others.length : others.findIndex(shot => 'before:' + shot.id === choice);
        message = `New position ${index + 1} of ${others.length + 1} in ${scene.title}.`;
      }
      hint.textContent = `${message} The shot keeps its slate, ${ctx.code}.`;
    }
    destination.addEventListener('change', updateMovePositions);
    function openShotMove(id) {
      const ctx = findShotContext(id);
      if (!ctx || !getActivePerms().caps.editShots) return;
      const {shot, scene} = ctx;
      moveDialog.dataset.shot = shot.id;
      moveDialog.returnValue = '';
      $('#boardMoveTitle').textContent = `Move ${shot.title}`;
      destination.replaceChildren(...getActiveEpisode().scenes.map(item => new Option(item.title, item.id)));
      destination.value = scene.id;
      updateMovePositions();
      moveDialog.showModal();
      destination.focus();
    }
    $('#moveShotBtn').addEventListener('click', () => openShotMove(project.activeShotId));
    position.addEventListener('change', updateMoveFeedback);
    moveDialog.querySelector('form').addEventListener('submit', (event) => {
      if (event.submitter?.value !== 'move') return;
      event.preventDefault();
      if ($('#boardMoveConfirm').disabled || !position.value) return;
      const id = moveDialog.dataset.shot;
      const before = position.value === 'end' ? null : position.value.slice('before:'.length);
      moveDialog.close('move');
      moveShot(id, before, destination.value);
      const trigger = activeView === 'board' ? $(`[data-move-board-shot="${CSS.escape(id)}"]`) : $('#moveShotBtn');
      trigger?.focus();
    });
    boardContainer.addEventListener('change', event => {
      const control = event.target.closest('[data-board-status]');
      if (!control) return;
      const id = control.dataset.boardStatus;
      const controls = [...boardContainer.querySelectorAll('[data-board-status]')];
      const index = controls.indexOf(control);
      changeShotStatus(findShotContext(id), control.value);
      const refreshed = boardContainer.querySelectorAll('[data-board-status]');
      const focus = boardContainer.querySelector(`[data-board-status="${CSS.escape(id)}"]`) ||
        refreshed[Math.min(index, refreshed.length - 1)] || $('#boardStatusFilter');
      focus.focus();
    });
    boardContainer.addEventListener('click', (e) => {
      const move = e.target.closest('[data-move-board-shot]');
      if (move) {
        openShotMove(move.dataset.moveBoardShot);
        return;
      }
      const addShot = e.target.closest('[data-add-shot-scene]');
      if (addShot) {
        addShotToScene(addShot.dataset.addShotScene);
        return;
      }
      const edit = e.target.closest('[data-edit-scene]');
      if (edit) {
        openSceneSettings(edit.dataset.editScene);
        return;
      }
      const playSc = e.target.closest('[data-play-scene]');
      if (playSc) {
        const sc = getActiveEpisode().scenes.find((s) => s.id === playSc.dataset.playScene);
        const first = sc?.shots.find(shot => shot.status !== 'cut');
        if (first) {
          project.activeShotId = first.id;
          playbackScope = 'scene';
          updateScopeButtons();
          switchView('theater');
          player.play(first.id);
          $('#theaterPlayBtn').focus({preventScroll: true});
        }
        return;
      }
      const card = e.target.closest('[data-board-shot]');
      if (card && e.target.closest('.board-open')) {
        setDeskPanel('stage');
        selectShot(card.dataset.boardShot, true);
        $('#deskView').focus({preventScroll: true});
      }
    });

    boardContainer.addEventListener('dragstart', (e) => {
      const card = e.target.closest('[data-board-shot]');
      if (!card || card.draggable !== true) return;
      dragShotId = card.dataset.boardShot;
      e.dataTransfer.setData('text/plain', dragShotId);
      e.dataTransfer.effectAllowed = 'move';
    });
    boardContainer.addEventListener('dragend', () => {
      dragShotId = null;
      boardContainer.querySelectorAll('.drag-over').forEach(card => card.classList.remove('drag-over'));
    });
    boardContainer.addEventListener('dragover', (e) => {
      const card = e.target.closest('[data-board-shot]');
      const grid = e.target.closest('[data-board-grid-scene]');
      if (!dragShotId || (!card && !grid)) return;
      e.preventDefault();
      if (card) card.classList.add('drag-over');
    });
    boardContainer.addEventListener('dragleave', (e) => {
      const card = e.target.closest('[data-board-shot]');
      if (card) card.classList.remove('drag-over');
    });
    boardContainer.addEventListener('drop', (e) => {
      if (!dragShotId) return;
      const card = e.target.closest('[data-board-shot]');
      const grid = e.target.closest('[data-board-grid-scene]');
      if (card) {
        e.preventDefault();
        card.classList.remove('drag-over');
        moveShot(dragShotId, card.dataset.boardShot, card.dataset.sceneId);
      } else if (grid) {
        e.preventDefault();
        moveShot(dragShotId, null, grid.dataset.boardGridScene);
      }
      dragShotId = null;
    });

    // Theater controls
    $('#screeningLayers').addEventListener('change', syncTheaterStaticFrame);
    $('#theaterPlayBtn').addEventListener('click', togglePlayback);
    $('#theaterPrevBtn').addEventListener('click', () => stepShot(-1));
    $('#theaterNextBtn').addEventListener('click', () => stepShot(1));
    $('#theaterJumpDeskBtn').addEventListener('click', () => {
      player.pause();
      switchView('desk');
      $('#deskView').focus();
    });

    function screenCue(button, openResult = false) {
      player.pause();
      project.activeShotId = button.dataset.shot;
      const cleared = openResult && finishShotSearch();
      if (cleared) renderScreeningChapters();
      player.seekToShot(button.dataset.shot);
      if (cleared) $('#theaterChapters [aria-current=true]')?.focus({preventScroll:true});
      $('#shotAnnouncement').textContent = button.title;
    }

    $('#screeningNotedShots').addEventListener('change', event => {
      const marker = $(`#theaterChapters [data-shot="${CSS.escape(event.target.value)}"]`);
      if (!marker) return;
      screenCue(marker, true);
      event.target.selectedIndex = 0;
      $('#screeningNotesTitle').focus();
    });
    $('#screeningShotPicker').addEventListener('change', event => {
      const marker = $(`#theaterChapters [data-shot="${CSS.escape(event.target.value)}"]`);
      if (marker) screenCue(marker, true);
    });
    $('#theaterChapters').addEventListener('click', event => {
      const button = event.target.closest('[data-shot]');
      if (!button) return;
      screenCue(button, true);
      if (compactTools.matches) {
        $('#theaterPlayBtn').focus({preventScroll: true});
        $('.screening-picture').scrollIntoView({block: 'start'});
      }
    });
    $('#theaterChapters').addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const button = event.target.closest('[data-shot]');
      if (!button) return;
      if (event.code === 'Space' && $('#letterShortcuts').checked) {
        event.preventDefault();
        if (!event.repeat) {
          if (!player.isPlaying && button.dataset.shot !== project.activeShotId) screenCue(button);
          togglePlayback();
        }
        return;
      }
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const cues = $$('#theaterChapters button:not([hidden])');
      const next = cues[cues.indexOf(button) + (['ArrowLeft','ArrowUp'].includes(event.key) ? -1 : 1)];
      if (next) {
        next.focus();
        screenCue(next);
      }
    });
    $('#theaterView').addEventListener('keydown', (event) => {
      if (!['Home', 'End'].includes(event.key) || event.target.closest('input, select, textarea') || event.ctrlKey || event.metaKey || event.altKey) return;
      const playlist = buildPlaylist();
      const entry = event.key === 'Home' ? playlist[0] : playlist.at(-1);
      if (!entry) return;
      event.preventDefault();
      player.pause();
      project.activeShotId = entry.shot.id;
      player.seekToTime(event.key === 'Home' ? 0 : player.getTotalDuration(playlist));
      if (event.target.closest('#theaterChapters')) $('#theaterChapters [aria-current=true]')?.focus();
      $('#shotAnnouncement').textContent = `${entry.code}, ${entry.shot.title}`;
    });
    $('#theaterScrub').addEventListener('keydown', event => {
      if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !$('#letterShortcuts').checked) return;
      event.preventDefault();
      if (!event.repeat) togglePlayback();
    });
    $('#theaterScrub').addEventListener('input', (e) => {
      const total = player.getTotalDuration();
      player.seekToTime((Number(e.target.value) / 1000) * total);
      const frame = player.getFrameAtTime(player.currentTime);
      if (frame) project.activeShotId = frame.shot.id;
    });

    let openedNoteWithShortcut = false;
    let noteReturnTarget = null;
    function updateNoteAvailability() {
      const empty = !$('#theaterNoteInput').value.trim();
      $('#theaterSaveNoteBtn').disabled = empty;
      const hints = [];
      if (empty) hints.push('Enter a note to enable Save note.');
      if (openedNoteWithShortcut) hints.push('After saving, press Space to resume playback.');
      $('#noteStatusHint').textContent = hints.join(' ');
    }

    const openTheaterNote = (fromShortcut = false) => {
      player.pause();
      const frame = player.getFrameAtTime(player.currentTime);
      const shot = frame ? frame.shot : getActiveShot();
      if (!shot || $('#theaterDropNoteBtn').disabled) return;
      openedNoteWithShortcut = fromShortcut;
      noteReturnTarget = fromShortcut ? document.activeElement : $('#theaterDropNoteBtn');
      $('#theaterQuickNote').returnValue = '';
      project.activeShotId = shot.id;
      $('#theaterQuickNote').dataset.shot = shot.id;
      $('#theaterNoteShotLabel').textContent = `Add note · ${frame ? frame.code + ' · ' : ''}${shot.title}`;
      const existing = $('#theaterExistingNote');
      existing.hidden = !shot.notes;
      existing.textContent = shot.notes ? `Existing notes: ${shot.notes}` : '';
      $('#theaterNoteInput').value = '';
      const statusSelect = $('#noteStatusSelect');
      const status = shot.status || 'rough';
      statusSelect.replaceChildren(new Option(`Keep ${STATUS_NAMES[status] || status}`, 'keep'));
      if (status !== 'notes') statusSelect.add(new Option('Flag for director review', 'flag'));
      statusSelect.value = 'keep';
      $('#noteStatusChoice').hidden = status === 'notes';
      updateNoteAvailability();
      $('#theaterQuickNote').showModal();
      $('#theaterNoteInput').focus();
    };

    const closeTheaterNote = () => $('#theaterQuickNote').close();
    $('#theaterQuickNote').addEventListener('close', () => {
      if (activeView !== 'theater') return;
      const savedByShortcut = openedNoteWithShortcut && $('#theaterQuickNote').returnValue === 'saved';
      const target = savedByShortcut ? $('#theaterPlayBtn') : noteReturnTarget;
      (target?.isConnected && target !== document.body ? target : $('#theaterView')).focus({preventScroll: true});
    });

    $('#theaterNoteInput').addEventListener('input', updateNoteAvailability);
    const saveTheaterNote = () => {
      const ctx = getAllShotsInEpisode().find(({shot}) => shot.id === $('#theaterQuickNote').dataset.shot);
      if (!ctx) return;
      const shot = ctx.shot;
      const text = $('#theaterNoteInput').value.trim();
      if (text) {
        const prev = shot.notes || '';
        shot.notes = [prev.trimEnd(), text].filter(Boolean).join('\n');
        const previousStatus = shot.status;
        if ($('#noteStatusSelect').value === 'flag') shot.status = 'notes';
        rememberShotEdit(shot, {notes: prev, status: previousStatus});
        lastScreeningNoteShot = shot;
        const statusChange = previousStatus === shot.status ? '' : ` · ${STATUS_NAMES[previousStatus] || previousStatus} → ${STATUS_NAMES[shot.status]}`;
        logEdit('shot', 'shot.theater_note', `Added screening note to ${ctx.code} (${shot.title}): "${logExcerpt(text, 60)}"${statusChange}`, { field: 'notes', before: prev, after: shot.notes }, ctx);
        $('#shotAnnouncement').textContent = `Note added to ${ctx.code}, ${shot.title}. Status: ${STATUS_NAMES[shot.status] || shot.status}.`;
        scheduleSave();
        renderSceneTree();
        renderTimeline();
        renderScreeningChapters();
        syncTheaterStaticFrame();
      }
      $('#theaterQuickNote').close('saved');
    };

    for (const direction of ['undo','redo']) {
      $('#' + direction + 'TheaterNote').addEventListener('click', () => {
        const frame = player.getFrameAtTime(player.currentTime);
        const target = screeningNoteTarget(direction, frame?.shot);
        const ctx = target && findShotContext(target.id);
        if (!target || ctx?.shot !== target) return;
        player.pause();
        project.activeShotId = target.id;
        if (frame?.shot !== target) player.seekToShot(target.id);
        restoreShotEdit(direction, ctx);
      });
    }

    $('#theaterDropNoteBtn').addEventListener('click', () => openTheaterNote());
    $('#theaterNoteForm').addEventListener('submit', (event) => {
      event.preventDefault();
      saveTheaterNote();
    });
    $('#theaterCancelNoteBtn').addEventListener('click', closeTheaterNote);
    $('#theaterQuickNote').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeTheaterNote();
      } else if (e.key === 'Enter' && e.target.id === 'theaterNoteInput' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!$('#theaterSaveNoteBtn').disabled) saveTheaterNote();
      }
    });

    // Version Control Drawer & Top Bar
    for (const button of $$('#compactCutState, #drawingCut')) {
      button.addEventListener('click', () => openVcsDrawer());
    }
    $('#branchQuickBtn').addEventListener('click', () => { closeLogDrawer(); openVcsDrawer(false); });
    $('#quickCommitBtn').addEventListener('click', () => { closeLogDrawer(); openVcsDrawer(true); });
    $('#closeVcsBtn').addEventListener('click', closeVcsDrawer);

    const doCommit = () => {
      const ep = getActiveEpisode();
      const msgInput = $('#vcsCommitMsg');
      const created = vcs.commitSnapshot(ep, msgInput.value, api.getUser());
      msgInput.value = '';
      selectedVcsCommitId = created.id;
      $('#snapshotFeedback').textContent = `Snapshot saved on ${created.branch}. Shot undo history cleared.`;
      for (const {shot} of getAllShotsInEpisode(ep)) {
        shotHistory.delete(shot);
        for (const pose of shot.poses) stage.clearPoseHistory(pose);
      }
      updateHistoryControls();
      logEdit('vcs', 'vcs.snapshot', `Saved snapshot "${created.message}" on ${created.branch}`, { commitId: created.id, shots: created.stats.activeShots, runtime: `${created.stats.runtime}s` }, null);
      scheduleSave();
      renderVcsTopBar();
      renderVcsDrawer();
    };

    $('#vcsCommitBtn').addEventListener('click', doCommit);
    $('#vcsCommitMsg').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doCommit();
    });

    $('#vcsDiscardBtn').addEventListener('click', () => {
      const ep = getActiveEpisode();
      if (!getActivePerms().caps.branch || !confirm('Discard this saved draft and restore the latest snapshot on this branch?')) return;
      const bName = vcs.ensureEpisodeVcs(ep).currentBranch;
      vcs.discardChanges(ep);
      logEdit('vcs', 'vcs.discard', `Discarded draft on branch "${bName}"`, { branch: bName }, null);
      const all = getAllShotsInEpisode(ep);
      project.activeShotId = all[0] ? all[0].shot.id : null;
      scheduleSave();
      renderAll(true);
      renderVcsDrawer();
    });

    const doCreateBranch = () => {
      const ep = getActiveEpisode();
      const input = $('#vcsNewBranchName');
      try {
        const created = vcs.createBranch(ep, input.value);
        input.value = '';
        logEdit('vcs', 'vcs.branch.create', `Created and switched to branch "${created.name}"`, { branch: created.name, headId: created.headId }, null);
        scheduleSave();
        renderAll(true);
        renderVcsDrawer();
      } catch (err) {
        alert(err.message);
      }
    };

    $('#vcsCreateBranchBtn').addEventListener('click', doCreateBranch);
    $('#vcsNewBranchName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doCreateBranch();
    });

    $('#vcsBranchList').addEventListener('click', (e) => {
      const ep = getActiveEpisode();
      const sw = e.target.closest('[data-switch-branch]');
      if (sw) {
        try {
          const prevBranch = vcs.ensureEpisodeVcs(ep).currentBranch;
          const nextBranch = sw.dataset.switchBranch;
          vcs.switchBranch(ep, nextBranch);
          if (prevBranch !== nextBranch) {
            logEdit('vcs', 'vcs.branch.switch', `Switched branch: ${prevBranch} → ${nextBranch}`, { before: prevBranch, after: nextBranch }, null);
          }
          const all = getAllShotsInEpisode(ep);
          if (!all.some((x) => x.shot.id === project.activeShotId)) {
            project.activeShotId = all[0] ? all[0].shot.id : null;
          }
          const head = vcs.getHeadCommit(ep);
          selectedVcsCommitId = head ? head.id : null;
          scheduleSave();
          renderAll(true);
          renderVcsDrawer();
        } catch (err) {
          alert(err.message);
        }
        return;
      }

      const promote = e.target.closest('[data-promote-branch]');
      if (promote) {
        const srcName = promote.dataset.promoteBranch;
        if (!confirm(`Promote cut from "${srcName}" onto main as a new commit? (Previous main history is preserved.)`)) return;
        const mergeCommit = vcs.promoteBranchToMain(ep, srcName, api.getUser());
        if (mergeCommit) {
          selectedVcsCommitId = mergeCommit.id;
          logEdit('vcs', 'vcs.promote', `Promoted branch "${srcName}" into main`, { sourceBranch: srcName, commitId: mergeCommit.id }, null);
        }
        const all = getAllShotsInEpisode(ep);
        project.activeShotId = all[0] ? all[0].shot.id : null;
        scheduleSave();
        renderAll(true);
        renderVcsDrawer();
        return;
      }

      const del = e.target.closest('[data-delete-branch]');
      if (del) {
        const bName = del.dataset.deleteBranch;
        if (!confirm(`Delete branch "${bName}"? (Historical snapshots remain inspectable.)`)) return;
        try {
          vcs.deleteBranch(ep, bName);
          logEdit('vcs', 'vcs.branch.delete', `Deleted branch "${bName}"`, { branch: bName }, null);
          scheduleSave();
          renderVcsDrawer();
        } catch (err) {
          alert(err.message);
        }
      }
    });

    $('#vcsHistoryList').addEventListener('click', (e) => {
      const item = e.target.closest('[data-select-commit]');
      if (!item) return;
      selectedVcsCommitId = item.dataset.selectCommit;
      renderVcsDrawer();
      if (matchMedia('(max-width:680px)').matches) {
        const heading = $('#snapshotInspectorHeading');
        const drawer = $('#vcsDrawer');
        drawer.classList.add('inspecting-snapshot');
        heading.focus({preventScroll: true});
        drawer.scrollTop += heading.getBoundingClientRect().top - drawer.querySelector('.vcs-head').getBoundingClientRect().bottom - 12;
      } else {
        $('.vcs-commit-item[aria-current="true"]')?.focus({preventScroll: true});
      }
    });
    $('#backToSnapshots').addEventListener('click', () => {
      $('#vcsDrawer').classList.remove('inspecting-snapshot');
      const selected = $('.vcs-commit-item[aria-current="true"]');
      selected?.focus({preventScroll: true});
      selected?.scrollIntoView({block: 'center'});
    });

    $('#vcsDiffParentBtn').addEventListener('click', () => {
      vcsDiffMode = 'parent';
      renderVcsCommitDetail();
    });
    $('#vcsDiffLiveBtn').addEventListener('click', () => {
      vcsDiffMode = 'live';
      renderVcsCommitDetail();
    });

    $('#vcsCommitDetail').addEventListener('click', (e) => {
      const ep = getActiveEpisode();
      const rb = e.target.closest('[data-rollback-commit]');
      if (rb) {
        const cid = rb.dataset.rollbackCommit;
        if (!confirm('Rollback the active branch to this snapshot? (Any unsaved edits will be auto-saved first so you can undo.)')) return;
        try {
          const rollbackCommit = vcs.rollbackToCommit(ep, cid, api.getUser());
          selectedVcsCommitId = rollbackCommit.id;
          logEdit('vcs', 'vcs.rollback', rollbackCommit.message, { targetCommitId: cid, rollbackCommitId: rollbackCommit.id }, null);
          const all = getAllShotsInEpisode(ep);
          if (!all.some((x) => x.shot.id === project.activeShotId)) {
            project.activeShotId = all[0] ? all[0].shot.id : null;
          }
          scheduleSave();
          renderAll(true);
          renderVcsDrawer();
        } catch (err) {
          alert(err.message);
        }
        return;
      }

      const bf = e.target.closest('[data-branch-from-commit]');
      if (bf) {
        const cid = bf.dataset.branchFromCommit;
        const name = prompt('New branch name starting from this snapshot:', `alt-${cid.slice(-4)}`);
        if (!name) return;
        try {
          const created = vcs.createBranch(ep, name, cid);
          logEdit('vcs', 'vcs.branch.from_commit', `Branched "${created.name}" from snapshot ${cid.slice(0, 10)}`, { branch: created.name, fromCommitId: cid }, null);
          const all = getAllShotsInEpisode(ep);
          project.activeShotId = all[0] ? all[0].shot.id : null;
          selectedVcsCommitId = cid;
          scheduleSave();
          renderAll(true);
          renderVcsDrawer();
        } catch (err) {
          alert(err.message);
        }
      }
    });

    // Editing Log Drawer
    $('#openLogBtn').addEventListener('click', openLogDrawer);
    $('#closeLogBtn').addEventListener('click', closeLogDrawer);
    $('#logRefreshBtn').addEventListener('click', () => { refreshLogCount(); renderLogDrawer(); });
    $('#logScopeSelect').addEventListener('change', renderLogDrawer);
    $('#logUserSelect').addEventListener('change', renderLogDrawer);
    $('#logCategorySelect').addEventListener('change', renderLogDrawer);
    $('#logSearchInput').addEventListener('input', renderLogDrawer);
    $('#logExportCsvBtn').addEventListener('click', () => api.exportLogs('csv', getLogFilters()));
    $('#logExportJsonBtn').addEventListener('click', () => api.exportLogs('json', getLogFilters()));

    $('#logFeedList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump-log-shot]');
      if (!btn) return;
      const { jumpLogSeries, jumpLogEp, jumpLogShot } = btn.dataset;
      const series = library.series.find(s => s.id === jumpLogSeries);
      const ep = series?.episodes.find(item => item.id === jumpLogEp);
      const entry = ep && getAllShotsInEpisode(ep).find(item => item.shot.id === jumpLogShot);
      if (!entry) {
        renderLogDrawer();
        return;
      }
      if (jumpLogSeries !== project.id) {
        setActiveSeries(jumpLogSeries);
      }
      project.activeEpisodeId = jumpLogEp;
      closeLogDrawer();
      setShotSearch('');
      selectShot(jumpLogShot, true);
      $('#deskView').focus();
      $('#shotAnnouncement').textContent = `Opened ${entry.code}, ${entry.shot.title}, in Desk from the editing log.`;
    });

    // Project & Episode Permissions Drawer
    $('#openPermBtn').addEventListener('click', openPermDrawer);
    $('#accountAccessBtn').addEventListener('click', () => {
      $('#authModal').close();
      $('.studio-menu summary').focus();
      openPermDrawer();
    });
    $('#closePermBtn').addEventListener('click', closePermDrawer);

    $('#permVisibilitySelect').addEventListener('change', (e) => {
      $('#permDefaultRoleWrap').hidden = e.target.value === 'restricted';
    });

    $('#savePolicyBtn').addEventListener('click', async () => {
      const errEl = $('#permError');
      errEl.hidden = true;
      try {
        await api.updateSeriesPolicy({
          seriesId: project.id,
          seriesTitle: project.title,
          visibility: $('#permVisibilitySelect').value,
          defaultRole: $('#permDefaultRoleSelect').value
        });
        await refreshPermsAndUi();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    $('#permGrantScopeSelect').addEventListener('change', syncRoleSelectToScope);

    $('#permGrantRoleSelect').addEventListener('change', (e) => {
      const role = e.target.value;
      permDraftCaps = { ...(ROLE_PRESETS[role] || ROLE_PRESETS.viewer) };
      renderPermCapsCheckboxes();
    });

    $('#permGrantCapsCheckboxes').addEventListener('change', (e) => {
      const key = e.target.dataset.capKey;
      if (!key) return;
      permDraftCaps[key] = e.target.checked;
      if (key === 'view' && !e.target.checked) {
        CAP_META.forEach((m) => { permDraftCaps[m.key] = false; });
      } else if (key !== 'view' && e.target.checked) {
        permDraftCaps.view = true;
      }
      renderPermCapsCheckboxes();
      $(`[data-cap-key="${key}"]`)?.focus({preventScroll: true});
    });

    $('#permGrantForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('#permError');
      errEl.hidden = true;
      const scope = $('#permGrantScopeSelect').value;
      const isEpisode = scope !== 'series';
      const targetEp = isEpisode ? project.episodes.find((ep) => ep.id === scope) : null;
      try {
        await api.grantPermission({
          seriesId: project.id,
          seriesTitle: project.title,
          episodeId: isEpisode ? scope : null,
          episodeTitle: targetEp ? targetEp.title : null,
          userId: $('#permGrantUserSelect').value,
          role: $('#permGrantRoleSelect').value,
          overrides: computeGrantOverridesFromDraft()
        });
        await refreshPermsAndUi();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    $('#permDrawer').addEventListener('click', async (e) => {
      const errEl = $('#permError');

      const editSeries = e.target.closest('[data-edit-grant-series]');
      if (editSeries && currentPermSummary) {
        const g = currentPermSummary.seriesGrants.find((x) => x.userId === editSeries.dataset.editGrantSeries);
        if (g) {
          $('#permGrantUserSelect').value = g.userId;
          $('#permGrantScopeSelect').value = 'series';
          $('#permGrantRoleSelect').value = g.role;
          permDraftCaps = { ...(ROLE_PRESETS[g.role] || ROLE_PRESETS.viewer), ...(g.overrides || {}) };
          syncRoleSelectToScope();
        }
        return;
      }

      const editEp = e.target.closest('[data-edit-grant-ep]');
      if (editEp && currentPermSummary) {
        const g = currentPermSummary.episodeGrants.find((x) => x.episodeId === editEp.dataset.editGrantEp && x.userId === editEp.dataset.editGrantUser);
        if (g) {
          $('#permGrantUserSelect').value = g.userId;
          $('#permGrantScopeSelect').value = g.episodeId;
          $('#permGrantRoleSelect').value = g.role;
          permDraftCaps = { ...(ROLE_PRESETS[g.role] || ROLE_PRESETS.viewer), ...(g.overrides || {}) };
          syncRoleSelectToScope();
        }
        return;
      }

      const revSeries = e.target.closest('[data-revoke-series-user]');
      if (revSeries) {
        errEl.hidden = true;
        try {
          await api.revokePermission({
            seriesId: project.id,
            seriesTitle: project.title,
            userId: revSeries.dataset.revokeSeriesUser
          });
          await refreshPermsAndUi();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
        return;
      }

      const revEp = e.target.closest('[data-revoke-ep]');
      if (revEp) {
        errEl.hidden = true;
        try {
          const epObj = project.episodes.find((x) => x.id === revEp.dataset.revokeEp);
          await api.revokePermission({
            seriesId: project.id,
            seriesTitle: project.title,
            episodeId: revEp.dataset.revokeEp,
            episodeTitle: epObj ? epObj.title : revEp.dataset.revokeEp,
            userId: revEp.dataset.revokeUser
          });
          await refreshPermsAndUi();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
        return;
      }

      const toggleAdmin = e.target.closest('[data-toggle-admin-user]');
      if (toggleAdmin) {
        errEl.hidden = true;
        try {
          await api.setStudioAdmin(toggleAdmin.dataset.toggleAdminUser, toggleAdmin.dataset.nextAdmin === '1');
          await refreshPermsAndUi();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented) return;
      const dialog = $('dialog[open]');
      if (dialog && !dialog.classList.contains('vcs-drawer')) return;
      const menu = document.activeElement.closest('.menu[open]') || $('.menu[open]');
      if (menu && !dialog) {
        if (e.key === 'Escape') {
          menu.open = false;
          menu.querySelector('summary').focus();
        }
        return;
      }
      if (!dialog && e.key === 'Escape' && activeView === 'desk') {
        const toggle = $('#toggleTimeline');
        if (compactTools.matches && toggle.getAttribute('aria-expanded') === 'true') {
          e.preventDefault();
          toggle.click();
          toggle.focus({preventScroll: true});
          return;
        }
        if (!compactTools.matches && expandStage.getAttribute('aria-pressed') === 'true') {
          e.preventDefault();
          setStageExpanded(false);
          expandStage.focus();
          return;
        }
      }
      const tag = document.activeElement && document.activeElement.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        if ($('#vcsDrawer').open) { closeVcsDrawer(); return; }
        if ($('#logDrawer').open) { closeLogDrawer(); return; }
        if ($('#permDrawer').open) { closePermDrawer(); return; }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        closeLogDrawer();
        closePermDrawer();
        openVcsDrawer(true);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (dialog || (isTyping && tag !== 'SELECT')) return;
        const direction = e.shiftKey ? 'redo' : 'undo';
        if (activeView === 'theater') {
          const noteButton = $('#' + direction + 'TheaterNote');
          if (!noteButton.hidden && !noteButton.disabled) { e.preventDefault(); noteButton.click(); }
        } else if (activeView === 'desk') {
          e.preventDefault();
          restoreLatestEdit(direction);
        }
        return;
      }

      if (isTyping || e.ctrlKey || e.metaKey || e.altKey || !$('#letterShortcuts').checked) return;
      const onControl = e.target.closest?.('button, summary, label, a, [role="button"]');
      if (onControl && e.code === 'Space') return;

      const drawerOpen = $('#vcsDrawer').open || $('#logDrawer').open || $('#permDrawer').open;
      if (e.code === 'Space') {
        if (drawerOpen) return;
        e.preventDefault();
        if (activeView === 'board') switchView('theater');
        togglePlayback();
        return;
      }

      const k = e.key.toLowerCase();
      if (k === 'h') {
        if (!$('#vcsDrawer').open) { closeLogDrawer(); closePermDrawer(); openVcsDrawer(false); }
        else closeVcsDrawer();
        return;
      }
      if (k === 'l') {
        if (!$('#logDrawer').open) openLogDrawer();
        else closeLogDrawer();
        return;
      }
      if (k === 'a') {
        if (!$('#permDrawer').open) openPermDrawer();
        else closePermDrawer();
        return;
      }
      if (drawerOpen) return;
      if (k === '/' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (activeView === 'desk') {
          if ($('#deskView').classList.contains('stage-expanded')) $('#expandStageBtn').click();
          if (matchMedia('(max-width:900px)').matches) setDeskPanel('scenes');
          else setSidebarPanel('scenes');
        }
        $('#shotSearchInput').focus();
        $('#shotSearchInput').select();
        return;
      }
      if (['1', '2', '3'].includes(k)) {
        const view = {1: 'desk', 2: 'board', 3: 'theater'}[k];
        switchView(view);
        $(`#${view}View`).focus({preventScroll: true});
      }
      else if (!e.shiftKey && ['ArrowLeft', 'ArrowRight', ',', '.'].includes(e.key)) {
        e.preventDefault();
        const origin = document.activeElement;
        const forward = e.key === 'ArrowRight' || e.key === '.';
        if (activeView === 'board') {
          browseBoardShots(forward ? 1 : -1, origin);
          return;
        }
        stepShot(forward ? 1 : -1);
        if (!origin.isConnected) {
          const current = activeView === 'theater' ? $('.screening-marker[aria-current=true]') :
            origin.matches('[data-select-pose]') ? $('.pose-thumb-btn[aria-pressed=true]') :
            origin.matches('[data-tl-shot]') ? $('.tl-clip[aria-current=true]') : $('#sceneList [aria-current=true]');
          (current?.getClientRects().length ? current : $('#'+activeView+'View')).focus({preventScroll:true});
        }
      }
      else if (k === 'p') setActiveTool('rough');
      else if (k === 'b') setActiveTool('ink');
      else if (k === 'm') setActiveTool('marker');
      else if (k === 'r') setActiveTool('redline');
      else if (k === 'e') setActiveTool('eraser');
      else if (k === 'c') setActiveTool('camera');
      else if (k === 'o') $('#onionToggleBtn').click();
      else if (k === 'g') $('#guidesToggleBtn').click();
      else if (e.key === '[') nudgeBrush(-2);
      else if (e.key === ']') nudgeBrush(2);
      else if (k === 'n') {
        if (activeView === 'theater') {
          e.preventDefault();
          if (!e.repeat) openTheaterNote(true);
        }
        else if (activeView === 'desk') addShotAfterCurrent();
      } else if (e.key === '?') {
        $('#shortcutsModal').showModal();
      }
    });
  }

  function syncBrushSummary() {
    const options = $('#drawingOptions');
    const state = [stage.showGuides ? 'Guides on' : 'Guides off'];
    const shot = getActiveShot();
    const tool = $(`[data-tool="${CSS.escape(stage.tool)}"]`);
    const name = tool?.querySelector('.tool-label')?.textContent || stage.tool;
    $('#drawingToolState').textContent = shot ? `${name} · Pose ${(shot.activePoseIndex || 0) + 1}/${shot.poses.length}` : name;
    const camera = stage.tool === 'camera' && stage.canUseCurrentTool();
    $('#cameraToolHelp').hidden = !camera || !shot;
    $('#brushSizeGroup').hidden = camera;
    $('#brushSizeInput').disabled = !stage.canUseCurrentTool() || camera;
    $('#placeLineBtn').hidden = camera;
    const withBrush = !camera && options.contains($('#brushSizeGroup'));
    if (withBrush) state.unshift(stage.brushSize + ' px');
    if (!stage.showRedline) state.push('Redline hidden');
    else if (storage.hasLayerArtwork(getActivePose(shot)?.redline)) state.push('Redlines visible');
    if (!stage.showRough) state.push('Rough hidden');
    const layerLabel = withBrush ? 'Brush & layers' : 'Layers & guides';
    $('#layerMenuLabel').textContent = options.classList.contains('in-tool-shelf') && !withBrush ? 'Layers' : layerLabel;
    options.querySelector('summary').title = layerLabel;
    $('#brushSummary').textContent = state.join(' · ');
  }

  function updateClearLayer() {
    const button = $('#clearLayerBtn');
    const layer = stage?.activeLayerName;
    button.textContent = layer ? `Clear ${layer} layer` : 'Clear layer';
    button.disabled = !layer || !stage.canUseCurrentTool() || !getActiveShot();
    $('#placeLineBtn').disabled = button.disabled;
    button.title = layer ? `Clear the ${layer} layer of the current pose` : 'Choose a drawing tool to clear a layer';
  }

  function setActiveTool(tool) {
    const caps = getActivePerms().caps;
    if (tool === 'camera' && !caps.editShots) return;
    if (tool === 'redline' && !caps.redline) return;
    if (tool === 'eraser' && !(caps.sketch || caps.redline)) return;
    if ((tool === 'rough' || tool === 'ink' || tool === 'marker') && !caps.sketch) return;
    $$('.tool-btn').forEach((b) => setPressed(b, b.dataset.tool === tool));
    stage.setTool(tool);
    if (activeView === 'desk' && $('#drawingToolsToggle').getAttribute('aria-expanded') === 'false') setDrawingToolsOpen(true);
    $('#shotAnnouncement').textContent = `${$('.tool-btn.active').title.split(' (')[0]} selected.`;
    updateClearLayer();
    syncBrushSummary();
  }

  function nudgeBrush(delta) {
    const input = $('#brushSizeInput');
    if (input.disabled) return;
    const next = Math.max(1, Math.min(36, Number(input.value) + delta));
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function bindAccountEvents() {
    function showShortcutSetting(enabled) {
      $('#letterShortcuts').checked = enabled;
      $('#menuShortcutToggle').checked = enabled;
      $('#authShortcuts').checked = enabled;
      $('#shortcutState').textContent = enabled ? 'On' : 'Off';
      $('#headerShortcutState').textContent = enabled ? 'on' : 'off';
      $('#headerShortcutToggle').setAttribute('aria-checked', String(enabled));
      document.body.classList.toggle('shortcuts-off', !enabled);
    }
    showShortcutSetting(localStorage.getItem('studio.singleKeyShortcuts') !== 'off');
    function setShortcutPreference(enabled) {
      showShortcutSetting(enabled);
      localStorage.setItem('studio.singleKeyShortcuts', enabled ? 'on' : 'off');
    }
    for (const input of [$('#letterShortcuts'), $('#menuShortcutToggle'), $('#authShortcuts')]) {
      input.addEventListener('change', () => setShortcutPreference(input.checked));
    }
    $('#headerShortcutToggle').addEventListener('click', () => setShortcutPreference(!$('#letterShortcuts').checked));

    // Account & Auth Modal
    $('#accountBtn').addEventListener('click', () => openAuthModal());
    $('#guestSignIn').addEventListener('click', () => openAuthModal('login'));
    $('#authModal').addEventListener('close', () => {
      if ($('#authModal').open) return;
      if (document.activeElement === document.body && !$('dialog:modal')) {
        $('main:not([hidden])')?.focus({preventScroll: true});
      }
      for (const id of ['#authNotice', '#authError']) {
        $(id).hidden = true;
        $(id).textContent = '';
      }
    });
    $('#closeAuthBtn').addEventListener('click', () => $('#authModal').close());
    $('#previewStudioBtn').addEventListener('click', () => {
      $('#authModal').close();
      $(`#${activeView}View`).focus({preventScroll: true});
    });
    $('#authTabLogin').addEventListener('click', () => setAuthTab('login'));
    $('#authTabRegister').addEventListener('click', () => setAuthTab('register'));
    $('.auth-tabs').addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]')];
      let next = tabs.find(button => button !== event.target);
      if (event.key === 'Home') next = tabs[0];
      if (event.key === 'End') next = tabs.at(-1);
      setAuthTab(next.dataset.authTab);
      next.focus();
    });

    $('#fillDemoLoginBtn').addEventListener('click', () => {
      $('#loginUsername').value = 'director';
      $('#loginPassword').value = 'director123';
      $('#loginPassword').dispatchEvent(new Event('input', {bubbles: true}));
      $('#loginForm button[type=submit]').focus();
    });

    $('#loginForm').addEventListener('input', () => {
      $('#authError').textContent = '';
      $('#loginPassword').removeAttribute('aria-invalid');
      $('#loginPassword').removeAttribute('aria-describedby');
      $('#authError').hidden = true;
    });
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = e.currentTarget.querySelector('button[type=submit]');
      if (submit.disabled) return;
      submit.disabled = true;
      submit.textContent = 'Signing in…';
      const errEl = $('#authError');
      errEl.hidden = true;
      try {
        await finishAccountEdits();
        await api.login({
          username: $('#loginUsername').value,
          password: $('#loginPassword').value
        });
        $('#loginPassword').value = '';
        await syncAfterSignIn();
        $('#authModal').close();
        $(`#${activeView}View`).focus();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
        if (err.status === 401 || /invalid username or password/i.test(err.message)) {
          const password = $('#loginPassword');
          password.value = '';
          password.setAttribute('aria-invalid', 'true');
          password.setAttribute('aria-describedby', 'authError');
          password.focus();
        }
      } finally {
        submit.textContent = 'Sign In';
        submit.disabled = false;
      }
    });

    $('#registerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = e.currentTarget.querySelector('button[type=submit]');
      if (submit.disabled) return;
      submit.disabled = true;
      const errEl = $('#authError');
      errEl.hidden = true;
      try {
        await finishAccountEdits();
        await api.register({
          username: $('#regUsername').value,
          displayName: $('#regDisplayName').value,
          role: $('#regRole').value,
          password: $('#regPassword').value
        });
        $('#regPassword').value = '';
        await syncAfterSignIn();
        $('#authModal').close();
        $(`#${activeView}View`).focus();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });

    $('#profileColorSwatches').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-profile-color]');
      if (!btn) return;
      selectedProfileColor = btn.dataset.profileColor;
      renderProfileColorSwatches();
      $(`[data-profile-color="${selectedProfileColor}"]`)?.focus({preventScroll: true});
    });

    $('#profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('#authError');
      errEl.hidden = true;
      try {
        await api.updateProfile({
          displayName: $('#profileDisplayNameInput').value,
          role: $('#profileRoleSelect').value,
          avatarColor: selectedProfileColor
        });
        renderAccountUi();
        refreshLogCount();
        openAuthModal();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    $('#switchAccountBtn').addEventListener('click', () => openAuthModal('login', 'Sign in with another studio account or create a new one.'));

    $('#logoutBtn').addEventListener('click', async () => {
      await finishAccountEdits();
      await api.logout();
      renderAccountUi();
      if (await syncAfterSignIn()) openAuthModal('login', 'Signed out. You can continue in the read-only preview.');
    });
  }

  async function refreshPermsAndUi() {
    if (api.getMode() === 'sqlite') {
      const remote = await api.loadRemoteLibrary();
      if (remote.unavailable || (remote.library && !hasVisibleEpisodes(remote.library))) {
        location.reload();
        return;
      }
      if (remote.library) {
        library = remote.library;
        setActiveSeries(project ? project.id : library.activeSeriesId);
      }
    }
    applyPermissionLocks();
    renderAll(false);
    await refreshLogCount();
    if ($('#permDrawer').open) {
      await renderPermDrawer();
    }
  }

  function hasVisibleEpisodes(boardLibrary) {
    return boardLibrary.series.some(series => series.episodes?.length);
  }

  async function initializeStudioLibrary() {
    const saved = await api.saveRemoteLibrary(library, {initialize: true});
    if (saved.status === 412) {
      location.reload();
      return false;
    }
    libraryNeedsSetup = !saved.ok;
    savePhase = saved.ok ? 'saved' : (await storage.saveLibrary(library)) ? 'local' : 'failed';
    return true;
  }

  async function syncAfterSignIn() {
    // An identity change fetches the new account's workspace, including an empty result.
    if (!stage) {
      location.reload();
      return false;
    }
    player.pause();
    deletedShot = null;
    lastScreeningNoteShot = null;
    const remote = await api.loadRemoteLibrary();
    if (remote.unavailable || (remote.library && !hasVisibleEpisodes(remote.library))) {
      location.reload();
      return false;
    }
    libraryNeedsSetup = !remote.library;
    if (remote.library) {
      library = remote.library;
      setActiveSeries(library.activeSeriesId);
    } else if (api.getUser()) {
      // Only a confirmed uninitialized studio can be seeded from a local board.
      const notice = $('#authNotice');
      notice.textContent = 'Setting up this studio’s storyboard library…';
      notice.hidden = false;
      showSaveState('Preparing studio…');
      library = await storage.loadLibrary(factory);
      setActiveSeries(library.activeSeriesId);
      if (!await initializeStudioLibrary()) return false;
    } else {
      library = factory.createSampleLibrary();
      setActiveSeries(library.activeSeriesId);
    }
    if (remote.library) savePhase = 'saved';
    renderVcsTopBar();
    renderAll(true);
    await refreshLogCount();
    if ($('#logDrawer').open) {
      populateLogUserFilter();
      renderLogDrawer();
    }
    if ($('#permDrawer').open) {
      renderPermDrawer();
    }
    return true;
  }

  // ---------- INIT ----------

  async function init() {
    await api.init({
      onAuthChange: () => {
        renderAccountUi();
        refreshLogCount();
      },
      onLogRecorded: () => {
        if ($('#logDrawer').open) renderLogDrawer();
        else refreshLogCount();
      }
    });

    bindAccountEvents();
    const online = api.getMode() === 'sqlite';
    const remoteRes = online ? await api.loadRemoteLibrary() : { library: null };
    if (remoteRes.unavailable || (remoteRes.library && !hasVisibleEpisodes(remoteRes.library))) {
      $('.studio-header').hidden = true;
      $('#deskView').hidden = true;
      $('.skip-link').href = '#emptyStudio';
      $('#emptyStudio').hidden = false;
      $('#accountAccessBtn').hidden = true;
      const user = api.getUser();
      $('#emptyAccount').textContent = user ? 'Switch account' : 'Sign in';
      $('#emptyAccount').addEventListener('click', () => openAuthModal('login'));
      $('#retryStudio').addEventListener('click', () => location.reload());
      if (remoteRes.unavailable) {
        $('#emptyStudioTitle').textContent = 'Studio library unavailable';
        $('#emptyStudioMessage').textContent = 'Reconnect to the studio and try again.';
      } else {
        if (user) $('#emptyStudioTitle').textContent = 'No episodes shared with you';
        $('#emptyStudioMessage').textContent = user ? 'Ask a project owner for access, or switch accounts.' : 'Sign in to view projects shared with your account.';
      }
      $('#emptyStudio').focus();
      return;
    }
    libraryNeedsSetup = online && !remoteRes.library;
    library = remoteRes.library || (online && !api.getUser() ? factory.createSampleLibrary() : await storage.loadLibrary(factory));
    setActiveSeries(library.activeSeriesId);
    if (libraryNeedsSetup && api.getUser() && !await initializeStudioLibrary()) return;
    if (remoteRes.library && api.getUser()) {
      savePhase = 'saved';
      await storage.saveLibrary(library);
    }

    stage = new Stage({
      nextHistoryOrder,
      stackEl: $('#canvasStack'),
      paperCanvas: $('#paperCanvas'),
      onionCanvas: $('#onionCanvas'),
      roughCanvas: $('#roughCanvas'),
      inkCanvas: $('#inkCanvas'),
      redlineCanvas: $('#redlineCanvas'),
      overlayCanvas: $('#overlayCanvas'),
      onCommitPose: (poseData, meta = {}) => {
        const ctx = findShotContext();
        const shot = ctx ? ctx.shot : null;
        const pose = getActivePose(shot);
        if (!shot || !pose) return;
        pose.rough = poseData.rough;
        pose.ink = poseData.ink;
        pose.redline = poseData.redline;
        pose.thumb = poseData.thumb;
        syncBrushSummary();

        if (meta.reason !== 'undo' && meta.reason !== 'redo') {
          const history = shotHistory.get(shot);
          if (history) history.redo.length = 0;
          updateHistoryControls();
        }
        if (meta.reason === 'clear') {
          logEdit('sketch', 'sketch.clear', `Cleared ${meta.tool || 'active'} layer on ${ctx.code} (Pose ${shot.activePoseIndex + 1})`, { tool: meta.tool, pose: shot.activePoseIndex + 1 }, ctx);
        } else if (meta.reason === 'undo' || meta.reason === 'redo') {
          const message = `Drawing ${meta.reason === 'undo' ? 'undone' : 'redone'} on ${ctx.code}, ${pose.label || 'pose ' + (shot.activePoseIndex + 1)}.`;
          $('#shotAnnouncement').textContent = message;
          logEdit('sketch', 'sketch.' + meta.reason, message, { pose: shot.activePoseIndex + 1 }, ctx);
        } else if (meta.reason === 'ref_image') {
          logEdit('sketch', 'sketch.ref_image', `Placed reference image on ${ctx.code} (Pose ${shot.activePoseIndex + 1})`, { pose: shot.activePoseIndex + 1 }, ctx);
        } else {
          logSketchStrokeBuffered(ctx, meta.tool || 'ink', shot.activePoseIndex);
        }

        scheduleSave();
        const poseImg = $(`.pose-thumb-btn[data-select-pose="${shot.activePoseIndex}"] img`);
        if (poseImg) poseImg.src = pose.thumb;
        const id = CSS.escape(shot.id);
        const preview = storage.previewPose(shot)?.thumb || pose.thumb;
        const images = $$(`[data-tl-shot="${id}"] .tl-thumb-wrap img, [data-range-shot="${id}"] img, [data-select-shot="${id}"] .find-shot-frame`);
        for (const image of images) {
          image.hidden = !preview;
          if (preview) image.src = preview;
          else image.removeAttribute('src');
        }
        updateSheetPoster(shot);
      },
      onCameraChange: (startBox, endBox) => {
        const ctx = findShotContext();
        if (!ctx) return;
        const shot = ctx.shot;
        const before = {cameraMove: shot.cameraMove, cameraStart: shot.cameraStart, cameraEnd: shot.cameraEnd};
        shot.cameraStart = startBox;
        shot.cameraEnd = endBox;
        shot.cameraMove = 'Custom Box';
        rememberShotEdit(shot, before);
        logEdit(
          'camera',
          'camera.box',
          `Adjusted camera start/end framing boxes on ${ctx.code} (${shot.title})`,
          { start: `${Math.round(startBox.w * 100)}%`, end: `${Math.round(endBox.w * 100)}%` },
          ctx
        );
        scheduleSave();
        renderInspector();
        renderStageMeta();
      },
      onHistoryChange: updateHistoryControls
    });

    player = new AnimaticPlayer({
      getPlaylist: buildPlaylist,
      getFps: () => project.fps,
      onStateChange: (playing) => {
        $('#playbackState').textContent = playing ? 'Playback running' : 'Playback paused';
        for (const button of [$('#playPauseBtn'), $('#theaterPlayBtn')]) {
          button.firstElementChild.textContent = playing ? 'Pause' : 'Play';
          button.classList.toggle('playing', playing);
        }

        const frame = player.getFrameAtTime(player.currentTime);
        if (frame) {
          const position = formatPlaybackTime(frame.globalTime);
          $('#shotAnnouncement').textContent = playing ? `Playing ${frame.code}, ${frame.shot.title}.` :
            `Paused on ${frame.code}, ${frame.shot.title}, at ${position}.`;
        }
        $('#playbackCanvas').hidden = !playing;
        $('#stageBurnIn').hidden = !playing;

        if (!playing) {
          $$('.tl-clip.playing-now').forEach((el) => el.classList.remove('playing-now'));
          if (activeView === 'desk') {
            loadActiveShotIntoStage();
          }
        }
      },
      onShotEnter: (shot) => {
        project.activeShotId = shot.id;
        const message = `Playing ${findShotContext(shot.id).code}, ${shot.title}.`;
        if ($('#shotAnnouncement').textContent !== message) $('#shotAnnouncement').textContent = message;
        $$('.tl-clip, .shot-tree-item').forEach((el) => {
          const selected = (el.dataset.tlShot || el.dataset.selectShot) === shot.id;
          el.classList.toggle('active', selected);
          el.setAttribute('aria-current', String(selected));
          if (el.dataset.tlShot) el.classList.toggle('playing-now', selected);
        });
        showTimelinePosition();
        updateTimelineSceneHeading();
        const activeClip = $(`.tl-clip[data-tl-shot="${shot.id}"]`);
        if (activeClip && activeView === 'desk') {
          revealTimelineClip(activeClip);
        }
        showShotRange(buildPlaylist(), shot);
        renderInspector();
        renderStageMeta();
      },
      onFrame: (frame) => {
        $('#playheadTimecode').textContent = formatPlaybackTime(frame.globalTime);
        if (activeView === 'theater') {
          renderTheaterArtwork(frame);
          applyBurnIn('theater', frame);
        } else {
          player.renderFrameToCanvas($('#playbackCanvas'), frame.shot, frame.poseIndex, frame.localProgress);
          applyBurnIn('stage', frame);
        }
      }
    });

    new ResizeObserver(() => {
      if (activeView === 'theater' && !player.isPlaying) syncTheaterStaticFrame();
    }).observe($('.theater-screen-wrap'));
    new ResizeObserver(() => {
      if (activeView === 'theater') revealScreeningMarker($('#theaterChapters [aria-current=true]'));
    }).observe($('.screening-track-wrap'));
    new ResizeObserver(() => stage.redrawOverlay()).observe($('#canvasStack'));
    bindEvents();
    updateScopeButtons();
    renderAccountUi();
    renderAll(true);
    await refreshLogCount();
    if (!online) scheduleSave();

    if (api.getMode() === 'sqlite' && !api.getUser()) {
      openAuthModal('login');
    }
  }

  init();
})();
