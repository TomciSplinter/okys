// Okys 3D scene. One world, built from binary digits and drawn with WebGL:
//
//   Elysium floor  ->  gate and long tunnel (Elysium's own bridge, slow)  ->  HyperEVM floor
//   A relayer signal runs along the top of the tunnel to the Okys pool, which stands at
//   the tunnel's far end. Beside the pool is the spot where you are paid.
//
// The world runs on a steady loop. Every few seconds an exit (white block) enters the gate,
// the relayer signal flashes across, the pool pays out (cyan block) at once, and an older
// exit finally crawls out of the tunnel and repays the pool (green ring = the fee).
//
// Two pages use it:
//   index.html  the film: the page opens on the world, and scrolling moves the camera
//               through three more shots, one per step
//   app.html    the route view: a quiet look at the pool that follows the Exit / Earn tab
//
// If WebGL is missing, this file does nothing and both pages keep their plain layout.
(function () {
  "use strict";
  const reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  // ------------------------------------------------------------------ maths
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ease = (p) => { p = clamp01(p); return p * p * (3 - 2 * p); };
  const smooth = (a, b, v) => ease((v - a) / (b - a));
  const lerp = (a, b, t) => a + (b - a) * t;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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
  // Catmull-Rom through a list of points (any size); s runs from 0 to points - 1.
  function spline(pts, s) {
    const i = Math.min(pts.length - 2, Math.max(0, Math.floor(s))), f = s - i;
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], o = [];
    for (let k = 0; k < p1.length; k++) {
      o[k] = 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * f + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * f * f + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * f * f * f);
    }
    return o;
  }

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
  const light = (x, y, z, size, col, al) => dpt(x, y, z, size, col, al, 2);       // a soft light (see the shader)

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
      if (gf > 0) {
        for (let i = 0; i < ARCH.length; i++) dpt(ARCH[i][0], ARCH[i][1], ARCH[i][2] + 0.05, 0.32, FOAM, gf, ARCH[i][3]);
        light(0, 2.2, GATE_Z, 7, FOAM, gf * 0.22);
      }

      // The relayer's signal: a wave of light runs along the top of the tunnel and down
      // into the pool, fading behind itself.
      const sa = a - SLIDE_END;
      if (sa >= 0 && sa < 1.6) {
        const speed = (SIG_A + SIG_B) / 0.55, head = sa * speed;
        if (head <= SIG_A) light(0, SIG_Y, GATE_Z - head, 2.4, FOAM, 0.85);
        else if (head <= SIG_A + SIG_B) light(0, SIG_Y - (head - SIG_A), POOL[2], 2.4, FOAM, 0.85);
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
      if (a >= aE - 0.05 && a < aE + 0.45) {
        const u = (a - aE + 0.05) / 0.5;
        ring(POOL, lev + 0.15, 0.4 + POOL_R * 0.8 * ease(u), 1 - u, FOAM);
        light(POOL[0], lev + 0.4, POOL[2], 7.5, TIDE, (1 - u) * 0.4);
      }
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
        light(p[0], p[1], p[2], 5, TIDE, 0.42);
      } else if (a >= aL && a < aH) {
        block(RECV[0], 1.15, RECV[2], 1, TIDE, rot, 0);
        const q = (a - aL) / 0.9;
        if (q < 1) { ring(RECV, 0.06, 1 + 2.8 * ease(q), (1 - q) * 0.95, FOAM); light(RECV[0], 1.15, RECV[2], 5 + 3 * q, TIDE, (1 - q) * 0.42); }
      } else if (a >= aH && a < aF) {
        const u = (a - aH) / (aF - aH);
        block(RECV[0], 1.15 + u * u * 2.6, RECV[2], 1 - u, TIDE, rot, ease(u) * 0.7);
      }

      // The pool is repaid: green rings rise off it. That is the fee.
      for (const delay of [0, 0.28]) {
        const q = (a - TA - 1.0 - delay) / 1.2;
        if (q > 0 && q < 1) ring(POOL, lerp(lev, POOL_H + 1.5, ease(q)), POOL_R + 0.12 + q * 0.9, (1 - q) * 0.95, GAIN, 0.26);
      }
      const fee = (a - TA - 1.0) / 1.5;
      if (fee > 0 && fee < 1) light(POOL[0], lev + 0.6, POOL[2], 9, GAIN, Math.sin(Math.PI * fee) * 0.3);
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

  // Points that box the whole machine in: pad, gate, signal line, pool, and the spot where you are paid.
  const BOUNDS = [
    [-1.6, 0, 5.6], [1.6, 0, 5.6], [0, 2.1, 4], [-3.3, 0, GATE_Z], [3.3, 0, GATE_Z], [0, 6.4, GATE_Z], [0, SIG_Y, GATE_Z], [0, SIG_Y, POOL[2]],
    [-POOL_R, 0, POOL[2]], [POOL_R, 0, POOL[2]], [0, 0, POOL[2] - POOL_R], [-POOL_R, POOL_H, POOL[2]], [POOL_R, POOL_H, POOL[2]], [0, POOL_H, POOL[2] - POOL_R],
    [RECV[0] - 1.5, 0, RECV[2] - 1.5], [RECV[0] - 1.5, 0, RECV[2] + 1.5], [RECV[0], 2.1, RECV[2]],
  ];

  const MOUTH = [[-2.2, 0, -50], [2.2, 0, -50], [-2.2, 3.6, -50], [2.2, 3.6, -50]];   // the tunnel's last frame
  const around = (r, y) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [POOL[0] + Math.cos(i * 0.785) * r, y, POOL[2] + Math.sin(i * 0.785) * r]);
  // ... the payout: pool, signal line, the arc, and you
  const PAY_BOUNDS = around(POOL_R, 0).concat(around(POOL_R, POOL_H), MOUTH, [[0, SIG_Y + 0.6, POOL[2]], [RECV[0] - 1.6, 0, RECV[2] - 1.6], [RECV[0] - 1.6, 0, RECV[2] + 1.6], [RECV[0], 3.4, RECV[2]], [-3.25, 6.4, -57.75]]);
  // ... the repayment: pool, the rings that rise off it, and the mouth of the tunnel
  const REPAY_BOUNDS = around(POOL_R, 0).concat(around(POOL_R + 1, POOL_H + 1.6), MOUTH);

  // What the lens should be focused on, at time t. Focus follows the action.
  //   "all"   the middle of the tunnel, for a view of the whole machine
  //   "gate"  your funds, from the pad to the gate
  //   "pay"   the pool, then the payout as it flies to you
  //   "pool"  the mouth of the tunnel and the pool
  function focusOn(what, t) {
    const a = ((t % P) + P) % P, lev = level(t);
    if (what === "gate") {
      const gate = [0, 2, GATE_Z], start = [PAD[0], 1.15, PAD[2]];
      if (a < WAIT_END) return start;
      if (a < SLIDE_END) return [0, 1.15, lerp(PAD[2], GATE_Z, ease((a - WAIT_END) / (SLIDE_END - WAIT_END)))];
      if (a < 4.2) return gate;
      const u = ease((a - 4.2) / 0.8);
      return [0, lerp(2, 1.15, u), lerp(GATE_Z, PAD[2], u)];
    }
    if (what === "pay") {
      const pool = [POOL[0], lev, POOL[2]], you = [RECV[0], 1.15, RECV[2]];
      if (a < 0.45) return you;                                               // still holding the last payout
      if (a < 1.2) return mix3(you, pool, ease((a - 0.45) / 0.75));
      if (a < PAY) return pool;
      if (a < PAY + 0.95) { const u = (a - PAY) / 0.95; return mix3(pool, you, 1 - (1 - u) * (1 - u)); }
      return you;
    }
    if (what === "all") return [0, 2, -24];
    return [0, 2, -55.5];
  }

  // ------------------------------------------------------------------ WebGL
  const VS_POINTS = `
    attribute vec3 aPos; attribute vec4 aCol; attribute vec2 aMisc;
    uniform mat4 uVP, uView;
    uniform float uTime, uPx, uFocus, uAperture, uFogNear, uFogFar, uMaxSize, uGain; uniform vec2 uShift;
    varying vec4 vCol; varying float vGlyph; varying float vBlur; varying float vGlow;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      float dist = max(-mv.z, 0.05);
      gl_Position = uVP * vec4(aPos, 1.0);
      gl_Position.xy += uShift * gl_Position.w;
      vGlow = step(1.5, aMisc.y);                                              // seed 2: a soft light, not a digit
      float coc = clamp(abs(uFocus / dist - 1.0) * uAperture, 0.0, 1.0);        // how far out of focus
      float size = aMisc.x * uPx / dist;
      gl_PointSize = clamp(size * (1.0 + coc * 2.4 * (1.0 - vGlow)), 1.0, uMaxSize);
      float fog = 1.0 - smoothstep(uFogNear, uFogFar, dist);
      float tick = floor(uTime * (0.5 + fract(aMisc.y * 7.13) * 1.5) + aMisc.y * 31.0);
      vGlyph = step(0.5, fract(sin(aMisc.y * 127.1 + tick * 311.7) * 43758.5453));
      vBlur = coc;
      float dim = mix(1.0 / (1.0 + coc * coc * 7.0), 1.0, vGlow);              // wider disc, less light per pixel
      vCol = vec4(aCol.rgb, min(1.0, aCol.a * uGain) * fog * dim * mix(0.5, 1.0, smoothstep(1.0, 3.5, size)));
    }`;
  const FS_POINTS = `
    precision mediump float;
    uniform sampler2D uAtlas;
    varying vec4 vCol; varying float vGlyph; varying float vBlur; varying float vGlow;
    void main() {
      vec2 uv = gl_PointCoord;
      float r = distance(uv, vec2(0.5)) * 2.0;
      float glyph = texture2D(uAtlas, vec2((uv.x + vGlyph) * 0.5, uv.y)).a;
      float disc = 1.0 - smoothstep(0.5, 1.0, r);
      float soft = (1.0 - clamp(r, 0.0, 1.0)); soft *= soft;
      float a = mix(mix(glyph, disc * 0.42, smoothstep(0.1, 0.6, vBlur)), soft, vGlow) * vCol.a;
      gl_FragColor = vec4(vCol.rgb * a, a);
    }`;
  const VS_LINES = `
    attribute vec3 aPos; attribute vec4 aCol;
    uniform mat4 uVP, uView; uniform float uFogNear, uFogFar, uGain; uniform vec2 uShift;
    varying vec4 vCol;
    void main() {
      vec4 mv = uView * vec4(aPos, 1.0);
      gl_Position = uVP * vec4(aPos, 1.0);
      gl_Position.xy += uShift * gl_Position.w;
      vCol = vec4(aCol.rgb, min(1.0, aCol.a * uGain) * (1.0 - smoothstep(uFogNear, uFogFar, -mv.z)));
    }`;
  const FS_LINES = `precision mediump float; varying vec4 vCol; void main() { gl_FragColor = vec4(vCol.rgb * vCol.a, vCol.a); }`;

  // Attach the world to a canvas. `box` is the element whose size the canvas follows.
  // Returns null without WebGL; otherwise { S, resize, draw, place }.
  function mount(canvas, box) {
    let gl = null;
    try { gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true }); } catch (e) {}
    if (!gl) return null;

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

    let G = null;                                                              // GL resources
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
      gl.blendFunc(gl.ONE, gl.ONE);                                            // light adds up; no sorting needed
      gl.clearColor(0, 0, 0, 0);
    }
    try { setup(); } catch (e) { return null; }

    const S = { w: 0, h: 0, vp: null, shift: [0, 0] };                         // what the last frame drew
    let W = 0, H = 0, dpr = 1, focus = 18;
    function resize() {
      const r = box.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      S.w = r.width; S.h = r.height;
      W = Math.max(1, Math.round(S.w * dpr)); H = Math.max(1, Math.round(S.h * dpr));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    }
    function bindPoints(prog, buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(prog.a.aPos); gl.vertexAttribPointer(prog.a.aPos, 3, gl.FLOAT, false, 36, 0);
      gl.enableVertexAttribArray(prog.a.aCol); gl.vertexAttribPointer(prog.a.aCol, 4, gl.FLOAT, false, 36, 12);
      gl.enableVertexAttribArray(prog.a.aMisc); gl.vertexAttribPointer(prog.a.aMisc, 2, gl.FLOAT, false, 36, 28);
    }

    // Draw the world at time t. view: { eye, at, fov (degrees), shift [x, y], focus (distance) }.
    function draw(t, dt, view) {
      if (!G) return;
      build(t);
      focus = reduce ? view.focus : focus + (view.focus - focus) * (1 - Math.exp(-dt * 5));
      const fov = (view.fov * Math.PI) / 180, sx = view.shift[0], sy = view.shift[1];
      const vm = lookAt(view.eye, view.at), vp = mul(perspective(fov, W / H, 0.3, 520), vm);
      // A camera that stands far back with a long lens sees through more air: push the fog
      // out with it, stop the lens down so the whole world stays readable, and turn the
      // light up, because everything is drawn smaller and thinner from there.
      const reach = Math.max(1, dist(view.eye, view.at) / 30), aperture = 0.8 * Math.min(1, Math.max(0.3, view.fov / 38));
      const gain = 1 + 0.45 * Math.min(2.4, reach - 1);
      S.vp = vp; S.shift = view.shift;

      gl.viewport(0, 0, W, H);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(G.lines.p);
      gl.uniformMatrix4fv(G.lines.u.uVP, false, vp); gl.uniformMatrix4fv(G.lines.u.uView, false, vm);
      gl.uniform1f(G.lines.u.uFogNear, 30 * reach); gl.uniform1f(G.lines.u.uFogFar, 110 * reach); gl.uniform2f(G.lines.u.uShift, sx, sy); gl.uniform1f(G.lines.u.uGain, gain);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.sl);
      gl.enableVertexAttribArray(G.lines.a.aPos); gl.vertexAttribPointer(G.lines.a.aPos, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(G.lines.a.aCol); gl.vertexAttribPointer(G.lines.a.aCol, 4, gl.FLOAT, false, 28, 12);
      gl.drawArrays(gl.LINES, 0, G.slN);

      const u = G.points.u;
      gl.useProgram(G.points.p);
      gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniformMatrix4fv(u.uView, false, vm);
      gl.uniform1f(u.uTime, t); gl.uniform1f(u.uPx, H / (2 * Math.tan(fov / 2)));
      gl.uniform1f(u.uFocus, focus); gl.uniform1f(u.uAperture, aperture);
      gl.uniform1f(u.uFogNear, 34 * reach); gl.uniform1f(u.uFogFar, 125 * reach); gl.uniform2f(u.uShift, sx, sy); gl.uniform1f(u.uGain, gain);
      gl.uniform1f(u.uMaxSize, Math.min(G.maxPoint, 84 * dpr));
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.tex); gl.uniform1i(u.uAtlas, 0);
      bindPoints(G.points, G.sp);
      gl.drawArrays(gl.POINTS, 0, G.spN);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.dyn);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, DYN.subarray(0, dn * 9));
      bindPoints(G.points, G.dyn);
      gl.drawArrays(gl.POINTS, 0, dn);
    }

    // Put a text label at its place in the scene, as last drawn: above the point, or beside
    // it when the label asks for a side.
    const ANCHOR = { right: "translate(0,-50%)", left: "translate(-100%,-50%)", below: "translate(-50%,0)" };
    function place(el, at, op) {
      const vp = S.vp, x = at[0], y = at[1], z = at[2];
      const cw = vp ? vp[3] * x + vp[7] * y + vp[11] * z + vp[15] : 0;
      if (cw > 0.5 && op > 0.01) {
        const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw + S.shift[0], ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw + S.shift[1];
        if (Math.abs(nx) < 0.94 && Math.abs(ny) < 0.9) {
          el.style.transform = "translate(" + ((nx * 0.5 + 0.5) * S.w).toFixed(1) + "px," + ((0.5 - ny * 0.5) * S.h).toFixed(1) + "px) " + (ANCHOR[el.dataset.side] || "translate(-50%,-100%)");
          el.style.opacity = op.toFixed(2);
          return;
        }
      }
      el.style.opacity = "0";
    }

    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); G = null; });
    canvas.addEventListener("webglcontextrestored", () => { try { setup(); } catch (e) { G = null; } });
    window.addEventListener("resize", resize);
    if ("ResizeObserver" in window) new ResizeObserver(resize).observe(box);
    resize();
    return { S, resize, draw, place };
  }

  const readLabels = (root) => Array.from(root.querySelectorAll(".scene-label")).map((el) => ({
    el, at: el.dataset.at.split(",").map(Number), acts: el.dataset.acts.split(",").map(Number),
  }));
  function placeLabels(scene, labels, shot) {
    for (const L of labels) {
      let op = 0;
      for (const a of L.acts) op = Math.max(op, clamp01(1 - Math.abs(shot - a) * 2.4));
      scene.place(L.el, L.at, op);
    }
  }
  // A camera rig is a path of points [eye x y z, look-at x y z, lens shift x y, field of view].
  // Shots sit at the path indices in `stops`; the points in between shape the flights.
  function viewAt(rig, shot, t, focusKeys) {
    const last = rig.stops.length - 1, i0 = Math.min(last - 1, Math.max(0, Math.floor(shot))), f = shot - i0;
    const c = spline(rig.path, lerp(rig.stops[i0], rig.stops[i0 + 1], f));
    const eye = [c[0], c[1], c[2]], at = [c[3], c[4], c[5]];
    const far = Math.max(1, dist(eye, at) / 30);                               // a distant camera sways further, to the same effect
    if (!reduce) { eye[0] += Math.sin(t * 0.23) * 0.3 * far; eye[1] += Math.sin(t * 0.31 + 1) * 0.14 * far; eye[2] += Math.cos(t * 0.19) * 0.25 * far; }
    return { eye, at, fov: c[8], shift: [c[6], c[7]], i0, f, far, focusKeys };
  }
  // Focus: on the action while a shot is held; in a flight, mostly on whatever is ahead.
  function setFocus(view, t) {
    const h0 = focusOn(view.focusKeys[view.i0], t), h1 = focusOn(view.focusKeys[view.i0 + 1], t);
    const held = lerp(dist(view.eye, h0), dist(view.eye, h1), view.f);
    view.focus = lerp(held, dist(view.eye, view.at) * 0.8, Math.sin(Math.PI * clamp01(view.f)));
    return view;
  }

  // Choose the lens and the lens shift that put a set of points, as seen from a camera point,
  // inside a free area of the screen (in px), and write them into that camera point.
  function frameIn(point, bounds, x0, y0, x1, y1, w, h) {
    const vm = lookAt(point, [point[3], point[4], point[5]]), tan = Math.tan((34 * Math.PI) / 360), aspect = w / h;
    let bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
    for (const b of bounds) {
      const z = -(vm[2] * b[0] + vm[6] * b[1] + vm[10] * b[2] + vm[14]);
      const nx = (vm[0] * b[0] + vm[4] * b[1] + vm[8] * b[2] + vm[12]) / (z * tan * aspect), ny = (vm[1] * b[0] + vm[5] * b[1] + vm[9] * b[2] + vm[13]) / (z * tan);
      bx0 = Math.min(bx0, nx); bx1 = Math.max(bx1, nx); by0 = Math.min(by0, ny); by1 = Math.max(by1, ny);
    }
    const rx0 = (2 * x0) / w - 1, rx1 = (2 * x1) / w - 1, ry0 = 1 - (2 * y1) / h, ry1 = 1 - (2 * y0) / h;
    let k = Math.min((rx1 - rx0) / (bx1 - bx0), (ry1 - ry0) / (by1 - by0));
    const fov = Math.min(70, Math.max(12, (Math.atan(tan / k) * 360) / Math.PI));
    k = tan / Math.tan((fov * Math.PI) / 360);
    point[6] = (rx0 + rx1) / 2 - (k * (bx0 + bx1)) / 2; point[7] = (ry0 + ry1) / 2 - (k * (by0 + by1)) / 2; point[8] = fov;
  }

  // ------------------------------------------------------------------ the film (index.html)
  // Nine points per path. Shots sit at points 0, 1, 6 and 8.
  //   opening  far back and high, through a long lens: the whole machine in one frame.
  //            This point is fitted to the screen when the page is laid out (see fitOpening).
  //   shot 1   low on Elysium, looking at the gate
  //   flight   in through the gate, down the whole tunnel past the crawling exits, out the
  //            far end and round the pool: you take the fast way while your funds take the slow one
  //   shot 2   beyond the pool, looking back up the tunnel: pool on the left, you on the right
  //   shot 3   higher, looking down into the pool
  const FILM = {
    wide: {
      stops: [0, 1, 6, 8],
      path: [
        [-22, 40, 58, -1, 1.5, -25, 0.3, 0, 26],
        [-4.8, 1.8, 10.5, 3.6, 2.3, -9, 0.3, -0.07, 38],
        [0.2, 1.9, -3, 0, 2, -22, 0.12, -0.06, 38],
        [0, 2.1, -30, 0, 2, -52, 0.12, -0.06, 38],
        [1.5, 2.6, -50, -0.5, 2, -58.5, 0.12, -0.06, 38],
        [11, 5.5, -61, -1, 1.6, -57, 0.12, -0.06, 38],
        [6.5, 4.2, -75, -2.6, 1.6, -56, 0.12, -0.06, 38],
        [7.5, 7, -73, -1.6, 1.4, -55, 0.12, -0.04, 38],
        [7.5, 9, -69.5, -0.6, 1.2, -53.5, 0.12, -0.03, 38],
      ],
    },
    tall: {
      stops: [0, 1, 6, 8],
      path: [
        [-22, 40, 58, -1, 1.5, -25, 0, 0.3, 36],
        [-1.9, 2.8, 14, 0.3, 2.5, -10, 0, 0.2, 64],
        [0, 2.0, -3, 0, 2, -22, 0, 0.2, 64],
        [0, 2.1, -30, 0, 2, -52, 0, 0.2, 64],
        [0.5, 3, -52, -1, 2, -58.5, 0, 0.2, 64],
        [8, 8, -66, -1, 1.5, -57, 0, 0.2, 64],
        [-2.3, 6.4, -80.5, -2.3, 4.4, -56, 0, 0.2, 64],
        [0, 11, -77, -1.5, 3, -55, 0, 0.2, 64],
        [1.5, 15, -71, -0.8, 2.4, -54, 0, 0.2, 64],
      ],
    },
  };
  const FILM_FOCUS = ["all", "gate", "pay", "pool"];
  // Scroll progress (0..1) -> shot number (0..3), holding on each shot.
  const HOLDS = [[0, 0.05], [0.17, 0.33], [0.53, 0.69], [0.86, 1]];
  function shotAt(p) {
    for (let i = 0; i < HOLDS.length; i++) {
      if (p <= HOLDS[i][1]) return i === 0 || p >= HOLDS[i][0] ? i : i - 1 + ease((p - HOLDS[i - 1][1]) / (HOLDS[i][0] - HOLDS[i - 1][1]));
    }
    return HOLDS.length - 1;
  }

  function film(root) {
    const run = root.querySelector(".story-run"), pin = root.querySelector(".story-pin"), canvas = root.querySelector(".scene-canvas");
    if (!run || !pin || !canvas) return;
    const scene = mount(canvas, pin);
    if (!scene) return;
    // From here on the section is a tall scroll runway with the scene pinned to the screen.
    root.classList.add("is-live");
    scene.resize();

    const opening = root.querySelector(".story-hero"), rail = root.querySelector(".story-rail"), bar = document.querySelector(".bar");
    const caps = Array.from(root.querySelectorAll(".story-cap")), ticks = Array.from(root.querySelectorAll(".story-rail i"));
    const labels = readLabels(root);
    const STILL = [P * 400 + PAY + 0.75, P * 400 + 2.3, P * 400 + PAY + 0.5, P * 400 + 1.45];  // frozen moments, one per shot
    let shot = 0, prog = 0, visible = true, last = 0, clock = P * 400, active = -2, pinned = false, shown = -1;

    // The opening shot shows the whole machine. Fit it into the free part of the screen:
    // above the headline on a phone, beside it on a wide screen.
    function fitOpening() {
      const w = scene.S.w, h = scene.S.h;
      if (w < 2 || h < 2) return;
      const tall = w / h < 0.9, point = (tall ? FILM.tall : FILM.wide).path[0];
      let x0 = w * 0.1, x1 = w * 0.84, y0 = (bar ? bar.offsetHeight : 0) + 30, y1 = h * 0.9;   // room for the labels too
      if (opening && tall) y1 = opening.offsetTop - 20;
      else if (opening) {
        // right of the widest line of text
        const left = pin.getBoundingClientRect().left, range = document.createRange();
        let right = 0;
        for (const el of opening.children) {
          if (el.tagName === "DIV" && el.lastElementChild) { right = Math.max(right, el.lastElementChild.getBoundingClientRect().right - left); continue; }   // the row of buttons
          range.selectNodeContents(el);                                        // a block of text: measure the lines, not the block
          right = Math.max(right, range.getBoundingClientRect().right - left);
        }
        x0 = right + w * 0.035; x1 = w - Math.max(24, w * 0.04);              // the world is full-bleed; only the text keeps to the frame
      }
      if (x1 - x0 < 80 || y1 - y0 < 80) { x0 = w * 0.06; x1 = w * 0.94; y0 = h * 0.1; y1 = h * 0.9; }
      frameIn(point, BOUNDS, x0, y0, x1, y1, w, h);
    }
    fitOpening();
    window.addEventListener("resize", fitOpening);
    if ("ResizeObserver" in window) new ResizeObserver(fitOpening).observe(pin);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitOpening);   // the headline's size depends on its font

    const progress = () => { const r = run.getBoundingClientRect(), span = r.height - window.innerHeight; return [span > 0 ? clamp01(-r.top / span) : 0, r]; };
    function frame(now) {
      requestAnimationFrame(frame);
      if (!visible || document.hidden) { last = now; return; }
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
      const [p, r] = progress(), target = shotAt(p);
      if (reduce) { shot = Math.round(target); prog = p; }
      else { shot += (target - shot) * (1 - Math.exp(-dt * 2.4)); prog += (p - prog) * (1 - Math.exp(-dt * 4)); }
      clock += dt;
      const t = reduce ? STILL[Math.round(shot)] : clock;

      const nowPinned = r.top <= 0 && r.bottom >= window.innerHeight;
      if (nowPinned !== pinned) { pinned = nowPinned; window.__okysBgSlow = pinned; }  // rest the page background

      // The headline belongs to the opening shot. It leaves as the camera starts to move.
      const hv = 1 - clamp01((prog - 0.012) / 0.055);
      if (opening && Math.abs(hv - shown) > 0.003) {
        shown = hv;
        opening.style.opacity = hv.toFixed(3);
        opening.style.transform = reduce ? "" : "translateY(" + ((hv - 1) * 26).toFixed(1) + "px)";
        opening.classList.toggle("is-off", hv < 0.02);
      }
      const a = shot < 0.5 ? -1 : shot < 1.5 ? 0 : shot < 2.5 ? 1 : 2;
      if (a !== active) {
        active = a;
        caps.forEach((c, i) => c.classList.toggle("on", i === a));
        ticks.forEach((c, i) => c.classList.toggle("on", i === a));
        if (rail) rail.classList.toggle("on", a >= 0);
      }

      const view = viewAt(scene.S.w / scene.S.h < 0.9 ? FILM.tall : FILM.wide, shot, t, FILM_FOCUS);
      if (!reduce) {
        // A slow push in while a shot is held: from 1.1 back to 1.1 forward. Each flight
        // carries it over to the next shot's starting point, so the camera never jumps.
        let push = 1.1;
        for (let i = 0; i < HOLDS.length; i++) {
          const h = HOLDS[i];
          if (prog > h[1]) continue;
          push = prog >= h[0] ? ((prog - h[0]) / (h[1] - h[0]) - 0.5) * 2.2 : lerp(1.1, -1.1, ease((prog - HOLDS[i - 1][1]) / (h[0] - HOLDS[i - 1][1])));
          break;
        }
        const d = dist(view.at, view.eye);
        for (let k = 0; k < 3; k++) view.eye[k] += ((view.at[k] - view.eye[k]) / d) * push * view.far;
      }
      scene.draw(t, dt, setFocus(view, t));
      placeLabels(scene, labels, shot);
    }

    // "How it works" goes to the first step. The steps live inside the pinned scene, so a
    // plain #how jump has nowhere to land: scroll to that step's place on the runway instead.
    const steps = root.querySelector(".story-caps");
    if (steps) steps.removeAttribute("id");
    function toSteps(gently) {
      const r = run.getBoundingClientRect(), span = r.height - window.innerHeight;
      // Set the scroll behaviour through CSS for this one call: every browser understands that.
      const html = document.documentElement, was = html.style.scrollBehavior;
      html.style.scrollBehavior = gently && !reduce ? "smooth" : "auto";
      window.scrollTo(0, r.top + window.scrollY + span * (HOLDS[1][0] + 0.02));
      html.style.scrollBehavior = was;
    }
    document.querySelectorAll('a[href="#how"]').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); toSteps(true); }));
    if (location.hash === "#how") { toSteps(false); window.addEventListener("load", () => toSteps(false)); }

    if ("IntersectionObserver" in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }, { rootMargin: "200px 0px" }).observe(run);
    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------ the route view (app.html)
  // Two shots of the pool: the payout (Exit tab) and, from above, the repayment (Earn tab).
  // Both are fitted to the panel, whatever its shape, when the page is laid out.
  const ROUTE = {
    wide: {                                    // a low band: look across
      stops: [0, 2],
      path: [
        [6.5, 4.2, -75, -2.6, 1.6, -56, 0, 0, 40],
        [7.5, 7, -73, -1.6, 1.4, -55, 0, 0, 40],
        [7.5, 9, -69.5, -0.6, 1.2, -53.5, 0, 0, 40],
      ],
    },
    tall: {                                    // an upright panel: look down, so the scene has height
      stops: [0, 2],
      path: [
        [10, 13, -76, -2.5, 1.8, -56, 0, 0, 40],
        [9, 16, -73, -1.5, 1.5, -55, 0, 0, 40],
        [6, 19, -67, -0.4, 1.2, -54.5, 0, 0, 40],
      ],
    },
  };
  const ROUTE_FOCUS = ["pay", "pool"];

  function routeView(root) {
    const canvas = root.querySelector(".scene-canvas");
    if (!canvas) return;
    const scene = mount(canvas, root);
    if (!scene) return;
    root.classList.add("is-live");
    if (root.parentElement) root.parentElement.classList.add("has-view");
    scene.resize();

    const labels = readLabels(root), keys = Array.from(root.querySelectorAll("[data-act]")), key = root.querySelector(".view-key");
    let rig = ROUTE.wide;
    function fit() {
      const w = scene.S.w, h = scene.S.h;
      if (w < 2 || h < 2) return;
      rig = w / h < 1 ? ROUTE.tall : ROUTE.wide;
      const p = rig.path;
      const x0 = w * 0.08, x1 = w * 0.92, y0 = Math.min(56, h * 0.12), y1 = (key ? key.offsetTop : h * 0.8) - 16;
      frameIn(p[0], PAY_BOUNDS, x0, y0, x1, y1, w, h);
      frameIn(p[2], REPAY_BOUNDS, x0, y0, x1, y1, w, h);
      for (let k = 6; k < 9; k++) p[1][k] = (p[0][k] + p[2][k]) / 2;
    }
    fit();
    window.addEventListener("resize", fit);
    if ("ResizeObserver" in window) new ResizeObserver(fit).observe(root);
    const STILL = [P * 400 + PAY + 0.5, P * 400 + 1.45];
    let want = 0, shot = 0, visible = true, last = 0, clock = P * 400;
    window.addEventListener("okys:tab", (e) => {
      want = e.detail === "earn" ? 1 : 0;
      keys.forEach((k) => k.classList.toggle("on", Number(k.dataset.act) === want));
    });

    function frame(now) {
      requestAnimationFrame(frame);
      if (!visible || document.hidden || scene.S.w < 2) { last = now; shot = want; return; }   // out of sight: no flight to catch up on
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
      shot = reduce ? want : shot + (want - shot) * (1 - Math.exp(-dt * 2.2));
      clock += dt;
      const t = reduce ? STILL[want] : clock;
      const view = viewAt(rig, shot, t, ROUTE_FOCUS);
      scene.draw(t, dt, setFocus(view, t));
      placeLabels(scene, labels, shot);
    }
    if ("IntersectionObserver" in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }, { rootMargin: "100px 0px" }).observe(root);
    requestAnimationFrame(frame);
  }

  window.OkysScene = { FILM, ROUTE, HOLDS };                                   // open to tuning from the console
  const filmRoot = document.getElementById("film"), viewRoot = document.getElementById("view");
  if (filmRoot) film(filmRoot);
  if (viewRoot) routeView(viewRoot);
})();
