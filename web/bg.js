// Okys background: a field of binary digits with slow diagonal bands of light, and the
// Okys mark drifting through it in cyan. Draws to a fixed canvas behind the page.
(function () {
  const canvas = document.getElementById("bg");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const CELL = 13;          // px between digits
  const FRAME_MS = 70;      // ~14 fps is plenty for this effect and easy on phones
  let cols = 0, rows = 0, digits = null, w = 0, h = 0, last = 0, t0 = performance.now();

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cols = Math.ceil(w / CELL) + 1; rows = Math.ceil(h / CELL) + 1;
    digits = new Uint8Array(cols * rows);
    for (let i = 0; i < digits.length; i++) digits[i] = Math.random() < 0.5 ? 1 : 0;
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textBaseline = "top";
    draw(performance.now());
  }

  // Is the point inside the Okys mark (two offset half rings)? Returns 0, 1 (top) or 2 (bottom).
  function inMark(px, py, cx, cy, s) {
    const R = 56 * s, half = 11 * s;
    let dx = px - (cx + 12 * s), dy = py - (cy - 4 * s);          // top half, shifted forward
    if (dy <= 0) { const d = Math.hypot(dx, dy); if (d > R - half && d < R + half) return 1; }
    dx = px - (cx - 12 * s); dy = py - (cy + 4 * s);              // bottom half
    if (dy >= 0) { const d = Math.hypot(dx, dy); if (d > R - half && d < R + half) return 2; }
    return 0;
  }

  function draw(now) {
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, w, h);
    // The mark crosses the upper part of the screen, then wraps round.
    const s = Math.max(1.1, Math.min(w, 900) / 420);
    const span = w + 260 * s;
    const cx = w + 130 * s - ((t * 22 + w * 0.25 + 130 * s) % span); // starts on screen, right of centre
    const markA = w < 700 ? 0.38 : 1; // on phones the mark sits behind text, so keep it faint
    const cy = 84 + 67 * s + Math.sin(t * 0.5) * 10; // keeps the mark clear of the top bar

    for (let r = 0; r < rows; r++) {
      const y = r * CELL;
      for (let c = 0; c < cols; c++) {
        const x = c * CELL, i = r * cols + c;
        if (Math.random() < 0.012) digits[i] ^= 1;
        // Two slow diagonal waves multiply into drifting bands.
        const a = Math.sin(x * 0.011 + y * 0.017 - t * 0.55);
        const b = Math.sin(x * 0.004 - y * 0.009 + t * 0.21);
        let v = a * 0.6 + b * 0.4;
        v = v < 0.15 ? 0 : (v - 0.15) / 0.85;
        const m = inMark(x, y, cx, cy, s);
        if (m === 1) ctx.fillStyle = "rgba(86,200,222," + (markA * (0.55 + 0.4 * Math.random())).toFixed(2) + ")";
        else if (m === 2) ctx.fillStyle = "rgba(235,248,250," + (markA * (0.5 + 0.4 * Math.random())).toFixed(2) + ")";
        else if (v <= 0.02) continue;
        else ctx.fillStyle = "rgba(150,190,200," + (v * 0.34).toFixed(3) + ")";
        ctx.fillText(digits[i] ? "1" : "0", x, y);
      }
    }
  }

  function loop(now) {
    if (!document.hidden && now - last >= FRAME_MS) { last = now; draw(now); }
    requestAnimationFrame(loop);
  }

  window.addEventListener("resize", resize);
  resize();
  if (!reduce) requestAnimationFrame(loop); // reduced motion: keep the single still frame
})();
