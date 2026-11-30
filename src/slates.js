(function () {
  const scenePattern = /^SC\d{2,9}$/;
  const shotPattern = /^SC\d{2,9}-\d{3,9}$/;

  function sceneCode(number) {
    return 'SC' + String(number).padStart(2, '0');
  }

  function shotCode(prefix, number) {
    return prefix + '-' + String(number).padStart(3, '0');
  }

  function positional(sceneIndex, shotIndex) {
    return shotCode(sceneCode(sceneIndex + 1), (shotIndex + 1) * 10);
  }

  function allocator(pattern, next) {
    const ids = new Map();
    const used = new Set();
    return {
      assign(id, preferred) {
        if (ids.has(id)) return ids.get(id);
        if (!pattern.test(preferred || '')) return undefined;
        let code = preferred;
        while (used.has(code)) code = next(code);
        ids.set(id, code);
        used.add(code);
        return code;
      },
      entries: ids
    };
  }

  // The book belongs to the episode, outside branch snapshots. Deleted and off-branch
  // shots keep their reservations so an earlier slate never identifies a new shot.
  function reconcile(episode, published) {
    const scenes = allocator(scenePattern, code => sceneCode(Number(code.slice(2)) + 1));
    const shots = allocator(shotPattern, code => {
      const [prefix, number] = code.split('-');
      return shotCode(prefix, Number(number) + 10);
    });
    for (const book of [published, episode.slateBook]) {
      if (!book) continue;
      for (const [id, code] of Object.entries(book.scenes || {})) scenes.assign(id, code);
      for (const [id, code] of Object.entries(book.shots || {})) shots.assign(id, code);
    }
    function register(state, live) {
      (state?.scenes || []).forEach((scene, si) => {
        const prefix = scenes.assign(scene.id, scenePattern.test(scene.slate) ? scene.slate : sceneCode(si + 1));
        if (live || scene.slate) scene.slate = prefix;
        (scene.shots || []).forEach((shot, shi) => {
          const candidate = shotPattern.test(shot.slate) ? shot.slate : shotCode(prefix, (shi + 1) * 10);
          const code = shots.assign(shot.id, candidate);
          if (live || shot.slate) shot.slate = code;
        });
      });
    }
    register(episode, true);
    // Check snapshots on migration and when a competing writer reserved a code.
    // A historical snapshot without its own slate keeps its original positional label.
    const submitted = episode.slateBook;
    const corrected = published && submitted && (
      Object.entries(submitted.shots || {}).some(([id, code]) => shots.entries.get(id) !== code) ||
      Object.entries(submitted.scenes || {}).some(([id, code]) => scenes.entries.get(id) !== code)
    );
    if (!submitted || corrected) {
      for (const commit of Object.values(episode.vcs?.commits || {})) register(commit.snapshot, false);
      for (const draft of Object.values(episode.vcs?.workingTrees || {})) register(draft, false);
    }
    episode.slateBook = {scenes: Object.fromEntries(scenes.entries), shots: Object.fromEntries(shots.entries)};
    return episode.slateBook;
  }

  function display(shot, si, shi) {
    return shotPattern.test(shot.slate) ? shot.slate : positional(si, shi);
  }

  const slates = {reconcile, display};
  if (typeof module !== 'undefined' && module.exports) module.exports = slates;
  else {
    window.SceneManager = window.SceneManager || {};
    window.SceneManager.slates = slates;
  }
})();
