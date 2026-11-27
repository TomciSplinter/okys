// Okys background: a field of binary digits.
//  - slow diagonal bands of light drift across it
//  - "exits" streak through as fast comets, flipping the digits they touch to 1
//  - the Okys mark drifts through, with a shimmer running round it
//  - moving the pointer (or touching) sends a ripple through the digits
(function () {
  const canvas = document.getElementById("bg");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const CELL = 13, FRAME_MS = 42;
  let cols = 0, rows = 0, digits, heat, w = 0, h = 0, last = 0, lastT = 0, t0 = performance.now();
  let comets = [], ripples = [], nextComet = 0.6, lastRipple = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cols = Math.ceil(w / CELL) + 1; rows = Math.ceil(h / CELL) + 1;
    digits = new Uint8Array(cols * rows); heat = new Float32Array(cols * rows);
    for (let i = 0; i < digits.length; i++) digits[i] = Math.random() < 0.5 ? 1 : 0;
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textBaseline = "top";
    draw(performance.now());
  }

  function warm(px, py, amount, radius) {
    const c0 = Math.max(0, Math.floor((px - radius) / CELL)), c1 = Math.min(cols - 1, Math.ceil((px + radius) / CELL));
    const r0 = Math.max(0, Math.floor((py - radius) / CELL)), r1 = Math.min(rows - 1, Math.ceil((py + radius) / CELL));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const d = Math.hypot(c * CELL - px, r * CELL - py);
      if (d < radius) { const i = r * cols + c; heat[i] = Math.min(1.4, heat[i] + amount * (1 - d / radius)); }
    }
  }

  // 0 outside the mark, 1 in the top half ring, 2 in the bottom half ring.
  function inMark(px, py, cx, cy, s) {
    const R = 56 * s, half = 11 * s;
    let dx = px - (cx + 12 * s), dy = py - (cy - 4 * s);
    if (dy <= 0) { const d = Math.hypot(dx, dy); if (d > R - half && d < R + half) return 1; }
    dx = px - (cx - 12 * s); dy = py - (cy + 4 * s);
    if (dy >= 0) { const d = Math.hypot(dx, dy); if (d > R - half && d < R + half) return 2; }
    return 0;
  }

  function step(t, dt) {
    // Comets: fast exits crossing left to right on a gentle arc.
    if (t > nextComet) {
      nextComet = t + 0.7 + Math.random() * 1.8;
      const y = h * (0.08 + Math.random() * 0.8);
      comets.push({ x: -20, y, vx: w / (0.7 + Math.random() * 0.5), vy: (Math.random() - 0.5) * 90, bend: (Math.random() - 0.5) * 120 });
    }
    for (const c of comets) {
      const steps = 6;
      for (let k = 0; k < steps; k++) {
        c.x += (c.vx * dt) / steps; c.vy += (c.bend * dt) / steps; c.y += (c.vy * dt) / steps;
        warm(c.x, c.y, 0.5, CELL * 1.6);
      }
    }
    comets = comets.filter((c) => c.x < w + 40);
    // Ripples from the pointer.
    for (const r of ripples) {
      r.r += 260 * dt; r.life -= dt / 0.9;
      const n = Math.max(10, Math.floor((2 * Math.PI * r.r) / (CELL * 0.9)));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        warm(r.x + Math.cos(a) * r.r, r.y + Math.sin(a) * r.r, 0.22 * r.life, CELL);
      }
    }
    ripples = ripples.filter((r) => r.life > 0);
    const decay = Math.pow(0.02, dt); // heat falls to 2% in a second
    for (let i = 0; i < heat.length; i++) heat[i] *= decay;
  }

  function draw(now) {
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, w, h);
    const s = Math.max(1.1, Math.min(w, 900) / 420);
    const span = w + 260 * s;
    const cx = w + 130 * s - ((t * 22 + w * 0.25 + 130 * s) % span);
    // Below the first screen the page is text, so the mark fades out and the field dims.
    const calm = Math.min(1, (window.scrollY || 0) / (h * 0.6));
    const markA = (w < 700 ? 0.38 : 1) * (1 - calm); // on phones the mark sits behind text, so keep it faint
    const fieldA = 0.34 - 0.14 * calm;
    const cy = 84 + 67 * s + Math.sin(t * 0.5) * 10;

    for (let r = 0; r < rows; r++) {
      const y = r * CELL;
      for (let c = 0; c < cols; c++) {
        const x = c * CELL, i = r * cols + c;
        if (Math.random() < 0.012) digits[i] ^= 1;
        const ht = heat[i];
        const m = inMark(x, y, cx, cy, s);
        let ch = digits[i] ? "1" : "0";
        if (ht > 0.06) {
          // Touched by an exit or a ripple: flips to 1 and glows.
          if (ht > 0.35) ch = "1";
          ctx.fillStyle = "rgba(" + (ht > 0.8 ? "214,244,250" : "86,200,222") + "," + Math.min(1, 0.18 + ht * 0.8).toFixed(2) + ")";
        } else if (m && markA > 0.02) {
          // A shimmer runs round the mark.
          const ang = Math.atan2(y - cy, x - cx);
          const sh = 0.62 + 0.38 * Math.sin(ang * 2 - t * 2.2);
          const a = markA * sh * (0.6 + 0.4 * Math.random());
          ctx.fillStyle = (m === 1 ? "rgba(86,200,222," : "rgba(235,248,250,") + a.toFixed(2) + ")";
        } else {
          const a = Math.sin(x * 0.011 + y * 0.017 - t * 0.55), b = Math.sin(x * 0.004 - y * 0.009 + t * 0.21);
          let v = a * 0.6 + b * 0.4;
          v = v < 0.15 ? 0 : (v - 0.15) / 0.85;
          if (v <= 0.02) continue;
          ctx.fillStyle = "rgba(150,190,200," + (v * fieldA).toFixed(3) + ")";
        }
        ctx.fillText(ch, x, y);
      }
    }
  }

  function loop(now) {
    // While the 3D film is pinned over the page it sets __okysBgSlow, and this field idles.
    if (!document.hidden && now - last >= (window.__okysBgSlow ? 240 : FRAME_MS)) {
      const t = (now - t0) / 1000, dt = Math.min(0.1, t - lastT);
      last = now; lastT = t;
      step(t, dt); draw(now);
    }
    requestAnimationFrame(loop);
  }

  window.addEventListener("resize", resize);
  if (!reduce) {
    window.addEventListener("pointermove", (e) => {
      const now = performance.now();
      if (now - lastRipple < 140) return;
      lastRipple = now;
      if (ripples.length < 6) ripples.push({ x: e.clientX, y: e.clientY, r: 4, life: 1 });
    }, { passive: true });
    window.addEventListener("pointerdown", (e) => { ripples.push({ x: e.clientX, y: e.clientY, r: 4, life: 1.4 }); }, { passive: true });
  }
  resize();
  if (!reduce) requestAnimationFrame(loop); // reduced motion: keep the single still frame
})();
