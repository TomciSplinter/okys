// The three "how it works" pictures. Each is a shape built out of binary digits, drawn on a
// see-through canvas so it sits in the page's digit field rather than in a box.
//   send:  a gate. Digits stream in from the left and disappear through it (into the bridge)
//   paid:  a lightning bolt. It strikes, and sparks fly (you are paid at once)
//   repay: an hourglass. Digits fall like sand, and the last row lands green (the fee)
(function () {
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const CELL = 9, FOAM = "235,248,250", TIDE = "86,200,222", DIM = "120,160,170", GAIN = "127,224,176";
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ease = (p) => { p = clamp(p); return p * p * (3 - 2 * p); };

  const SHAPES = {
    send(c) { // gate: two pillars, an arch, a step
      c.fillRect(0.2, 0.44, 0.11, 0.46); c.fillRect(0.69, 0.44, 0.11, 0.46);
      c.fillRect(0.13, 0.9, 0.74, 0.06);
      c.beginPath(); c.arc(0.5, 0.44, 0.3, Math.PI, 0); c.arc(0.5, 0.44, 0.19, 0, Math.PI, true); c.closePath(); c.fill();
    },
    paid(c) { // lightning bolt
      c.beginPath();
      [[0.62, 0.03], [0.2, 0.56], [0.45, 0.56], [0.33, 0.98], [0.82, 0.4], [0.56, 0.4], [0.74, 0.03]].forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
      c.closePath(); c.fill();
    },
    repay(c) { // hourglass, glass only
      c.fillRect(0.2, 0.05, 0.6, 0.05); c.fillRect(0.2, 0.9, 0.6, 0.05);
      c.lineWidth = 0.045; c.lineJoin = "round";
      c.beginPath(); c.moveTo(0.25, 0.1); c.lineTo(0.75, 0.1); c.lineTo(0.5, 0.5); c.closePath(); c.stroke();
      c.beginPath(); c.moveTo(0.5, 0.5); c.lineTo(0.75, 0.9); c.lineTo(0.25, 0.9); c.closePath(); c.stroke();
    },
  };

  function make(canvas) {
    const ctx = canvas.getContext("2d"), scene = canvas.dataset.scene;
    let w = 0, h = 0, cols = 0, rows = 0, S = 0, ox = 0, bits, mask, parts = [], visible = true, t0 = performance.now(), last = 0, lastT = 0, struck = -1;

    function size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2), r = canvas.getBoundingClientRect();
      w = r.width; h = r.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.floor(w / CELL); rows = Math.floor(h / CELL);
      S = rows; ox = (cols - S) / 2;                 // the shape lives in a centred square, in cells
      bits = new Uint8Array(cols * rows);
      for (let i = 0; i < bits.length; i++) bits[i] = Math.random() < 0.5 ? 1 : 0;
      // Rasterise the shape at one pixel per cell to get the mask.
      const off = document.createElement("canvas"); off.width = cols; off.height = rows;
      const oc = off.getContext("2d");
      oc.setTransform(S, 0, 0, S, ox, 0); oc.fillStyle = oc.strokeStyle = "#fff";
      SHAPES[scene](oc);
      const data = oc.getImageData(0, 0, cols, rows).data;
      mask = new Uint8Array(cols * rows);
      for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3] > 110 ? 1 : 0;
      ctx.font = "700 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.textBaseline = "top";
      parts = [];
    }

    const px = (u) => ox + u * S, py = (v) => v * S;       // unit square -> cell coordinates
    function put(c, r, rgb, a, ch) {
      c = Math.round(c); r = Math.round(r);
      if (a <= 0.03 || c < 0 || c >= cols || r < 0 || r >= rows) return;
      ctx.fillStyle = "rgba(" + rgb + "," + Math.min(1, a).toFixed(2) + ")";
      ctx.fillText(ch !== undefined ? ch : bits[r * cols + c] ? "1" : "0", c * CELL + (w - cols * CELL) / 2 + 1, r * CELL + (h - rows * CELL) / 2);
    }

    function gate(t, dt) {
      // The opening glows as digits pile in.
      for (let r = Math.floor(py(0.3)); r < py(0.9); r++) for (let c = Math.ceil(px(0.32)); c < px(0.68); c++) {
        const u = (c - ox) / S, v = r / S;
        if (v < 0.44 && Math.hypot(u - 0.5, v - 0.44) > 0.18) continue;
        put(c, r, TIDE, 0.1 + 0.1 * Math.sin(t * 2 + r * 0.6 + c * 0.3));
      }
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (mask[r * cols + c]) put(c, r, FOAM, 0.6 + 0.3 * Math.sin(c * 0.45 + r * 0.25 - t * 1.4));
      }
      // Digits drift in from the left, slowly, and vanish through the gate.
      if (!reduce && Math.random() < dt * 14) parts.push({ x: -ox / S - 0.02, y: 0.32 + Math.random() * 0.56, age: 0, life: 2.4 + Math.random() * 1.2, ty: 0.52 + Math.random() * 0.34 });
      for (const p of parts) {
        p.age += dt;
        const k = ease(p.age / p.life), x = p.x + (0.5 - p.x) * k, y = p.y + (p.ty - p.y) * k;
        put(px(x), py(y), k > 0.82 ? FOAM : TIDE, Math.min(1, p.age * 2) * (k > 0.9 ? (1 - k) * 10 : 1), "1");
      }
      parts = parts.filter((p) => p.age < p.life);
    }

    function bolt(t, dt) {
      const cycle = 2.8, p = reduce ? 0.3 : (t % cycle) / cycle, n = Math.floor(t / cycle);
      const front = p / 0.07;                       // the strike runs top to bottom in a blink
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (!mask[r * cols + c]) continue;
        const v = r / S, lit = front >= v;
        if (!lit) { put(c, r, TIDE, 0.3, "0"); continue; }
        const since = (p - v * 0.07) * cycle;       // seconds since this row was struck
        const hot = Math.exp(-since * 3.2);
        put(c, r, hot > 0.5 ? FOAM : TIDE, 0.38 + 0.62 * hot + 0.08 * Math.random(), "1");
      }
      if (!reduce && n !== struck && p > 0.07) {    // sparks fly once per strike
        struck = n;
        for (let i = 0; i < 46; i++) {
          const a = Math.random() * Math.PI * 2, sp = 0.25 + Math.random() * 0.75, v0 = Math.random();
          parts.push({ x: 0.34 + 0.3 * Math.random(), y: 0.12 + v0 * 0.78, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.7, age: 0, life: 0.5 + Math.random() * 0.7 });
        }
      }
      for (const s of parts) {
        s.age += dt; s.x += s.vx * dt; s.y += s.vy * dt; s.vx *= 1 - 1.6 * dt; s.vy *= 1 - 1.6 * dt;
        put(px(s.x), py(s.y), s.age < 0.15 ? FOAM : TIDE, 1 - s.age / s.life, "1");
      }
      parts = parts.filter((s) => s.age < s.life);
    }

    function glass(t) {
      const cycle = 11, p = reduce ? 0.6 : (t % cycle) / cycle;
      const run = ease(p / 0.8), fade = p > 0.94 ? 1 - (p - 0.94) / 0.06 : 1, done = run > 0.985;
      const topSurf = 0.14 + 0.36 * run;            // sand surface in the top bulb sinks
      const pileTop = 0.88 - 0.24 * run;            // the pile in the bottom bulb rises
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const u = (c - ox) / S, v = (r + 0.5) / S, i = r * cols + c;
        if (mask[i]) { put(c, r, FOAM, 0.5 + 0.2 * Math.sin(r * 0.5 - t)); continue; }
        // Inside the top bulb (a triangle narrowing to the neck)?
        const halfTop = 0.25 * (1 - (v - 0.1) / 0.4) - 0.03, halfBot = 0.25 * ((v - 0.5) / 0.4) - 0.03;
        if (v > 0.12 && v < 0.49 && Math.abs(u - 0.5) < halfTop && v > topSurf) put(c, r, TIDE, 0.9 * fade, "1");
        else if (v > 0.52 && v < 0.9 && Math.abs(u - 0.5) < halfBot) {
          const heap = pileTop + Math.abs(u - 0.5) * 0.55;   // a heap, higher in the middle
          if (v > heap) put(c, r, done && v < heap + 1.6 / S ? GAIN : TIDE, 0.9 * fade, "1");
          else if (!done && Math.abs(u - 0.5) < 0.6 / S && Math.random() < 0.75) put(c, r, FOAM, 0.95, "1"); // the falling stream
        }
      }
    }

    function draw(now) {
      const t = (now - t0) / 1000, dt = Math.min(0.1, t - lastT); lastT = t;
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < bits.length; i++) if (Math.random() < 0.015) bits[i] ^= 1;
      if (scene === "send") gate(t, dt); else if (scene === "paid") bolt(t, dt); else glass(t);
    }

    function loop(now) {
      if (visible && !document.hidden && now - last > 45) { last = now; draw(now); }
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
