/* Page logic: photo input, controls, drawing loop, export. Needs flow-core.js and sample-photo.js. */
(() => {
  const C = FlowCore, S = C.S;
  const $ = (id) => document.getElementById(id);
  const REVEAL_DEFAULTS = { duration: 4, stagger: 0.6, hold: 2 };
  const P = { ...C.DEFAULTS, ...REVEAL_DEFAULTS };
  const PRESETS = { paper: ["#161616", "#f3efe6"], night: ["#ebe6da", "#15171b"], cobalt: ["#1f3fb8", "#f2f3ef"], sepia: ["#3d2717", "#ede1c9"], coral: ["#e06c75", "#282c34"] };
  let ink = PRESETS.paper[0], paper = PRESETS.paper[1];

  const canvas = $("art"), ctx = canvas.getContext("2d");
  const CW = canvas.width, SC = CW / S;
  const nf = new Intl.NumberFormat("en-US");
  const reduceMotion = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion) $("animate").checked = false;

  let base = null, toneMap = null, fld = null, lines = [], strokes = [];
  let anim = null, recording = false, lastGif = null;   // anim: the build-up animation while it plays
  const makeCanvas = (size) => Object.assign(document.createElement("canvas"), { width: size, height: size });
  let runId = 0, busy = false, inkDirty = false, photoName = "the sample image", objectUrl = null;
  const dirty = { tone: true, field: true };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  // ---------- toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
  }

  // ---------- drawing ----------
  function paintPaperOn(c) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = paper; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  }
  function paintPaper() { paintPaperOn(ctx); $("sheet").style.setProperty("--paper", paper); }
  function drawStrokes(c, ls, alpha) {
    const sc = c.canvas.width / S;
    c.setTransform(sc, 0, 0, sc, 0, 0);
    c.globalAlpha = alpha; c.strokeStyle = ink; c.lineCap = "round"; c.lineJoin = "round";
    for (const pts of ls) {
      for (const ch of C.chunks(pts, P)) {
        c.lineWidth = ch.w;
        c.beginPath();
        c.moveTo(pts[ch.a * 3], pts[ch.a * 3 + 1]);
        for (let i = ch.a + 1; i <= ch.b; i++) c.lineTo(pts[i * 3], pts[i * 3 + 1]);
        c.stroke();
      }
    }
    c.globalAlpha = 1;
  }
  const drawLines = (ls) => drawStrokes(ctx, ls, 1);
  function renderStill(c) { paintPaperOn(c); drawStrokes(c, lines, 1); }
  function buildStrokes() {
    strokes = C.prepareReveal(lines, P);
    C.setRevealOrder(strokes, $("order").value, P.stagger, P.seed);
  }

  // Draws the part of every stroke that grows between animation times t0 and t1 (0..1).
  // Strokes only ever grow, so drawing these pieces frame after frame builds the drawing.
  function drawReveal(c, t0, t1) {
    const groups = new Map();
    C.revealPieces(strokes, t0, t1, (w, pts, ax, ay, i0, i1, bx, by) => {
      let path = groups.get(w);
      if (!path) { path = new Path2D(); groups.set(w, path); }
      path.moveTo(ax, ay);
      for (let i = i0; i <= i1; i++) path.lineTo(pts[i * 3], pts[i * 3 + 1]);
      path.lineTo(bx, by);
    });
    const sc = c.canvas.width / S;
    c.setTransform(sc, 0, 0, sc, 0, 0);
    c.strokeStyle = ink; c.lineCap = "round"; c.lineJoin = "round";
    for (const [w, path] of groups) { c.lineWidth = w; c.stroke(path); }
  }
  function loop(now) {
    requestAnimationFrame(loop);
    if (!anim || busy || recording) return;
    const t = Math.min(1, (now - anim.t0) / (P.duration * 1000));
    drawReveal(ctx, anim.t, t);
    anim.t = t;
    $("slug").textContent = `Drawing… ${Math.round(t * 100)}%`;
    if (t >= 1) { anim = null; renderStill(ctx); finishLabel(); }   // stop on the finished portrait
  }
  function playReveal() {
    if (!strokes.length || busy) return;
    paintPaper();
    anim = { t0: performance.now(), t: 0 };
  }
  function redrawAll() {
    inkDirty = false;
    paintPaper();
    if (anim) drawReveal(ctx, 0, anim.t);   // mid-animation: redraw what has grown so far
    else drawStrokes(ctx, lines, 1);
  }
  let rafPending = false;
  function inkChanged() {
    if (busy) { inkDirty = true; return; }
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; if (lines.length) buildStrokes(); redrawAll(); });
  }

  function setBusy(b) {
    busy = b;
    for (const id of ["dl-svg", "dl-png", "dl-gif", "copy-svg", "replay"]) $(id).disabled = b;
    $("sheet").setAttribute("aria-busy", String(b));
  }
  function seedLabel() { return String(P.seed).padStart(4, "0"); }

  // ---------- photo ----------
  async function loadImage(src, name) {
    runId++;
    setBusy(true);
    $("slug").textContent = "Preparing photo…";
    const img = new Image();
    img.src = src;
    try { await img.decode(); } catch (e) {
      toast("That file couldn't be read as an image. Try a JPG or PNG.");
      setBusy(false); finishLabel(); return false;
    }
    await nextFrame();
    const off = document.createElement("canvas"); off.width = off.height = S;
    const o = off.getContext("2d", { willReadFrequently: true });
    o.imageSmoothingEnabled = true; o.imageSmoothingQuality = "high";
    const w = img.naturalWidth, h = img.naturalHeight, side = Math.min(w, h);
    o.clearRect(0, 0, S, S);
    o.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, S, S);
    base = C.prepare(o.getImageData(0, 0, S, S).data);
    dirty.tone = dirty.field = true;
    photoName = name;
    $("thumb").src = src;
    $("src-name").textContent = name;
    $("use-sample").hidden = src === SAMPLE_PHOTO;
    $("alpha-hint").hidden = !base.hasAlpha;
    $("bgThr").disabled = base.hasAlpha;
    return true;
  }
  async function useFile(file) {
    if (!file || !/^image\//.test(file.type)) { toast("Choose an image file, such as a JPG or PNG."); return; }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    if (await loadImage(objectUrl, file.name || "Pasted image")) generate();
  }

  // ---------- generate ----------
  let lastStats = null;
  function finishLabel() {
    if (!lastStats) { $("slug").textContent = "Ready"; return; }
    $("slug").textContent = `Seed ${seedLabel()} · ${nf.format(lastStats.lines)} strokes · ${nf.format(lastStats.points)} points · ${lastStats.secs.toFixed(1)} s`;
  }
  async function generate() {
    if (!base) return;
    const id = ++runId;
    setBusy(true);
    $("slug").textContent = "Mapping tones and flow…";
    await nextFrame();
    if (id !== runId) return;
    const t0 = performance.now();
    if (dirty.tone) { toneMap = C.tone(base, P); dirty.tone = false; }
    if (dirty.field) { fld = C.field(base, P); dirty.field = false; }
    lines = []; anim = null;
    paintPaper();
    const tracer = C.createTracer(toneMap, fld, P);
    await new Promise((resolve) => {
      function tick() {
        if (id !== runId) return resolve();
        const r = tracer.run(performance.now() + 45, () => performance.now());
        for (const l of r.lines) lines.push(l);
        if (!r.done) {
          $("slug").textContent = `Tracing strokes… ${nf.format(lines.length)}`;
          requestAnimationFrame(tick);
          return;
        }
        const points = lines.reduce((a, l) => a + l.length / 3, 0);
        lastStats = { lines: lines.length, points, secs: (performance.now() - t0) / 1000 };
        buildStrokes();
        setBusy(false);
        finishLabel();
        canvas.setAttribute("aria-label", `Flow-line drawing of ${photoName}, ${nf.format(lines.length)} strokes`);
        if ($("animate").checked) playReveal(); else redrawAll();
        resolve();
      }
      requestAnimationFrame(tick);
    });
  }
  let schedTimer;
  function schedule() { clearTimeout(schedTimer); schedTimer = setTimeout(generate, 120); }

  // ---------- controls ----------
  function decimals(el) { const s = el.step || "1"; return s.includes(".") ? s.split(".")[1].length : 0; }
  function fmtVal(el) {
    const v = +el.value;
    if (el.id === "edgeMix" || el.id === "stagger") return Math.round(v * 100) + "%";
    if (el.id === "duration" || el.id === "hold") return v.toFixed(1) + " s";
    return v.toFixed(decimals(el));
  }
  const ranges = [...document.querySelectorAll('input[type="range"]')];
  for (const el of ranges) {
    const out = $(el.id + "-v");
    el.addEventListener("input", () => {
      out.textContent = fmtVal(el);
      if (el.dataset.kind === "motion") { P[el.id] = +el.value; updateGifHint(); }
    });
    el.addEventListener("change", () => {
      P[el.id] = +el.value;
      const kind = el.dataset.kind;
      if (kind === "motion") {                 // replay so the new timing shows
        if (el.id === "stagger" && strokes.length) C.setRevealOrder(strokes, $("order").value, P.stagger, P.seed);
        if (el.id !== "hold") playReveal();
        return;
      }
      if (kind === "ink") { inkChanged(); return; }
      if (kind === "tone") dirty.tone = true;
      if (kind === "field") dirty.field = true;
      schedule();
    });
  }
  function setSeed(v) {
    v = Math.max(0, Math.min(99999, Math.round(+v || 0)));
    P.seed = v; $("seed").value = v; dirty.field = true; schedule();
  }
  $("seed").addEventListener("change", (e) => setSeed(e.target.value));
  $("shuffle").addEventListener("click", () => setSeed(1 + Math.floor(Math.random() * 9999)));
  $("removeBg").addEventListener("change", (e) => { P.removeBg = e.target.checked; dirty.tone = true; schedule(); });
  $("redraw").addEventListener("click", () => { clearTimeout(schedTimer); generate(); });

  // ---------- animation controls ----------
  $("replay").addEventListener("click", playReveal);
  $("order").addEventListener("change", () => {
    if (!strokes.length) return;
    C.setRevealOrder(strokes, $("order").value, P.stagger, P.seed);
    playReveal();
  });
  $("gifloop").addEventListener("change", updateGifHint);
  const GIF_FPS = 20;
  const gifFrames = () => Math.max(2, Math.round(P.duration * GIF_FPS));
  function updateGifHint() {
    const loopGif = $("gifloop").checked;
    $("gif-hint").textContent = `Download GIF records the drawing from a blank sheet to the finished portrait (${P.duration.toFixed(1)} s), then ` +
      (loopGif ? `holds it for ${P.hold.toFixed(1)} s and starts again.` : "stops on it.");
    $("hold").disabled = !loopGif;
  }

  function markPreset() {
    for (const b of document.querySelectorAll(".swatch")) {
      const [i, p] = PRESETS[b.dataset.preset];
      b.setAttribute("aria-pressed", String(i === ink && p === paper));
    }
  }
  for (const b of document.querySelectorAll(".swatch")) {
    b.addEventListener("click", () => {
      [ink, paper] = PRESETS[b.dataset.preset];
      $("ink").value = ink; $("paper").value = paper;
      markPreset(); inkChanged();
    });
  }
  $("ink").addEventListener("input", (e) => { ink = e.target.value; markPreset(); inkChanged(); });
  $("paper").addEventListener("input", (e) => { paper = e.target.value; markPreset(); inkChanged(); });

  function syncUI() {
    for (const el of ranges) { el.value = P[el.id]; $(el.id + "-v").textContent = fmtVal(el); }
    $("seed").value = P.seed; $("removeBg").checked = P.removeBg;
    $("ink").value = ink; $("paper").value = paper; markPreset();
    updateGifHint();
  }
  $("reset").addEventListener("click", () => {
    Object.assign(P, C.DEFAULTS, REVEAL_DEFAULTS);
    $("order").value = "dark"; $("gifloop").checked = false; $("svganim").checked = true;
    [ink, paper] = PRESETS.paper;
    syncUI(); dirty.tone = dirty.field = true;
    clearTimeout(schedTimer); generate();
  });

  // ---------- photo input ----------
  $("photo").addEventListener("change", (e) => { const f = e.target.files && e.target.files[0]; if (f) useFile(f); e.target.value = ""; });
  $("use-sample").addEventListener("click", async () => { if (await loadImage(SAMPLE_PHOTO, "Sample image (ringed planet)")) generate(); });
  const sheet = $("sheet"); let dragDepth = 0;
  sheet.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("drop").hidden = false; });
  sheet.addEventListener("dragover", (e) => { e.preventDefault(); });
  sheet.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("drop").hidden = true; });
  sheet.addEventListener("drop", (e) => {
    e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) useFile(f);
  });
  document.addEventListener("paste", (e) => {
    const items = e.clipboardData ? [...e.clipboardData.files] : [];
    const f = items.find((x) => /^image\//.test(x.type));
    if (f) { e.preventDefault(); useFile(f); }
  });

  // ---------- export ----------
  const hasClaude = !!(window.claude && typeof window.claude.use === "function");
  let dlCap = null;
  const dlReady = hasClaude
    ? window.claude.use("downloads").then((d) => { dlCap = d; return d; }).catch(() => null)
    : Promise.resolve(null);
  dlReady.then(() => {
    if (hasClaude && !dlCap) { for (const id of ["dl-svg", "dl-png", "dl-gif"]) $(id).hidden = true; $("dl-note").hidden = false; }
  });
  function fileBase() { return "perlin-flow-portrait"; }
  async function save(filename, data) {
    if (hasClaude) {
      await dlReady;
      if (!dlCap) { toast("Downloads are turned off in this view. Use Copy SVG instead."); return; }
      try { await dlCap.save({ filename, data }); toast("Saved " + filename); }
      catch (e) {
        const code = e && e.code;
        if (code === "declined") toast("Download cancelled");
        else if (code === "rate_limited") toast("Another download is waiting for your answer. Try again in a moment.");
        else toast("This view couldn't save the file. Use Copy SVG instead.");
      }
      return;
    }
    const blob = data instanceof Blob ? data : new Blob([data], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  // the SVG plays the same build-up as the page (once, then stays on the portrait), unless
  // "Animate the SVG" is off, in which case it is the finished drawing only
  const currentSVG = () => $("svganim").checked && strokes.length
    ? C.toAnimatedSVG(strokes, P, ink, paper, P.duration)
    : C.toSVG(lines, P, ink, paper);
  $("dl-svg").addEventListener("click", () => save(fileBase() + ".svg", currentSVG()));
  $("dl-png").addEventListener("click", () => {
    if (busy) return;
    const still = makeCanvas(CW);
    renderStill(still.getContext("2d"));
    still.toBlob((b) => { if (b) save(fileBase() + ".png", b); else toast("Couldn't create the PNG."); }, "image/png");
  });

  // Records the build-up as a GIF, from a blank sheet to the finished portrait. Each frame is
  // drawn at twice the GIF's width and halved, which keeps the hairlines smooth. A drawing only
  // gains ink, so each frame stores just the pixels that changed (the rest is transparent and
  // shows the frame before), which keeps the file small. Encoding uses gifenc (MIT,
  // https://github.com/mattdesl/gifenc), loaded by index.html, which puts it on window.gifenc.
  async function recordGif() {
    if (recording || busy || !strokes.length) return;
    const lib = window.gifenc;
    if (!lib) { toast("The GIF encoder didn't load. Check your internet connection, then reload the page."); return; }
    const { GIFEncoder, quantize, applyPalette } = lib;
    if (anim) { anim = null; renderStill(ctx); }
    recording = true; setBusy(true);
    const yieldToBrowser = () => new Promise((r) => setTimeout(r, 0));
    try {
      const frames = gifFrames(), gw = +$("gifw").value, rw = gw * 2, loopGif = $("gifloop").checked;
      const big = makeCanvas(rw), bctx = big.getContext("2d");
      const small = makeCanvas(gw), sctx = small.getContext("2d", { willReadFrequently: true });
      sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = "high";
      const shrink = () => {
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.drawImage(big, 0, 0, gw, gw);
        return sctx.getImageData(0, 0, gw, gw).data;
      };
      // one palette from the finished drawing, which holds every colour the GIF will use,
      // plus a spare index that means "unchanged since the last frame"
      renderStill(bctx);
      const palette = quantize(shrink(), 255, { format: "rgb565" });
      const same = palette.length, gifPalette = palette.concat([[0, 0, 0]]);
      const gif = GIFEncoder(), frameMs = Math.round(1000 / GIF_FPS);
      const opts = { transparent: true, transparentIndex: same, dispose: 1 };
      let prev = null;
      paintPaperOn(bctx);
      for (let i = 0; i <= frames; i++) {
        if (i === frames) renderStill(bctx);                 // the exact finished drawing
        else if (i > 0) drawReveal(bctx, (i - 1) / frames, i / frames);
        const index = applyPalette(shrink(), palette, "rgb565");
        let out = index;
        if (prev) { out = new Uint8Array(index.length); for (let k = 0; k < index.length; k++) out[k] = index[k] === prev[k] ? same : index[k]; }
        prev = index;
        const delay = i === frames && loopGif ? Math.max(frameMs, Math.round(P.hold * 1000)) : frameMs;
        gif.writeFrame(out, gw, gw, i === 0 ? { ...opts, palette: gifPalette, delay, repeat: loopGif ? 0 : -1 } : { ...opts, delay });
        $("slug").textContent = `Recording GIF… ${Math.floor((i + 1) / (frames + 1) * 100)}%`;
        if (i % 2) await yieldToBrowser();
      }
      gif.finish();
      const blob = new Blob([gif.bytes()], { type: "image/gif" });
      lastGif = { bytes: blob.size, frames: frames + 1, width: gw, loops: loopGif };
      await save(fileBase() + ".gif", blob);
      if (!hasClaude) toast(`Saved ${fileBase()}.gif (${(blob.size / 1048576).toFixed(1)} MB)`);
    } catch (e) {
      toast("Couldn't record the GIF. Try a smaller GIF width.");
    } finally {
      recording = false; setBusy(false); finishLabel();
    }
  }
  $("dl-gif").addEventListener("click", recordGif);
  $("copy-svg").addEventListener("click", () => {
    const svg = currentSVG();
    const fallback = () => {
      const ta = document.createElement("textarea");
      ta.value = svg; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.remove();
      toast(ok ? `SVG copied (${Math.round(svg.length / 1024)} KB)` : "Copying is blocked here. Use Download SVG.");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(svg).then(() => toast(`SVG copied (${Math.round(svg.length / 1024)} KB)`), fallback);
    } else fallback();
  });

  // ---------- start ----------
  syncUI();
  paintPaper();
  requestAnimationFrame(loop);
  // testing hooks: window.flowPortrait.state(), and frameAt(t) draws the build-up at time t (0..1)
  window.flowPortrait = {
    state: () => ({ animating: !!anim, t: anim ? anim.t : 1, recording, busy, lines: lines.length, lastGif, gifFrames: gifFrames() }),
    frameAt: (t, size = 460) => { const c = makeCanvas(size), x = c.getContext("2d"); paintPaperOn(x); drawReveal(x, 0, t); return c.toDataURL("image/jpeg", 0.85); },
  };
  loadImage(SAMPLE_PHOTO, "Sample image (ringed planet)").then((ok) => { if (ok) generate(); });
})();
