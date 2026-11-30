(function () {
  const W = 960;
  const H = 540;

  function uid() {
    return (crypto.randomUUID && crypto.randomUUID()) ||
      ('id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
  }

  function makeLayerCanvas() {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c;
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function renderSketchLayers(drawFn) {
    const roughC = makeLayerCanvas();
    const inkC = makeLayerCanvas();
    const redC = makeLayerCanvas();

    const rCtx = roughC.getContext('2d');
    const iCtx = inkC.getContext('2d');
    const dCtx = redC.getContext('2d');

    [rCtx, iCtx, dCtx].forEach((ctx) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    });

    drawFn(rCtx, iCtx, dCtx, W, H);

    const thumbC = document.createElement('canvas');
    thumbC.width = 640;
    thumbC.height = 360;
    const tCtx = thumbC.getContext('2d');
    tCtx.fillStyle = '#f7f4ec';
    tCtx.fillRect(0, 0, 640, 360);
    tCtx.globalAlpha = 0.58;
    tCtx.drawImage(roughC, 0, 0, 640, 360);
    tCtx.globalAlpha = 1;
    tCtx.drawImage(inkC, 0, 0, 640, 360);
    tCtx.drawImage(redC, 0, 0, 640, 360);

    return {
      rough: roughC.toDataURL('image/png'),
      ink: inkC.toDataURL('image/png'),
      redline: redC.toDataURL('image/png'),
      thumb: thumbC.toDataURL('image/jpeg', 0.85)
    };
  }

  function blueLine(ctx, x1, y1, x2, y2, w = 2.5) {
    ctx.strokeStyle = 'rgba(47, 124, 246, 0.52)';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function blueCircle(ctx, cx, cy, r, w = 2.5) {
    ctx.strokeStyle = 'rgba(47, 124, 246, 0.5)';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  function inkStroke(ctx, w = 5) {
    ctx.strokeStyle = '#18181b';
    ctx.lineWidth = w;
  }

  function shadeFill(ctx, alpha = 0.16) {
    ctx.fillStyle = `rgba(38, 44, 56, ${alpha})`;
  }

  function redNote(dCtx, x, y, lines, arrowTo) {
    dCtx.strokeStyle = 'rgba(239, 68, 68, 0.92)';
    dCtx.fillStyle = 'rgba(239, 68, 68, 0.94)';
    dCtx.lineWidth = 4;
    dCtx.font = 'bold 21px Inter, sans-serif';
    lines.forEach((line, idx) => dCtx.fillText(line, x, y + idx * 26));
    if (arrowTo) {
      dCtx.beginPath();
      dCtx.moveTo(x + 20, y + lines.length * 24 + 6);
      dCtx.quadraticCurveTo((x + arrowTo[0]) / 2, arrowTo[1] - 40, arrowTo[0], arrowTo[1]);
      dCtx.stroke();
      const ang = Math.atan2(arrowTo[1] - (arrowTo[1] - 40), arrowTo[0] - (x + arrowTo[0]) / 2);
      dCtx.beginPath();
      dCtx.moveTo(arrowTo[0], arrowTo[1]);
      dCtx.lineTo(arrowTo[0] - Math.cos(ang - 0.5) * 14, arrowTo[1] - Math.sin(ang - 0.5) * 14);
      dCtx.lineTo(arrowTo[0] - Math.cos(ang + 0.5) * 14, arrowTo[1] - Math.sin(ang + 0.5) * 14);
      dCtx.closePath();
      dCtx.fill();
    }
  }

  function drawCartoonHead(rCtx, iCtx, cx, cy, r, opts = {}) {
    const dir = opts.dir || 1;
    const wideEyes = opts.wideEyes || false;
    const mouth = opts.mouth || 'flat';
    const hair = opts.hair || 'spiky';

    blueCircle(rCtx, cx, cy, r);
    blueLine(rCtx, cx - r * 1.15, cy, cx + r * 1.15, cy, 2);
    blueLine(rCtx, cx + dir * r * 0.2, cy - r * 1.15, cx + dir * r * 0.2, cy + r * 1.15, 2);

    shadeFill(iCtx, 0.14);
    iCtx.beginPath();
    iCtx.arc(cx - dir * 8, cy + 12, r * 0.92, 0.2, Math.PI - 0.1);
    iCtx.fill();

    inkStroke(iCtx, 5.5);
    iCtx.beginPath();
    iCtx.ellipse(cx, cy, r * 0.96, r * 1.04, 0, 0, Math.PI * 2);
    iCtx.stroke();

    if (hair === 'spiky') {
      iCtx.fillStyle = '#1d2028';
      iCtx.beginPath();
      iCtx.moveTo(cx - r * 0.9, cy - r * 0.25);
      iCtx.lineTo(cx - r * 1.15, cy - r * 0.95);
      iCtx.lineTo(cx - r * 0.35, cy - r * 0.82);
      iCtx.lineTo(cx - r * 0.1, cy - r * 1.42);
      iCtx.lineTo(cx + r * 0.38, cy - r * 0.88);
      iCtx.lineTo(cx + r * 0.92, cy - r * 1.18);
      iCtx.lineTo(cx + r * 0.82, cy - r * 0.35);
      iCtx.quadraticCurveTo(cx, cy - r * 0.65, cx - r * 0.9, cy - r * 0.25);
      iCtx.fill();
    } else if (hair === 'bob') {
      iCtx.fillStyle = '#242731';
      iCtx.beginPath();
      iCtx.arc(cx, cy - r * 0.2, r * 1.12, Math.PI * 0.92, Math.PI * 2.08);
      iCtx.lineTo(cx + r * 1.12, cy + r * 0.45);
      iCtx.lineTo(cx + r * 0.78, cy + r * 0.35);
      iCtx.lineTo(cx + r * 0.72, cy - r * 0.42);
      iCtx.quadraticCurveTo(cx, cy - r * 0.72, cx - r * 0.72, cy - r * 0.35);
      iCtx.lineTo(cx - r * 0.8, cy + r * 0.45);
      iCtx.lineTo(cx - r * 1.12, cy + r * 0.45);
      iCtx.closePath();
      iCtx.fill();
    } else if (hair === 'bald-glasses') {
      inkStroke(iCtx, 4);
      iCtx.beginPath();
      iCtx.moveTo(cx - r * 0.18, cy - r * 1.05);
      iCtx.quadraticCurveTo(cx, cy - r * 1.35, cx + r * 0.18, cy - r * 1.05);
      iCtx.stroke();
    }

    const ex1 = cx + dir * r * 0.12;
    const ex2 = cx + dir * r * 0.52;
    const ey = cy - r * 0.1;

    iCtx.fillStyle = '#fff';
    inkStroke(iCtx, 4);
    if (wideEyes) {
      [ex1, ex2].forEach((ex) => {
        iCtx.beginPath();
        iCtx.ellipse(ex, ey, r * 0.22, r * 0.27, 0, 0, Math.PI * 2);
        iCtx.fill();
        iCtx.stroke();
        iCtx.fillStyle = '#111';
        iCtx.beginPath();
        iCtx.arc(ex + dir * 4, ey, r * 0.07, 0, Math.PI * 2);
        iCtx.fill();
        iCtx.fillStyle = '#fff';
      });
    } else {
      [ex1, ex2].forEach((ex) => {
        iCtx.beginPath();
        iCtx.ellipse(ex, ey, r * 0.17, r * 0.19, 0, 0, Math.PI * 2);
        iCtx.fill();
        iCtx.stroke();
        iCtx.fillStyle = '#111';
        iCtx.beginPath();
        iCtx.arc(ex + dir * 3, ey + 2, r * 0.06, 0, Math.PI * 2);
        iCtx.fill();
        iCtx.fillStyle = '#f7f4ec';
        iCtx.fillRect(ex - r * 0.2, ey - r * 0.22, r * 0.4, r * 0.16);
        iCtx.beginPath();
        iCtx.moveTo(ex - r * 0.2, ey - r * 0.06);
        iCtx.lineTo(ex + r * 0.2, ey - r * 0.06);
        iCtx.stroke();
        iCtx.fillStyle = '#fff';
      });
    }

    inkStroke(iCtx, 4.5);
    const mx = cx + dir * r * 0.28;
    const my = cy + r * 0.42;
    if (mouth === 'open') {
      iCtx.fillStyle = '#18181b';
      iCtx.beginPath();
      iCtx.ellipse(mx, my, r * 0.26, r * 0.22, 0, 0, Math.PI * 2);
      iCtx.fill();
    } else if (mouth === 'smirk') {
      iCtx.beginPath();
      iCtx.moveTo(mx - r * 0.22, my);
      iCtx.quadraticCurveTo(mx, my + r * 0.16, mx + r * 0.24, my - r * 0.08);
      iCtx.stroke();
    } else {
      iCtx.beginPath();
      iCtx.moveTo(mx - r * 0.22, my);
      iCtx.lineTo(mx + r * 0.22, my - 3);
      iCtx.stroke();
    }
  }

  // =========================================================================
  // SERIES 1: SIGNAL & TOAST (Sci-Fi Roommate Comedy)
  // =========================================================================
  function createSignalAndToastSeries() {
    const s1p1 = renderSketchLayers((r, i, d, w) => {
      blueLine(r, 0, 390, w, 390, 2.5);
      blueLine(r, 120, 120, 480, 320, 2);
      blueLine(r, 860, 100, 480, 320, 2);
      blueCircle(r, 560, 320, 72, 2.5);

      shadeFill(i, 0.12);
      i.fillRect(0, 0, w, 365);
      shadeFill(i, 0.18);
      i.fillRect(0, 365, w, 175);

      i.fillStyle = '#f7f4ec';
      i.fillRect(90, 68, 210, 180);
      inkStroke(i, 5);
      i.strokeRect(90, 68, 210, 180);
      i.beginPath();
      i.moveTo(195, 68); i.lineTo(195, 248);
      i.moveTo(90, 158); i.lineTo(300, 158);
      i.stroke();
      i.beginPath();
      i.arc(150, 118, 22, 0.4, Math.PI * 1.7);
      i.stroke();

      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(40, 375); i.lineTo(920, 375);
      i.stroke();

      shadeFill(i, 0.22);
      i.fillRect(745, 75, 165, 300);
      i.strokeRect(745, 75, 165, 300);
      i.beginPath();
      i.moveTo(745, 200); i.lineTo(910, 200);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      drawRoundRect(i, 495, 290, 130, 85, 14);
      i.fill();
      i.stroke();
      i.beginPath();
      i.moveTo(560, 290); i.lineTo(560, 228);
      i.stroke();
      i.beginPath();
      i.arc(560, 222, 8, 0, Math.PI * 2);
      i.fill();
      i.stroke();

      inkStroke(i, 3);
      for (let a = 0; a < 7; a++) {
        const ang = -Math.PI + (a / 6) * Math.PI;
        i.beginPath();
        i.moveTo(560 + Math.cos(ang) * 90, 325 + Math.sin(ang) * 75);
        i.lineTo(560 + Math.cos(ang) * 116, 325 + Math.sin(ang) * 95);
        i.stroke();
      }
    });

    const s2p1 = renderSketchLayers((r, i) => {
      blueLine(r, 290, 540, 355, 340, 3);
      blueLine(r, 560, 540, 480, 340, 3);
      blueCircle(r, 640, 410, 52, 2.5);

      drawCartoonHead(r, i, 410, 235, 112, { dir: 1, wideEyes: false, mouth: 'flat', hair: 'spiky' });

      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(240, 540);
      i.quadraticCurveTo(285, 370, 355, 345);
      i.lineTo(480, 345);
      i.quadraticCurveTo(560, 375, 590, 540);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      i.fillRect(590, 355, 95, 105);
      i.strokeRect(590, 355, 95, 105);
      i.beginPath();
      i.arc(688, 405, 24, -Math.PI / 2, Math.PI / 2);
      i.stroke();
      inkStroke(i, 3);
      [615, 645].forEach((sx) => {
        i.beginPath();
        i.moveTo(sx, 342);
        i.bezierCurveTo(sx - 16, 315, sx + 16, 295, sx, 268);
        i.stroke();
      });
    });

    const s3p1 = renderSketchLayers((r, i, d) => {
      blueCircle(r, 480, 285, 165, 3);
      blueLine(r, 480, 90, 480, 480, 2);

      shadeFill(i, 0.14);
      i.fillRect(140, 55, 680, 440);
      inkStroke(i, 7);
      i.strokeRect(140, 55, 680, 440);

      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(480, 285, 145, 0, Math.PI * 2);
      i.fill();
      i.stroke();

      for (let t = 0; t <= 8; t++) {
        const ang = Math.PI * 0.8 + (t / 8) * Math.PI * 1.4;
        i.beginPath();
        i.moveTo(480 + Math.cos(ang) * 112, 285 + Math.sin(ang) * 112);
        i.lineTo(480 + Math.cos(ang) * 136, 285 + Math.sin(ang) * 136);
        i.stroke();
      }

      inkStroke(i, 8);
      i.beginPath();
      i.moveTo(480, 285);
      i.lineTo(598, 345);
      i.stroke();
      i.beginPath();
      i.arc(480, 285, 18, 0, Math.PI * 2);
      i.fillStyle = '#18181b';
      i.fill();

      inkStroke(i, 3.5);
      i.beginPath();
      i.arc(480, 285, 170, -0.1, 0.55);
      i.stroke();
      i.beginPath();
      i.arc(480, 285, 186, 0.0, 0.48);
      i.stroke();

      i.font = 'bold 24px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('LIGHT', 255, 385);
      i.fillText('MAGMA', 625, 385);

      d.strokeStyle = 'rgba(239, 68, 68, 0.9)';
      d.lineWidth = 4.5;
      d.beginPath();
      d.ellipse(672, 376, 68, 28, -0.08, 0, Math.PI * 2);
      d.stroke();
      redNote(d, 710, 155, ['MAKE NEEDLE', 'SMOKING!'], [615, 345]);
    });

    const s4p1 = renderSketchLayers((r, i) => {
      blueLine(r, 0, 390, 960, 390, 2.5);
      blueCircle(r, 480, 285, 86, 2.5);

      shadeFill(i, 0.22);
      i.fillRect(0, 390, 960, 150);
      inkStroke(i, 7);
      i.beginPath();
      i.moveTo(0, 390); i.lineTo(960, 390);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(480, 325, 92, Math.PI, 0);
      i.lineTo(572, 390);
      i.lineTo(388, 390);
      i.closePath();
      i.fill();
      i.stroke();

      [442, 518].forEach((gx) => {
        i.beginPath();
        i.arc(gx, 315, 34, 0, Math.PI * 2);
        i.fillStyle = '#fff';
        i.fill();
        i.stroke();
        i.fillStyle = '#18181b';
        i.beginPath();
        i.arc(gx + 5, 312, 11, 0, Math.PI * 2);
        i.fill();
      });

      i.beginPath();
      i.arc(365, 390, 18, Math.PI, 0);
      i.arc(595, 390, 18, Math.PI, 0);
      i.stroke();

      i.beginPath();
      i.moveTo(480, 233);
      i.quadraticCurveTo(465, 192, 442, 200);
      i.moveTo(480, 233);
      i.quadraticCurveTo(505, 188, 528, 205);
      i.stroke();
    });

    const s5p1 = renderSketchLayers((r, i) => {
      blueLine(r, 0, 415, 960, 415, 2.5);
      blueCircle(r, 480, 350, 95, 2.5);

      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(60, 415); i.lineTo(900, 415);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      drawRoundRect(i, 365, 328, 230, 86, 22);
      i.fill();
      i.stroke();

      inkStroke(i, 3.5);
      for (let k = 0; k < 10; k++) {
        const ang = (k / 10) * Math.PI * 2;
        i.beginPath();
        i.moveTo(480 + Math.cos(ang) * 165, 360 + Math.sin(ang) * 95);
        i.lineTo(480 + Math.cos(ang) * 135, 360 + Math.sin(ang) * 75);
        i.stroke();
      }
      i.font = 'bold 28px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('SQUASH / ANTIC...', 355, 145);
    });

    const s5p2 = renderSketchLayers((r, i) => {
      blueLine(r, 480, 0, 480, 540, 3);
      inkStroke(i, 3);
      [140, 210, 285, 675, 750, 825].forEach((x) => {
        i.beginPath();
        i.moveTo(x, 20); i.lineTo(x, 510);
        i.stroke();
      });

      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(80, 455); i.lineTo(880, 455);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.moveTo(435, 110);
      i.quadraticCurveTo(480, 42, 525, 110);
      i.lineTo(512, 285);
      i.lineTo(448, 285);
      i.closePath();
      i.fill();
      i.stroke();

      shadeFill(i, 0.22);
      [410, 480, 550].forEach((cx, idx) => {
        i.beginPath();
        i.arc(cx, 410 - (idx === 1 ? 25 : 0), 58, 0, Math.PI * 2);
        i.fill();
        i.stroke();
      });

      i.font = '900 44px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('KRA-POOM!', 565, 165);
    });

    const s6p1 = renderSketchLayers((r, i) => {
      blueLine(r, 480, 0, 480, 340, 2);
      drawCartoonHead(r, i, 330, 305, 88, { dir: 1, wideEyes: true, mouth: 'open', hair: 'spiky' });

      blueCircle(r, 620, 365, 65, 2.5);
      inkStroke(i, 5.5);
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(620, 375, 68, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      [595, 645].forEach((gx) => {
        i.beginPath();
        i.arc(gx, 355, 22, 0, Math.PI * 2);
        i.fillStyle = '#fff';
        i.fill();
        i.stroke();
        i.fillStyle = '#18181b';
        i.beginPath();
        i.arc(gx, 345, 7, 0, Math.PI * 2);
        i.fill();
      });

      inkStroke(i, 3);
      [[460, 70], [505, 120], [435, 165], [525, 200], [475, 240]].forEach(([x, y]) => {
        i.beginPath();
        i.arc(x, y, 5, 0, Math.PI * 2);
        i.stroke();
      });
    });

    return {
      id: 'series-signal-toast',
      title: 'Signal & Toast',
      genre: 'Sci-Fi Roommate Comedy',
      fps: 24,
      activeEpisodeId: 'ep-st-1',
      activeShotId: 'sh-st-1',
      episodes: [
        {
          id: 'ep-st-1',
          title: 'Ep 01 — The Midnight Toaster',
          intent: 'Establish Kai & Pip’s absurd 2 AM roommate energy with a crisp 14-second cold open gag.',
          scenes: [
            {
              id: 'sc-st-1',
              title: 'Scene 1 — Apartment Kitchen, 2:14 AM',
              note: 'Cold open. Deadpan timing vs explosive cartoon physics.',
              shots: [
                {
                  id: 'sh-st-1',
                  title: 'Kitchen Establisher',
                  duration: 2.6,
                  framing: 'WS',
                  angle: 'Eye',
                  cameraMove: 'Push In',
                  cameraStart: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 },
                  cameraEnd: { x: 0.2, y: 0.18, w: 0.64, h: 0.64 },
                  action: 'Quiet 2:14 AM apartment kitchen. Slow ominous push-in toward a chrome toaster humming softly on the counter.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: 'LOW HUM... tick... tick...',
                  transition: 'Cut',
                  continuity: 'Push lands on toaster to motivate next shot.',
                  tags: 'Kitchen, Toaster',
                  notes: '',
                  status: 'locked',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-st-1', label: 'Pose 1', ...s1p1 }]
                },
                {
                  id: 'sh-st-2',
                  title: 'Kai Half-Asleep',
                  duration: 2.8,
                  framing: 'MCU',
                  angle: 'Eye',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Kai shuffles into frame in an oversized robe, blinking slowly over a steaming mug.',
                  speaker: 'KAI', delivery: 'deadpan, exhausted',
                  dialogue: 'Pip... why is the toaster vibrating in C-sharp?',
                  sfx: 'Mug clink',
                  transition: 'Cut',
                  continuity: 'Eyeline screen-right toward toaster.',
                  tags: 'Kai, Mug, Kitchen',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-st-2', label: 'Pose 1', ...s2p1 }]
                },
                {
                  id: 'sh-st-3',
                  title: 'Dial Hits MAGMA',
                  duration: 1.6,
                  framing: 'INSERT',
                  angle: 'Dutch',
                  cameraMove: 'Shake',
                  cameraStart: { x: 0.06, y: 0.06, w: 0.88, h: 0.88 },
                  cameraEnd: { x: 0.06, y: 0.06, w: 0.88, h: 0.88 },
                  action: 'Tight insert on the toaster dial slamming past DARK straight into MAGMA.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: '*VIOLENT RATTLE* + high pitch whine',
                  transition: 'Smash Cut',
                  continuity: 'Camera shake ramps up before Pip pops up.',
                  tags: 'Toaster, Dial',
                  notes: 'Make the needle visibly smoking by frame 24.',
                  status: 'notes',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-st-3', label: 'Pose 1', ...s3p1 }]
                },
                {
                  id: 'sh-st-4',
                  title: 'Pip Peeks Up',
                  duration: 2.4,
                  framing: 'CU',
                  angle: 'Low',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Pip pops up behind the counter gripping a tiny wrench, way too proud of themselves.',
                  speaker: 'PIP', delivery: 'cheerful, way too confident',
                  dialogue: 'Relax! I bypassed the crumb tray for extra crispiness!',
                  sfx: '*SQUEAK* wrench spin',
                  transition: 'Smash Cut',
                  continuity: 'Cut right on the word "crispiness".',
                  tags: 'Pip, Wrench',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-st-4', label: 'Pose 1', ...s4p1 }]
                }
              ]
            },
            {
              id: 'sc-st-2',
              title: 'Scene 2 — Liftoff & Aftermath',
              note: 'Snappy 2-pose anticipation/launch gag + quiet dust button.',
              shots: [
                {
                  id: 'sh-st-5',
                  title: 'Toast Liftoff (2-Pose Beat)',
                  duration: 1.8,
                  framing: 'MS',
                  angle: 'Low',
                  cameraMove: 'Shake',
                  cameraStart: { x: 0.03, y: 0.03, w: 0.94, h: 0.94 },
                  cameraEnd: { x: 0.03, y: 0.03, w: 0.94, h: 0.94 },
                  action: 'Beat 1: Toaster squashes down tight. Beat 2: Two slices of sourdough blast straight through the ceiling like rockets.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: '*FWOOM!!* + drywall explosion',
                  transition: 'Cut',
                  continuity: 'Hold anticipation 14f, snap straight to launch pose.',
                  tags: 'Toaster, Gag, FX',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [
                    { id: 'p-st-5a', label: 'Antic', ...s5p1 },
                    { id: 'p-st-5b', label: 'Launch', ...s5p2 }
                  ]
                },
                {
                  id: 'sh-st-6',
                  title: 'Ceiling Hole Reaction',
                  duration: 2.9,
                  framing: '2-SHOT',
                  angle: 'Eye',
                  cameraMove: 'Pull Out',
                  cameraStart: { x: 0.12, y: 0.12, w: 0.76, h: 0.76 },
                  cameraEnd: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 },
                  action: 'Beat of dead silence. Plumes of plaster dust drift down onto Kai and Pip staring straight up.',
                  speaker: 'PIP', delivery: 'tiny whisper',
                  dialogue: '...okay, maybe medium-light next time.',
                  sfx: 'Single crumb lands *plink*',
                  transition: 'Fade Black',
                  continuity: 'Hold 1 second after line for comedic button.',
                  tags: 'Kai, Pip, Kitchen',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-st-6', label: 'Pose 1', ...s6p1 }]
                }
              ]
            }
          ]
        }
      ]
    };
  }

  // =========================================================================
  // SERIES 2: CAPTAIN PIGEON (Noir Rooftop Superhero Comedy)
  // =========================================================================
  function createCaptainPigeonSeries() {
    const p1 = renderSketchLayers((r, i) => {
      // Moody city skyline + huge full moon
      blueLine(r, 0, 380, 960, 380, 2);
      blueCircle(r, 710, 160, 95, 2.5);

      shadeFill(i, 0.18);
      i.fillRect(0, 0, 960, 540);
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(710, 160, 92, 0, Math.PI * 2);
      i.fill();
      inkStroke(i, 5);
      i.stroke();

      // City buildings silhouette
      i.fillStyle = '#20242e';
      const bldgs = [[0, 260, 130, 280], [120, 180, 120, 360], [230, 300, 110, 240], [330, 140, 145, 400], [470, 250, 130, 290], [600, 310, 160, 230], [750, 170, 210, 370]];
      bldgs.forEach(([x, y, w, h]) => i.fillRect(x, y, w, h));

      // Tiny brooding pigeon silhouette on water tower at center-left
      i.fillStyle = '#111318';
      i.beginPath();
      i.ellipse(402, 118, 22, 26, 0, 0, Math.PI * 2);
      i.fill();
      // Fluttering cape silhouette
      i.beginPath();
      i.moveTo(390, 110);
      i.quadraticCurveTo(330, 120, 310, 155);
      i.lineTo(395, 138);
      i.closePath();
      i.fill();
    });

    const p2a = renderSketchLayers((r, i) => {
      // Heroic close-up of Captain Pigeon on gargoyle (Cape Left)
      blueCircle(r, 520, 230, 96, 2.5);
      blueLine(r, 200, 440, 820, 440, 2.5);

      // Dramatic wind-whipped cape
      shadeFill(i, 0.25);
      i.beginPath();
      i.moveTo(450, 280);
      i.quadraticCurveTo(220, 230, 85, 345);
      i.quadraticCurveTo(250, 390, 455, 430);
      i.closePath();
      i.fill();
      inkStroke(i, 6);
      i.stroke();

      // Chubby heroic pigeon body + chest emblem (pretzel!)
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.ellipse(540, 360, 115, 135, 0, 0, Math.PI * 2);
      i.fill();
      i.stroke();

      // Head + dramatic noir domino mask
      i.beginPath();
      i.arc(520, 210, 74, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      i.fillStyle = '#18181b';
      drawRoundRect(i, 452, 180, 136, 40, 16);
      i.fill();
      // Fierce squinting white mask eyes
      i.fillStyle = '#fff';
      i.beginPath();
      i.moveTo(485, 194); i.lineTo(520, 204); i.lineTo(488, 212); i.closePath();
      i.moveTo(568, 194); i.lineTo(536, 204); i.lineTo(564, 212); i.closePath();
      i.fill();
      // Beak
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.moveTo(575, 216); i.lineTo(638, 232); i.lineTo(572, 248); i.closePath();
      i.fill();
      i.stroke();
    });

    const p2b = renderSketchLayers((r, i) => {
      // Pose 2: Cape whips higher + dramatic wind lines
      blueCircle(r, 520, 230, 96, 2.5);
      shadeFill(i, 0.25);
      i.beginPath();
      i.moveTo(450, 275);
      i.quadraticCurveTo(210, 140, 65, 210);
      i.quadraticCurveTo(235, 310, 455, 420);
      i.closePath();
      i.fill();
      inkStroke(i, 6);
      i.stroke();

      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.ellipse(540, 360, 115, 135, 0, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      i.beginPath();
      i.arc(520, 210, 74, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      i.fillStyle = '#18181b';
      drawRoundRect(i, 452, 180, 136, 40, 16);
      i.fill();
      i.fillStyle = '#fff';
      i.beginPath();
      i.moveTo(485, 194); i.lineTo(520, 204); i.lineTo(488, 212); i.closePath();
      i.moveTo(568, 194); i.lineTo(536, 204); i.lineTo(564, 212); i.closePath();
      i.fill();
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.moveTo(575, 216); i.lineTo(638, 232); i.lineTo(572, 248); i.closePath();
      i.fill();
      i.stroke();

      inkStroke(i, 3);
      [[110, 115, 310, 95], [150, 425, 380, 405], [680, 145, 890, 125]].forEach(([x1, y1, x2, y2]) => {
        i.beginPath(); i.moveTo(x1, y1); i.lineTo(x2, y2); i.stroke();
      });
    });

    const p3 = renderSketchLayers((r, i) => {
      // Alleyway: Raccoon Boss tipping a trash-can lid like a gangster fedora
      blueLine(r, 120, 50, 260, 490, 2);
      blueLine(r, 840, 50, 700, 490, 2);
      blueCircle(r, 480, 275, 105, 2.5);

      shadeFill(i, 0.22);
      i.fillRect(0, 0, 220, 540);
      i.fillRect(740, 0, 220, 540);

      // Trash-can lid tilted as fedora!
      inkStroke(i, 6);
      i.fillStyle = '#d4d4d8';
      i.beginPath();
      i.ellipse(480, 168, 155, 32, -0.1, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      i.beginPath();
      i.arc(475, 146, 28, Math.PI, 0);
      i.stroke();

      // Raccoon face + bandit mask + smug grin + baguette loot
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.ellipse(480, 285, 115, 92, 0, 0, Math.PI * 2);
      i.fill();
      i.stroke();

      i.fillStyle = '#242731';
      i.beginPath();
      i.ellipse(435, 268, 42, 28, -0.15, 0, Math.PI * 2);
      i.ellipse(525, 268, 42, 28, 0.15, 0, Math.PI * 2);
      i.fill();
      i.fillStyle = '#fff';
      i.beginPath();
      i.arc(438, 268, 10, 0, Math.PI * 2);
      i.arc(522, 268, 10, 0, Math.PI * 2);
      i.fill();

      // Smug grin
      inkStroke(i, 5);
      i.beginPath();
      i.moveTo(435, 330);
      i.quadraticCurveTo(480, 355, 535, 322);
      i.stroke();

      // Stolen giant croissant under arm
      i.fillStyle = '#f7f4ec';
      drawRoundRect(i, 585, 360, 145, 72, 34);
      i.fill();
      i.stroke();
    });

    const p4 = renderSketchLayers((r, i, d) => {
      // Dramatic speed-line swoop dive straight at camera
      blueLine(r, 0, 0, 960, 540, 2.5);
      blueLine(r, 960, 0, 0, 540, 2.5);

      inkStroke(i, 3);
      for (let k = 0; k < 20; k++) {
        const ang = (k / 20) * Math.PI * 2;
        i.beginPath();
        i.moveTo(480 + Math.cos(ang) * 165, 270 + Math.sin(ang) * 105);
        i.lineTo(480 + Math.cos(ang) * 520, 270 + Math.sin(ang) * 340);
        i.stroke();
      }

      // Diving pigeon foreshortened!
      inkStroke(i, 7);
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.ellipse(480, 275, 130, 88, -0.12, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      // Outstretched wings
      i.beginPath();
      i.moveTo(355, 255); i.lineTo(140, 155); i.lineTo(255, 310); i.closePath();
      i.moveTo(605, 255); i.lineTo(820, 155); i.lineTo(705, 310); i.closePath();
      i.fill();
      i.stroke();

      // Tiny heroic fists forward
      i.beginPath();
      i.arc(415, 325, 26, 0, Math.PI * 2);
      i.arc(545, 325, 26, 0, Math.PI * 2);
      i.fill();
      i.stroke();

      redNote(d, 58, 72, ['PUSH FORESHORTENING!', 'BIGGER BEAK TOWARD LENS'], [470, 250]);
    });

    const p5 = renderSketchLayers((r, i) => {
      // Slapstick crash into hot-dog umbrella cart
      blueLine(r, 0, 440, 960, 440, 2.5);

      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(40, 440); i.lineTo(920, 440);
      i.stroke();

      // Tilted hot-dog cart
      i.save();
      i.translate(490, 360);
      i.rotate(-0.18);
      i.fillStyle = '#f7f4ec';
      i.fillRect(-140, -70, 280, 120);
      i.strokeRect(-140, -70, 280, 120);
      i.font = 'bold 28px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('HOT DOGS', -75, 0);
      i.restore();

      // Pigeon feet sticking straight up out of the mustard bin!
      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(455, 275); i.lineTo(445, 185);
      i.moveTo(445, 185); i.lineTo(420, 160);
      i.moveTo(445, 185); i.lineTo(465, 160);
      i.moveTo(505, 275); i.lineTo(525, 185);
      i.moveTo(525, 185); i.lineTo(505, 158);
      i.moveTo(525, 185); i.lineTo(552, 168);
      i.stroke();

      // Dizzy stars
      i.font = 'bold 30px Inter, sans-serif';
      i.fillText('★   ✦   ★', 415, 125);
    });

    return {
      id: 'series-captain-pigeon',
      title: 'Captain Pigeon',
      genre: 'Noir Superhero Comedy',
      fps: 24,
      activeEpisodeId: 'ep-cp-1',
      activeShotId: 'sh-cp-1',
      episodes: [
        {
          id: 'ep-cp-1',
          title: 'Ep 01 — The Crumb Syndicate',
          intent: 'Dead-serious Batman noir framing undermined immediately by pigeon physics.',
          scenes: [
            {
              id: 'sc-cp-1',
              title: 'Scene 1 — Rainy Rooftops',
              note: 'Heavy shadow silhouettes, dramatic brass sting.',
              shots: [
                {
                  id: 'sh-cp-1',
                  title: 'Gotham-ish Skyline Push',
                  duration: 2.8,
                  framing: 'EWS',
                  angle: 'High',
                  cameraMove: 'Push In',
                  cameraStart: { x: 0.0, y: 0.0, w: 1.0, h: 1.0 },
                  cameraEnd: { x: 0.18, y: 0.02, w: 0.56, h: 0.56 },
                  action: 'Thunder rumbles over a brooding skyline. Tiny silhouetted hero perched dramatically atop a water tower.',
                  speaker: 'CAPT. PIGEON', delivery: 'gravelly noir voiceover',
                  dialogue: 'This city sleeps on a bed of stale rye... and someone just stole the crust.',
                  sfx: 'THUNDER ROLL + moody sax',
                  transition: 'Cut',
                  continuity: 'Push lands on silhouette to match next close-up.',
                  tags: 'Skyline, Capt Pigeon',
                  notes: '',
                  status: 'locked',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-cp-1', label: 'Pose 1', ...p1 }]
                },
                {
                  id: 'sh-cp-2',
                  title: 'Cape Flutter Hero Shot (2-Pose)',
                  duration: 2.0,
                  framing: 'MCU',
                  angle: 'Low',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Captain Pigeon narrows his mask eyes while a napkin-cape billows violently in the rooftop wind.',
                  speaker: 'CAPT. PIGEON', delivery: 'whisper-growl',
                  dialogue: 'Coo... of justice.',
                  sfx: 'Violent cloth flapping',
                  transition: 'Cut',
                  continuity: 'Cycle 2 wind poses sharply on 2s.',
                  tags: 'Capt Pigeon, Rooftop',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [
                    { id: 'p-cp-2a', label: 'Wind A', ...p2a },
                    { id: 'p-cp-2b', label: 'Wind B', ...p2b }
                  ]
                }
              ]
            },
            {
              id: 'sc-cp-2',
              title: 'Scene 2 — Back Alley Heist',
              note: 'Fast comedic escalation from cool heist to immediate slapstick.',
              shots: [
                {
                  id: 'sh-cp-3',
                  title: 'Raccoon Boss Tips Trash Lid',
                  duration: 2.5,
                  framing: 'MCU',
                  angle: 'Eye',
                  cameraMove: 'Pan R',
                  cameraStart: { x: 0.02, y: 0.06, w: 0.78, h: 0.88 },
                  cameraEnd: { x: 0.2, y: 0.06, w: 0.78, h: 0.88 },
                  action: 'Down in the alley, Don Trashpanda tips his galvanized lid fedora while cradling a stolen artisan croissant.',
                  speaker: 'DON TRASHPANDA', delivery: 'smooth mobster',
                  dialogue: 'Leave the sourdough. Take the butter.',
                  sfx: 'Metallic lid *ting*',
                  transition: 'Smash Cut',
                  continuity: 'Cut hard on the metallic ting.',
                  tags: 'Raccoon Boss, Alley',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-cp-3', label: 'Pose 1', ...p3 }]
                },
                {
                  id: 'sh-cp-4',
                  title: 'Heroic Swoop Dive',
                  duration: 1.4,
                  framing: 'CU',
                  angle: 'Dutch',
                  cameraMove: 'Push In',
                  cameraStart: { x: 0.06, y: 0.06, w: 0.88, h: 0.88 },
                  cameraEnd: { x: 0.18, y: 0.18, w: 0.64, h: 0.64 },
                  action: 'Captain Pigeon plummets directly toward the lens with zero aerodynamic control.',
                  speaker: 'CAPT. PIGEON', delivery: 'panicking mid-dive',
                  dialogue: 'JUSTICE COMES FROM—WAIT, TOO FAST—',
                  sfx: 'WWWHHHHOOOOSH!',
                  transition: 'Smash Cut',
                  continuity: 'Cut mid-sentence straight into impact.',
                  tags: 'Capt Pigeon, Action',
                  notes: 'Push foreshortening harder so beak nearly touches frame.',
                  status: 'notes',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-cp-4', label: 'Pose 1', ...p4 }]
                },
                {
                  id: 'sh-cp-5',
                  title: 'Hot-Dog Cart Crash',
                  duration: 2.4,
                  framing: 'WS',
                  angle: 'Eye',
                  cameraMove: 'Shake',
                  cameraStart: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  cameraEnd: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  action: 'Total silence after impact. Two tiny pigeon feet wiggle pathetically out of the mustard tray.',
                  speaker: 'CAPT. PIGEON', delivery: 'muffled in mustard',
                  dialogue: '...I meant to land here.',
                  sfx: '*CRASH!* + tiny mustard squirt',
                  transition: 'Fade Black',
                  continuity: 'Hold 12 frames on feet wiggle before line.',
                  tags: 'Capt Pigeon, Hot Dog Cart',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-cp-5', label: 'Pose 1', ...p5 }]
                }
              ]
            }
          ]
        }
      ]
    };
  }

  // =========================================================================
  // SERIES 3: MOSS & GEAR (Cozy Fantasy Adventure)
  // =========================================================================
  function createMossAndGearSeries() {
    const m1 = renderSketchLayers((r, i) => {
      // Misty canyon + giant mossy arched bridge
      blueLine(r, 0, 340, 960, 340, 2);
      blueLine(r, 140, 220, 820, 220, 2);

      // Soft mountain layers
      shadeFill(i, 0.1);
      i.beginPath();
      i.moveTo(0, 340); i.lineTo(220, 140); i.lineTo(480, 280); i.lineTo(740, 115); i.lineTo(960, 270); i.lineTo(960, 540); i.lineTo(0, 540);
      i.closePath();
      i.fill();

      // Giant mossy stone bridge spanning the chasm
      inkStroke(i, 6);
      i.fillStyle = '#e5e2d5';
      i.beginPath();
      i.moveTo(40, 330);
      i.quadraticCurveTo(480, 195, 920, 330);
      i.lineTo(920, 440);
      i.quadraticCurveTo(480, 325, 40, 440);
      i.closePath();
      i.fill();
      i.stroke();

      // Hanging vines
      inkStroke(i, 3);
      [210, 310, 440, 590, 710].forEach((vx, idx) => {
        i.beginPath();
        i.moveTo(vx, 345 - (idx === 2 ? 30 : 0));
        i.quadraticCurveTo(vx + 12, 410, vx - 6, 470);
        i.stroke();
      });

      // Tiny silhouette of robot Gear on the left lip
      i.fillStyle = '#18181b';
      i.fillRect(150, 268, 22, 30);
      i.beginPath(); i.arc(161, 258, 12, 0, Math.PI * 2); i.fill();
    });

    const m2 = renderSketchLayers((r, i) => {
      // Medium shot: Tiny tin robot Gear poking a mossy boulder with a stick
      blueCircle(r, 310, 255, 72, 2.5);
      blueCircle(r, 740, 310, 165, 2.5);

      // Ground
      inkStroke(i, 5);
      i.beginPath(); i.moveTo(0, 445); i.lineTo(960, 445); i.stroke();

      // Boxy cozy tin robot Gear
      i.fillStyle = '#f7f4ec';
      drawRoundRect(i, 240, 185, 130, 118, 22);
      i.fill();
      i.stroke();
      // Antenna + glowing round eyes
      i.beginPath(); i.moveTo(305, 185); i.lineTo(305, 132); i.stroke();
      i.beginPath(); i.arc(305, 124, 10, 0, Math.PI * 2); i.fill(); i.stroke();
      [278, 336].forEach((ex) => {
        i.beginPath(); i.arc(ex, 240, 18, 0, Math.PI * 2); i.stroke();
        i.fillStyle = '#18181b';
        i.beginPath(); i.arc(ex + 5, 240, 7, 0, Math.PI * 2); i.fill();
        i.fillStyle = '#f7f4ec';
      });
      // Body + legs
      drawRoundRect(i, 260, 312, 90, 88, 12);
      i.fill(); i.stroke();
      i.beginPath(); i.moveTo(285, 400); i.lineTo(285, 445); i.moveTo(325, 400); i.lineTo(325, 445); i.stroke();

      // Long poking stick reaching right
      inkStroke(i, 6);
      i.beginPath();
      i.moveTo(355, 345); i.lineTo(595, 295);
      i.stroke();

      // Giant mossy bridge-stone wall on right
      shadeFill(i, 0.2);
      i.beginPath();
      i.arc(770, 315, 185, Math.PI * 0.5, Math.PI * 1.6);
      i.lineTo(960, 120); i.lineTo(960, 500);
      i.closePath();
      i.fill();
      i.stroke();
    });

    const m3a = renderSketchLayers((r, i) => {
      // Pose 1: Sleeping mossy stone eye (closed)
      blueCircle(r, 480, 270, 165, 2.5);
      shadeFill(i, 0.16);
      i.fillRect(0, 0, 960, 540);
      inkStroke(i, 8);
      i.beginPath();
      i.moveTo(230, 275);
      i.quadraticCurveTo(480, 330, 730, 275);
      i.stroke();
      // Moss tufts along eyelid
      inkStroke(i, 4);
      [310, 420, 560, 650].forEach((x) => {
        i.beginPath(); i.arc(x, 265, 24, Math.PI, 0); i.stroke();
      });
    });

    const m3b = renderSketchLayers((r, i) => {
      // Pose 2: GIANT GOLDEN STONE EYE SNAPS WIDE OPEN!
      blueCircle(r, 480, 270, 175, 2.5);
      shadeFill(i, 0.22);
      i.fillRect(0, 0, 960, 540);

      i.fillStyle = '#f7f4ec';
      inkStroke(i, 9);
      i.beginPath();
      i.moveTo(190, 270);
      i.quadraticCurveTo(480, 75, 770, 270);
      i.quadraticCurveTo(480, 465, 190, 270);
      i.closePath();
      i.fill();
      i.stroke();

      // Giant iris + pupil + reflection
      i.fillStyle = '#2d3340';
      i.beginPath();
      i.arc(480, 270, 108, 0, Math.PI * 2);
      i.fill();
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(435, 230, 26, 0, Math.PI * 2);
      i.fill();
    });

    const m4 = renderSketchLayers((r, i, d) => {
      // Huge low-angle reveal: the whole bridge stands up on four mossy turtle legs!
      blueLine(r, 480, 60, 120, 520, 2);
      blueLine(r, 480, 60, 840, 520, 2);

      inkStroke(i, 6);
      i.fillStyle = '#e5e2d5';
      // Shell/bridge dome
      i.beginPath();
      i.arc(480, 260, 250, Math.PI, 0);
      i.closePath();
      i.fill();
      i.stroke();
      // Giant tree legs lifting off canyon floor
      [275, 395, 565, 685].forEach((lx) => {
        i.fillRect(lx - 32, 260, 64, 215);
        i.strokeRect(lx - 32, 260, 64, 215);
      });
      // Friendly giant turtle head peeking out left
      i.beginPath();
      i.ellipse(175, 255, 68, 46, -0.1, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      i.fillStyle = '#18181b';
      i.beginPath(); i.arc(155, 245, 9, 0, Math.PI * 2); i.fill();

      redNote(d, 635, 75, ['ADD FALLING PEBBLES', '+ MIST AT FEET'], [685, 455]);
    });

    const m5 = renderSketchLayers((r, i) => {
      // Cute sprout creature Moss waving cheerfully from Gear's shoulder
      blueCircle(r, 520, 255, 88, 2.5);
      inkStroke(i, 6);

      // Gear's metal shoulder
      shadeFill(i, 0.16);
      drawRoundRect(i, 120, 345, 720, 200, 32);
      i.fill();
      i.stroke();

      // Tiny round leaf creature Moss
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.arc(480, 285, 72, 0, Math.PI * 2);
      i.fill();
      i.stroke();
      // Sprout leaves on head
      i.beginPath();
      i.moveTo(480, 213); i.quadraticCurveTo(445, 150, 405, 168); i.quadraticCurveTo(445, 205, 480, 213);
      i.moveTo(480, 213); i.quadraticCurveTo(518, 145, 562, 165); i.quadraticCurveTo(520, 205, 480, 213);
      i.stroke();
      // Happy dot eyes & wave
      i.fillStyle = '#18181b';
      i.beginPath(); i.arc(458, 282, 8, 0, Math.PI * 2); i.arc(502, 282, 8, 0, Math.PI * 2); i.fill();
      i.beginPath(); i.arc(480, 298, 14, 0.15, Math.PI - 0.15); i.stroke();
      // Waving arm + motion arcs
      i.beginPath(); i.moveTo(548, 275); i.lineTo(612, 218); i.stroke();
      inkStroke(i, 3);
      i.beginPath(); i.arc(612, 218, 26, -1.2, 0.2); i.stroke();
    });

    return {
      id: 'series-moss-gear',
      title: 'Moss & Gear',
      genre: 'Cozy Fantasy Adventure',
      fps: 24,
      activeEpisodeId: 'ep-mg-1',
      activeShotId: 'sh-mg-1',
      episodes: [
        {
          id: 'ep-mg-1',
          title: 'Ep 01 — The Sleeping Bridge',
          intent: 'Lush quiet atmosphere that turns into warm wonder when the scenery wakes up.',
          scenes: [
            {
              id: 'sc-mg-1',
              title: 'Scene 1 — Fog Valley Crossing',
              note: 'Breathe on wide shots; gentle wind ambiance.',
              shots: [
                {
                  id: 'sh-mg-1',
                  title: 'Misty Bridge Pan',
                  duration: 3.4,
                  framing: 'EWS',
                  angle: 'Eye',
                  cameraMove: 'Pan R',
                  cameraStart: { x: 0.0, y: 0.04, w: 0.78, h: 0.92 },
                  cameraEnd: { x: 0.22, y: 0.04, w: 0.78, h: 0.92 },
                  action: 'Slow serene pan across an ancient vine-draped stone bridge spanning a misty valley.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: 'Soft valley wind + distant chimes',
                  transition: 'Dissolve',
                  continuity: 'Pan reveals tiny Gear standing at the bridge edge.',
                  tags: 'Valley, Bridge, Gear',
                  notes: '',
                  status: 'locked',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-mg-1', label: 'Pose 1', ...m1 }]
                },
                {
                  id: 'sh-mg-2',
                  title: 'Gear Pokes the Stone',
                  duration: 2.6,
                  framing: 'MS',
                  angle: 'Eye',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Gear cautiously taps the mossy arch with a twig. Hollow booming echo answers back.',
                  speaker: 'GEAR', delivery: 'polite, tinny voice',
                  dialogue: 'Excuse me. Are you architecture, or are you napping?',
                  sfx: '*pok... pok...* DEEP STONE RUMBLE',
                  transition: 'Cut',
                  continuity: 'Cut straight into eye close-up on rumble.',
                  tags: 'Gear, Bridge',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-mg-2', label: 'Pose 1', ...m2 }]
                }
              ]
            },
            {
              id: 'sc-mg-2',
              title: 'Scene 2 — The Bridge Wakes Up',
              note: 'Play the scale contrast between tiny Gear and giant Turtle Bridge.',
              shots: [
                {
                  id: 'sh-mg-3',
                  title: 'Giant Eye Snaps Open (2-Pose)',
                  duration: 1.7,
                  framing: 'ECU',
                  angle: 'Eye',
                  cameraMove: 'Shake',
                  cameraStart: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  cameraEnd: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  action: 'Moss cracks apart as an enormous glowing golden eye snaps open.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: '*CRACK* + warm bass cello swell',
                  transition: 'Cut',
                  continuity: 'Hold closed 16f, snap open cleanly.',
                  tags: 'Turtle Bridge, FX',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [
                    { id: 'p-mg-3a', label: 'Closed', ...m3a },
                    { id: 'p-mg-3b', label: 'Wide Open', ...m3b }
                  ]
                },
                {
                  id: 'sh-mg-4',
                  title: 'Bridge Stands Up Reveal',
                  duration: 3.2,
                  framing: 'WS',
                  angle: 'Worms Eye',
                  cameraMove: 'Pull Out',
                  cameraStart: { x: 0.16, y: 0.14, w: 0.68, h: 0.68 },
                  cameraEnd: { x: 0.0, y: 0.0, w: 1.0, h: 1.0 },
                  action: 'Camera pulls way back as the entire stone bridge rises onto four massive mossy turtle legs.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: 'Cascading waterfalls + gentle giant yawn',
                  transition: 'Cut',
                  continuity: 'Make the turtle look sleepy, not scary.',
                  tags: 'Turtle Bridge, Valley',
                  notes: 'Add falling pebbles and mist puffs around the feet.',
                  status: 'notes',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-mg-4', label: 'Pose 1', ...m4 }]
                },
                {
                  id: 'sh-mg-5',
                  title: 'Moss Waves Hello',
                  duration: 2.4,
                  framing: 'CU',
                  angle: 'Eye',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Tiny sprout creature Moss pops out of Gear’s backpack and waves excitedly at the giant.',
                  speaker: 'MOSS', delivery: 'squeaky, delighted',
                  dialogue: 'Ooh! Free ride across the canyon!',
                  sfx: 'Happy flute trill',
                  transition: 'Fade Black',
                  continuity: 'Warm comedic button to end cold open.',
                  tags: 'Moss, Gear',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-mg-5', label: 'Pose 1', ...m5 }]
                }
              ]
            }
          ]
        }
      ]
    };
  }

  // =========================================================================
  // SERIES 4: DETENTION DIMENSION (High-Energy Sci-Fi School Action Comedy)
  // =========================================================================
  function createDetentionDimensionSeries() {
    const d1 = renderSketchLayers((r, i) => {
      // Classroom wall clock + bored rows of desks
      blueCircle(r, 480, 145, 76, 2.5);
      blueLine(r, 0, 360, 960, 360, 2);

      inkStroke(i, 6);
      i.fillStyle = '#f7f4ec';
      i.beginPath(); i.arc(480, 145, 72, 0, Math.PI * 2); i.fill(); i.stroke();
      i.beginPath(); i.moveTo(480, 145); i.lineTo(480, 95); i.moveTo(480, 145); i.lineTo(522, 145); i.stroke();

      // Big green-grey chalkboard behind desks
      shadeFill(i, 0.22);
      i.fillRect(140, 240, 680, 185);
      i.strokeRect(140, 240, 680, 185);

      // Slumped students at desks
      i.fillStyle = '#20242d';
      [230, 480, 730].forEach((dx) => {
        i.fillRect(dx - 65, 440, 130, 100);
        i.beginPath(); i.arc(dx, 415, 28, 0, Math.PI * 2); i.fill();
      });
    });

    const d2 = renderSketchLayers((r, i, d) => {
      // Maya at chalkboard sketching a glowing portal swirl
      blueCircle(r, 620, 255, 145, 2.5);
      shadeFill(i, 0.24);
      i.fillRect(260, 40, 660, 430);
      inkStroke(i, 6);
      i.strokeRect(260, 40, 660, 430);

      // Swirling spiral portal on chalkboard
      inkStroke(i, 6);
      i.strokeStyle = '#fff';
      i.beginPath();
      for (let t = 0; t < 48; t++) {
        const ang = t * 0.42;
        const rad = t * 3.1;
        const px = 620 + Math.cos(ang) * rad;
        const py = 250 + Math.sin(ang) * rad * 0.85;
        if (t === 0) i.moveTo(px, py);
        else i.lineTo(px, py);
      }
      i.stroke();

      // Maya in foreground left grinning with piece of chalk
      drawCartoonHead(r, i, 215, 285, 86, { dir: 1, wideEyes: true, mouth: 'smirk', hair: 'bob' });
      inkStroke(i, 6);
      i.beginPath(); i.moveTo(285, 330); i.lineTo(445, 275); i.stroke();

      redNote(d, 54, 68, ['TILT BOARD PERSPECTIVE', 'SO PORTAL LOOMS OVER MAYA'], [530, 190]);
    });

    const d3a = renderSketchLayers((r, i) => {
      // Pose 1: Portal flares + papers lift off desks
      blueCircle(r, 480, 270, 185, 2.5);
      inkStroke(i, 7);
      i.fillStyle = '#18181b';
      i.beginPath(); i.ellipse(480, 270, 170, 205, 0, 0, Math.PI * 2); i.fill();
      i.strokeStyle = '#fff';
      i.lineWidth = 4;
      i.beginPath(); i.ellipse(480, 270, 130, 158, 0.2, 0, Math.PI * 2); i.stroke();

      // Loose homework sheets flying inward
      inkStroke(i, 4);
      i.fillStyle = '#f7f4ec';
      [[140, 160, -0.3], [760, 190, 0.4], [190, 390, 0.25], [740, 380, -0.35]].forEach(([x, y, rot]) => {
        i.save(); i.translate(x, y); i.rotate(rot);
        i.fillRect(-34, -24, 68, 48); i.strokeRect(-34, -24, 68, 48);
        i.restore();
      });
    });

    const d3b = renderSketchLayers((r, i) => {
      // Pose 2: SPAGHETTI STRETCH SUCK-IN GAG!
      blueLine(r, 120, 440, 560, 240, 3);
      inkStroke(i, 4);
      for (let k = 0; k < 14; k++) {
        const ang = (k / 14) * Math.PI * 2;
        i.beginPath();
        i.moveTo(560 + Math.cos(ang) * 90, 250 + Math.sin(ang) * 90);
        i.lineTo(560 + Math.cos(ang) * 420, 250 + Math.sin(ang) * 280);
        i.stroke();
      }
      // Portal core
      i.fillStyle = '#18181b';
      i.beginPath(); i.arc(560, 250, 92, 0, Math.PI * 2); i.fill();
      // Maya stretched like taffy gripping a desk leg
      inkStroke(i, 8);
      i.fillStyle = '#f7f4ec';
      i.beginPath();
      i.moveTo(155, 420);
      i.quadraticCurveTo(340, 320, 540, 250);
      i.lineTo(525, 290);
      i.quadraticCurveTo(335, 380, 185, 460);
      i.closePath();
      i.fill();
      i.stroke();
      i.font = '900 38px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('WHOAAA!!', 120, 145);
    });

    const d4 = renderSketchLayers((r, i) => {
      // Zero-gravity cosmos filled with floating school desks & pencils
      blueLine(r, 0, 270, 960, 270, 2);
      shadeFill(i, 0.25);
      i.fillRect(0, 0, 960, 540);

      // Stars & ringed planet
      i.fillStyle = '#f7f4ec';
      inkStroke(i, 5);
      i.beginPath(); i.arc(740, 150, 62, 0, Math.PI * 2); i.fill(); i.stroke();
      i.beginPath(); i.ellipse(740, 150, 118, 22, -0.25, 0, Math.PI * 2); i.stroke();

      // Floating desks at wild angles
      [[220, 190, -0.35], [510, 355, 0.42], [750, 380, -0.22]].forEach(([x, y, rot]) => {
        i.save(); i.translate(x, y); i.rotate(rot);
        i.fillStyle = '#f7f4ec';
        i.fillRect(-70, -20, 140, 34); i.strokeRect(-70, -20, 140, 34);
        i.beginPath(); i.moveTo(-52, 14); i.lineTo(-52, 68); i.moveTo(52, 14); i.lineTo(52, 68); i.stroke();
        i.restore();
      });

      // Giant floating yellow-style pencil
      i.save(); i.translate(390, 155); i.rotate(0.28);
      i.fillStyle = '#f7f4ec';
      i.fillRect(-95, -14, 170, 28); i.strokeRect(-95, -14, 170, 28);
      i.beginPath(); i.moveTo(75, -14); i.lineTo(112, 0); i.lineTo(75, 14); i.closePath(); i.fill(); i.stroke();
      i.restore();
    });

    const d5 = renderSketchLayers((r, i) => {
      // Deadpan teacher floating upside-down still stamping F-minus papers
      blueCircle(r, 480, 270, 105, 2.5);
      shadeFill(i, 0.14);
      i.fillRect(0, 0, 960, 540);

      i.save();
      i.translate(480, 270);
      i.rotate(Math.PI); // Upside down in zero gravity!
      drawCartoonHead(r, i, 0, 10, 92, { dir: 1, wideEyes: false, mouth: 'flat', hair: 'bald-glasses' });
      // Glasses
      inkStroke(i, 5);
      i.strokeRect(-14, -22, 42, 30);
      i.strokeRect(32, -22, 42, 30);
      i.restore();

      // Floating clipboard + big red stamp
      i.fillStyle = '#f7f4ec';
      inkStroke(i, 5);
      i.fillRect(645, 210, 130, 165);
      i.strokeRect(645, 210, 130, 165);
      i.font = '900 44px Inter, sans-serif';
      i.fillStyle = '#18181b';
      i.fillText('F-', 685, 305);
    });

    return {
      id: 'series-detention-dimension',
      title: 'Detention Dimension',
      genre: 'Action School Comedy',
      fps: 24,
      activeEpisodeId: 'ep-dd-1',
      activeShotId: 'sh-dd-1',
      episodes: [
        {
          id: 'ep-dd-1',
          title: 'Ep 01 — Chalkboard Portal',
          intent: 'Snap from agonizingly slow detention boredom into kinetic zero-gravity anime chaos.',
          scenes: [
            {
              id: 'sc-dd-1',
              title: 'Scene 1 — Room 404 Detention',
              note: 'Dry tick-tock pacing before the portal explodes open.',
              shots: [
                {
                  id: 'sh-dd-1',
                  title: 'Wall Clock Tilt-Down',
                  duration: 2.3,
                  framing: 'WS',
                  angle: 'High',
                  cameraMove: 'Tilt Down',
                  cameraStart: { x: 0.06, y: 0.02, w: 0.88, h: 0.76 },
                  cameraEnd: { x: 0.06, y: 0.22, w: 0.88, h: 0.76 },
                  action: 'Clock hand twitches backward by one second. Tilt down onto three melted students in Friday detention.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: 'TICK... TOCK... *sad squeak*',
                  transition: 'Cut',
                  continuity: 'Tilt settles on Maya sneaking up to the board.',
                  tags: 'Classroom, Clock',
                  notes: '',
                  status: 'locked',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-dd-1', label: 'Pose 1', ...d1 }]
                },
                {
                  id: 'sh-dd-2',
                  title: 'Maya Draws the Vortex',
                  duration: 2.5,
                  framing: 'OTS',
                  angle: 'Dutch',
                  cameraMove: 'Push In',
                  cameraStart: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 },
                  cameraEnd: { x: 0.14, y: 0.12, w: 0.74, h: 0.74 },
                  action: 'Maya finishes the last chalk rune with a grin. The chalk drawing starts glowing neon white.',
                  speaker: 'MAYA', delivery: 'mischievous',
                  dialogue: 'Okay, algebra says if I divide by zero... we leave early!',
                  sfx: 'Chalk screech -> sci-fi bass hum',
                  transition: 'Smash Cut',
                  continuity: 'Cut straight into portal flare.',
                  tags: 'Maya, Chalkboard',
                  notes: 'Tilt board perspective harder so the spiral looms over Maya.',
                  status: 'notes',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-dd-2', label: 'Pose 1', ...d2 }]
                }
              ]
            },
            {
              id: 'sc-dd-2',
              title: 'Scene 2 — Zero-G Detention',
              note: 'Stretch-and-squash chaos followed by ice-cold deadpan teacher.',
              shots: [
                {
                  id: 'sh-dd-3',
                  title: 'Spaghetti Portal Suck-In (2-Pose)',
                  duration: 1.9,
                  framing: 'MS',
                  angle: 'Dutch',
                  cameraMove: 'Shake',
                  cameraStart: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  cameraEnd: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
                  action: 'Beat 1: Homework whips into the spiral. Beat 2: Maya stretches like taffy trying to hold onto her desk.',
                  speaker: 'MAYA', delivery: 'yelling',
                  dialogue: 'CARRY THE ONE! CARRY THE OOONE!',
                  sfx: '*VWOOOOMP!* vacuum roar',
                  transition: 'Whip Pan',
                  continuity: 'Whip pan right out of portal flash into space.',
                  tags: 'Maya, Portal, FX',
                  notes: '',
                  status: 'timing',
                  activePoseIndex: 0,
                  poses: [
                    { id: 'p-dd-3a', label: 'Flare', ...d3a },
                    { id: 'p-dd-3b', label: 'Stretch', ...d3b }
                  ]
                },
                {
                  id: 'sh-dd-4',
                  title: 'Zero-G Floating Desks',
                  duration: 2.6,
                  framing: 'EWS',
                  angle: 'Eye',
                  cameraMove: 'Pull Out',
                  cameraStart: { x: 0.14, y: 0.14, w: 0.72, h: 0.72 },
                  cameraEnd: { x: 0.0, y: 0.0, w: 1.0, h: 1.0 },
                  action: 'The entire classroom now orbits a ringed planet. Desks, backpacks, and giant pencils drift past.',
                  speaker: '', delivery: '', dialogue: '',
                  sfx: 'Ethereal space choir + distant school bell',
                  transition: 'Cut',
                  continuity: 'Let the wide cosmic silence breathe.',
                  tags: 'Space, Desks',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-dd-4', label: 'Pose 1', ...d4 }]
                },
                {
                  id: 'sh-dd-5',
                  title: 'Mr. Grumbly Still Grading',
                  duration: 2.8,
                  framing: 'CU',
                  angle: 'Eye',
                  cameraMove: 'Static',
                  cameraStart: { x: 0, y: 0, w: 1, h: 1 },
                  cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
                  action: 'Mr. Grumbly floats completely upside-down in zero-G, utterly unbothered, stamping a floating worksheet.',
                  speaker: 'MR. GRUMBLY', delivery: 'monotone',
                  dialogue: 'No talking in the astral plane. That is another hour.',
                  sfx: 'Rubber stamp *THUNK*',
                  transition: 'Fade Black',
                  continuity: 'Hold on F- clipboard drifting past frame.',
                  tags: 'Mr Grumbly, Space',
                  notes: '',
                  status: 'rough',
                  activePoseIndex: 0,
                  poses: [{ id: 'p-dd-5', label: 'Pose 1', ...d5 }]
                }
              ]
            }
          ]
        }
      ]
    };
  }

  function createSampleSeriesList() {
    return [
      createSignalAndToastSeries(),
      createCaptainPigeonSeries(),
      createMossAndGearSeries(),
      createDetentionDimensionSeries()
    ];
  }

  function createSampleLibrary() {
    const series = createSampleSeriesList();
    return {
      version: 3,
      activeSeriesId: series[0].id,
      series
    };
  }

  function createBlankPose(label = 'Pose 1') {
    return {
      id: uid(),
      label,
      rough: '',
      ink: '',
      redline: '',
      thumb: window.SceneManager.storage.blankPoseThumbnail()
    };
  }

  function createBlankShot(title = 'New Shot') {
    return {
      id: uid(),
      title,
      duration: 2.0,
      framing: 'MS',
      angle: 'Eye',
      cameraMove: 'Static',
      cameraStart: { x: 0, y: 0, w: 1, h: 1 },
      cameraEnd: { x: 0, y: 0, w: 1, h: 1 },
      action: '',
      speaker: '',
      delivery: '',
      dialogue: '',
      sfx: '',
      transition: 'Cut',
      continuity: '',
      tags: '',
      notes: '',
      status: 'rough',
      activePoseIndex: 0,
      poses: [createBlankPose('Pose 1')]
    };
  }

  function createBlankSeries(title = 'New Cartoon Series') {
    const firstShot = createBlankShot('Cold Open Establisher');
    const epId = uid();
    return {
      id: uid(),
      title,
      genre: 'Original Series',
      fps: 24,
      activeEpisodeId: epId,
      activeShotId: firstShot.id,
      episodes: [
        {
          id: epId,
          title: 'Ep 01 — Pilot',
          intent: '',
          scenes: [
            {
              id: uid(),
              title: 'Scene 1 — Opening',
              note: '',
              shots: [firstShot]
            }
          ]
        }
      ]
    };
  }

  window.SceneManager = window.SceneManager || {};
  window.SceneManager.factory = {
    uid,
    createSampleShow: createSignalAndToastSeries,
    createSampleSeriesList,
    createSampleLibrary,
    createBlankPose,
    createBlankShot,
    createBlankSeries
  };
})();
