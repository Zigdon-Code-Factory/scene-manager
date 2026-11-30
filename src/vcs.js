(function () {
  const BRANCH_COLORS = ['#f0b44c', '#38bdf8', '#a78bfa', '#34d399', '#fb7185', '#fb923c', '#2dd4bf'];

  function uid(prefix = 'v') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  // Fast deterministic content hash (FNV-1a 32-bit x2) for deduplicating canvas data URLs
  function hashContent(str) {
    if (!str) return '';
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const len = str.length;
    for (let i = 0; i < len; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `b_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${len.toString(36)}`;
  }

  function storeBlob(blobs, dataUrl) {
    if (!dataUrl) return '';
    if (dataUrl.startsWith('blobref:')) return dataUrl;
    const key = hashContent(dataUrl);
    if (!blobs[key]) {
      blobs[key] = dataUrl;
    }
    return `blobref:${key}`;
  }

  function resolveBlob(blobs, val) {
    if (!val) return '';
    if (val.startsWith('blobref:')) {
      return blobs[val.slice(8)] || '';
    }
    return val;
  }

  function packEpisodeState(episode, blobs) {
    return {
      title: episode.title || '',
      intent: episode.intent || '',
      scenes: (episode.scenes || []).map((sc) => ({
        id: sc.id,
        slate: sc.slate,
        title: sc.title || '',
        note: sc.note || '',
        shots: (sc.shots || []).map((sh) => ({
          id: sh.id,
          slate: sh.slate,
          title: sh.title || '',
          duration: Number(sh.duration) || 1.5,
          framing: sh.framing || 'MS',
          angle: sh.angle || 'Eye',
          cameraMove: sh.cameraMove || 'Static',
          cameraStart: sh.cameraStart ? { ...sh.cameraStart } : { x: 0, y: 0, w: 1, h: 1 },
          cameraEnd: sh.cameraEnd ? { ...sh.cameraEnd } : { x: 0, y: 0, w: 1, h: 1 },
          action: sh.action || '',
          speaker: sh.speaker || '',
          delivery: sh.delivery || '',
          dialogue: sh.dialogue || '',
          sfx: sh.sfx || '',
          transition: sh.transition || 'Cut',
          continuity: sh.continuity || '',
          tags: sh.tags || '',
          notes: sh.notes || '',
          status: sh.status || 'rough',
          activePoseIndex: sh.activePoseIndex || 0,
          poses: (sh.poses || []).map((p) => ({
            id: p.id,
            label: p.label || 'Pose 1',
            rough: storeBlob(blobs, p.rough),
            ink: storeBlob(blobs, p.ink),
            redline: storeBlob(blobs, p.redline),
            thumb: storeBlob(blobs, p.thumb)
          }))
        }))
      }))
    };
  }

  function unpackEpisodeState(packed, blobs) {
    return {
      title: packed.title || '',
      intent: packed.intent || '',
      scenes: (packed.scenes || []).map((sc) => ({
        id: sc.id,
        slate: sc.slate,
        title: sc.title || '',
        note: sc.note || '',
        shots: (sc.shots || []).map((sh) => ({
          ...sh,
          cameraStart: sh.cameraStart ? { ...sh.cameraStart } : { x: 0, y: 0, w: 1, h: 1 },
          cameraEnd: sh.cameraEnd ? { ...sh.cameraEnd } : { x: 0, y: 0, w: 1, h: 1 },
          poses: (sh.poses || []).map((p) => ({
            id: p.id,
            label: p.label || 'Pose 1',
            rough: resolveBlob(blobs, p.rough),
            ink: resolveBlob(blobs, p.ink),
            redline: resolveBlob(blobs, p.redline),
            thumb: resolveBlob(blobs, p.thumb)
          }))
        }))
      }))
    };
  }

  function applyPackedToEpisode(episode, packed) {
    const unpacked = unpackEpisodeState(packed, episode.vcs.blobs);
    episode.title = unpacked.title;
    episode.intent = unpacked.intent;
    episode.scenes = unpacked.scenes;
    window.SceneManager.slates.reconcile(episode);
  }

  function summarizePacked(packed) {
    let shots = 0;
    let activeShots = 0;
    let runtime = 0;
    (packed.scenes || []).forEach((sc) => {
      (sc.shots || []).forEach((sh) => {
        shots++;
        if (sh.status !== 'cut') {
          activeShots++;
          runtime += Number(sh.duration) || 0;
        }
      });
    });
    return {
      scenes: (packed.scenes || []).length,
      shots,
      activeShots,
      runtime: Math.round(runtime * 10) / 10
    };
  }

  function flattenPackedShots(packed) {
    const list = [];
    (packed.scenes || []).forEach((sc, si) => {
      (sc.shots || []).forEach((sh, shi) => {
        list.push({
          shot: sh,
          sceneId: sc.id,
          sceneTitle: sc.title,
          orderIndex: list.length,
          code: window.SceneManager.slates.display(sh, si, shi)
        });
      });
    });
    return list;
  }

  function poseSignature(poses) {
    return (poses || []).map((p) => `${p.id}:${p.rough}|${p.ink}|${p.redline}`).join(';');
  }

  function boxSignature(b) {
    if (!b) return '0,0,1,1';
    return `${(+b.x).toFixed(3)},${(+b.y).toFixed(3)},${(+b.w).toFixed(3)},${(+b.h).toFixed(3)}`;
  }

  // Computes human-readable shot-level diff from basePacked -> targetPacked
  function computeDiff(blobs, basePacked, targetPacked) {
    const baseList = flattenPackedShots(basePacked);
    const targetList = flattenPackedShots(targetPacked);

    const baseMap = new Map(baseList.map((e) => [e.shot.id, e]));
    const targetMap = new Map(targetList.map((e) => [e.shot.id, e]));

    const added = [];
    const removed = [];
    const modified = [];
    let unchangedCount = 0;

    targetList.forEach((tEntry) => {
      const bEntry = baseMap.get(tEntry.shot.id);
      const tShot = tEntry.shot;
      const pose = window.SceneManager.storage.previewPose(tShot, value => resolveBlob(blobs, value));
      const thumb = resolveBlob(blobs, pose?.thumb);

      if (!bEntry) {
        added.push({
          id: tShot.id,
          code: tEntry.code,
          title: tShot.title,
          duration: tShot.duration,
          thumb
        });
        return;
      }

      const bShot = bEntry.shot;
      const changes = [];
      if (bShot.title !== tShot.title) changes.push(`Title → "${tShot.title}"`);
      if (Math.abs((Number(bShot.duration) || 0) - (Number(tShot.duration) || 0)) > 0.01) {
        changes.push(`Timing ${Number(bShot.duration).toFixed(1)}s → ${Number(tShot.duration).toFixed(1)}s`);
      }
      if (poseSignature(bShot.poses) !== poseSignature(tShot.poses)) {
        if (bShot.poses.length !== tShot.poses.length) {
          changes.push(`Poses ${bShot.poses.length} → ${tShot.poses.length}`);
        } else {
          changes.push('Sketch updated');
        }
      }
      if (bShot.framing !== tShot.framing || bShot.angle !== tShot.angle) {
        changes.push(`Framing ${tShot.framing}/${tShot.angle}`);
      }
      if (
        bShot.cameraMove !== tShot.cameraMove ||
        boxSignature(bShot.cameraStart) !== boxSignature(tShot.cameraStart) ||
        boxSignature(bShot.cameraEnd) !== boxSignature(tShot.cameraEnd)
      ) {
        changes.push(`Camera → ${tShot.cameraMove}`);
      }
      if ((bShot.dialogue || '') !== (tShot.dialogue || '') || (bShot.speaker || '') !== (tShot.speaker || '')) {
        changes.push('Dialogue');
      }
      if ((bShot.action || '') !== (tShot.action || '')) changes.push('Action');
      if ((bShot.sfx || '') !== (tShot.sfx || '') || (bShot.transition || '') !== (tShot.transition || '')) {
        changes.push('SFX/Cut');
      }
      if ((bShot.notes || '') !== (tShot.notes || '')) changes.push('Director Notes');
      if (bShot.status !== tShot.status) changes.push(`Status → ${tShot.status}`);
      if (bEntry.orderIndex !== tEntry.orderIndex || bEntry.sceneId !== tEntry.sceneId) {
        changes.push('Reordered');
      }

      if (changes.length) {
        modified.push({
          id: tShot.id,
          previousCode: bEntry.code,
          code: tEntry.code,
          title: tShot.title,
          changes,
          thumb
        });
      } else {
        unchangedCount++;
      }
    });

    baseList.forEach((bEntry) => {
      if (!targetMap.has(bEntry.shot.id)) {
        const bShot = bEntry.shot;
        const pose = window.SceneManager.storage.previewPose(bShot, value => resolveBlob(blobs, value));
        const thumb = resolveBlob(blobs, pose?.thumb);
        removed.push({
          id: bShot.id,
          code: bEntry.code,
          title: bShot.title,
          duration: bShot.duration,
          thumb
        });
      }
    });

    const baseStats = summarizePacked(basePacked);
    const targetStats = summarizePacked(targetPacked);

    return {
      added,
      removed,
      modified,
      unchangedCount,
      hasChanges: added.length > 0 || removed.length > 0 || modified.length > 0 || basePacked.title !== targetPacked.title || basePacked.intent !== targetPacked.intent,
      runtimeDelta: Math.round((targetStats.runtime - baseStats.runtime) * 10) / 10,
      baseStats,
      targetStats
    };
  }

  function ensureEpisodeVcs(episode) {
    if (!episode.slateBook) window.SceneManager.slates.reconcile(episode);
    if (episode.vcs && episode.vcs.branches && episode.vcs.commits && episode.vcs.blobs) {
      if (!episode.vcs.branches[episode.vcs.currentBranch]) {
        episode.vcs.currentBranch = Object.keys(episode.vcs.branches)[0] || 'main';
      }
      return episode.vcs;
    }

    const blobs = {};
    const initialPacked = packEpisodeState(episode, blobs);
    const commitId = uid('c');
    const now = Date.now();

    episode.vcs = {
      currentBranch: 'main',
      blobs,
      workingTrees: {},
      branches: {
        main: {
          name: 'main',
          headId: commitId,
          createdAt: now,
          color: BRANCH_COLORS[0]
        }
      },
      commits: {
        [commitId]: {
          id: commitId,
          parentId: null,
          mergeParentId: null,
          branch: 'main',
          message: 'Initial storyboard cut',
          timestamp: now,
          stats: summarizePacked(initialPacked),
          snapshot: initialPacked
        }
      }
    };
    return episode.vcs;
  }

  // Seeds a realistic 2-branch demo history on Signal & Toast Ep 01 so branching & rollback are testable immediately
  function seedDemoVcsIfNeeded(series) {
    if (!series || series.id !== 'series-signal-toast') return false;
    const ep = series.episodes && series.episodes[0];
    if (!ep) return false;
    if (ep.vcs && Object.keys(ep.vcs.commits || {}).length > 1) return false;

    const blobs = {};
    const currentFullPacked = packEpisodeState(ep, blobs);
    if (currentFullPacked.scenes.length < 2 || currentFullPacked.scenes[1].shots.length < 2) {
      ensureEpisodeVcs(ep);
      return false;
    }

    const now = Date.now();

    // Commit 1 (earlier draft): before adding the Ceiling Hole Reaction button & redline notes
    const v1Packed = JSON.parse(JSON.stringify(currentFullPacked));
    v1Packed.scenes[1].shots = v1Packed.scenes[1].shots.slice(0, 1);
    if (v1Packed.scenes[0].shots[2]) {
      v1Packed.scenes[0].shots[2].status = 'rough';
      v1Packed.scenes[0].shots[2].notes = '';
    }

    // Alt branch ('tight-10s-cut'): snappier pitch pacing with faster durations & shot 2 marked cut
    const altPacked = JSON.parse(JSON.stringify(currentFullPacked));
    altPacked.scenes[0].shots.forEach((sh, idx) => {
      if (idx === 0) sh.duration = 1.6;
      if (idx === 1) sh.status = 'cut';
      if (idx === 2) sh.duration = 1.2;
      if (idx === 3) sh.duration = 1.9;
    });
    altPacked.scenes[1].shots.forEach((sh, idx) => {
      if (idx === 0) sh.duration = 1.4;
      if (idx === 1) {
        sh.duration = 2.1;
        sh.dialogue = '...okay, medium-light next time.';
      }
    });

    const c1 = 'c-demo-01';
    const c2 = 'c-demo-02';
    const c3 = 'c-demo-03';

    ep.vcs = {
      currentBranch: 'main',
      blobs,
      workingTrees: {},
      branches: {
        main: {
          name: 'main',
          headId: c2,
          createdAt: now - 3600000,
          color: BRANCH_COLORS[0]
        },
        'tight-10s-cut': {
          name: 'tight-10s-cut',
          headId: c3,
          createdAt: now - 1200000,
          color: BRANCH_COLORS[1]
        }
      },
      commits: {
        [c1]: {
          id: c1,
          parentId: null,
          mergeParentId: null,
          branch: 'main',
          message: 'Rough cold open pass (pre-button)',
          timestamp: now - 3600000,
          stats: summarizePacked(v1Packed),
          snapshot: v1Packed
        },
        [c2]: {
          id: c2,
          parentId: c1,
          mergeParentId: null,
          branch: 'main',
          message: 'Added ceiling hole reaction + magma redline note',
          timestamp: now - 1800000,
          stats: summarizePacked(currentFullPacked),
          snapshot: currentFullPacked
        },
        [c3]: {
          id: c3,
          parentId: c2,
          mergeParentId: null,
          branch: 'tight-10s-cut',
          message: 'Tighter ~8s pitch pacing (cut Kai intro, faster beats)',
          timestamp: now - 1200000,
          stats: summarizePacked(altPacked),
          snapshot: altPacked
        }
      }
    };
    return true;
  }

  function getHeadCommit(episode) {
    const vcs = ensureEpisodeVcs(episode);
    const br = vcs.branches[vcs.currentBranch];
    return br ? vcs.commits[br.headId] : null;
  }

  function getWorkingDiff(episode) {
    const vcs = ensureEpisodeVcs(episode);
    const head = getHeadCommit(episode);
    const currentPacked = packEpisodeState(episode, vcs.blobs);
    if (!head) {
      return computeDiff(vcs.blobs, { title: '', intent: '', scenes: [] }, currentPacked);
    }
    return computeDiff(vcs.blobs, head.snapshot, currentPacked);
  }

  function isDirty(episode) {
    return getWorkingDiff(episode).hasChanges;
  }

  function commitSnapshot(episode, message, author = null) {
    const vcs = ensureEpisodeVcs(episode);
    const branch = vcs.branches[vcs.currentBranch];
    const packed = packEpisodeState(episode, vcs.blobs);
    const id = uid('c');
    const cleanMsg = (message || '').trim() || `Snapshot on ${branch.name}`;

    vcs.commits[id] = {
      id,
      parentId: branch.headId || null,
      mergeParentId: null,
      branch: branch.name,
      message: cleanMsg,
      authorName: author ? author.displayName : 'Director',
      authorUsername: author ? author.username : 'director',
      timestamp: Date.now(),
      stats: summarizePacked(packed),
      snapshot: packed
    };
    branch.headId = id;
    delete vcs.workingTrees[branch.name];
    return vcs.commits[id];
  }

  function sanitizeBranchName(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9/_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
  }

  function createBranch(episode, rawName, fromCommitId = null) {
    const vcs = ensureEpisodeVcs(episode);
    const name = sanitizeBranchName(rawName);
    if (!name) throw new Error('Enter a valid branch name (letters, numbers, dashes).');
    if (vcs.branches[name]) throw new Error(`Branch "${name}" already exists.`);

    const currentName = vcs.currentBranch;
    // Preserve uncommitted changes on the branch we're leaving
    if (fromCommitId) {
      if (isDirty(episode)) {
        vcs.workingTrees[currentName] = packEpisodeState(episode, vcs.blobs);
      } else {
        delete vcs.workingTrees[currentName];
      }
    }

    const baseCommitId = fromCommitId || vcs.branches[currentName].headId;
    const baseCommit = vcs.commits[baseCommitId];
    if (!baseCommit) throw new Error('Base snapshot not found.');

    const color = BRANCH_COLORS[Object.keys(vcs.branches).length % BRANCH_COLORS.length];
    vcs.branches[name] = {
      name,
      headId: baseCommit.id,
      createdAt: Date.now(),
      color
    };

    vcs.currentBranch = name;

    if (fromCommitId) {
      // Load the historical commit into working tree
      applyPackedToEpisode(episode, baseCommit.snapshot);
    } else {
      // Branching from current live state: carry any uncommitted edits onto the new branch and clear old stash
      delete vcs.workingTrees[currentName];
    }

    return vcs.branches[name];
  }

  function switchBranch(episode, targetName) {
    const vcs = ensureEpisodeVcs(episode);
    if (!vcs.branches[targetName]) throw new Error(`Branch "${targetName}" not found.`);
    if (vcs.currentBranch === targetName) return;

    // Auto-stash uncommitted edits on current branch so nothing is ever lost
    const prevName = vcs.currentBranch;
    if (isDirty(episode)) {
      vcs.workingTrees[prevName] = packEpisodeState(episode, vcs.blobs);
    } else {
      delete vcs.workingTrees[prevName];
    }

    vcs.currentBranch = targetName;
    const targetBranch = vcs.branches[targetName];
    const stashed = vcs.workingTrees[targetName];
    if (stashed) {
      applyPackedToEpisode(episode, stashed);
    } else {
      const head = vcs.commits[targetBranch.headId];
      if (head) applyPackedToEpisode(episode, head.snapshot);
    }
  }

  function rollbackToCommit(episode, commitId, author = null) {
    const vcs = ensureEpisodeVcs(episode);
    const target = vcs.commits[commitId];
    if (!target) throw new Error('Snapshot not found.');

    // If working tree has unsaved edits, save an automatic safety checkpoint first!
    if (isDirty(episode)) {
      commitSnapshot(episode, `Auto-save before rollback`, author);
    }

    applyPackedToEpisode(episode, target.snapshot);
    const shortMsg = target.message.length > 42 ? target.message.slice(0, 42) + '…' : target.message;
    return commitSnapshot(episode, `Rollback to "${shortMsg}"`, author);
  }

  function discardChanges(episode) {
    const vcs = ensureEpisodeVcs(episode);
    const head = getHeadCommit(episode);
    if (!head) return;
    applyPackedToEpisode(episode, head.snapshot);
    delete vcs.workingTrees[vcs.currentBranch];
  }

  function promoteBranchToMain(episode, sourceBranchName, author = null) {
    const vcs = ensureEpisodeVcs(episode);
    const srcBranch = vcs.branches[sourceBranchName];
    if (!srcBranch || sourceBranchName === 'main' || !vcs.branches.main) return null;

    // Capture source state (live if currently on it, else stashed or HEAD)
    let sourcePacked;
    if (vcs.currentBranch === sourceBranchName) {
      sourcePacked = packEpisodeState(episode, vcs.blobs);
    } else if (vcs.workingTrees[sourceBranchName]) {
      sourcePacked = vcs.workingTrees[sourceBranchName];
    } else {
      sourcePacked = vcs.commits[srcBranch.headId].snapshot;
    }

    // Switch to main and apply source state as a non-destructive merge commit
    if (vcs.currentBranch !== 'main' && isDirty(episode)) {
      vcs.workingTrees[vcs.currentBranch] = packEpisodeState(episode, vcs.blobs);
    }
    vcs.currentBranch = 'main';
    applyPackedToEpisode(episode, sourcePacked);

    const mainBranch = vcs.branches.main;
    const id = uid('c');
    const packed = packEpisodeState(episode, vcs.blobs);
    vcs.commits[id] = {
      id,
      parentId: mainBranch.headId,
      mergeParentId: srcBranch.headId,
      branch: 'main',
      message: `Merged cut from "${sourceBranchName}"`,
      authorName: author ? author.displayName : 'Director',
      authorUsername: author ? author.username : 'director',
      timestamp: Date.now(),
      stats: summarizePacked(packed),
      snapshot: packed
    };
    mainBranch.headId = id;
    delete vcs.workingTrees.main;
    return vcs.commits[id];
  }

  function deleteBranch(episode, branchName) {
    const vcs = ensureEpisodeVcs(episode);
    if (branchName === 'main') throw new Error('Cannot delete the main branch.');
    if (branchName === vcs.currentBranch) throw new Error('Switch to another branch before deleting this one.');
    delete vcs.branches[branchName];
    delete vcs.workingTrees[branchName];
  }

  function getBranchColor(episode, branchName) {
    const vcs = ensureEpisodeVcs(episode);
    return (vcs.branches[branchName] && vcs.branches[branchName].color) || '#94a3b8';
  }

  // Returns sorted commit list (newest first) with ancestor/branch metadata
  function getCommitHistory(episode) {
    const vcs = ensureEpisodeVcs(episode);
    const branchHeads = new Map();
    Object.values(vcs.branches).forEach((b) => {
      if (!branchHeads.has(b.headId)) branchHeads.set(b.headId, []);
      branchHeads.get(b.headId).push(b);
    });

    // Compute reachable set from current branch HEAD so we can highlight active lineage
    const activeLineage = new Set();
    const curHead = vcs.branches[vcs.currentBranch]?.headId;
    const stack = curHead ? [curHead] : [];
    while (stack.length) {
      const id = stack.pop();
      if (!id || activeLineage.has(id)) continue;
      activeLineage.add(id);
      const c = vcs.commits[id];
      if (c && c.parentId) stack.push(c.parentId);
      if (c && c.mergeParentId) stack.push(c.mergeParentId);
    }

    return Object.values(vcs.commits)
      .sort((a, b) => b.timestamp - a.timestamp)
      .map((c) => ({
        ...c,
        heads: branchHeads.get(c.id) || [],
        isCurrentHead: c.id === curHead,
        inActiveLineage: activeLineage.has(c.id),
        color: getBranchColor(episode, c.branch)
      }));
  }

  function formatRelativeTime(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 15) return 'just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.vcs = {
    ensureEpisodeVcs,
    seedDemoVcsIfNeeded,
    packEpisodeState,
    unpackEpisodeState,
    getHeadCommit,
    getWorkingDiff,
    isDirty,
    commitSnapshot,
    createBranch,
    switchBranch,
    rollbackToCommit,
    discardChanges,
    promoteBranchToMain,
    deleteBranch,
    computeDiff,
    getCommitHistory,
    formatRelativeTime
  };
})();
