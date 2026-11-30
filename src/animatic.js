(function () {
  const W = 960;
  const H = 540;

  function easeInOut(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  class AnimaticPlayer {
    constructor(opts) {
      this.getPlaylist = opts.getPlaylist;
      this.getFps = opts.getFps;
      this.onFrame = opts.onFrame || (() => {});
      this.onStateChange = opts.onStateChange || (() => {});
      this.onShotEnter = opts.onShotEnter || (() => {});

      this.isPlaying = false;
      this.currentTime = 0;
      this.lastTickMs = 0;
      this.rafId = null;
      this.lastShotId = null;

      this.frameCache = new Map();
      this.pendingDraw = new WeakMap();
    }

    getTotalDuration(playlist) {
      const list = playlist || this.getPlaylist();
      return list.reduce((sum, item) => sum + item.duration, 0);
    }

    async _loadFrame(pose, mode) {
      const read = async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image;
      };
      const preview = () => pose.thumb ? read(pose.thumb).catch(() => null) : null;
      if (!pose.ink && !pose.rough && !pose.redline) return preview();
      if (mode === 'preview') {
        const composite = await preview();
        if (composite && composite.naturalWidth >= W) return composite;
      }
      const sources = [
        mode !== 'ink' && pose.rough,
        pose.ink,
        (mode === 'all' || mode === 'preview') && pose.redline
      ];
      const layers = await Promise.all(sources.map(src => src ? read(src).catch(() => null) : null));
      if ((mode === 'all' || mode === 'preview') && sources.some((src, i) => src && !layers[i])) {
        const fallback = await preview();
        if (fallback) return fallback;
      }
      const frame = document.createElement('canvas');
      frame.width = W;
      frame.height = H;
      const ctx = frame.getContext('2d');
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(0, 0, W, H);
      layers.forEach((layer, i) => {
        ctx.globalAlpha = i === 0 ? 0.58 : 1;
        if (layer) ctx.drawImage(layer, 0, 0, W, H);
      });
      return frame;
    }

    _frameFor(pose, mode) {
      let entry = this.frameCache.get(pose);
      if (entry && entry.mode === mode && entry.thumb === pose.thumb &&
          entry.ink === pose.ink && entry.rough === pose.rough && entry.redline === pose.redline) return entry;
      entry = { mode, thumb: pose.thumb, ink: pose.ink, rough: pose.rough, redline: pose.redline, image: null };
      entry.ready = this._loadFrame(pose, mode).then(image => { entry.image = image; });
      this.frameCache.set(pose, entry);
      if (this.frameCache.size > 24) this.frameCache.delete(this.frameCache.keys().next().value);
      return entry;
    }

    getFrameAtTime(timeSec) {
      const list = this.getPlaylist();
      const total = this.getTotalDuration(list);
      if (!list.length || total <= 0) return null;

      const t = Math.max(0, Math.min(total - 0.0001, timeSec));
      let item = list[list.length - 1];
      for (let i = 0; i < list.length; i++) {
        if (t >= list[i].startTime && t < list[i].startTime + list[i].duration) {
          item = list[i];
          break;
        }
      }

      const localElapsed = Math.max(0, t - item.startTime);
      const localProgress = item.duration > 0 ? Math.min(1, localElapsed / item.duration) : 0;
      const poseCount = Math.max(1, item.shot.poses.length);
      const poseIndex = Math.min(poseCount - 1, Math.floor(localProgress * poseCount));

      return {
        item,
        shot: item.shot,
        code: item.code,
        poseIndex,
        localProgress,
        globalTime: t,
        totalDuration: total
      };
    }

    renderFrameToCanvas(canvas, shot, poseIndex, localProgress, mode = 'preview') {
      if (!canvas || !shot) return;
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(bounds.width * pixelRatio));
      const height = Math.max(1, Math.round(bounds.height * pixelRatio));
      if (bounds.width && bounds.height && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext('2d');
      const pose = shot.poses[poseIndex] || shot.poses[0];
      const source = pose && this._frameFor(pose, mode);
      const draw = () => {
        ctx.fillStyle = '#f7f4ec';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const img = source?.image;
        if (!img) return;
        ctx.imageSmoothingQuality = 'high';

        const s = shot.cameraStart || { x: 0, y: 0, w: 1, h: 1 };
        const e = shot.cameraEnd || { x: 0, y: 0, w: 1, h: 1 };
        const eased = easeInOut(Math.max(0, Math.min(1, localProgress || 0)));

        let cx = lerp(s.x, e.x, eased);
        let cy = lerp(s.y, e.y, eased);
        let cw = lerp(s.w, e.w, eased);
        let ch = lerp(s.h, e.h, eased);

        if (shot.cameraMove === 'Shake') {
          const jitter = 0.018;
          const phase = (localProgress || 0) * 65;
          cx = Math.max(0, Math.min(1 - cw, cx + Math.sin(phase * 1.7) * jitter));
          cy = Math.max(0, Math.min(1 - ch, cy + Math.cos(phase * 2.3) * jitter));
        }

        const sx = cx * img.width;
        const sy = cy * img.height;
        const sw = Math.max(1, cw * img.width);
        const sh = Math.max(1, ch * img.height);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

        // Subtle fade to black on tail if transition is Fade Black
        if (shot.transition === 'Fade Black' && localProgress > 0.78) {
          const alpha = (localProgress - 0.78) / 0.22;
          ctx.fillStyle = `rgba(10, 12, 16, ${Math.min(1, alpha)})`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      };

      this.pendingDraw.set(canvas, draw);
      if (!source || source.image) draw();
      else source.ready.then(() => {
        if (this.pendingDraw.get(canvas) === draw) draw();
      });
    }

    seekToTime(sec) {
      const list = this.getPlaylist();
      const total = this.getTotalDuration(list);
      this.currentTime = Math.max(0, Math.min(total, sec));
      if (this.isPlaying) this.lastTickMs = performance.now();
      const frame = this.getFrameAtTime(this.currentTime);
      if (frame) {
        this.lastShotId = frame.shot.id;
        this.onFrame(frame);
      }
    }

    seekToShot(shotId) {
      const list = this.getPlaylist();
      const found = list.find((it) => it.shot.id === shotId);
      if (found) {
        this.seekToTime(found.startTime);
      }
    }

    play(startShotId) {
      const list = this.getPlaylist();
      if (!list.length) return;
      const total = this.getTotalDuration(list);

      if (startShotId) {
        const found = list.find((it) => it.shot.id === startShotId);
        if (found) {
          this.currentTime = found.startTime;
        }
      } else if (this.currentTime >= total) {
        this.currentTime = 0;
      }

      this.isPlaying = true;
      this.lastTickMs = performance.now();
      this.onStateChange(true);
      this._tick();
    }

    pause() {
      if (!this.isPlaying) return;
      this.isPlaying = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.onStateChange(false);
    }

    toggle(currentShotId) {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.play(currentShotId);
      }
    }

    _tick() {
      if (!this.isPlaying) return;
      const now = performance.now();
      const elapsed = (now - this.lastTickMs) / 1000;
      this.lastTickMs = now;

      const list = this.getPlaylist();
      const total = this.getTotalDuration(list);
      if (!list.length || total <= 0) {
        this.pause();
        return;
      }

      this.currentTime = (this.currentTime + elapsed) % total;

      const frame = this.getFrameAtTime(this.currentTime);
      if (frame) {
        if (frame.shot.id !== this.lastShotId) {
          this.lastShotId = frame.shot.id;
          this.onShotEnter(frame.shot);
        }
        this.onFrame(frame);
      }

      this.rafId = requestAnimationFrame(() => this._tick());
    }
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.AnimaticPlayer = AnimaticPlayer;
})();
