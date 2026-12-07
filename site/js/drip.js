// Experimental "melting grid" effect (drip-test.html only).
//
// One fixed, transparent WebGL canvas sits behind the page content. For each grid tile it redraws the
// post image with its bottom edge melting: thick, lit drips that run out into the green and the gaps
// below, slowly growing and shrinking. The real <img> stays in the page (invisible) so links, focus,
// screen readers and search engines are unaffected. If WebGL is missing, the context is lost, or the
// visitor prefers reduced motion, nothing changes and the plain grid shows.
(function () {
  "use strict";

  var grid = document.getElementById("grid");
  if (!grid) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  var MAX_DRIPS = 12;
  var PAD = 8;         // px of room left/right of each image for shadows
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
    // Drip length now: slow, irregular swelling and receding (two out-of-step sine waves).
    "float dripLen(vec4 d) {",
    "  float s = 0.07 + 0.06 * fract(d.w * 7.13);",
    "  return d.z * (0.6 + 0.24 * sin(u_time * s + d.w) + 0.16 * sin(u_time * s * 1.73 + d.w * 2.1));",
    "}",
    "float dripX(vec4 d) { return d.x + sin(u_time * 0.05 + d.w * 3.0) * 1.2; }",

    // Signed distance to the whole liquid shape: the image rectangle plus its drips, smoothly joined.
    "float shape(vec2 p) {",
    "  float d = sdBox(p - u_size * 0.5, u_size * 0.5);",
    "  for (int i = 0; i < " + MAX_DRIPS + "; i++) {",
    "    if (i >= u_count) break;",
    "    vec4 dr = u_drip[i];",
    "    float L = dripLen(dr);",
    "    float r1 = dr.y * 1.9;",
    "    float r2 = dr.y * 0.8;",
    "    vec2 q = p - vec2(dripX(dr), u_size.y - r1);",
    "    float h = max(L + r1 - r2, r1 - r2 + 0.5);",
    "    float c = sdUnevenCapsule(q, r1, r2, h);",
    "    float bulb = length(q - vec2(0.0, h + r2 * 0.35)) - r2 * 1.35;", // the heavier drop at the tip
    "    c = smin(c, bulb, r2 * 0.9);",
    "    d = smin(d, c, 6.0);",
    "  }",
    "  return d;",
    "}",

    "void main() {",
    "  vec2 p = v_p;",
    "  float W = u_size.x, H = u_size.y;",
    // Above the melt zone: just the image.
    "  if (p.y < H - 18.0) {",
    "    if (p.x < 0.0 || p.x > W) discard;",
    "    gl_FragColor = vec4(texture2D(u_tex, p / u_size).rgb, 1.0);",
    "    return;",
    "  }",
    "  float d = shape(p);",
    "  float alpha = 1.0 - smoothstep(-u_aa, u_aa, d);",
    // Soft shadow cast down and to the right, only below the image's bottom edge.
    "  float ds = shape(p - vec2(2.0, 4.0));",
    "  float shadow = (1.0 - smoothstep(-2.0, 4.0, ds)) * 0.2 * smoothstep(H - 2.0, H + 4.0, p.y);",
    "  if (alpha <= 0.001) {",
    "    if (shadow <= 0.001) discard;",
    "    gl_FragColor = vec4(0.0, 0.0, 0.0, shadow);",
    "    return;",
    "  }",
    // Colour: stretch the bottom strip of the image down through the drips, with a slight liquid wobble.
    "  float m = 16.0;",
    "  float Lx = 0.0;",
    "  for (int i = 0; i < " + MAX_DRIPS + "; i++) {",
    "    if (i >= u_count) break;",
    "    vec4 dr = u_drip[i];",
    "    float r1 = dr.y * 1.9;",
    "    float dx = (p.x - dripX(dr)) / (r1 * 1.3);",
    "    Lx = max(Lx, (dripLen(dr) + dr.y * 2.0) * exp(-dx * dx));",
    "  }",
    "  float y0 = H - m;",
    "  float sy = y0 + (p.y - y0) * m / (m + Lx);",
    "  float k = smoothstep(y0, H + 10.0, p.y);",
    "  float sx = p.x + sin(p.y * 0.08 + u_time * 0.15) * 1.5 * k;",
    "  vec2 uv = clamp(vec2(sx, sy) / u_size, 0.5 / u_size, 1.0 - 0.5 / u_size);",
    "  vec3 col = texture2D(u_tex, uv).rgb;",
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
    "  col = mix(col, lit, smoothstep(H - 12.0, H - 2.0, p.y));",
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
  ["u_rect", "u_view", "u_origin", "u_tex", "u_size", "u_time", "u_aa", "u_drip", "u_count"].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, n);
  });
  gl.uniform1i(U.u_tex, 0);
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
    var count = Math.max(3, Math.min(MAX_DRIPS, Math.round(t.W / 40)));
    var data = new Float32Array(MAX_DRIPS * 4);
    var maxLen = 0;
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
      maxLen = Math.max(maxLen, len + radius * 4);
    }
    t.drips = data;
    t.count = count;
    t.ext = maxLen + 14; // room below the image for drips, bulbs and shadow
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
    gl.uniform2f(U.u_origin, -PAD, 0);
    // Bottom rows first, so drips from the row above run over the images below.
    for (var i = tiles.length - 1; i >= 0; i--) {
      var t = tiles[i];
      if (!t.ready) continue;
      var r = t.img.getBoundingClientRect();
      var x = r.left + t.offX - PAD, y = r.top + t.offY;
      var w = t.W + PAD * 2, h = t.H + t.ext;
      if (y > vh || y + h < 0 || x > vw || x + w < 0) continue;
      gl.uniform4f(U.u_rect, x, y, w, h);
      gl.uniform2f(U.u_size, t.W, t.H);
      gl.uniform4fv(U.u_drip, t.drips);
      gl.uniform1i(U.u_count, t.count);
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
