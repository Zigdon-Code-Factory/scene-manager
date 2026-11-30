(function () {
  const DB_NAME = 'scene-manager-studio-v2';
  const STORE_NAME = 'projects';
  const LIBRARY_KEY = 'studio-library-v3';
  const LEGACY_KEY = 'active-show';
  const LS_FALLBACK_KEY = 'scene-manager-studio-v3-fallback';

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    });
  }

  async function idbGet(key) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  async function idbPut(key, val) {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function loadLibrary(sampleFactory) {
    // 1. Try v3 library
    try {
      const lib = await idbGet(LIBRARY_KEY);
      if (lib && Array.isArray(lib.series) && lib.series.length) {
        return lib;
      }
    } catch (_) {
      // ignore
    }

    // 2. Migrate v2 single-show if present, and append the 3 new sample test series!
    try {
      const legacy = await idbGet(LEGACY_KEY);
      if (legacy && legacy.episodes && legacy.episodes.length) {
        const defaults = sampleFactory.createSampleSeriesList();
        const migrated = {
          ...legacy,
          id: legacy.id || 'series-signal-toast',
          fps: legacy.fps || 24
        };
        const extras = defaults.filter((s) => s.id !== migrated.id && s.title !== migrated.title);
        const library = {
          version: 3,
          activeSeriesId: migrated.id,
          series: [migrated, ...extras]
        };
        await saveLibrary(library);
        return library;
      }
    } catch (_) {
      // ignore
    }

    // 3. Fallback localStorage
    try {
      const raw = localStorage.getItem(LS_FALLBACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.series) && parsed.series.length) {
          return parsed;
        }
      }
    } catch (_) {
      // ignore
    }

    return sampleFactory.createSampleLibrary();
  }

  async function saveLibrary(library) {
    try {
      await idbPut(LIBRARY_KEY, library);
      return true;
    } catch (_) {
      try {
        localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(library));
        return true;
      } catch (err) {
        console.warn('Storage save failed:', err);
        return false;
      }
    }
  }

  function exportSeriesJson(series) {
    const slug = (series.title || 'cartoon-series')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();
    const blob = new Blob([JSON.stringify(series, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug || 'cartoon-series'}-boards.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function formatTimecode(seconds, fps) {
    const safe = Math.max(0, Number(seconds) || 0);
    const totalFrames = Math.round(safe * fps);
    const frames = totalFrames % fps;
    const totalSeconds = Math.floor(totalFrames / fps);
    const secs = totalSeconds % 60;
    const mins = Math.floor(totalSeconds / 60);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  let emptyLayerUrl;
  let emptyThumbUrl;
  function blankPoseThumbnail() {
    if (!emptyThumbUrl) {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      emptyThumbUrl = canvas.toDataURL('image/jpeg', 0.8);
    }
    return emptyThumbUrl;
  }

  function hasLayerArtwork(url) {
    if (!url) return false;
    // Saved empty layers can be encoded transparent canvases.
    if (!emptyLayerUrl) {
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 540;
      emptyLayerUrl = canvas.toDataURL('image/png');
    }
    return url !== emptyLayerUrl;
  }

  function previewPose(shot, resolve = value => value) {
    const poses = shot.poses || [];
    if (poses.length < 2) return poses[0];
    function illustrated(pose) {
      if (!pose?.thumb) return false;
      const layers = [pose.rough, pose.ink, pose.redline].filter(Boolean);
      if (layers.length) {
        return layers.some(layer => hasLayerArtwork(resolve(layer)));
      }
      // Imported boards can carry artwork solely in their thumbnail.
      return resolve(pose.thumb) !== blankPoseThumbnail();
    }
    // Shot lists show the earliest illustrated pose in screening order.
    return poses.find(illustrated) || poses[0];
  }

  function openPrintStoryboardSheet(series, episode) {
    const fps = series.fps || 24;
    const panels = [];
    let runningSec = 0;

    episode.scenes.forEach((scene, si) => {
      scene.shots.forEach((shot, shi) => {
        const code = window.SceneManager.slates.display(shot, si, shi);
        const pose = previewPose(shot);
        const tc = shot.status === 'cut' ? 'CUT' : formatTimecode(runningSec, fps);
        if (shot.status !== 'cut') {
          runningSec += Number(shot.duration) || 0;
        }
        panels.push({
          code,
          sceneTitle: scene.title,
          shot,
          thumb: pose ? pose.thumb : '',
          tc
        });
      });
    });

    const cardsHtml = panels.map((p) => {
      const s = p.shot;
      const dialogue = s.dialogue
        ? `<div class="p-dial"><strong>${escHtml(s.speaker || 'VOICE')}${s.delivery ? ` (${escHtml(s.delivery)})` : ''}:</strong> "${escHtml(s.dialogue)}"</div>`
        : '';
      const sfx = s.sfx ? `<div class="p-sfx">SFX: ${escHtml(s.sfx)}</div>` : '';
      const notes = s.notes ? `<div class="p-note">DIR NOTE: ${escHtml(s.notes)}</div>` : '';
      return `
        <article class="panel ${s.status === 'cut' ? 'cut' : ''}">
          <div class="p-head">
            <span class="mono"><strong>${escHtml(p.code)}</strong> · ${escHtml(s.framing)} / ${escHtml(s.cameraMove)}</span>
            <span class="mono">${Number(s.duration).toFixed(1)}s (${Math.round(s.duration * fps)}f) · ${escHtml(p.tc)}</span>
          </div>
          <div class="p-frame">
            ${p.thumb ? `<img src="${p.thumb}" alt="${escHtml(s.title)}">` : '<div class="p-blank"></div>'}
          </div>
          <div class="p-meta">
            <div class="p-title">${escHtml(s.title)} <span class="p-scene">${escHtml(p.sceneTitle)}</span></div>
            ${s.action ? `<div class="p-act">${escHtml(s.action)}</div>` : ''}
            ${dialogue}
            ${sfx}
            ${notes}
          </div>
        </article>
      `;
    }).join('');

    const win = window.open('', '_blank', 'width=1080,height=820');
    if (!win) {
      alert('Pop-up blocked — allow pop-ups to open the printable storyboard sheet.');
      return;
    }

    win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escHtml(series.title)} — ${escHtml(episode.title)} Storyboard Sheet</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 24px; font: 12px/1.38 Inter, system-ui, sans-serif; color: #16181d; background: #fff; }
    .mono { font-family: Consolas, monospace; }
    header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #16181d; padding-bottom: 10px; margin-bottom: 16px; }
    h1 { margin: 0; font-size: 20px; }
    .sub { color: #555; margin-top: 2px; }
    .print-btn { padding: 6px 14px; font-weight: 700; cursor: pointer; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; }
    .panel { border: 1.5px solid #222; border-radius: 5px; overflow: hidden; break-inside: avoid; page-break-inside: avoid; }
    .panel.cut { opacity: 0.45; }
    .p-head { display: flex; justify-content: space-between; padding: 5px 8px; background: #f2f0ea; border-bottom: 1px solid #ccc; font-size: 10.5px; }
    .p-frame { aspect-ratio: 16/9; background: #f7f4ec; border-bottom: 1px solid #ddd; }
    .p-frame img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .p-meta { padding: 7px 9px; display: flex; flex-direction: column; gap: 4px; }
    .p-title { font-weight: 700; font-size: 12px; display: flex; justify-content: space-between; gap: 8px; }
    .p-scene { font-weight: 500; color: #666; font-size: 10px; }
    .p-act { color: #333; }
    .p-dial { background: #f7f7f7; border-left: 3px solid #222; padding: 3px 6px; }
    .p-sfx { font-weight: 700; color: #9a5b00; font-size: 11px; }
    .p-note { color: #b91c1c; font-weight: 600; font-size: 11px; border-left: 3px solid #dc2626; padding-left: 6px; }
    @media print { .print-btn { display: none; } body { margin: 10mm; } }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>${escHtml(series.title)} — ${escHtml(episode.title)}</h1>
      <div class="sub">Runtime (MM:SS:FF): <strong class="mono">${formatTimecode(runningSec, fps)}</strong> (${panels.length} shots · ${fps}fps)</div>
    </div>
    <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
  </header>
  <section class="grid">${cardsHtml}</section>
</body>
</html>`);
    win.document.close();
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.storage = {
    blankPoseThumbnail,
    hasLayerArtwork,
    previewPose,
    statusNames: { rough: 'Rough', timing: 'Timing', notes: 'Needs review', locked: 'Approved', cut: 'Cut' },
    loadLibrary,
    saveLibrary,
    exportSeriesJson,
    formatTimecode,
    openPrintStoryboardSheet,
    escHtml
  };
})();
