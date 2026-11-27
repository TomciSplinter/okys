// The three "how it works" animations, drawn as small fields of binary digits.
//   send:  your wallet empties into the bridge, slowly
//   paid:  the pool pays your wallet in a flash
//   repay: the bridge trickles back into the pool, which ends up one column richer (the fee)
(function () {
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const CELL = 12, FOAM = "235,248,250", TIDE = "86,200,222", DIM = "110,150,160", GAIN = "127,224,176";
  const ease = (p) => (p < 0 ? 0 : p > 1 ? 1 : p * p * (3 - 2 * p));

  function make(canvas) {
    const ctx = canvas.getContext("2d");
    const scene = canvas.dataset.scene;
    let w = 0, h = 0, cols = 0, rows = 0, bits = null, visible = true, t0 = performance.now(), last = 0;

    function size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2), r = canvas.getBoundingClientRect();
      w = r.width; h = r.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.floor(w / CELL); rows = Math.floor(h / CELL);
      bits = new Uint8Array(cols * rows);
      for (let i = 0; i < bits.length; i++) bits[i] = Math.random() < 0.5 ? 1 : 0;
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.textBaseline = "top";
    }

    function put(c, r, rgb, a, force) {
      if (a <= 0.02 || c < 0 || c >= cols || r < 0 || r >= rows) return;
      ctx.fillStyle = "rgba(" + rgb + "," + Math.min(1, a).toFixed(2) + ")";
      const ch = force !== undefined ? force : bits[r * cols + c] ? "1" : "0";
      ctx.fillText(ch, c * CELL + (w - cols * CELL) / 2 + 2, r * CELL + (h - rows * CELL) / 2 + 1);
    }
    // A block of digits. `fill` (0..1) is how much of it holds bright 1s, left to right.
    function block(c0, r0, bw, bh, rgb, fill, base) {
      for (let r = 0; r < bh; r++) for (let c = 0; c < bw; c++) {
        const on = (c + r * 0.37) / bw < fill;
        if (on) put(c0 + c, r0 + r, rgb, 0.95, "1");
        else put(c0 + c, r0 + r, DIM, base, "0");
      }
    }

    function draw(now) {
      const t = (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < bits.length; i++) if (Math.random() < 0.02) bits[i] ^= 1;
      const bw = Math.max(4, Math.floor(cols * 0.22)), bh = Math.max(4, rows - 6), r0 = 2;
      const left = 1, right = cols - bw - 1, mid = Math.floor(rows / 2);
      const gap0 = left + bw + 1, gap1 = right - 2;

      const names = { send: ["you", "bridge"], paid: ["pool", "you"], repay: ["bridge", "pool"] }[scene];
      const off = (w - cols * CELL) / 2 + 2, ly = (r0 + bh) * CELL + (h - rows * CELL) / 2 + 9;
      ctx.fillStyle = "rgba(157,187,194,0.9)";
      ctx.fillText(names[0], left * CELL + off, ly);
      ctx.fillText(names[1], right * CELL + off, ly);

      if (scene === "send") {
        const p = reduce ? 0.55 : (t % 7) / 7;
        const go = ease(p / 0.8), fade = p > 0.9 ? 1 - (p - 0.9) / 0.1 : 1;
        block(left, r0, bw, bh, FOAM, (1 - go) * fade + (1 - fade), 0.25);   // your wallet empties
        block(right, r0, bw, bh, TIDE, go * fade, 0.3);                      // the bridge fills
        for (let c = gap0; c <= gap1; c++) {                                  // a slow march between them
          const moving = go > 0.02 && go < 0.98;
          for (let r = mid - 1; r <= mid; r++) {
            const beat = (((c - Math.floor(t * 5)) % 4) + 4) % 4 === 0;
            put(c, r, moving && beat ? TIDE : DIM, moving && beat ? 0.95 : 0.22, moving && beat ? "1" : "0");
          }
        }
      } else if (scene === "paid") {
        const p = reduce ? 0.5 : (t % 3.4) / 3.4;
        const flash = p < 0.16 ? p / 0.16 : 1, hold = p > 0.85 ? 1 - (p - 0.85) / 0.15 : 1;
        block(left, r0, bw, bh, TIDE, 1 - 0.45 * flash * hold, 0.3);          // the pool lends
        block(right, r0, bw, bh, FOAM, (p < 0.16 ? ease((p - 0.08) / 0.08) : 1) * hold, 0.25); // you, paid
        const head = gap0 + (gap1 - gap0 + 2) * flash;                        // one fast streak
        for (let c = gap0; c <= gap1; c++) {
          const d = head - c;
          const a = p < 0.3 && d >= 0 ? Math.max(0, 1 - d / 9) * (1 - p / 0.3) : 0;
          for (let r = mid - 2; r <= mid + 1; r++) {
            const edge = r === mid - 2 || r === mid + 1 ? 0.45 : 1;
            if (a > 0.05) put(c, r, a > 0.7 ? FOAM : TIDE, a * edge, "1"); else if (edge === 1) put(c, r, DIM, 0.16, "0");
          }
        }
      } else {
        const p = reduce ? 0.9 : (t % 9) / 9;
        const go = ease(p / 0.82), fade = p > 0.93 ? 1 - (p - 0.93) / 0.07 : 1;
        block(left, r0, bw, bh, TIDE, (1 - go) * fade + (1 - fade), 0.3);     // the bridge releases
        block(right, r0, bw, bh, TIDE, (0.55 + 0.45 * go) * fade + 0.55 * (1 - fade), 0.3); // the pool refills
        if (go > 0.97) for (let r = 0; r < bh; r++) put(right + bw, r0 + r, GAIN, fade, "1"); // plus the fee
        for (let c = gap0; c <= gap1; c++) {                                  // a slow trickle
          const moving = go > 0.02 && go < 0.98;
          const beat = (((c - Math.floor(t * 2.2)) % 6) + 6) % 6 === 0;
          put(c, mid, moving && beat ? TIDE : DIM, moving && beat ? 0.95 : 0.2, moving && beat ? "1" : "0");
        }
      }
    }

    function loop(now) {
      if (visible && !document.hidden && now - last > 60) { last = now; draw(now); }
      requestAnimationFrame(loop);
    }
    size(); draw(performance.now());
    window.addEventListener("resize", () => { size(); draw(performance.now()); });
    if (reduce) return;
    if ("IntersectionObserver" in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(canvas);
    requestAnimationFrame(loop);
  }

  document.querySelectorAll("canvas[data-scene]").forEach(make);
})();
