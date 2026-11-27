// Okys "how it works" film. One 3D world, built from binary digits and drawn with WebGL:
//
//   Elysium floor  ->  gate and long tunnel (Elysium's own bridge, slow)  ->  HyperEVM floor
//   A relayer signal runs along the top of the tunnel to the Okys pool, which stands at
//   the tunnel's far end. Beside the pool is the spot where you are paid.
//
// The world runs on a steady loop. Every few seconds an exit (white block) enters the gate,
// the relayer signal flashes across, the pool pays out (cyan block) at once, and an older
// exit finally crawls out of the tunnel and repays the pool (green ring = the fee).
// Scrolling moves the camera between three shots of that same world.
//
// If WebGL is missing, this file does nothing and the page shows the three steps as text.
(function () {
  "use strict";
  const root = document.getElementById("how");
  if (!root) return;
  const run = root.querySelector(".story-run"), pin = root.querySelector(".story-pin"), canvas = root.querySelector(".story-canvas");
  if (!run || !pin || !canvas) return;
  const caps = Array.from(root.querySelectorAll(".story-cap"));
  const ticks = Array.from(root.querySelectorAll(".story-rail i"));
  const labels = Array.from(root.querySelectorAll(".story-label")).map((el) => ({
    el, at: el.dataset.at.split(",").map(Number), acts: el.dataset.acts.split(",").map(Number),
  }));
  const reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  let gl = null;
  try { gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true }); } catch (e) {}
  if (!gl) return;

  // ------------------------------------------------------------------ maths
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ease = (p) => { p = clamp01(p); return p * p * (3 - 2 * p); };
  const smooth = (a, b, v) => ease((v - a) / (b - a));
  const lerp = (a, b, t) => a + (b - a) * t;

  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function lookAt(e, c) {
    let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2], l = Math.hypot(zx, zy, zz);
    zx /= l; zy /= l; zz /= l;
    let xx = zz, xz = -zx; l = Math.hypot(xx, xz); xx /= l; xz /= l;            // up x z, with up = +y
    const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;                  // z x x
    return new Float32Array([xx, yx, zx, 0, 0, yy, zy, 0, xz, yz, zz, 0,
      -(xx * e[0] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1]);
  }
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  // Catmull-Rom through a list of 3D points; s runs from 0 to points - 1.
  function spline(pts, s) {
    const i = Math.min(pts.length - 2, Math.max(0, Math.floor(s))), f = s - i;
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], o = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      o[k] = 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * f + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * f * f + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * f * f * f);
    }
    return o;
  }
  const along = (list, s) => { const i = Math.min(list.length - 2, Math.max(0, Math.floor(s))); return lerp(list[i], list[i + 1], s - i); };

  // ------------------------------------------------------------------ the world
  const FOAM = [0.93, 0.97, 0.98], TIDE = [0.34, 0.78, 0.87], DEEP = [0.18, 0.48, 0.6], GAIN = [0.5, 0.88, 0.69];
  const P = 5;                       // seconds between exits
  const N = 7;                       // periods an exit spends in the tunnel
  const TA = N * P;                  // age at which an exit leaves the tunnel
  const PAD = [0, 0, 4];             // where your funds start, on Elysium
  const GATE_Z = -5.4, EXIT_Z = -51.5;
  const POOL = [0, 0, -58.5], POOL_R = 3.2, POOL_H = 4.6, L0 = 2.6;
  const RECV = [-6.5, 0, -57];       // where you are paid, on HyperEVM
  const SIG_Y = 6.9;
  const WAIT_END = 1.7;              // the funds sit on the pad until this age
  const SLIDE_END = 2.9;             // age at which they pass through the gate
  const PAY = SLIDE_END + 0.55;      // age at which the pool pays out
  const CRAWL = (GATE_Z - EXIT_Z) / (TA - SLIDE_END);

  let rs = 11;
  const rnd = () => { rs = (rs * 16807) % 2147483647; return (rs - 1) / 2147483646; };

  // Static geometry. Points: x y z  r g b a  size seed.  Lines: x y z  r g b a (two per segment).
  const SP = [], SL = [];
  const pt = (x, y, z, size, c, al) => { SP.push(x, y, z, c[0], c[1], c[2], al, size, rnd()); };
  const ln = (x0, y0, z0, a0, x1, y1, z1, a1, c) => { SL.push(x0, y0, z0, c[0], c[1], c[2], a0, x1, y1, z1, c[0], c[1], c[2], a1); };

  function floor(cx, cz, half) {
    const fade = (x, z) => 1 - smooth(0.4, 1, Math.hypot(x, z) / half);        // round, soft edge
    for (let x = -half; x <= half; x += 2) for (let z = -half; z <= half; z += 2) {
      const a = 0.5 * fade(x, z);
      if (a > 0.02) pt(cx + x, 0, cz + z, 0.2, DEEP, a);
    }
    for (let g = -half; g <= half; g += 2) for (let s = -half; s < half; s++) {
      const a0 = 0.3 * fade(g, s), a1 = 0.3 * fade(g, s + 1);
      if (a0 < 0.01 && a1 < 0.01) continue;
      ln(cx + g, 0, cz + s, a0, cx + g, 0, cz + s + 1, a1, DEEP);
      ln(cx + s, 0, cz + g, a0, cx + s + 1, 0, cz + g, a1, DEEP);
    }
  }
  function pad(c) {
    const h = 1.35, y = 0.03;
    ln(c[0] - h, y, c[2] - h, 0.7, c[0] + h, y, c[2] - h, 0.7, FOAM); ln(c[0] + h, y, c[2] - h, 0.7, c[0] + h, y, c[2] + h, 0.7, FOAM);
    ln(c[0] + h, y, c[2] + h, 0.7, c[0] - h, y, c[2] + h, 0.7, FOAM); ln(c[0] - h, y, c[2] + h, 0.7, c[0] - h, y, c[2] - h, 0.7, FOAM);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) pt(c[0] + sx * h, y, c[2] + sz * h, 0.26, FOAM, 0.9);
  }

  floor(0, 2, 12);
  floor(-2, -58, 14);
  pad(PAD);
  pad(RECV);

  // Gate: two pillars and an arch, three digits deep.
  const ARCH = [];                                                             // inner edge, lit when funds pass
  for (let layer = 0; layer < 2; layer++) {
    const z = GATE_Z + 0.25 - layer * 0.5, al = layer === 0 ? 0.85 : 0.45;
    for (let c = 0; c < 3; c++) for (let y = 0.25; y < 3.2; y += 0.45) {
      pt(-2.2 - c * 0.45, y, z, 0.26, FOAM, al); pt(2.2 + c * 0.45, y, z, 0.26, FOAM, al);
      if (c === 0 && layer === 0) { ARCH.push([-2.2, y, z, rnd()]); ARCH.push([2.2, y, z, rnd()]); }
    }
    for (let c = 0; c < 3; c++) {
      const r = 2.2 + c * 0.45, n = Math.round((Math.PI * r) / 0.43);
      for (let i = 0; i <= n; i++) {
        const th = (i / n) * Math.PI;
        pt(Math.cos(th) * r, 3.2 + Math.sin(th) * r, z, 0.26, FOAM, al);
        if (c === 0 && layer === 0) ARCH.push([Math.cos(th) * r, 3.2 + Math.sin(th) * r, z, rnd()]);
      }
    }
  }

  // Tunnel: a frame every two units, with rails along its length. The digits on each
  // frame are dynamic (they light up as an exit crawls past), so only store them here.
  const FRAMES = [];
  for (let z = -8; z >= -50; z -= 2) {
    ln(-2.2, 0, z, 0.3, -2.2, 3.6, z, 0.3, TIDE); ln(-2.2, 3.6, z, 0.3, 2.2, 3.6, z, 0.3, TIDE); ln(2.2, 3.6, z, 0.3, 2.2, 0, z, 0.3, TIDE);
    for (let y = 0.45; y < 3.6; y += 0.9) { FRAMES.push([-2.2, y, z, rnd()]); FRAMES.push([2.2, y, z, rnd()]); }
    for (let x = -1.65; x < 2; x += 1.1) FRAMES.push([x, 3.6, z, rnd()]);
  }
  for (let z = -6; z > EXIT_Z; z -= 2) for (const [x, y] of [[-2.2, 0], [2.2, 0], [-2.2, 3.6], [2.2, 3.6]]) ln(x, y, z, 0.16, x, y, Math.max(EXIT_Z, z - 2), 0.16, TIDE);

  // Okys pool: a glass cylinder. The liquid inside is dynamic.
  for (let i = 0; i < 16; i++) {
    const th = (i / 16) * Math.PI * 2, x = POOL[0] + Math.cos(th) * POOL_R, z = POOL[2] + Math.sin(th) * POOL_R;
    for (let y = 0.4; y <= POOL_H; y += 0.8) pt(x, y, z, 0.2, TIDE, 0.3);
    ln(x, 0, z, 0.22, x, POOL_H, z, 0.22, TIDE);
  }
  for (const y of [0.02, POOL_H]) for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2, b = ((i + 1) / 64) * Math.PI * 2;
    ln(POOL[0] + Math.cos(a) * POOL_R, y, POOL[2] + Math.sin(a) * POOL_R, 0.55, POOL[0] + Math.cos(b) * POOL_R, y, POOL[2] + Math.sin(b) * POOL_R, 0.55, TIDE);
  }
  const LIQUID = [];
  for (let x = -2.75; x <= 2.76; x += 0.55) for (let z = -2.75; z <= 2.76; z += 0.55) {
    if (Math.hypot(x, z) > 2.85) continue;
    for (let y = 0.3; y < POOL_H; y += 0.5) LIQUID.push([POOL[0] + x + (rnd() - 0.5) * 0.2, y, POOL[2] + z + (rnd() - 0.5) * 0.2, rnd()]);
  }

  // Relayer signal line: a dotted run above the tunnel, then down into the pool.
  ln(0, SIG_Y, GATE_Z, 0.22, 0, SIG_Y, POOL[2], 0.22, TIDE); ln(0, SIG_Y, POOL[2], 0.22, 0, POOL_H, POOL[2], 0.22, TIDE);
  for (let z = GATE_Z; z > POOL[2]; z -= 1.3) pt(0, SIG_Y, z, 0.15, TIDE, 0.3);
  const SIG_A = GATE_Z - POOL[2], SIG_B = SIG_Y - POOL_H;

  // Dust: stray digits in the air. Out of focus, they become soft discs.
  for (let i = 0; i < 300; i++) pt((rnd() - 0.5) * 50, 0.6 + rnd() * 13, 18 - rnd() * 100, 0.13 + rnd() * 0.09, TIDE, 0.08 + rnd() * 0.13);

  // A block of funds: a small cube of digits. Each digit also has a scatter direction.
  const BLOCK = [];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) {
    const th = rnd() * Math.PI * 2, up = rnd() * 2 - 1, h = Math.sqrt(1 - up * up);
    BLOCK.push([(x - 1.5) * 0.42, (y - 1.5) * 0.42, (z - 1.5) * 0.42, Math.cos(th) * h, up, Math.sin(th) * h, rnd(), rnd()]);
  }
  const RING = []; for (let i = 0; i < 48; i++) RING.push([Math.cos((i / 48) * Math.PI * 2), Math.sin((i / 48) * Math.PI * 2), rnd()]);
  const JIT = []; for (let i = 0; i < 64; i++) JIT.push([(rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5, rnd()]);

  // Dynamic points, rebuilt every frame.
  const MAXD = 5200, DYN = new Float32Array(MAXD * 9);
  let dn = 0;
  function dpt(x, y, z, size, c, al, seed) {
    if (al <= 0.01 || dn >= MAXD) return;
    const o = dn * 9;
    DYN[o] = x; DYN[o + 1] = y; DYN[o + 2] = z; DYN[o + 3] = c[0]; DYN[o + 4] = c[1]; DYN[o + 5] = c[2]; DYN[o + 6] = al; DYN[o + 7] = size; DYN[o + 8] = seed;
    dn++;
  }
  function block(cx, cy, cz, al, col, rot, scatter) {
    const cs = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0; i < BLOCK.length; i++) {
      const b = BLOCK[i], s = scatter * (0.6 + b[6]) * 2.4;
      dpt(cx + b[0] * cs - b[2] * sn + b[3] * s, cy + b[1] + b[4] * s + scatter * 0.5, cz + b[0] * sn + b[2] * cs + b[5] * s, 0.27, col, al * (1 - scatter * 0.92), b[7]);
    }
  }
  function ring(c, y, r, al, col, size) {
    for (let i = 0; i < RING.length; i++) dpt(c[0] + RING[i][0] * r, y, c[2] + RING[i][1] * r, size || 0.24, col, al, RING[i][2]);
  }
  const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

  // Pool level over one period: up when an old exit repays it, down when it pays out.
  function level(t) {
    const ph = ((t % P) + P) % P;
    return L0 - 0.3 + 0.6 * ease((ph - 0.9) / 0.7) - 0.6 * ease((ph - PAY) / 0.35);
  }
  const feeGlow = (t) => { const ph = ((t % P) + P) % P; return smooth(0.9, 1.3, ph) * (1 - smooth(1.9, 2.6, ph)); };

  const tz = [];                                                               // z of every exit inside the tunnel
  function build(t) {
    dn = 0; tz.length = 0;
    const lev = level(t), k0 = Math.floor(t / P);

    for (let k = k0; k > k0 - (N + 2); k--) {
      const a = t - k * P, rot = t * 0.3 + k * 1.7;

      // Your funds (white): appear on the pad, slide through the gate, crawl down the
      // tunnel, and at long last sink into the pool.
      if (a < 0.5) block(PAD[0], 1.15, PAD[2], ease(a / 0.5), FOAM, rot, 1 - ease(a / 0.5));
      else if (a < SLIDE_END) block(0, 1.15, lerp(PAD[2], GATE_Z, ease((a - WAIT_END) / (SLIDE_END - WAIT_END))), 1, FOAM, rot, 0);
      else if (a < TA) { const z = GATE_Z - CRAWL * (a - SLIDE_END); tz.push(z); block(0, 1.15, z, 0.5, FOAM, rot, 0); }
      else if (a < TA + 1.6) {
        const u = (a - TA) / 1.6;
        block(0, lerp(1.15, lev * 0.55, ease(u)), lerp(EXIT_Z, POOL[2], ease(u)), 1 - smooth(0.6, 1, u), FOAM, rot, smooth(0.45, 1, u));
      }

      // The gate's inner edge lights up as the funds pass.
      const gf = (1 - Math.abs(a - SLIDE_END) / 0.6) * 0.9;
      if (gf > 0) for (let i = 0; i < ARCH.length; i++) dpt(ARCH[i][0], ARCH[i][1], ARCH[i][2] + 0.05, 0.32, FOAM, gf, ARCH[i][3]);

      // The relayer's signal: a wave of light runs along the top of the tunnel and down
      // into the pool, fading behind itself.
      const sa = a - SLIDE_END;
      if (sa >= 0 && sa < 1.6) {
        const speed = (SIG_A + SIG_B) / 0.55;
        for (let d = 0; d <= SIG_A + SIG_B; d += 1.3) {
          const since = sa - d / speed;
          if (since < 0) break;
          const g = Math.exp(-since * 3.2);
          if (g < 0.03) continue;
          if (d <= SIG_A) dpt(0, SIG_Y, GATE_Z - d, 0.2 + g * 0.24, FOAM, g, JIT[Math.floor(d) % JIT.length][3]);
          else dpt(0, SIG_Y - (d - SIG_A), POOL[2], 0.2 + g * 0.24, FOAM, g, JIT[Math.floor(d) % JIT.length][3]);
        }
      }

      // The pool pays you (cyan): a quick arc from the pool to your spot.
      const aE = PAY, aL = PAY + 0.95, aH = PAY + 2.0, aF = PAY + 2.65;
      if (a >= aE - 0.05 && a < aE + 0.45) ring(POOL, lev + 0.15, 0.4 + POOL_R * 0.8 * ease((a - aE + 0.05) / 0.5), 1 - (a - aE + 0.05) / 0.5, FOAM);
      if (a >= aE && a < aL) {
        const u = (a - aE) / (aL - aE), e = 1 - (1 - u) * (1 - u);
        const at = (q) => [lerp(POOL[0], RECV[0], q), lerp(lev + 0.7, 1.15, q) + 13.6 * q * (1 - q), lerp(POOL[2], RECV[2], q)];
        for (let j = 1; j <= 20; j++) {
          const q = e - j * 0.026;
          if (q <= 0) break;
          const p = at(q), f = 1 - j / 20;
          for (let m = 0; m < 3; m++) { const ji = JIT[(j * 3 + m) % JIT.length]; dpt(p[0] + ji[0] * f, p[1] + ji[1] * f, p[2] + ji[2] * f, 0.2, TIDE, f * 0.8, ji[3]); }
        }
        const p = at(e);
        block(p[0], p[1], p[2], 1, TIDE, rot * 4, 0);
      } else if (a >= aL && a < aH) {
        block(RECV[0], 1.15, RECV[2], 1, TIDE, rot, 0);
        const q = (a - aL) / 0.9;
        if (q < 1) ring(RECV, 0.06, 1 + 2.8 * ease(q), (1 - q) * 0.95, FOAM);
      } else if (a >= aH && a < aF) {
        const u = (a - aH) / (aF - aH);
        block(RECV[0], 1.15 + u * u * 2.6, RECV[2], 1 - u, TIDE, rot, ease(u) * 0.7);
      }

      // The pool is repaid: green rings rise off it. That is the fee.
      for (const delay of [0, 0.28]) {
        const q = (a - TA - 1.0 - delay) / 1.2;
        if (q > 0 && q < 1) ring(POOL, lerp(lev, POOL_H + 1.5, ease(q)), POOL_R + 0.12 + q * 0.9, (1 - q) * 0.95, GAIN, 0.26);
      }
    }

    // Tunnel frames glow as an exit crawls past them.
    for (let i = 0; i < FRAMES.length; i++) {
      const f = FRAMES[i];
      let lit = 0;
      for (let j = 0; j < tz.length; j++) { const d = (tz[j] - f[2]) / 1.5; lit = Math.max(lit, Math.exp(-d * d)); }
      dpt(f[0], f[1], f[2], 0.2 + lit * 0.06, mix3(TIDE, FOAM, lit), 0.24 + lit * 0.7, f[3]);
    }

    // Pool liquid, with a gentle swell. Its top layer turns green for a moment after a repayment.
    const glow = feeGlow(t);
    for (let i = 0; i < LIQUID.length; i++) {
      const q = LIQUID[i], surf = lev + 0.07 * Math.sin(q[0] * 1.4 + t * 1.8) + 0.07 * Math.sin(q[2] * 1.7 - t * 1.3), depth = surf - q[1];
      if (depth < 0) continue;
      if (depth < 0.5) dpt(q[0], q[1], q[2], 0.22, mix3(TIDE, GAIN, glow), 0.8, q[3]);
      else if (q[3] < 0.45) dpt(q[0], q[1], q[2], 0.2, DEEP, 0.3, q[3]);
    }
  }

  // ------------------------------------------------------------------ camera
  // Eight points per path. Shots sit at points 0, 5 and 7; the others shape the flights.
  //   shot 1   low on Elysium, looking at the gate
  //   flight   in through the gate, down the whole tunnel past the crawling exits, out the
  //            far end and round the pool: you take the fast way while your funds take the slow one
  //   shot 2   beyond the pool, looking back up the tunnel: pool on the left, you on the right
  //   shot 3   higher, looking down into the pool
  const STOPS = [0, 5, 7];
  const CAMS = {
    wide: {
      fov: 38, shift: [0.12, 0],
      eye: [[-4.8, 1.8, 10.5], [0.2, 1.9, -3], [0, 2.1, -30], [1.5, 2.6, -50], [11, 5.5, -61], [6.5, 4.2, -75], [7.5, 7, -73], [7.5, 9, -69.5]],
      at: [[3.6, 2.3, -9], [0, 2, -22], [0, 2, -52], [-0.5, 2, -58.5], [-1, 1.6, -57], [-2.6, 1.6, -56], [-1.6, 1.4, -55], [-0.6, 1.2, -53.5]],
    },
    tall: {
      fov: 64, shift: [0, 0.2],
      eye: [[-1.7, 2.6, 11], [0, 2.0, -3], [0, 2.1, -30], [0.5, 3, -52], [8, 8, -66], [-2.3, 6.4, -80.5], [0, 11, -77], [1.5, 15, -71]],
      at: [[0.3, 2.4, -10], [0, 2, -22], [0, 2, -52], [-1, 2, -58.5], [-1, 1.5, -57], [-2.3, 4.4, -56], [-1.5, 3, -55], [-0.8, 2.4, -54]],
    },
  };
  // What the lens should be focused on in each shot, at time t. Focus follows the action.
  function hero(i, t) {
    const a = ((t % P) + P) % P, lev = level(t);
    if (i === 0) {
      const gate = [0, 2, GATE_Z], start = [PAD[0], 1.15, PAD[2]];
      if (a < WAIT_END) return start;
      if (a < SLIDE_END) return [0, 1.15, lerp(PAD[2], GATE_Z, ease((a - WAIT_END) / (SLIDE_END - WAIT_END)))];
      if (a < 4.2) return gate;
      const u = ease((a - 4.2) / 0.8);
      return [0, lerp(2, 1.15, u), lerp(GATE_Z, PAD[2], u)];
    }
    if (i === 1) {
      const pool = [POOL[0], lev, POOL[2]], you = [RECV[0], 1.15, RECV[2]];
      const mixTo = (p, q, u) => [lerp(p[0], q[0], u), lerp(p[1], q[1], u), lerp(p[2], q[2], u)];
      if (a < 0.45) return you;                                               // still holding the last payout
      if (a < 1.2) return mixTo(you, pool, ease((a - 0.45) / 0.75));
      if (a < PAY) return pool;
      if (a < PAY + 0.95) { const u = (a - PAY) / 0.95; return mixTo(pool, you, 1 - (1 - u) * (1 - u)); }
      return you;
    }
    return [0, 2, -55.5];
  }
  // Scroll progress (0..1) -> shot number (0..2), holding on each shot.
  const HOLDS = [[0, 0.2], [0.42, 0.6], [0.82, 1]];
  function shotAt(p) {
    if (p < 0.2) return 0;
    if (p < 0.42) return ease((p - 0.2) / 0.22);
    if (p < 0.6) return 1;
    if (p < 0.82) return 1 + ease((p - 0.6) / 0.22);
    return 2;
  }

  // ------------------------------------------------------------------ WebGL
  const VS_POINTS = `
    attribute vec3 aPos; attribute vec4 aCol; attribute vec2 aMisc;
    uniform mat4 uVP, uView;
    uniform float uTime, uPx, uFocus, uAperture, uFogNear, uFogFar, uMaxSize; uniform vec2 uShift;
    varying vec4 vCol; varying float vGlyph; varying float vBlur;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      float dist = max(-mv.z, 0.05);
      gl_Position = uVP * vec4(aPos, 1.0);
      gl_Position.xy += uShift * gl_Position.w;
      float coc = clamp(abs(uFocus / dist - 1.0) * uAperture, 0.0, 1.0);        // how far out of focus
      float size = aMisc.x * uPx / dist;
      gl_PointSize = clamp(size * (1.0 + coc * 2.4), 1.0, uMaxSize);
      float fog = 1.0 - smoothstep(uFogNear, uFogFar, dist);
      float tick = floor(uTime * (0.5 + fract(aMisc.y * 7.13) * 1.5) + aMisc.y * 31.0);
      vGlyph = step(0.5, fract(sin(aMisc.y * 127.1 + tick * 311.7) * 43758.5453));
      vBlur = coc;
      float dim = 1.0 / (1.0 + coc * coc * 7.0);                               // wider disc, less light per pixel
      vCol = vec4(aCol.rgb, aCol.a * fog * dim * mix(0.5, 1.0, smoothstep(1.0, 3.5, size)));
    }`;
  const FS_POINTS = `
    precision mediump float;
    uniform sampler2D uAtlas;
    varying vec4 vCol; varying float vGlyph; varying float vBlur;
    void main() {
      vec2 uv = gl_PointCoord;
      float glyph = texture2D(uAtlas, vec2((uv.x + vGlyph) * 0.5, uv.y)).a;
      float disc = 1.0 - smoothstep(0.5, 1.0, distance(uv, vec2(0.5)) * 2.0);
      float a = mix(glyph, disc * 0.42, smoothstep(0.1, 0.6, vBlur)) * vCol.a;
      gl_FragColor = vec4(vCol.rgb * a, a);
    }`;
  const VS_LINES = `
    attribute vec3 aPos; attribute vec4 aCol;
    uniform mat4 uVP, uView; uniform float uFogNear, uFogFar; uniform vec2 uShift;
    varying vec4 vCol;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      gl_Position = uVP * vec4(aPos, 1.0);
      gl_Position.xy += uShift * gl_Position.w;
      vCol = vec4(aCol.rgb, aCol.a * (1.0 - smoothstep(uFogNear, uFogFar, -mv.z)));
    }`;
  const FS_LINES = `precision mediump float; varying vec4 vCol; void main() { gl_FragColor = vec4(vCol.rgb * vCol.a, vCol.a); }`;

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
    const u = {}, a = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) { const info = gl.getActiveAttrib(p, i); a[info.name] = gl.getAttribLocation(p, info.name); }
    return { p, u, a };
  }

  let G = null;                                                                // GL resources
  function setup() {
    const points = program(VS_POINTS, FS_POINTS), lines = program(VS_LINES, FS_LINES);
    const buf = (data, usage) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage); return b; };
    // The two glyphs, side by side, as one small texture.
    const ac = document.createElement("canvas"); ac.width = 128; ac.height = 64;
    const c2 = ac.getContext("2d");
    c2.fillStyle = "#fff"; c2.textAlign = "center"; c2.textBaseline = "middle";
    c2.font = "700 52px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    c2.fillText("0", 32, 35); c2.fillText("1", 96, 35);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ac);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    G = {
      points, lines, tex,
      sp: buf(new Float32Array(SP), gl.STATIC_DRAW), spN: SP.length / 9,
      sl: buf(new Float32Array(SL), gl.STATIC_DRAW), slN: SL.length / 7,
      dyn: buf(DYN, gl.DYNAMIC_DRAW),
      maxPoint: gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 64,
    };
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);                                              // light adds up; no sorting needed
    gl.clearColor(0, 0, 0, 0);
  }
  try { setup(); } catch (e) { return; }

  // From here on the page switches to the pinned, scroll-driven layout.
  root.classList.add("is-live");

  let W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
  function resize() {
    const r = pin.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = r.width; cssH = r.height;
    W = Math.max(1, Math.round(cssW * dpr)); H = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  }

  function bindPoints(prog, buffer) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(prog.a.aPos); gl.vertexAttribPointer(prog.a.aPos, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(prog.a.aCol); gl.vertexAttribPointer(prog.a.aCol, 4, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(prog.a.aMisc); gl.vertexAttribPointer(prog.a.aMisc, 2, gl.FLOAT, false, 36, 28);
  }

  let shot = 0;                                                                // smoothed shot number, 0..2
  let prog = 0;                                                                // smoothed scroll progress, 0..1
  let focus = 18;                                                              // smoothed focus distance
  function render(t, dt) {
    const cam = cssW / cssH < 0.9 ? CAMS.tall : CAMS.wide;
    const i0 = Math.min(1, Math.floor(shot)), f = shot - i0, s = lerp(STOPS[i0], STOPS[i0 + 1], f);
    const eye = spline(cam.eye, s), at = spline(cam.at, s);
    if (!reduce) {
      eye[0] += Math.sin(t * 0.23) * 0.3; eye[1] += Math.sin(t * 0.31 + 1) * 0.14; eye[2] += Math.cos(t * 0.19) * 0.25;
      let push = 0;
      for (const h of HOLDS) if (prog >= h[0] && prog <= h[1]) push = ((prog - h[0]) / (h[1] - h[0]) - 0.5) * 2.2;
      const dx = at[0] - eye[0], dy = at[1] - eye[1], dz = at[2] - eye[2], dl = Math.hypot(dx, dy, dz);
      eye[0] += (dx / dl) * push; eye[1] += (dy / dl) * push; eye[2] += (dz / dl) * push;
    }
    const h0 = hero(i0, t), h1 = hero(i0 + 1, t);
    const held = lerp(Math.hypot(eye[0] - h0[0], eye[1] - h0[1], eye[2] - h0[2]), Math.hypot(eye[0] - h1[0], eye[1] - h1[1], eye[2] - h1[2]), f);
    const want = lerp(held, Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]) * 0.8, Math.sin(Math.PI * f));
    focus = reduce ? want : focus + (want - focus) * (1 - Math.exp(-dt * 5));
    const fov = (cam.fov * Math.PI) / 180;
    const view = lookAt(eye, at), vp = mul(perspective(fov, W / H, 0.3, 260), view);

    gl.viewport(0, 0, W, H);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(G.lines.p);
    gl.uniformMatrix4fv(G.lines.u.uVP, false, vp); gl.uniformMatrix4fv(G.lines.u.uView, false, view);
    gl.uniform1f(G.lines.u.uFogNear, 30); gl.uniform1f(G.lines.u.uFogFar, 110); gl.uniform2f(G.lines.u.uShift, cam.shift[0], cam.shift[1]);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.sl);
    gl.enableVertexAttribArray(G.lines.a.aPos); gl.vertexAttribPointer(G.lines.a.aPos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(G.lines.a.aCol); gl.vertexAttribPointer(G.lines.a.aCol, 4, gl.FLOAT, false, 28, 12);
    gl.drawArrays(gl.LINES, 0, G.slN);

    const u = G.points.u;
    gl.useProgram(G.points.p);
    gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniform1f(u.uTime, t); gl.uniform1f(u.uPx, H / (2 * Math.tan(fov / 2)));
    gl.uniform1f(u.uFocus, focus); gl.uniform1f(u.uAperture, 0.8);
    gl.uniform1f(u.uFogNear, 34); gl.uniform1f(u.uFogFar, 125); gl.uniform2f(u.uShift, cam.shift[0], cam.shift[1]);
    gl.uniform1f(u.uMaxSize, Math.min(G.maxPoint, 84 * dpr));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.tex); gl.uniform1i(u.uAtlas, 0);
    bindPoints(G.points, G.sp);
    gl.drawArrays(gl.POINTS, 0, G.spN);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.dyn);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, DYN.subarray(0, dn * 9));
    bindPoints(G.points, G.dyn);
    gl.drawArrays(gl.POINTS, 0, dn);

    // Text labels follow their place in the scene.
    for (const L of labels) {
      const x = L.at[0], y = L.at[1], z = L.at[2];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      let op = 0;
      for (const a of L.acts) op = Math.max(op, clamp01(1 - Math.abs(shot - a) * 2.4));
      if (cw > 0.5 && op > 0.01) {
        const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw + cam.shift[0], ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw + cam.shift[1];
        if (Math.abs(nx) < 0.94 && Math.abs(ny) < 0.9) {
          L.el.style.transform = "translate(" + ((nx * 0.5 + 0.5) * cssW).toFixed(1) + "px," + ((0.5 - ny * 0.5) * cssH).toFixed(1) + "px) translate(-50%,-100%)";
        } else op = 0;
      } else op = 0;
      L.el.style.opacity = op.toFixed(2);
    }
  }

  // ------------------------------------------------------------------ loop
  const STILL = [P * 400 + 2.3, P * 400 + PAY + 0.5, P * 400 + 1.45];           // frozen moments, one per shot
  let visible = false, last = 0, clock = P * 400, active = -1, pinned = false;

  function frame(now) {
    requestAnimationFrame(frame);
    if (!visible || document.hidden || !G) { last = now; return; }
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    const r = run.getBoundingClientRect(), span = r.height - window.innerHeight;
    const p = span > 0 ? clamp01(-r.top / span) : 0, target = shotAt(p);
    if (reduce) { shot = Math.round(target); prog = p; }
    else { shot += (target - shot) * (1 - Math.exp(-dt * 2.4)); prog += (p - prog) * (1 - Math.exp(-dt * 4)); }
    clock += dt;
    const t = reduce ? STILL[Math.round(shot)] : clock;

    const nowPinned = r.top <= 0 && r.bottom >= window.innerHeight;
    if (nowPinned !== pinned) { pinned = nowPinned; window.__okysBgSlow = pinned; }  // rest the page background

    const a = shot < 0.5 ? 0 : shot < 1.5 ? 1 : 2;
    if (a !== active) {
      active = a;
      caps.forEach((c, i) => c.classList.toggle("on", i === a));
      ticks.forEach((c, i) => c.classList.toggle("on", i === a));
    }
    build(t);
    render(t, dt);
  }

  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); G = null; });
  canvas.addEventListener("webglcontextrestored", () => { try { setup(); } catch (e) { G = null; } });
  window.addEventListener("resize", resize);
  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(pin);
  if ("IntersectionObserver" in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }, { rootMargin: "200px 0px" }).observe(run);
  else visible = true;
  resize();
  requestAnimationFrame(frame);
})();
