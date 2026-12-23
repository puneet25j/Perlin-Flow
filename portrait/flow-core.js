/* Perlin flow portrait engine: image -> tone + flow field -> evenly spaced streamlines. No DOM. */
const FlowCore = (() => {
  const S = 920, K = S / 460;

  const DEFAULTS = {
    seed: 7, turns: 1.25, noiseScale: 3, noiseDetail: 0.3, edgeMix: 0.85,
    sharpen: 1.8, dmin: 1.25, dmax: 7, gamma: 1.2, removeBg: true, bgThr: 0.69,
    wmin: 0.26, wmax: 1.5,
    // fixed tuning
    clahe: 3.0, claheMix: 0.85, blur: 0.6, sharpR: 1.6, toneLo: 0.1, toneHi: 0.8,
    cutoff: 0.9, hilite: 0.87, step: 1.3, maxSteps: 1600, minLen: 24,
    etR1: 1.6, etR2: 3.0, etPct: 88,
  };

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- filters (scipy "reflect" edges) ----------
  function reflectIndex(n, r) {
    const idx = new Int32Array(n + 2 * r + 1);
    for (let j = -r; j <= n + r; j++) {
      let k = j;
      while (k < 0 || k >= n) { if (k < 0) k = -k - 1; if (k >= n) k = 2 * n - k - 1; }
      idx[j + r] = k;
    }
    return idx;
  }
  function gaussKernel(sigma) {
    const r = Math.max(1, Math.floor(4 * sigma + 0.5));
    const k = new Float32Array(2 * r + 1); let s = 0;
    for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k[i + r] = v; s += v; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    return k;
  }
  function convH(src, dst, k) {
    const r = (k.length - 1) >> 1, idx = reflectIndex(S, r), n = k.length;
    for (let y = 0; y < S; y++) {
      const o = y * S;
      for (let x = 0; x < S; x++) {
        let s = 0;
        for (let j = 0; j < n; j++) s += k[j] * src[o + idx[x + j]];
        dst[o + x] = s;
      }
    }
  }
  function convV(src, dst, k) {
    const r = (k.length - 1) >> 1, idx = reflectIndex(S, r), n = k.length;
    for (let y = 0; y < S; y++) {
      const o = y * S;
      for (let x = 0; x < S; x++) dst[o + x] = 0;
      for (let j = 0; j < n; j++) {
        const w = k[j], row = idx[y + j] * S;
        for (let x = 0; x < S; x++) dst[o + x] += w * src[row + x];
      }
    }
  }
  function boxH(src, dst, r) {
    const idx = reflectIndex(S, r), n = 2 * r + 1;
    for (let y = 0; y < S; y++) {
      const o = y * S; let s = 0;
      for (let j = 0; j < n; j++) s += src[o + idx[j]];
      for (let x = 0; x < S; x++) {
        dst[o + x] = s / n;
        s += src[o + idx[x + n]] - src[o + idx[x]];
      }
    }
  }
  function boxV(src, dst, r) {
    const idx = reflectIndex(S, r), n = 2 * r + 1, acc = new Float64Array(S);
    for (let j = 0; j < n; j++) { const row = idx[j] * S; for (let x = 0; x < S; x++) acc[x] += src[row + x]; }
    for (let y = 0; y < S; y++) {
      const o = y * S, add = idx[y + n] * S, sub = idx[y] * S;
      for (let x = 0; x < S; x++) { dst[o + x] = acc[x] / n; acc[x] += src[add + x] - src[sub + x]; }
    }
  }
  function boxesForGauss(sigma, n) {
    const wIdeal = Math.sqrt((12 * sigma * sigma / n) + 1);
    let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
    const wu = wl + 2;
    const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
    const m = Math.round(mIdeal), sizes = [];
    for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
    return sizes;
  }
  function gaussian(src, sigma) {
    const a = new Float32Array(src.length), b = new Float32Array(src.length);
    if (sigma <= 0) { a.set(src); return a; }
    if (sigma < 2.5) {
      const k = gaussKernel(sigma);
      convH(src, b, k); convV(b, a, k); return a;
    }
    let cur = src;
    for (const size of boxesForGauss(sigma, 3)) {
      const r = (size - 1) >> 1;
      boxH(cur, b, r); boxV(b, a, r); cur = a.slice();
    }
    return cur;
  }

  // ---------- CLAHE (OpenCV-style) ----------
  function clahe(gray, clip, tiles) {
    const tw = S / tiles, luts = [];
    for (let ty = 0; ty < tiles; ty++) for (let tx = 0; tx < tiles; tx++) {
      const x0 = Math.round(tx * tw), x1 = Math.round((tx + 1) * tw);
      const y0 = Math.round(ty * tw), y1 = Math.round((ty + 1) * tw);
      const h = new Int32Array(256), area = (x1 - x0) * (y1 - y0);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) h[gray[y * S + x] | 0]++;
      const limit = Math.max(1, Math.floor(clip * area / 256));
      let excess = 0;
      for (let i = 0; i < 256; i++) if (h[i] > limit) { excess += h[i] - limit; h[i] = limit; }
      const add = Math.floor(excess / 256); let resid = excess - add * 256;
      for (let i = 0; i < 256; i++) h[i] += add;
      if (resid > 0) { const stepR = Math.max(1, Math.floor(256 / resid)); for (let i = 0; i < 256 && resid > 0; i += stepR, resid--) h[i]++; }
      const lut = new Float32Array(256); let c = 0;
      for (let i = 0; i < 256; i++) { c += h[i]; lut[i] = Math.min(255, Math.round(c * 255 / area)); }
      luts.push(lut);
    }
    const out = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      const tyf = y / tw - 0.5; let ty1 = Math.floor(tyf); const fy = tyf - ty1;
      let ty2 = ty1 + 1; ty1 = Math.max(0, Math.min(tiles - 1, ty1)); ty2 = Math.max(0, Math.min(tiles - 1, ty2));
      for (let x = 0; x < S; x++) {
        const txf = x / tw - 0.5; let tx1 = Math.floor(txf); const fx = txf - tx1;
        let tx2 = tx1 + 1; tx1 = Math.max(0, Math.min(tiles - 1, tx1)); tx2 = Math.max(0, Math.min(tiles - 1, tx2));
        const v = gray[y * S + x] | 0;
        const a = luts[ty1 * tiles + tx1][v], b = luts[ty1 * tiles + tx2][v];
        const c2 = luts[ty2 * tiles + tx1][v], d = luts[ty2 * tiles + tx2][v];
        out[y * S + x] = (a * (1 - fx) + b * fx) * (1 - fy) + (c2 * (1 - fx) + d * fx) * fy;
      }
    }
    return out;
  }

  // ---------- binary morphology via exact L1 distance ----------
  function distL1(on) {
    const INF = 1e9, d = new Float32Array(S * S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x;
      if (on[i]) { d[i] = 0; continue; }
      let v = INF;
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) v = Math.min(v, d[i - S] + 1);
      d[i] = v;
    }
    for (let y = S - 1; y >= 0; y--) for (let x = S - 1; x >= 0; x--) {
      const i = y * S + x; let v = d[i];
      if (x < S - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < S - 1) v = Math.min(v, d[i + S] + 1);
      d[i] = v;
    }
    return d;
  }
  const dilate = (m, n) => { const d = distL1(m), o = new Uint8Array(S * S); for (let i = 0; i < o.length; i++) o[i] = d[i] <= n ? 1 : 0; return o; };
  const erode = (m, n) => { const inv = new Uint8Array(S * S); for (let i = 0; i < inv.length; i++) inv[i] = m[i] ? 0 : 1; const d = distL1(inv), o = new Uint8Array(S * S); for (let i = 0; i < o.length; i++) o[i] = d[i] > n ? 1 : 0; return o; };
  function borderConnected(m) {
    const out = new Uint8Array(S * S), q = new Int32Array(S * S); let qh = 0, qt = 0;
    const push = (i) => { if (m[i] && !out[i]) { out[i] = 1; q[qt++] = i; } };
    for (let x = 0; x < S; x++) { push(x); push((S - 1) * S + x); }
    for (let y = 0; y < S; y++) { push(y * S); push(y * S + S - 1); }
    while (qh < qt) {
      const i = q[qh++], x = i % S, y = (i / S) | 0;
      if (x > 0) push(i - 1); if (x < S - 1) push(i + 1);
      if (y > 0) push(i - S); if (y < S - 1) push(i + S);
    }
    return out;
  }

  // ---------- stage 1: image ----------
  function prepare(rgba) {
    // transparent pixels (a cut-out PNG/WebP) sit on light grey and become an exact background mask
    const n = S * S, raw = new Float32Array(n), alpha = new Float32Array(n);
    let clear = 0;
    for (let i = 0; i < n; i++) {
      const a = rgba[i * 4 + 3] / 255; alpha[i] = a; if (a < 0.98) clear++;
      const lum = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
      raw[i] = Math.round(lum * a + 234 * (1 - a));
    }
    const hasAlpha = clear > n * 0.01;
    const graw = new Float32Array(n);
    for (let i = 0; i < n; i++) graw[i] = raw[i] / 255;
    // contour tangents from the structure tensor (independent of settings)
    const cl = clahe(raw, DEFAULTS.clahe, 6), g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = (DEFAULTS.claheMix * cl[i] + (1 - DEFAULTS.claheMix) * raw[i]) / 255;
    const gsm = gaussian(g, DEFAULTS.etR1 * K);
    const gx = new Float32Array(n), gy = new Float32Array(n);
    const at = (x, y) => gsm[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const dx = (yy) => at(x + 1, yy) - at(x - 1, yy);
      const dy = (xx) => at(xx, y + 1) - at(xx, y - 1);
      gx[y * S + x] = dx(y - 1) + 2 * dx(y) + dx(y + 1);
      gy[y * S + x] = dy(x - 1) + 2 * dy(x) + dy(x + 1);
    }
    const pxx = new Float32Array(n), pyy = new Float32Array(n), pxy = new Float32Array(n);
    for (let i = 0; i < n; i++) { pxx[i] = gx[i] * gx[i]; pyy[i] = gy[i] * gy[i]; pxy[i] = gx[i] * gy[i]; }
    const r2 = DEFAULTS.etR2 * K;
    const Jxx = gaussian(pxx, r2), Jyy = gaussian(pyy, r2), Jxy = gaussian(pxy, r2);
    const tx = new Float32Array(n), ty = new Float32Array(n), ew = new Float32Array(n), mag = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const phi = 0.5 * Math.atan2(2 * Jxy[i], Jxx[i] - Jyy[i]);
      tx[i] = -Math.sin(phi); ty[i] = Math.cos(phi);
      mag[i] = Math.sqrt((Jxx[i] - Jyy[i]) ** 2 + 4 * Jxy[i] ** 2);
    }
    const sample = new Float32Array(Math.ceil(n / 4));
    for (let i = 0, j = 0; i < n; i += 4, j++) sample[j] = mag[i];
    sample.sort();
    const pct = sample[Math.floor(DEFAULTS.etPct / 100 * (sample.length - 1))] || 1e-9;
    for (let i = 0; i < n; i++) {
      const coh = mag[i] / (Jxx[i] + Jyy[i] + 1e-9);
      ew[i] = Math.pow(Math.min(1, mag[i] / pct), 0.8) * Math.min(1, coh * 1.4);
    }
    // background statistics
    const sm = gaussian(graw, 2 * K), m1 = gaussian(graw, 3 * K);
    const sq = new Float32Array(n); for (let i = 0; i < n; i++) sq[i] = graw[i] * graw[i];
    const m2 = gaussian(sq, 3 * K), std = new Float32Array(n);
    for (let i = 0; i < n; i++) std[i] = Math.sqrt(Math.max(0, m2[i] - m1[i] * m1[i]));
    const hiBlur = gaussian(graw, 1 * K);
    return { raw, graw, g, tx, ty, ew, sm, std, hiBlur, alpha, hasAlpha };
  }

  // ---------- stage 2: tone ----------
  function tone(base, P) {
    const n = S * S;
    let gs = gaussian(base.g, P.blur * K);
    if (P.sharpen > 0) {
      const b = gaussian(gs, P.sharpR * K);
      for (let i = 0; i < n; i++) gs[i] += P.sharpen * (gs[i] - b[i]);
    }
    let t = new Float32Array(n);
    for (let i = 0; i < n; i++) t[i] = Math.min(1, Math.max(0, (gs[i] - P.toneLo) / (P.toneHi - P.toneLo)));
    if (P.removeBg && base.hasAlpha) {
      for (let i = 0; i < n; i++) {
        const a = base.alpha[i];
        t[i] = (a < 0.5 || base.hiBlur[i] > P.hilite) ? 1 : t[i] * a + (1 - a);
      }
      t = gaussian(t, 0.6 * K);
    } else if (P.removeBg) {
      let cand = new Uint8Array(n);
      for (let i = 0; i < n; i++) cand[i] = base.sm[i] > P.bgThr && base.std[i] < 0.035 ? 1 : 0;
      const k1 = Math.round(K);
      cand = dilate(erode(cand, k1), k1);
      let bg = borderConnected(cand);
      const k2 = Math.round(2 * K);
      bg = erode(dilate(bg, k2), k2);
      const grow = dilate(bg, Math.round(4 * K));
      for (let i = 0; i < n; i++) {
        if (grow[i] && base.sm[i] > 0.62) bg[i] = 1;
        if (bg[i] || base.hiBlur[i] > P.hilite) t[i] = 1;
      }
      t = gaussian(t, 0.6 * K);
    }
    return t;
  }

  // ---------- stage 3: flow field ----------
  function perlinLayer(res, rand) {
    const grad = new Float32Array((res + 1) * (res + 1) * 2);
    for (let i = 0; i < (res + 1) * (res + 1); i++) { const a = 2 * Math.PI * rand(); grad[i * 2] = Math.cos(a); grad[i * 2 + 1] = Math.sin(a); }
    return (u, v) => {
      const ix = Math.floor(u), iy = Math.floor(v), fx = u - ix, fy = v - iy;
      const dot = (oy, ox) => { const gi = ((iy + oy) * (res + 1) + (ix + ox)) * 2; return grad[gi] * (fx - ox) + grad[gi + 1] * (fy - oy); };
      const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
      const u2 = fade(fx), v2 = fade(fy);
      const a = dot(0, 0) * (1 - u2) + dot(0, 1) * u2;
      const b = dot(1, 0) * (1 - u2) + dot(1, 1) * u2;
      return a * (1 - v2) + b * v2;
    };
  }
  function field(base, P) {
    const n = S * S, rand = mulberry32(P.seed >>> 0);
    const r1 = Math.max(1, Math.round(P.noiseScale)), r2 = r1 * 2;
    const L1 = perlinLayer(r1, rand), L2 = perlinLayer(r2, rand);
    const noise = new Float32Array(n); let mx = 1e-9;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const val = L1(u * r1, v * r1) + P.noiseDetail * L2(u * r2, v * r2);
      noise[y * S + x] = val; mx = Math.max(mx, Math.abs(val));
    }
    const vx = new Float32Array(n), vy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const th = noise[i] / mx * Math.PI * 2 * P.turns;
      let ax = Math.cos(th), ay = Math.sin(th);
      if (P.edgeMix > 0) {
        const w = base.ew[i] * P.edgeMix;
        let tx = base.tx[i], ty = base.ty[i];
        if (tx * ax + ty * ay < 0) { tx = -tx; ty = -ty; }
        ax = (1 - w) * ax + w * tx; ay = (1 - w) * ay + w * ty;
        const nr = Math.hypot(ax, ay) + 1e-9; ax /= nr; ay /= nr;
      }
      vx[i] = ax; vy[i] = ay;
    }
    return { vx, vy };
  }

  // ---------- stage 4: evenly spaced streamlines ----------
  function bil(a, x, y) {
    x = Math.min(Math.max(x, 0), S - 1.001); y = Math.min(Math.max(y, 0), S - 1.001);
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * S + x0;
    return a[i] * (1 - fx) * (1 - fy) + a[i + 1] * fx * (1 - fy) + a[i + S] * (1 - fx) * fy + a[i + S + 1] * fx * fy;
  }

  function createTracer(toneMap, fld, P) {
    const CELL = 2 * K, GW = Math.floor(S / CELL) + 2;
    const cells = Array.from({ length: GW * GW }, () => []);
    const step = P.step;
    const dsep = (t) => P.dmin + (P.dmax - P.dmin) * Math.pow(t, P.gamma);
    const inside = (x, y) => x >= 1 && x < S - 1 && y >= 1 && y < S - 1;
    const dir = (x, y) => { const a = bil(fld.vx, x, y), b = bil(fld.vy, x, y), n = Math.hypot(a, b) + 1e-9; return [a / n, b / n]; };
    const cellOf = (x, y) => ((y / CELL) | 0) * GW + ((x / CELL) | 0);

    function ok(x, y, d, lid, idx) {
      const cx = (x / CELL) | 0, cy = (y / CELL) | 0, r = ((d / CELL) | 0) + 1, d2 = d * d;
      const win = ((2.2 * d / step) | 0) + 3;
      const y0 = Math.max(cy - r, 0), y1 = Math.min(cy + r + 1, GW), x0 = Math.max(cx - r, 0), x1 = Math.min(cx + r + 1, GW);
      for (let gy = y0; gy < y1; gy++) {
        const row = gy * GW;
        for (let gx = x0; gx < x1; gx++) {
          const c = cells[row + gx];
          for (let k = 0; k < c.length; k += 4) {
            if (c[k + 2] === lid && Math.abs(c[k + 3] - idx) < win) continue;
            const ddx = c[k] - x, ddy = c[k + 1] - y;
            if (ddx * ddx + ddy * ddy < d2) return false;
          }
        }
      }
      return true;
    }

    let lid = 0;
    function trySeed(x, y) {
      if (!inside(x, y)) return null;
      const t0 = bil(toneMap, x, y);
      if (t0 > P.cutoff) return null;
      if (!ok(x, y, dsep(t0), -1, 0)) return null;
      lid++;
      const added = [];
      const add = (px, py, idx) => { const ci = cellOf(px, py); cells[ci].push(px, py, lid, idx); added.push(ci); };
      add(x, y, 0);
      const fwd = [], bwd = [];
      for (const [sgn, store] of [[1, fwd], [-1, bwd]]) {
        let cx = x, cy = y, idx = 0;
        for (let s = 0; s < P.maxSteps; s++) {
          const [ax, ay] = dir(cx, cy);
          const mx = cx + sgn * ax * step * 0.5, my = cy + sgn * ay * step * 0.5;
          if (!inside(mx, my)) break;
          const [bx, by] = dir(mx, my);
          const nx = cx + sgn * bx * step, ny = cy + sgn * by * step;
          if (!inside(nx, ny)) break;
          const t = bil(toneMap, nx, ny);
          if (t > P.cutoff) break;
          idx += sgn;
          if (!ok(nx, ny, 0.55 * dsep(t), lid, idx)) break;
          store.push(nx, ny, t);
          add(nx, ny, idx);
          cx = nx; cy = ny;
        }
      }
      const count = fwd.length / 3 + bwd.length / 3 + 1;
      if (count * step < P.minLen) {
        for (let i = added.length - 1; i >= 0; i--) cells[added[i]].length -= 4;
        lid--; // id unused; safe because its points are gone
        return null;
      }
      const pts = new Float32Array(count * 3); let o = 0;
      for (let i = bwd.length - 3; i >= 0; i -= 3) { pts[o++] = bwd[i]; pts[o++] = bwd[i + 1]; pts[o++] = bwd[i + 2]; }
      pts[o++] = x; pts[o++] = y; pts[o++] = t0;
      for (let i = 0; i < fwd.length; i += 3) { pts[o++] = fwd[i]; pts[o++] = fwd[i + 1]; pts[o++] = fwd[i + 2]; }
      return pts;
    }

    // seed candidates: jittered grid, shuffled
    const rand = mulberry32((P.seed ^ 0x9e3779b9) >>> 0);
    const gstep = Math.max(1, (2 * K) | 0), cand = [];
    for (let y = 0; y < S; y += gstep) for (let x = 0; x < S; x += gstep) cand.push(x + rand(), y + rand());
    for (let i = cand.length / 2 - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      let t = cand[2 * i]; cand[2 * i] = cand[2 * j]; cand[2 * j] = t;
      t = cand[2 * i + 1]; cand[2 * i + 1] = cand[2 * j + 1]; cand[2 * j + 1] = t;
    }
    let ci = 0; const queue = []; let done = false;

    // run until deadline (ms timestamp from now()), returns newly accepted lines
    function run(deadline, now) {
      const out = [];
      while (!done && now() < deadline) {
        if (queue.length) {
          const pts = queue.pop();
          for (let k = 0; k < pts.length / 3; k += 3) {
            const x = pts[k * 3], y = pts[k * 3 + 1];
            const [ax, ay] = dir(x, y);
            const d = dsep(bil(toneMap, x, y));
            for (const s of [1, -1]) {
              const nl = trySeed(x - s * ay * d, y + s * ax * d);
              if (nl) { queue.push(nl); out.push(nl); }
            }
          }
        } else {
          let found = false;
          while (ci < cand.length) {
            const x = cand[ci], y = cand[ci + 1]; ci += 2;
            const nl = trySeed(x, y);
            if (nl) { queue.push(nl); out.push(nl); found = true; break; }
          }
          if (!found) done = true;
        }
      }
      return { lines: out, done };
    }
    return { run };
  }

  // ---------- output helpers ----------
  const BUCKET = 0.06;
  const qWidth = (v) => Math.round(v / BUCKET) * BUCKET;
  // stroke width at every point: darker tone -> heavier line, smoothed so widths don't flicker
  function strokeWidths(pts, P) {
    const n = pts.length / 3, w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = P.wmin + (P.wmax - P.wmin) * Math.pow(1 - pts[i * 3 + 2], 1.6);
    if (n <= 9) return w;
    const ws = new Float32Array(n); // uniform filter, size 9, nearest edges
    for (let i = 0; i < n; i++) { let s = 0; for (let j = -4; j <= 4; j++) s += w[Math.min(n - 1, Math.max(0, i + j))]; ws[i] = s / 9; }
    return ws;
  }
  function chunks(pts, P) {
    const n = pts.length / 3, out = [], ws = strokeWidths(pts, P), q = qWidth;
    let start = 0;
    for (let i = 1; i <= n; i++) {
      if (i === n || q(ws[i]) !== q(ws[start])) {
        const end = Math.min(i, n - 1);
        if (end > start) out.push({ w: q(ws[start]), a: start, b: end });
        start = i;
      }
    }
    return out;
  }


  // ---------- reveal: the portrait draws itself, from a blank sheet to the finished drawing ----------
  // Every stroke grows from its start to its end, in the direction of the flow. Strokes start
  // at staggered times, in the chosen order, and all finish when the animation time t reaches 1.
  // A stroke's progress depends only on t, so any moment can be drawn directly.
  function prepareReveal(lines, P) {
    return lines.map((pts) => {
      const n = pts.length / 3, cum = new Float32Array(n);
      let tone = 0, mx = 0, my = 0;
      for (let i = 0; i < n; i++) {
        if (i) cum[i] = cum[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 1] - pts[i * 3 - 2]);
        tone += pts[i * 3 + 2]; mx += pts[i * 3]; my += pts[i * 3 + 1];
      }
      return { pts, cum, w: strokeWidths(pts, P), len: cum[n - 1], tone: tone / n, mx: mx / n, my: my / n, start: 0, span: 1 };
    });
  }

  // order: "dark" (darkest strokes first, like a photo developing), "centre" (outward from the
  // middle of the portrait), "top" (top to bottom) or "random". stagger 0 = all strokes grow
  // together over the whole animation; 1 = they follow one another.
  function setRevealOrder(strokes, order, stagger, seed) {
    const rand = mulberry32(((seed + 7) * 2246822519) >>> 0);
    const key = (st) => order === "dark" ? st.tone
      : order === "centre" ? Math.hypot(st.mx - S / 2, st.my - S * 0.42)
      : order === "top" ? st.my : 0;
    const keyed = strokes.map((st) => [order === "random" ? rand() : key(st) + rand() * 1e-6, st]);
    keyed.sort((a, b) => a[0] - b[0]);
    const span = 1 - 0.9 * Math.min(1, Math.max(0, stagger)), room = 1 - span, n = keyed.length;
    keyed.forEach(([, st], i) => {
      const jitter = (rand() - 0.5) * 0.08;
      st.span = span;
      st.start = Math.min(room, Math.max(0, (n > 1 ? i / (n - 1) : 0) * room + jitter * room));
    });
  }

  function revealProgress(st, t) {
    const q = Math.min(1, Math.max(0, (t - st.start) / st.span));
    return q * q * (3 - 2 * q);   // ease in and out
  }

  // Calls emit(width, pts, ax, ay, i0, i1, bx, by) for every piece of stroke drawn between
  // times t0 and t1: a polyline from (ax,ay) through points i0..i1 to (bx,by), split where the
  // stroke's width changes. Drawing these pieces frame after frame builds the full drawing.
  function revealPieces(strokes, t0, t1, emit) {
    for (const st of strokes) {
      const L = st.len;
      if (L < 0.5) continue;
      const a = revealProgress(st, t0) * L, b = revealProgress(st, t1) * L;
      if (b - a < 1e-3) continue;
      const { pts, cum, w } = st, n = cum.length;
      let lo = 0, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > a) hi = mid; else lo = mid + 1; }
      const i0 = Math.max(1, lo);                      // a lies on segment i0-1 .. i0
      let e = i0; while (e < n - 1 && cum[e] < b) e++; // b lies on segment e-1 .. e
      const ta = (a - cum[i0 - 1]) / Math.max(1e-6, cum[i0] - cum[i0 - 1]);
      let sx = pts[i0 * 3 - 3] + (pts[i0 * 3] - pts[i0 * 3 - 3]) * ta, sy = pts[i0 * 3 - 2] + (pts[i0 * 3 + 1] - pts[i0 * 3 - 2]) * ta;
      const tb = (b - cum[e - 1]) / Math.max(1e-6, cum[e] - cum[e - 1]);
      const bx = pts[e * 3 - 3] + (pts[e * 3] - pts[e * 3 - 3]) * tb, by = pts[e * 3 - 2] + (pts[e * 3 + 1] - pts[e * 3 - 2]) * tb;
      let runW = qWidth(w[i0 - 1]), first = i0;
      for (let i = i0; i < e; i++) {
        const wi = qWidth(w[i]);
        if (wi !== runW) {                             // width changes at point i: end this piece there
          emit(runW, pts, sx, sy, first, i - 1, pts[i * 3], pts[i * 3 + 1]);
          sx = pts[i * 3]; sy = pts[i * 3 + 1]; runW = wi; first = i + 1;
        }
      }
      emit(runW, pts, sx, sy, first, e - 1, bx, by);
    }
  }

  function rdp(xy, eps) { // xy: array of [x,y]
    if (xy.length < 3) return xy;
    const keep = new Uint8Array(xy.length); keep[0] = keep[xy.length - 1] = 1;
    const stack = [[0, xy.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = xy[a], [bx, by] = xy[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
      let best = -1, bi = -1;
      for (let i = a + 1; i < b; i++) {
        const d = L === 0 ? Math.hypot(xy[i][0] - ax, xy[i][1] - ay) : Math.abs(dx * (xy[i][1] - ay) - dy * (xy[i][0] - ax)) / L;
        if (d > best) { best = d; bi = i; }
      }
      if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
    }
    return xy.filter((_, i) => keep[i]);
  }

  function fmt(v) {
    v = Math.round(v * 10) / 10;
    if (v === 0) return "0";
    let s = v.toFixed(1).replace(/\.0$/, "");
    if (s.startsWith("0.")) s = s.slice(1); else if (s.startsWith("-0.")) s = "-" + s.slice(2);
    return s;
  }

  function toSVG(lines, P, ink, paper) {
    const buckets = new Map();
    for (const pts of lines) {
      for (const c of chunks(pts, P)) {
        const xy = [];
        for (let i = c.a; i <= c.b; i++) xy.push([pts[i * 3], pts[i * 3 + 1]]);
        const s = rdp(xy, 0.18 * K);
        let px = Math.round(s[0][0] * 10) / 10, py = Math.round(s[0][1] * 10) / 10;
        let d = "M" + fmt(px) + " " + fmt(py) + "l";
        const rel = [];
        for (let i = 1; i < s.length; i++) {
          const nx = Math.round(s[i][0] * 10) / 10, ny = Math.round(s[i][1] * 10) / 10;
          rel.push(fmt(nx - px) + " " + fmt(ny - py)); px = nx; py = ny;
        }
        d += rel.join(" ");
        const key = c.w.toFixed(2);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(d);
      }
    }
    const keys = [...buckets.keys()].sort((a, b) => parseFloat(a) - parseFloat(b));
    const paths = keys.map((k) => `<path stroke-width="${k}" d="${buckets.get(k).join("")}"/>`).join("\n");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="460" height="460">\n<rect width="${S}" height="${S}" fill="${paper}"/>\n<g fill="none" stroke="${ink}" stroke-linecap="round" stroke-linejoin="round">\n${paths}\n</g>\n</svg>\n`;
  }

  // The same build-up as an SVG that animates by itself (CSS inside the file, so it also plays
  // in an <img> or a GitHub README). Each stroke is split where its width changes; every piece
  // is its own path with pathLength="1", drawn in by animating stroke-dashoffset from 1 to 0.
  // A piece starts when the growing stroke reaches it and ends when the stroke passes its end,
  // following the same eased timing as the page. It plays once and stays on the finished
  // drawing, and shows the finished drawing straight away when motion is reduced.
  function toAnimatedSVG(strokes, P, ink, paper, duration, widthTol = 0.12) {
    const D = Math.max(0.1, duration);
    const invEase = (y) => 0.5 - Math.sin(Math.asin(1 - 2 * Math.min(1, Math.max(0, y))) / 3); // inverse of q*q*(3-2q)
    const timeAt = (st, s) => (st.start + st.span * invEase(st.len > 0 ? s / st.len : 1)) * D;
    const DQ = 0.04, UQ = 0.02;
    const used = { w: new Map(), d: new Set(), u: new Set() };
    const out = [];
    for (const st of strokes) {
      const { pts, cum, w } = st, n = cum.length;
      if (n < 2 || st.len < 0.5) continue;
      // split only where the width has drifted more than widthTol within a piece; each piece
      // gets its own average width, so the overall darkness matches the still drawing
      let a = 0, lo = w[0], hi = w[0];
      for (let i = 1; i <= n; i++) {
        if (i < n) {
          const nlo = Math.min(lo, w[i]), nhi = Math.max(hi, w[i]);
          if (nhi - nlo <= widthTol) { lo = nlo; hi = nhi; continue; }
        }
        const b = Math.min(i, n - 1);
        if (b > a) {
          const xy = [];
          for (let k = a; k <= b; k++) xy.push([pts[k * 3], pts[k * 3 + 1]]);
          const sp = rdp(xy, 0.18 * K);
          let px = Math.round(sp[0][0] * 10) / 10, py = Math.round(sp[0][1] * 10) / 10;
          const rel = [];
          for (let k = 1; k < sp.length; k++) {
            const nx = Math.round(sp[k][0] * 10) / 10, ny = Math.round(sp[k][1] * 10) / 10;
            rel.push(fmt(nx - px) + " " + fmt(ny - py)); px = nx; py = ny;
          }
          const t0 = timeAt(st, cum[a]), t1 = timeAt(st, cum[b]);
          const di = Math.round(t0 / DQ), ui = Math.max(1, Math.round((t1 - t0) / UQ));
          let ws = 0, wl = 0;
          for (let k = a; k < b; k++) { const seg = cum[k + 1] - cum[k]; ws += (w[k] + w[k + 1]) / 2 * seg; wl += seg; }
          const wv = (Math.round((wl > 0 ? ws / wl : w[a]) * 50) / 50).toFixed(2);
          if (!used.w.has(wv)) used.w.set(wv, used.w.size);
          used.d.add(di); used.u.add(ui);
          out.push(`<path class="w${used.w.get(wv)} d${di} u${ui}" pathLength="1" d="M${fmt(sp[0][0])} ${fmt(sp[0][1])}l${rel.join(" ")}"/>`);
        }
        a = i; if (i < n) lo = hi = w[i];
      }
    }
    const css = [
      `path{fill:none;stroke:${ink};stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1 2;animation:grow 1s linear both}`,
      `@keyframes grow{from{stroke-dashoffset:1.01}to{stroke-dashoffset:0}}`,
      ...[...used.w].map(([wv, i]) => `.w${i}{stroke-width:${wv.replace(/^0\./, ".")}}`),
      ...[...used.d].sort((x, y) => x - y).map((i) => `.d${i}{animation-delay:${(i * DQ).toFixed(2).replace(/^0\./, ".")}s}`),
      ...[...used.u].sort((x, y) => x - y).map((i) => `.u${i}{animation-duration:${(i * UQ).toFixed(2).replace(/^0\./, ".")}s}`),
      `@media (prefers-reduced-motion:reduce){path{animation:none}}`,
    ].join("\n");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="460" height="460">\n<style>\n${css}\n</style>\n<rect width="${S}" height="${S}" fill="${paper}"/>\n${out.join("\n")}\n</svg>\n`;
  }

  return { S, K, DEFAULTS, prepare, tone, field, createTracer, chunks, strokeWidths, prepareReveal, setRevealOrder, revealProgress, revealPieces, toSVG, toAnimatedSVG };
})();
if (typeof module !== "undefined") module.exports = FlowCore;
