(function () {
  const W = 960;
  const H = 540;
  const MAX_HISTORY = 30;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function defaultBox() {
    return { x: 0, y: 0, w: 1, h: 1 };
  }

  function cloneBox(b) {
    if (!b) return defaultBox();
    return { x: Number(b.x) || 0, y: Number(b.y) || 0, w: Number(b.w) || 1, h: Number(b.h) || 1 };
  }

  function isFullBox(b) {
    if (!b) return true;
    return Math.abs(b.x) < 0.005 && Math.abs(b.y) < 0.005 && Math.abs(b.w - 1) < 0.005 && Math.abs(b.h - 1) < 0.005;
  }

  function getCameraPreset(moveName) {
    switch (moveName) {
      case 'Push In':
        return {
          cameraStart: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 },
          cameraEnd: { x: 0.16, y: 0.16, w: 0.68, h: 0.68 }
        };
      case 'Pull Out':
        return {
          cameraStart: { x: 0.16, y: 0.16, w: 0.68, h: 0.68 },
          cameraEnd: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 }
        };
      case 'Pan L':
        return {
          cameraStart: { x: 0.22, y: 0.06, w: 0.76, h: 0.88 },
          cameraEnd: { x: 0.02, y: 0.06, w: 0.76, h: 0.88 }
        };
      case 'Pan R':
        return {
          cameraStart: { x: 0.02, y: 0.06, w: 0.76, h: 0.88 },
          cameraEnd: { x: 0.22, y: 0.06, w: 0.76, h: 0.88 }
        };
      case 'Tilt Up':
        return {
          cameraStart: { x: 0.06, y: 0.22, w: 0.88, h: 0.76 },
          cameraEnd: { x: 0.06, y: 0.02, w: 0.88, h: 0.76 }
        };
      case 'Tilt Down':
        return {
          cameraStart: { x: 0.06, y: 0.02, w: 0.88, h: 0.76 },
          cameraEnd: { x: 0.06, y: 0.22, w: 0.88, h: 0.76 }
        };
      case 'Shake':
        return {
          cameraStart: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
          cameraEnd: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 }
        };
      default:
        return {
          cameraStart: { x: 0, y: 0, w: 1, h: 1 },
          cameraEnd: { x: 0, y: 0, w: 1, h: 1 }
        };
    }
  }

  class SketchStage {
    constructor(opts) {
      this.stackEl = opts.stackEl;
      this.paperCanvas = opts.paperCanvas;
      this.onionCanvas = opts.onionCanvas;
      this.roughCanvas = opts.roughCanvas;
      this.inkCanvas = opts.inkCanvas;
      this.redlineCanvas = opts.redlineCanvas;
      this.overlayCanvas = opts.overlayCanvas;

      this.onCommitPose = opts.onCommitPose || (() => {});
      this.onCameraChange = opts.onCameraChange || (() => {});
      this.onHistoryChange = opts.onHistoryChange || (() => {});

      this.paperCtx = this.paperCanvas.getContext('2d');
      this.onionCtx = this.onionCanvas.getContext('2d');
      this.roughCtx = this.roughCanvas.getContext('2d');
      this.inkCtx = this.inkCanvas.getContext('2d');
      this.redlineCtx = this.redlineCanvas.getContext('2d');
      this.overlayCtx = this.overlayCanvas.getContext('2d');

      this.tool = 'ink';
      this.brushSize = 4;
      this.showOnion = false;
      this.showGuides = true;
      this.showRough = true;
      this.showRedline = true;

      this.currentShot = null;
      this.currentPose = null;
      this.prevPose = null;
      this.loadToken = 0;
      this.loadingPose = false;

      this.history = new WeakMap();
      this.nextHistoryOrder = opts.nextHistoryOrder || (() => performance.now());
      this.restoringHistory = false;
      this.isDrawing = false;
      this.lastPt = null;
      this.midPt = null;
      this.perms = { sketch: true, redline: true, editShots: true };

      // Camera box drag state
      this.camDrag = null; // { which: 'start'|'end', mode: 'move'|'nw'|'ne'|'sw'|'se', startPt, origBox }

      this._drawPaper();
      this._bindPointerEvents();
    }

    setPermissions(caps) {
      this.perms = {
        sketch: !caps || !!caps.sketch,
        redline: !caps || !!caps.redline,
        editShots: !caps || !!caps.editShots
      };
      const canDrawAny = this.perms.sketch || this.perms.redline;
      this.stackEl.classList.toggle('mode-readonly', !canDrawAny);
      if (!this.perms.sketch && this.perms.redline && this.tool !== 'redline' && this.tool !== 'eraser') {
        this.setTool('redline');
      }
    }

    canUseCurrentTool() {
      if (this.tool === 'camera') return this.perms.editShots;
      if (this.tool === 'redline') return this.perms.redline;
      if (this.tool === 'eraser') return this.perms.sketch || this.perms.redline;
      return this.perms.sketch;
    }

    _drawPaper() {
      const ctx = this.paperCtx;
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(0, 0, W, H);
      // Subtle warm paper tooth vignette
      const grad = ctx.createRadialGradient(W / 2, H / 2, W * 0.25, W / 2, H / 2, W * 0.65);
      grad.addColorStop(0, 'rgba(255,255,255,0.18)');
      grad.addColorStop(1, 'rgba(170,158,132,0.12)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    _getCanvasPoint(e) {
      const rect = this.overlayCanvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * W,
        y: ((e.clientY - rect.top) / rect.height) * H,
        pressure: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.65
      };
    }

    get activeLayerName() {
      if (this.tool === 'camera') return null;
      if (this.tool === 'rough') return 'rough';
      if (this.tool === 'redline' || (this.tool === 'eraser' && !this.perms.sketch && this.perms.redline)) return 'redline';
      return 'ink';
    }

    _getActiveLayerCtx() {
      return this[this.activeLayerName + 'Ctx'];
    }

    _getHistoryEntry(pose) {
      if (!this.history.has(pose)) {
        this.history.set(pose, { undo: [], redo: [] });
      }
      return this.history.get(pose);
    }

    _snapshotLayers() {
      return {
        rough: this.roughCanvas.toDataURL('image/png'),
        ink: this.inkCanvas.toDataURL('image/png'),
        redline: this.redlineCanvas.toDataURL('image/png')
      };
    }

    _pushUndoSnapshot(layer = this.activeLayerName) {
      if (!this.currentPose) return;
      const h = this._getHistoryEntry(this.currentPose);
      h.undo.push({layers: this._snapshotLayers(), order: this.nextHistoryOrder(), layer});
      if (h.undo.length > MAX_HISTORY) h.undo.shift();
      h.redo.length = 0;
      this.onHistoryChange();
    }

    _loadImageToCtx(ctx, dataUrl, token) {
      return new Promise((resolve) => {
        ctx.clearRect(0, 0, W, H);
        if (!dataUrl) {
          resolve();
          return;
        }
        const img = new Image();
        img.onload = () => {
          if (token !== this.loadToken) {
            resolve();
            return;
          }
          ctx.clearRect(0, 0, W, H);
          ctx.drawImage(img, 0, 0, W, H);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = dataUrl;
      });
    }

    async loadPose(shot, pose, prevPose) {
      this.camDrag = null;
      this.currentShot = shot;
      this.currentPose = pose;
      this.prevPose = prevPose || null;
      const token = ++this.loadToken;
      this.loadingPose = Boolean(pose);

      if (!pose) {
        [this.roughCtx, this.inkCtx, this.redlineCtx, this.onionCtx].forEach((c) => c.clearRect(0, 0, W, H));
        this.redrawOverlay();
        return;
      }

      await Promise.all([
        this._loadImageToCtx(this.roughCtx, pose.rough, token),
        this._loadImageToCtx(this.inkCtx, pose.ink, token),
        this._loadImageToCtx(this.redlineCtx, pose.redline, token)
      ]);

      if (token !== this.loadToken) return;
      this.loadingPose = false;
      this._applyLayerVis();
      await this._renderOnionSkin(token);
      if (token !== this.loadToken) return;
      this.redrawOverlay();
      this.onHistoryChange();
    }

    async _renderOnionSkin(token) {
      this.onionCtx.clearRect(0, 0, W, H);
      if (!this.showOnion || !this.prevPose) return;
      const src = this.prevPose.ink || this.prevPose.rough;
      if (!src) return;

      await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          if (token !== this.loadToken) {
            resolve();
            return;
          }
          // Render previous pose with a faint cyan/blue tint like a light-table
          const off = document.createElement('canvas');
          off.width = W;
          off.height = H;
          const octx = off.getContext('2d');
          octx.drawImage(img, 0, 0, W, H);
          octx.globalCompositeOperation = 'source-in';
          octx.fillStyle = 'rgba(37, 130, 235, 0.9)';
          octx.fillRect(0, 0, W, H);

          this.onionCtx.clearRect(0, 0, W, H);
          this.onionCtx.globalAlpha = 0.22;
          this.onionCtx.drawImage(off, 0, 0);
          this.onionCtx.globalAlpha = 1;
          resolve();
        };
        img.onerror = () => resolve();
        img.src = src;
      });
    }

    _applyLayerVis() {
      this.roughCanvas.style.opacity = this.showRough ? '0.68' : '0';
      this.redlineCanvas.style.opacity = this.showRedline ? '1' : '0';
    }

    setTool(tool) {
      if (tool !== this.tool) this.camDrag = null;
      this.tool = tool;
      this.stackEl.classList.toggle('mode-camera', tool === 'camera');
      this.redrawOverlay();
    }

    setBrushSize(size) {
      this.brushSize = clamp(Number(size) || 4, 1, 48);
    }

    setLayerVisibility(opts) {
      if (typeof opts.rough === 'boolean') this.showRough = opts.rough;
      if (typeof opts.redline === 'boolean') this.showRedline = opts.redline;
      if (typeof opts.guides === 'boolean') this.showGuides = opts.guides;
      if (typeof opts.onion === 'boolean') {
        this.showOnion = opts.onion;
        this._renderOnionSkin(this.loadToken);
      }
      this._applyLayerVis();
      this.redrawOverlay();
    }

    exportCompositeDataUrl(targetW = 960, targetH = 540) {
      const c = document.createElement('canvas');
      c.width = targetW;
      c.height = targetH;
      this.drawComposite(c);
      return c.toDataURL('image/jpeg', 0.85);
    }

    drawComposite(canvas) {
      const {width: targetW, height: targetH} = canvas;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(this.paperCanvas, 0, 0, targetW, targetH);
      if (this.showRough) {
        ctx.globalAlpha = 0.6;
        ctx.drawImage(this.roughCanvas, 0, 0, targetW, targetH);
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(this.inkCanvas, 0, 0, targetW, targetH);
      if (this.showRedline) {
        ctx.drawImage(this.redlineCanvas, 0, 0, targetW, targetH);
      }
    }

    _commitCurrentPose(reason = 'stroke') {
      if (!this.currentPose) return;
      const poseData = {
        rough: this.roughCanvas.toDataURL('image/png'),
        ink: this.inkCanvas.toDataURL('image/png'),
        redline: this.redlineCanvas.toDataURL('image/png'),
        thumb: this.exportCompositeDataUrl(960, 540)
      };
      this.onCommitPose(poseData, { reason, tool: this.tool });
    }

    placeLine(start, end) {
      if (!this.currentPose || this.isDrawing || this.restoringHistory || this.loadingPose ||
          !this.activeLayerName || !this.canUseCurrentTool()) return false;
      const from = {x: start.x * W, y: start.y * H};
      const to = {x: end.x * W, y: end.y * H};
      this._pushUndoSnapshot();
      this._strokeSegment(from, from, to);
      this._commitCurrentPose();
      return true;
    }

    clearActiveLayer() {
      if (!this.currentPose || !this.activeLayerName || !this.canUseCurrentTool()) return;
      this._pushUndoSnapshot();
      const ctx = this._getActiveLayerCtx();
      ctx.clearRect(0, 0, W, H);
      this._commitCurrentPose('clear');
    }

    placeReferenceImage(file) {
      if (!this.currentPose || !file || !this.perms.sketch) return;
      const token = this.loadToken;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          if (this.loadToken !== token || !this.perms.sketch || this.restoringHistory) return;
          this._pushUndoSnapshot('rough');
          const scale = Math.min(W / img.width, H / img.height);
          const dw = img.width * scale;
          const dh = img.height * scale;
          const dx = (W - dw) / 2;
          const dy = (H - dh) / 2;
          this.roughCtx.save();
          this.roughCtx.globalAlpha = 0.55;
          this.roughCtx.drawImage(img, dx, dy, dw, dh);
          this.roughCtx.restore();
          this.showRough = true;
          this._applyLayerVis();
          this._commitCurrentPose('ref_image');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    }

    historyOrder(direction) {
      if (this.loadingPose || this.restoringHistory || this.isDrawing) return 0;
      const entry = this.history.get(this.currentPose)?.[direction].at(-1);
      if (!entry || !this.perms[entry.layer === 'redline' ? 'redline' : 'sketch']) return 0;
      return entry.order;
    }

    clearPoseHistory(pose) { this.history.delete(pose); }

    discardRedo(pose) {
      const history = this.history.get(pose);
      if (history) history.redo.length = 0;
    }

    canUndo() { return Boolean(this.historyOrder('undo')); }
    canRedo() { return Boolean(this.historyOrder('redo')); }
    undo() { return this.restoreHistory('undo'); }
    redo() { return this.restoreHistory('redo'); }

    async restoreHistory(direction) {
      if (!this.historyOrder(direction)) return;
      const history = this.history.get(this.currentPose);
      const entry = history[direction].pop();
      const opposite = direction === 'undo' ? 'redo' : 'undo';
      history[opposite].push({layers: this._snapshotLayers(), order: this.nextHistoryOrder(), layer: entry.layer});
      this.restoringHistory = true;
      const token = ++this.loadToken;
      try {
        await Promise.all(['rough', 'ink', 'redline'].map(layer =>
          this._loadImageToCtx(this[layer + 'Ctx'], entry.layers[layer], token)
        ));
        if (token === this.loadToken) this._commitCurrentPose(direction);
      } finally {
        this.restoringHistory = false;
        this.onHistoryChange();
      }
    }
    redrawOverlay() {
      const ctx = this.overlayCtx;
      ctx.clearRect(0, 0, W, H);

      if (this.showGuides) {
        ctx.save();
        // Rule of thirds
        ctx.strokeStyle = 'rgba(40, 46, 58, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(W / 3, 0); ctx.lineTo(W / 3, H);
        ctx.moveTo((W * 2) / 3, 0); ctx.lineTo((W * 2) / 3, H);
        ctx.moveTo(0, H / 3); ctx.lineTo(W, H / 3);
        ctx.moveTo(0, (H * 2) / 3); ctx.lineTo(W, (H * 2) / 3);
        ctx.stroke();

        // Center cross
        ctx.strokeStyle = 'rgba(40, 46, 58, 0.22)';
        ctx.beginPath();
        ctx.moveTo(W / 2 - 14, H / 2); ctx.lineTo(W / 2 + 14, H / 2);
        ctx.moveTo(W / 2, H / 2 - 14); ctx.lineTo(W / 2, H / 2 + 14);
        ctx.stroke();

        // Action safe frame (5% margin)
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = 'rgba(40, 46, 58, 0.16)';
        ctx.strokeRect(W * 0.05, H * 0.05, W * 0.9, H * 0.9);
        ctx.restore();
      }

      if (!this.currentShot) return;

      const sBox = cloneBox(this.camDrag?.which === 'start' && this.camDrag.preview || this.currentShot.cameraStart);
      const eBox = cloneBox(this.camDrag?.which === 'end' && this.camDrag.preview || this.currentShot.cameraEnd);
      const showCam = this.tool === 'camera' || !isFullBox(sBox) || !isFullBox(eBox) || this.currentShot.cameraMove !== 'Static';

      if (showCam) {
        this._drawCamBox(ctx, sBox, '#116338', 'START', this.tool === 'camera');
        const boxesDiffer =
          Math.abs(sBox.x - eBox.x) > 0.005 ||
          Math.abs(sBox.y - eBox.y) > 0.005 ||
          Math.abs(sBox.w - eBox.w) > 0.005 ||
          Math.abs(sBox.h - eBox.h) > 0.005;

        if (boxesDiffer || this.tool === 'camera') {
          this._drawCamBox(ctx, eBox, '#8b4507', 'END', this.tool === 'camera');
          // Arrow connecting centers
          const sx = (sBox.x + sBox.w / 2) * W;
          const sy = (sBox.y + sBox.h / 2) * H;
          const ex = (eBox.x + eBox.w / 2) * W;
          const ey = (eBox.y + eBox.h / 2) * H;
          if (Math.hypot(ex - sx, ey - sy) > 8) {
            ctx.save();
            ctx.strokeStyle = 'rgba(217, 119, 6, 0.85)';
            ctx.lineWidth = 2.5;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            const ang = Math.atan2(ey - sy, ex - sx);
            ctx.setLineDash([]);
            ctx.fillStyle = '#d97706';
            ctx.beginPath();
            ctx.moveTo(ex, ey);
            ctx.lineTo(ex - Math.cos(ang - 0.45) * 11, ey - Math.sin(ang - 0.45) * 11);
            ctx.lineTo(ex - Math.cos(ang + 0.45) * 11, ey - Math.sin(ang + 0.45) * 11);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
        }
      }
    }

    _drawCamBox(ctx, box, color, label, interactive) {
      const x = box.x * W;
      const y = box.y * H;
      const w = box.w * W;
      const h = box.h * H;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = interactive ? 2.5 : 2;
      if (!interactive) ctx.setLineDash([7, 5]);
      ctx.strokeRect(x, y, w, h);

      // Label tag
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      const scale = Math.min(3.5, Math.max(1, W / (this.stackEl.clientWidth || W)));
      const fontSize = 11 * scale;
      ctx.font = `bold ${fontSize}px Consolas, monospace`;
      const tagW = ctx.measureText(label).width + 9 * scale;
      const endTag = label === 'END';
      const tagX = clamp(endTag ? x + w - tagW : x, 0, W - tagW);
      const tagY = clamp(endTag ? y + h : y - 17 * scale, 0, H - 17 * scale);
      ctx.fillRect(tagX, tagY, tagW, 17 * scale);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, tagX + 4 * scale, tagY + 12 * scale);

      if (interactive) {
        const hs = 9 * scale;
        const corners = [
          [x, y],
          [x + w, y],
          [x, y + h],
          [x + w, y + h]
        ];
        corners.forEach(([cx, cy]) => {
          ctx.fillStyle = '#fff';
          ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
        });
      }
      ctx.restore();
    }

    _hitTestCamBox(pt, box, which) {
      const x = box.x * W;
      const y = box.y * H;
      const w = box.w * W;
      const h = box.h * H;
      const scale = W / (this.stackEl.clientWidth || W);
      const r = 14 * scale;

      if (Math.hypot(pt.x - x, pt.y - y) <= r) return { which, mode: 'nw' };
      if (Math.hypot(pt.x - (x + w), pt.y - y) <= r) return { which, mode: 'ne' };
      if (Math.hypot(pt.x - x, pt.y - (y + h)) <= r) return { which, mode: 'sw' };
      if (Math.hypot(pt.x - (x + w), pt.y - (y + h)) <= r) return { which, mode: 'se' };

      // Edge or tag hit for moving
      const edge = 8 * scale;
      const nearHoriz = (Math.abs(pt.y - y) < edge || Math.abs(pt.y - (y + h)) < edge) && pt.x >= x && pt.x <= x + w;
      const nearVert = (Math.abs(pt.x - x) < edge || Math.abs(pt.x - (x + w)) < edge) && pt.y >= y && pt.y <= y + h;
      const tagWidth = (which === 'end' ? 30 : 42) * scale;
      const tagHeight = 17 * scale;
      const tagLeft = clamp(which === 'end' ? x + w - tagWidth : x, 0, W - tagWidth);
      const tagTop = clamp(which === 'end' ? y + h : y - tagHeight, 0, H - tagHeight);
      const inTag = pt.x >= tagLeft && pt.x <= tagLeft + tagWidth && pt.y >= tagTop && pt.y <= tagTop + tagHeight;
      if (nearHoriz || nearVert || inTag) return { which, mode: 'move' };
      return null;
    }

    _bindPointerEvents() {
      const el = this.overlayCanvas;

      el.addEventListener('pointerdown', (e) => {
        if (!this.currentPose || this.loadingPose || this.restoringHistory || e.button !== 0) return;
        if (!this.canUseCurrentTool()) return;
        el.setPointerCapture(e.pointerId);
        const pt = this._getCanvasPoint(e);

        if (this.tool === 'camera') {
          const sBox = cloneBox(this.currentShot.cameraStart);
          const eBox = cloneBox(this.currentShot.cameraEnd);
          const hit = this._hitTestCamBox(pt, eBox, 'end') || this._hitTestCamBox(pt, sBox, 'start');
          if (hit) {
            this.camDrag = {
              which: hit.which,
              mode: hit.mode,
              startPt: pt,
              origBox: hit.which === 'start' ? sBox : eBox
            };
          } else {
            // Inside box fallback: move END box if inside, else START
            const inEnd = pt.x >= eBox.x * W && pt.x <= (eBox.x + eBox.w) * W && pt.y >= eBox.y * H && pt.y <= (eBox.y + eBox.h) * H;
            const inStart = pt.x >= sBox.x * W && pt.x <= (sBox.x + sBox.w) * W && pt.y >= sBox.y * H && pt.y <= (sBox.y + sBox.h) * H;
            if (!inEnd && !inStart) return;
            this.camDrag = {
              which: inEnd ? 'end' : 'start',
              mode: 'move',
              startPt: pt,
              origBox: inEnd ? eBox : sBox
            };
          }
          return;
        }

        // Drawing stroke
        this._pushUndoSnapshot();
        this.isDrawing = true;
        this.lastPt = pt;
        this.midPt = pt;

        // Draw dot on tap
        this._strokeSegment(pt, pt, pt);
      });

      el.addEventListener('pointermove', (e) => {
        const pt = this._getCanvasPoint(e);

        if (this.camDrag && this.currentShot) {
          const dx = (pt.x - this.camDrag.startPt.x) / W;
          const dy = (pt.y - this.camDrag.startPt.y) / H;
          const o = this.camDrag.origBox;
          const next = { ...o };

          if (this.camDrag.mode === 'move') {
            next.x = clamp(o.x + dx, 0, 1 - o.w);
            next.y = clamp(o.y + dy, 0, 1 - o.h);
          } else {
            // Maintain 16:9 aspect ratio (w === h in normalized 16:9 space!)
            let delta = 0;
            if (this.camDrag.mode === 'se') {
              delta = Math.max(dx, dy);
              next.w = clamp(o.w + delta, 0.2, Math.min(1 - o.x, 1 - o.y));
              next.h = next.w;
            } else if (this.camDrag.mode === 'nw') {
              delta = Math.min(dx, dy);
              const maxShrink = o.w - 0.2;
              const minExpand = -Math.min(o.x, o.y);
              const d = clamp(delta, minExpand, maxShrink);
              next.x = o.x + d;
              next.y = o.y + d;
              next.w = o.w - d;
              next.h = next.w;
            } else if (this.camDrag.mode === 'ne') {
              const d = clamp(Math.max(dx, -dy), -(o.w - 0.2), Math.min(1 - (o.x + o.w), o.y));
              next.y = o.y - d;
              next.w = o.w + d;
              next.h = next.w;
            } else if (this.camDrag.mode === 'sw') {
              const d = clamp(Math.max(-dx, dy), -(o.w - 0.2), Math.min(o.x, 1 - (o.y + o.h)));
              next.x = o.x - d;
              next.w = o.w + d;
              next.h = next.w;
            }
          }

          this.camDrag.preview = next;
          this.redrawOverlay();
          return;
        }

        if (!this.isDrawing || !this.lastPt) return;

        const newMid = {
          x: (this.lastPt.x + pt.x) / 2,
          y: (this.lastPt.y + pt.y) / 2,
          pressure: pt.pressure
        };
        this._strokeSegment(this.midPt, this.lastPt, newMid);
        this.lastPt = pt;
        this.midPt = newMid;
      });

      const finish = (event) => {
        if (this.camDrag && this.currentShot) {
          const {which, origBox, preview} = this.camDrag;
          this.camDrag = null;
          if (event.type === 'pointercancel') {
            this.redrawOverlay();
          } else if (preview && ['x', 'y', 'w', 'h'].some(axis => preview[axis] !== origBox[axis])) {
            const start = which === 'start' ? preview : this.currentShot.cameraStart;
            const end = which === 'end' ? preview : this.currentShot.cameraEnd;
            this.onCameraChange(start, end);
          }
          return;
        }
        if (this.isDrawing) {
          if (this.midPt !== this.lastPt) this._strokeSegment(this.midPt, this.lastPt, this.lastPt);
          this.isDrawing = false;
          this.lastPt = null;
          this.midPt = null;
          this._commitCurrentPose();
        }
      };

      el.addEventListener('pointerup', finish);
      el.addEventListener('pointercancel', finish);
    }

    _strokeSegment(p0, ctrl, p1) {
      const ctx = this._getActiveLayerCtx();
      if (!ctx) return;
      const pressureScale = 0.65 + (p1.pressure || 0.65) * 0.7;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (this.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
        ctx.lineWidth = Math.max(8, this.brushSize * 3.2);
      } else if (this.tool === 'rough') {
        ctx.strokeStyle = 'rgba(47, 124, 246, 0.52)';
        ctx.lineWidth = Math.max(1.5, this.brushSize * 0.9 * pressureScale);
      } else if (this.tool === 'marker') {
        ctx.strokeStyle = 'rgba(45, 52, 66, 0.16)';
        ctx.lineWidth = Math.max(12, this.brushSize * 3.8);
      } else if (this.tool === 'redline') {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.9)';
        ctx.lineWidth = Math.max(2, this.brushSize * 1.15 * pressureScale);
      } else {
        // Ink pen
        ctx.strokeStyle = '#18181b';
        ctx.lineWidth = Math.max(1.5, this.brushSize * 1.15 * pressureScale);
      }

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      // Canvas omits a zero-length subpath, even with a round cap.
      if (p0.x === p1.x && p0.y === p1.y && ctrl.x === p0.x && ctrl.y === p0.y) ctx.lineTo(p1.x + 0.01, p1.y);
      else ctx.quadraticCurveTo(ctrl.x, ctrl.y, p1.x, p1.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.Stage = SketchStage;
  window.SceneManager.getCameraPreset = getCameraPreset;
})();
