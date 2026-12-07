// Experimental "melting grid" effect (drip-test.html only).
//
// One fixed, transparent WebGL canvas sits behind the page content. For each grid tile it redraws the
// post image with its bottom edge melting: thick, lit drips that run out into the green and the gaps
// below. Each drip grows downwards, its drop breaks off and falls, and a new one starts; nothing moves up. The real <img> stays in the page (invisible) so links, focus,
// screen readers and search engines are unaffected. If WebGL is missing, the context is lost, or the
// visitor prefers reduced motion, nothing changes and the plain grid shows.
(function () {
  "use strict";

  var grid = document.getElementById("grid");
  if (!grid) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  // <script src="js/drip.js" data-cloth> also makes the images themselves ripple and breathe like cloth.
  var CLOTH = !!(document.currentScript && document.currentScript.hasAttribute("data-cloth"));

  var MAX_DRIPS = 20;
  var PAD = CLOTH ? 24 : 8;   // px of room left/right of each image: shadows, and the cloth's bulging edges
  var PAD_TOP = CLOTH ? 16 : 0;
  var MAX_DPR = 2;

  // ---------- WebGL setup ----------

  var canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none";
  var gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return;

  var VERT = [
    "attribute vec2 a_pos;",
    "uniform vec4 u_rect;",   // quad x, y, w, h in CSS px, relative to the viewport
    "uniform vec2 u_view;",   // viewport size in CSS px
    "uniform vec2 u_origin;", // local px coordinate of the quad's top-left corner
    "varying vec2 v_p;",
    "void main() {",
    "  vec2 px = u_rect.xy + a_pos * u_rect.zw;",
    "  v_p = u_origin + a_pos * u_rect.zw;",
    "  gl_Position = vec4(px.x / u_view.x * 2.0 - 1.0, 1.0 - px.y / u_view.y * 2.0, 0.0, 1.0);",
    "}"
  ].join("\n");

  var FRAG = [
    "#ifdef GL_FRAGMENT_PRECISION_HIGH",
    "precision highp float;",
    "#else",
    "precision mediump float;",
    "#endif",
    "uniform sampler2D u_tex;",
    "uniform vec2 u_size;",          // image size in CSS px (W, H)
    "uniform float u_time;",
    "uniform float u_aa;",
    "uniform vec4 u_drip[" + MAX_DRIPS + "];", // centre x, radius, max length, phase
    "uniform int u_count;",
    "uniform float u_spread;",       // how far a drip's position moves between cycles (px)
    "uniform float u_cloth;",        // 1.0 = cloth/breathing effect on the image itself
    "varying vec2 v_p;",             // local px: (0,0) = image top-left, y down

    "float smin(float a, float b, float k) {",
    "  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);",
    "  return mix(b, a, h) - k * h * (1.0 - h);",
    "}",
    "float sdBox(vec2 p, vec2 b) {",
    "  vec2 d = abs(p) - b;",
    "  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);",
    "}",
    // Tapered capsule from a circle of radius r1 at the origin to one of radius r2 at (0, h).
    "float sdUnevenCapsule(vec2 p, float r1, float r2, float h) {",
    "  p.x = abs(p.x);",
    "  float b = (r1 - r2) / h;",
    "  float a = sqrt(1.0 - b * b);",
    "  float k = dot(p, vec2(-b, a));",
    "  if (k < 0.0) return length(p) - r1;",
    "  if (k > a * h) return length(p - vec2(0.0, h)) - r2;",
    "  return dot(p, vec2(a, b)) - r1;",
    "}",
    "float hash(float n) { return fract(sin(n) * 43758.5453); }",

    // ---- optional cloth effect ----
    // Height of the "fabric" at a point (n = 0..1 across the image): swaying vertical folds and soft
    // ripples, moving more towards the bottom as if hanging from the top, plus a slow breathing swell.
    "float clothH(vec2 n) {",
    "  float t = u_time;",
    "  float h = sin(n.x * 9.0 + sin(n.y * 2.0 + t * 0.4) * 1.5 + t * 0.5) * 0.5;",
    "  h += sin(n.x * 17.0 - t * 0.7 + n.y * 3.0) * 0.2;",
    "  h += sin(n.y * 7.0 + n.x * 3.0 + t * 0.35) * 0.25;",
    "  h *= 0.35 + 0.65 * n.y;",
    "  float breath = 0.5 + 0.5 * sin(t * 0.57);",                 // about 11 s per breath
    "  vec2 c = n - 0.5;",
    "  h += (1.0 - 4.0 * dot(c, c)) * 1.2 * breath;",
    "  return h * (0.75 + 0.25 * breath);",
    "}",
    // How far the outline bulges out (+) or pulls in (-) at a point, following the cloth.
    "float edgeAmp() { return u_cloth * 4.5 * clamp(u_size.x / 300.0, 0.5, 1.3); }",
    "float edgeOff(vec2 p) {",
    "  if (u_cloth < 0.5) return 0.0;",
    "  return clothH(clamp(p / u_size, 0.0, 1.0)) * edgeAmp();",
    "}",
    "float bottomY(float x) { return u_size.y + edgeOff(vec2(x, u_size.y)); }",
    "vec3 imageColor(vec2 p) {",
    "  if (u_cloth < 0.5) return texture2D(u_tex, clamp(p / u_size, 0.0, 1.0)).rgb;",
    // Map the point inside the moving outline back onto the picture, so it stretches with the edges.
    "  vec2 hs = u_size * 0.5;",
    "  vec2 n = (p - hs) / (hs + edgeOff(p)) * 0.5 + 0.5;",
    // Fade the folds out towards the bottom edge so the image joins its drips seamlessly.
    "  float f = 1.0 - smoothstep(1.0 - 40.0 / u_size.y, 1.0 - 2.0 / u_size.y, n.y);",
    "  float e = 0.004;",
    "  vec2 g = vec2(clothH(n + vec2(e, 0.0)) - clothH(n - vec2(e, 0.0)),",
    "                clothH(n + vec2(0.0, e)) - clothH(n - vec2(0.0, e))) / (2.0 * e) * f;",
    "  float scale = clamp(u_size.x / 300.0, 0.4, 1.3);",
    "  vec2 uv = n + g * 0.9 * scale / u_size;",                  // the picture shifts with the folds
    "  vec3 col = texture2D(u_tex, clamp(uv, 0.5 / u_size, 1.0 - 0.5 / u_size)).rgb;",
    "  vec3 nrm = normalize(vec3(-g * 0.05, 1.0));",
    "  vec3 Ld = normalize(vec3(-0.45, -0.75, 0.9));",
    "  float shade = dot(nrm, Ld) - Ld.z;",                         // relative to flat fabric
    "  float spec = pow(clamp(dot(reflect(-Ld, nrm), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 20.0);",
    "  return col * (1.0 + 0.9 * shade) + vec3(spec) * 0.18 * f;",
    "}",

    // One drip's life, which only ever moves downwards:
    //   0.00-0.80  grows down from the edge, slowing as it lengthens (thick liquid)
    //   0.72-0.92  the neck thins away to nothing
    //   0.80-1.00  the drop at the tip breaks off, falls (accelerating) and shrinks away
    // Each new cycle starts a fresh drip at a slightly different spot along the edge.
    // Returns the drip's signed distance; L gets its current length.
    "float drip(vec2 p, vec4 dr, float H, out float L) {",
    "  float period = 9.0 + 12.0 * fract(dr.w * 7.13);",
    "  float c = u_time / period + dr.w;",
    "  float s = fract(c);",
    "  float cx = dr.x + (hash(floor(c) * 13.7 + dr.w) - 0.5) * u_spread;",
    "  float rMax = dr.y * 1.9;",
    "  cx = clamp(cx, rMax, u_size.x - rMax);",
    "  float g = smoothstep(0.0, 0.8, s);",
    "  L = dr.z * (1.0 - (1.0 - g) * (1.0 - g));",
    "  float appear = smoothstep(0.0, 0.08, s);",
    "  float neck = (1.0 - smoothstep(0.72, 0.92, s)) * appear;",
    "  float r1 = rMax * neck;",
    "  float r2 = dr.y * 0.8 * neck;",
    "  float d = 1e5;",
    "  if (r1 > 0.25) {",
    "    float h = max(L + r1 - r2, r1 - r2 + 0.5);",
    "    d = sdUnevenCapsule(p - vec2(cx, H - r1), r1, r2, h);",
    "  }",
    "  float fall = pow(smoothstep(0.8, 1.0, s), 2.0) * (40.0 + dr.z * 0.6);",
    "  float rb = dr.y * 1.08 * appear * (1.0 - smoothstep(0.86, 1.0, s));",
    "  if (rb > 0.25) {",
    "    float bulb = length(p - vec2(cx, H + L - dr.y * 0.5 + fall)) - rb;", // the heavier drop at the tip
    "    d = smin(d, bulb, max(r2, 0.3) * 0.9);",
    "  }",
    "  return d;",
    "}",

    // Signed distance to the image outline (which moves with the cloth, if on).
    "float outline(vec2 p) {",
    "  vec2 hs = u_size * 0.5;",
    "  return sdBox(p - hs, hs + edgeOff(p));",
    "}",

    // Signed distance to the whole liquid shape: the image outline plus its drips, smoothly joined.
    // The drips hang from wherever the bottom edge currently is.
    "float shape(vec2 p) {",
    "  float d = outline(p);",
    "  float hb = bottomY(p.x);",
    "  float L;",
    "  for (int i = 0; i < " + MAX_DRIPS + "; i++) {",
    "    if (i >= u_count) break;",
    "    d = smin(d, drip(p, u_drip[i], hb, L), 6.0);",
    "  }",
    "  return d;",
    "}",

    "void main() {",
    "  vec2 p = v_p;",
    "  float W = u_size.x, H = u_size.y;",
    // Above the melt zone: just the image (with a moving outline if the cloth effect is on).
    "  if (p.y < H - 18.0 - 3.0 * edgeAmp()) {",
    "    if (u_cloth < 0.5) {",
    "      if (p.x < 0.0 || p.x > W || p.y < 0.0) discard;",
    "      gl_FragColor = vec4(imageColor(p), 1.0);",
    "      return;",
    "    }",
    "    float a0 = 1.0 - smoothstep(-u_aa, u_aa, outline(p));",
    "    if (a0 <= 0.001) discard;",
    "    gl_FragColor = vec4(imageColor(p) * a0, a0);",
    "    return;",
    "  }",
    "  float hb = bottomY(p.x);",
    "  float d = shape(p);",
    "  float alpha = 1.0 - smoothstep(-u_aa, u_aa, d);",
    // Soft shadow cast down and to the right, only below the image's bottom edge.
    "  float ds = shape(p - vec2(2.0, 4.0));",
    "  float shadow = (1.0 - smoothstep(-2.0, 4.0, ds)) * 0.2 * smoothstep(hb - 2.0, hb + 4.0, p.y);",
    "  if (alpha <= 0.001) {",
    "    if (shadow <= 0.001) discard;",
    "    gl_FragColor = vec4(0.0, 0.0, 0.0, shadow);",
    "    return;",
    "  }",
    // Colour: the image itself stays put; below its edge the liquid carries the colours of the bottom
    // row of pixels, with a slight wobble. (Nothing here moves upwards.)
    "  float below = max(p.y - hb, 0.0);",
    "  float sy = H - 0.5 - 3.0 * exp(-below / 20.0);",
    "  float k = smoothstep(hb, hb + 10.0, p.y);",
    "  float sx = p.x + sin(p.y * 0.08 + u_time * 0.3) * 1.5 * k;",
    "  vec2 uv = clamp(vec2(sx, sy) / u_size, 0.5 / u_size, 1.0 - 0.5 / u_size);",
    "  vec3 col = p.y < hb ? imageColor(p) : texture2D(u_tex, uv).rgb;",
    // Thickness: treat the liquid as a rounded bead and light it from the top left.
    "  float gx = shape(p + vec2(1.0, 0.0)) - d;",
    "  float gy = shape(p + vec2(0.0, 1.0)) - d;",
    "  vec2 g = normalize(vec2(gx, gy) + 1e-5);",
    "  float hgt = sqrt(clamp(-d / 7.0, 0.0, 1.0));",
    "  vec3 n = normalize(vec3(g * (1.0 - hgt) * 1.6, max(hgt, 0.2)));",
    "  vec3 Ld = normalize(vec3(-0.45, -0.75, 0.9));",
    "  float diff = clamp(dot(n, Ld), 0.0, 1.0);",
    "  float spec = pow(clamp(dot(reflect(-Ld, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 28.0);",
    "  vec3 lit = col * (0.55 + 0.6 * diff) + vec3(spec) * 0.55;",
    "  col = mix(col, lit, smoothstep(hb - 12.0, hb - 2.0, p.y));",
    "  float a = alpha + shadow * (1.0 - alpha);",
    "  gl_FragColor = vec4(col * alpha, a);",
    "}"
  ].join("\n");

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn("drip.js shader:", gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }
  var vs = compile(gl.VERTEX_SHADER, VERT);
  var fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  var aPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  var U = {};
  ["u_rect", "u_view", "u_origin", "u_tex", "u_size", "u_time", "u_aa", "u_drip", "u_count", "u_spread", "u_cloth"].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, n);
  });
  gl.uniform1i(U.u_tex, 0);
  gl.uniform1f(U.u_cloth, CLOTH ? 1 : 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  // ---------- tiles ----------

  var tiles = [];
  var dpr = 1;
  var running = false;
  var dead = false;

  function seededRandom(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return function () {
      h += 0x6d2b79f5;
      var t = h;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Where the image actually sits inside its square (object-fit: contain).
  function layout(t) {
    var box = t.img.clientWidth;
    var nw = t.img.naturalWidth || 1, nh = t.img.naturalHeight || 1;
    var r = nw / nh;
    t.box = box;
    t.W = r >= 1 ? box : box * r;
    t.H = r >= 1 ? box / r : box;
    t.offX = (box - t.W) / 2;
    t.offY = (box - t.H) / 2;
  }

  function makeDrips(t) {
    var rand = seededRandom(t.img.currentSrc || t.img.src);
    var scale = Math.min(1.3, Math.max(0.6, t.W / 300));
    var count = Math.max(4, Math.min(MAX_DRIPS, Math.round(t.W / 22)));
    var data = new Float32Array(MAX_DRIPS * 4);
    var maxLen = 0;
    t.spread = t.W / count;
    for (var i = 0; i < count; i++) {
      var radius = (2.2 + 3.6 * rand()) * scale;
      var r1 = radius * 1.9;
      var cx = t.W * (i + 0.15 + 0.7 * rand()) / count;
      cx = Math.min(t.W - r1, Math.max(r1, cx));
      var len = 8 + Math.pow(rand(), 2.2) * 0.42 * t.box;
      data[i * 4] = cx;
      data[i * 4 + 1] = radius;
      data[i * 4 + 2] = len;
      data[i * 4 + 3] = rand() * 100;
      maxLen = Math.max(maxLen, len * 1.6 + 40 + radius * 3); // length + falling drop
    }
    t.drips = data;
    t.count = count;
    t.ext = maxLen + 14 + PAD_TOP; // room below the image for drips, falling drops, shadow (and cloth)
  }

  function upload(t) {
    var w = Math.max(1, Math.round(t.W * dpr)), h = Math.max(1, Math.round(t.H * dpr));
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(t.img, 0, 0, w, h);
    if (!t.tex) t.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  }

  function prepare(t) {
    if (dead || !t.img.naturalWidth || !t.img.clientWidth) return;
    try {
      layout(t);
      makeDrips(t);
      upload(t);
    } catch (e) {
      return; // e.g. an image the browser won't let WebGL read: leave this tile as a plain image
    }
    t.ready = true;
    t.img.style.opacity = "0";
    start();
  }

  function addTile(img) {
    var t = { img: img, ready: false };
    tiles.push(t);
    if (img.complete && img.naturalWidth) prepare(t);
    else img.addEventListener("load", function () { prepare(t); }, { once: true });
  }

  function collect() {
    var imgs = grid.querySelectorAll(".tile img");
    if (!imgs.length) return false;
    // Lay out the page so the canvas sits under <main> but above the page background.
    var main = document.getElementById("main");
    if (main) { main.style.position = "relative"; main.style.zIndex = "1"; }
    document.body.insertBefore(canvas, document.body.firstChild);
    resize();
    for (var i = 0; i < imgs.length; i++) addTile(imgs[i]);
    return true;
  }

  // ---------- drawing ----------

  function resize() {
    dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    var w = Math.round(window.innerWidth * dpr), h = Math.round(window.innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  var resizeTimer;
  window.addEventListener("resize", function () {
    resize();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      tiles.forEach(function (t) { if (t.ready) { layout(t); makeDrips(t); upload(t); } });
    }, 150);
  });

  var t0 = performance.now();
  function frame(now) {
    if (dead) return;
    var vw = window.innerWidth, vh = window.innerHeight;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.u_view, vw, vh);
    gl.uniform1f(U.u_time, (now - t0) / 1000);
    gl.uniform1f(U.u_aa, 0.75);
    gl.uniform2f(U.u_origin, -PAD, -PAD_TOP);
    // Bottom rows first, so drips from the row above run over the images below.
    for (var i = tiles.length - 1; i >= 0; i--) {
      var t = tiles[i];
      if (!t.ready) continue;
      var r = t.img.getBoundingClientRect();
      var x = r.left + t.offX - PAD, y = r.top + t.offY - PAD_TOP;
      var w = t.W + PAD * 2, h = t.H + t.ext + PAD_TOP;
      if (y > vh || y + h < 0 || x > vw || x + w < 0) continue;
      gl.uniform4f(U.u_rect, x, y, w, h);
      gl.uniform2f(U.u_size, t.W, t.H);
      gl.uniform4fv(U.u_drip, t.drips);
      gl.uniform1i(U.u_count, t.count);
      gl.uniform1f(U.u_spread, t.spread);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    requestAnimationFrame(frame);
  }

  function start() {
    if (running) return;
    running = true;
    requestAnimationFrame(frame);
  }

  // If the GPU drops the context, give the plain grid back.
  canvas.addEventListener("webglcontextlost", function (e) {
    e.preventDefault();
    dead = true;
    canvas.remove();
    tiles.forEach(function (t) { t.img.style.opacity = ""; });
  });

  // grid.js fills the grid after fetching posts.json; wait for the tiles to appear.
  if (!collect()) {
    var mo = new MutationObserver(function () {
      if (collect()) mo.disconnect();
    });
    mo.observe(grid, { childList: true });
  }
})();
