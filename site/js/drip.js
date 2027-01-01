// "Melting grid" effect on the home page.
//
// One fixed, transparent WebGL canvas sits behind the page content. For each grid tile it redraws the
// post image with its bottom edge melting: thick, lit drips that run out into the page and the gaps
// below. Each drip runs down, then hangs for a minute or more, getting heavier, until it lets go of a drop,
// which falls onto the image below and is absorbed by it, its colour blooming in the image for a moment. A
// few stretch all the way down instead and drain into that image as a thread. Nothing moves back up.
// The real <img> stays in the page (invisible) so links, focus, screen readers and search engines are
// unaffected. If WebGL is missing, the context is lost, or the
// visitor prefers reduced motion, nothing changes and the plain grid shows.
(function () {
  "use strict";

  var grid = document.getElementById("grid");
  if (!grid) return;
  // Each reason the effect stays off is noted in the browser console (F12 > Console), to help diagnose it.
  function off(why) { console.info("drip.js: effect off: " + why); }
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return off("the device asks for reduced motion (Windows: Settings > Accessibility > Visual effects > Animation effects)");
  }

  var MAX_DRIPS = 20;
  var PAD = 16;        // px of room left/right of each image for shadows
  var MAX_DPR = 2;
  var SLOWNESS = 1.5;  // 1 = original speed; higher = slower drips (each one runs down for 6-14 s times this)
  var THICKNESS = 1.6; // how gloopy the liquid is: 1 = thin runny drips, 2 = very thick and gloopy
  var HANG = 150;      // how long a drip hangs before it lets go, on average (seconds): higher = fewer drops
  var SOAK = 0.1;      // how many drips reach down and drain into the image below instead: 0 = none, 0.1 = one in ten
  var FALL = 1;        // how fast a drop falls once it breaks away: 1 = normal, 2 = twice as fast, 0.5 = slower
  var DRIFT = 5;      // how far a drip's path meanders from a straight line (px): 0 = straight down
  var SHADOW = 0.1;  // darkness of the shadow behind the drips: 0 = none, 0.2 = original, 0.4 = strong

  // How a drip ends takes TAIL seconds; its drop breaks away LET_GO seconds in, which leaves time to fall and land.
  var LET_GO = 2;
  var TAIL = Math.max(14, LET_GO + 6 / Math.sqrt(FALL));

  // ---------- WebGL setup ----------

  var canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none";
  var gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return off("WebGL is not available (check chrome://gpu and Chrome's 'Use graphics acceleration' setting)");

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
    "uniform vec4 u_below;",         // the image below: x, y, w, h in local px. w = 0: none, drops fall to y. y = 0: no drops
    "uniform sampler2D u_tex2;",     // the image below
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
    "float vnoise(vec2 x) {",
    "  vec2 i = floor(x), f = fract(x);",
    "  f = f * f * (3.0 - 2.0 * f);",
    "  float n = i.x + i.y * 57.0;",
    "  return mix(mix(hash(n), hash(n + 1.0), f.x), mix(hash(n + 57.0), hash(n + 58.0), f.x), f.y);",
    "}",

    // One drip's life:
    //   - a bead of liquid gathers at the edge and runs down, speeding up as it gets heavier, with small
    //     hesitations (stick, then slip), leaving a thin trail behind a heavier teardrop
    //   - it hangs for a long time (HANG), creeping lower and swelling almost imperceptibly
    //   - then it ends in one of three ways:
    //       drop: the trail thins away, the drop breaks off, falls, and lands on the image below
    //       soak: for a few (SOAK), it stretches until it touches the image below and drains into it
    //       thin: with nothing suitable below to land on, it slowly thins away where it hangs
    // Each new cycle starts a fresh drip at a slightly different spot along the edge, with its own
    // length, thickness and lumpiness, and a path steered by its colour, so no two drips run the same way.

    // Noted while measuring the shape, for colouring it:
    "float gAtt;",   // distance to the liquid still attached to this image
    "float gDrop;",  // distance to the nearest loose drop
    "vec3 gHit;",    // the latest landing: x, drop radius, seconds since (0 = none)

    // Everything about cycle n of a drip that doesn't depend on the pixel being drawn.
    // The path is steered by the colour the drip carries (the image's bottom edge where it starts):
    // its brightness picks the stretch of a smooth noise field it follows, and its warmth (red against
    // blue) tilts it, so drips of similar colour meander alike. No fast wiggle: a slow, natural drift.
    "void cycle(vec4 dr, float n, float H, out float rad, out float len, out float cx,",
    "           out float drift, out float lean, out float key, out float seed) {",
    "  seed = n * 13.7 + dr.w;",
    "  rad = dr.y * (0.75 + 0.5 * hash(seed + 2.3));",   // thickness varies per drip
    "  len = dr.z * (0.55 + 0.7 * hash(seed + 1.1));",   // so does length
    "  float rMax = rad * 1.9;",
    "  drift = " + DRIFT.toFixed(1) + " * min(1.0, rad / 3.0);", // how far the path can meander (px)
    "  cx = clamp(dr.x + (hash(seed) - 0.5) * u_spread, rMax + drift, u_size.x - rMax - drift);",
    "  vec3 tone = texture2D(u_tex, vec2(cx, H - 0.5) / u_size).rgb;",
    "  float lum = dot(tone, vec3(0.299, 0.587, 0.114));",
    "  lean = (hash(seed + 3.7) - 0.5) * 0.08 + (tone.r - tone.b) * 0.12;",
    "  float reach = len * 3.5 + 150.0;",               // keep the leaning drip and sliding drop over the image
    "  lean = clamp(lean, -(cx - rMax - drift) / reach, (u_size.x - rMax - drift - cx) / reach);",
    "  key = lum * 9.0 + hash(seed + 4.9) * 0.6;",
    "}",

    // How far the path has moved sideways, y px below the edge.
    "float pathOff(float y, float lean, float drift, float key) {",
    "  float wander = vnoise(vec2(y * 0.011, key)) - vnoise(vec2(0.0, key));", // 0 at the edge, grows smoothly
    "  return lean * y + drift * 2.0 * wander * smoothstep(0.0, 40.0, y);",
    "}",

    // The low mound a drop makes as it sinks into the image below, `age` seconds after touching it at hx.
    "float mound(vec2 p, float hx, float rb, float age) {",
    "  gHit = vec3(hx, rb, age);",
    "  float mh = rb * 0.9 * smoothstep(0.0, 0.14, age) * exp(-age * 2.2) * (1.0 + 0.25 * sin(age * 13.0) * exp(-age * 2.5));",
    "  if (mh < 0.3) return 1e5;",
    "  vec2 m = vec2(rb * (0.8 + 2.0 * (1.0 - exp(-age * 3.0))), mh);",
    "  vec2 e = p - vec2(hx, u_below.y);",
    "  float k0 = length(e / m), k1 = length(e / (m * m));",
    "  return k0 * (k0 - 1.0) / max(k1, 1e-4) + 0.8 * smoothstep(0.6, 1.4, age);",
    "}",

    // A teardrop that broke away `t` seconds ago. It falls in real time, not at the slow pace of the drip
    // cycle: from a gentle start it gathers speed like falling liquid. Its colour (through noise) sets how
    // strongly it is pulled down. When it reaches the image below it sinks in, spreading into a low mound
    // that flattens away.
    "float droplet(vec2 p, float H, float t, float rad, float len, float cx, float lean, float drift, float key) {",
    "  float g = " + FALL.toFixed(2) + " * (90.0 + 120.0 * vnoise(vec2(key * 1.7, 2.3)));", // px/s²
    "  float fallen = 25.0 * t + 0.5 * g * t * t;",
    "  float rb = rad * 1.15;",
    "  float y0 = H + len - rad * 0.4;",                          // where it broke away
    "  float yd = y0 + fallen;",
    "  float d = 1e5;",
    "  if (yd < u_below.y + rb * 2.5) {",
    "    vec2 q = vec2(p.x - pathOff(max(p.y - H, 0.0), lean, drift, key), p.y);",
    "    vec2 b = q - vec2(cx, yd);",
    // A teardrop, pointed on top: stretched as it breaks away, and a little as it falls faster.
    "    b.y /= 1.0 + 0.85 * exp(-t * 3.0) + 0.3 * smoothstep(0.0, 1.5, t);",
    "    b.x *= 1.0 + (0.4 + 0.3 * smoothstep(0.0, 0.3, t)) * clamp(-b.y / rb, 0.0, 1.0);",
    "    d = length(b) - rb;",
    // The thin string it pulls out as it breaks away, which snaps and is gone within moments.
    "    if (t < 0.35) {",
    "      float ty = clamp(q.y, y0, yd);",
    "      float rt = rad * 0.18 * (1.0 - smoothstep(0.0, 0.35, t)) * sqrt(clamp((ty - y0) / (yd - y0 + 1.0), 0.0, 1.0));",
    "      float dt = length(vec2(q.x - cx, q.y - ty)) - rt + 0.5;",
    "      d = smin(d, dt, rb * 0.6);",
    "    }",
    "  }",
    "  if (u_below.z <= 0.0) return d;",
    // Landing. The moment its lower edge touches follows from the fall above.
    "  float gap = max(u_below.y - rb - y0, 0.0);",
    "  float age = t - (sqrt(625.0 + 2.0 * g * gap) - 25.0) / g;",
    "  if (age <= 0.0) return d;",
    "  float hx = cx + pathOff(u_below.y - H, lean, drift, key);",
    "  return smin(d, mound(p, hx, rb, age), rb * 0.5);",
    "}",

    // Returns the drip's signed distance.
    "float drip(vec2 p, vec4 dr, float H) {",
    // Skip drips too far away sideways to reach this pixel (keeps the shader fast).
    "  float reach = max(dr.z * 1.25, u_below.y - H);",
    "  if (abs(p.x - dr.x) > u_spread * 0.5 + 0.16 * reach + " + (2 * DRIFT + 6 * THICKNESS).toFixed(1) + " + dr.y * 5.0) return 1e5;",
    "  float base = (9.0 + 12.0 * fract(dr.w * 7.13)) * " + SLOWNESS.toFixed(2) + ";",
    "  float hang = " + HANG.toFixed(1) + " * (0.6 + 0.8 * fract(dr.w * 3.77));",
    "  float period = base * 0.66 + hang + " + TAIL.toFixed(1) + ";",
    "  float c = u_time / period + dr.w;",
    "  float T = fract(c) * period;",                              // seconds into this drip's life
    "  float e = T - (period - " + TAIL.toFixed(1) + ");",         // seconds into its ending (negative before)
    "  if (e < 0.0 && p.y > H + dr.z * 1.25 + dr.y * 6.0 + 12.0) return 1e5;", // too far below
    "  float rad, len, cx, drift, lean, key, seed;",
    "  cycle(dr, floor(c), H, rad, len, cx, drift, lean, key, seed);",
    "  float gap = u_below.y - H;",
    "  float hx = cx + pathOff(max(gap, 0.0), lean, drift, key);",
    "  bool lets = gap > 24.0;",
    "  bool soak = false;",
    "  if (lets && u_below.z > 0.0) {",
    // Only over the image below (it may be narrower), and not onto a white border: a drop would seem to
    // land on nothing.
    "    lets = hx > u_below.x + rad * 3.3 && hx < u_below.x + u_below.z - rad * 3.3;",
    "    vec3 onto = texture2D(u_tex2, vec2((hx - u_below.x) / u_below.z, 2.0 / u_below.w)).rgb;",
    "    if (min(onto.r, min(onto.g, onto.b)) > 0.93) lets = false;",
    "    soak = lets && hash(seed + 6.1) < " + SOAK.toFixed(3) + ";",
    "  }",
    "  if (lets) len = min(len, gap * (0.35 + 0.3 * hash(seed + 8.3)));", // leave some way to fall
    "  float rMax = rad * 1.9;",
    "  float y = max(p.y - H, 0.0);",
    "  vec2 q = vec2(p.x - pathOff(y, lean, drift, key), p.y);",
    "  float s = T / base;",
    "  float u = clamp((s - 0.14) / 0.52, 0.0, 1.0);",
    "  u += 0.12 * u * (1.0 - u) * sin(u * 19.0 + 6.28 * hash(seed + 11.3));", // hesitates, but never moves up
    "  float heavy = clamp((T - base * 0.66) / hang, 0.0, 1.0);",  // gathers weight while it hangs
    "  float L = len * (0.88 * u * u * (1.4 - 0.4 * u) + 0.12 * heavy);",
    "  float appear = smoothstep(0.0, 0.06, s);",
    "  float swell = smoothstep(0.0, 0.14, s);",
    "  float neck = appear;",
    "  float b0 = e - " + LET_GO.toFixed(1) + ";",                 // seconds since the drop broke away
    "  float touch = -1.0;",                                       // seconds since a soaking drip reached the image
    "  if (soak) {",
    "    float k = clamp(e / 5.0, 0.0, 1.0);",
    "    float full = gap + rad * 1.6;",
    "    touch = e - 5.0 * sqrt(clamp((gap - rad * 0.75 - L) / (full - L), 0.0, 1.0));",
    "    L = mix(L, full, k * k);",
    "    neck *= mix(1.0, 0.45, smoothstep(0.0, 5.0, e)) * (1.0 - smoothstep(8.5, 10.5, e));", // drains to a thread, then is gone
    "  } else if (lets) {",
    "    neck *= 1.0 - smoothstep(-1.8, 0.4, b0);",                // trail thins quickly as the drop breaks away
    "  } else {",
    "    appear *= 1.0 - smoothstep(0.0, " + TAIL.toFixed(1) + ", e);",
    "    neck = appear;",
    "  }",
    "  float r1 = rMax * neck;",
    "  float r2 = rad * " + Math.min(0.85, 0.5 + 0.25 * (THICKNESS - 1)).toFixed(2) + " * neck;", // trail thinner than the drop (less so when thick)
    "  float d = 1e5;",
    "  if (r1 > 0.05) {",
    "    float h = max(L + r1 - r2, r1 - r2 + 0.5);",
    "    d = sdUnevenCapsule(q - vec2(cx, H - r1), r1, r2, h);",
    // Lumpy width: the liquid bulges and pinches a little along its length.
    "    float lump = sin(y * (0.09 + 0.07 * hash(seed + 9.7)) + 6.28 * hash(seed + 10.3));",
    "    d -= lump * r2 * 0.18 * smoothstep(4.0, 14.0, y);",
    "    d += 5.0 * (1.0 - smoothstep(0.0, 0.3, neck));",          // the last of it fades, shadow and all, rather than leaving a hairline
    "  }",
    "  if (lets && !soak && b0 >= 0.0) {",
    "    gAtt = min(gAtt, d);",
    "    float dd = droplet(p, H, b0, rad, len, cx, lean, drift, key);",
    "    gDrop = min(gDrop, dd);",
    "    return smin(d, dd, max(r2, 0.3) * 1.3);",
    "  }",
    // The heavier drop at the tip: a teardrop, narrower where it joins the trail, stretched as it
    // runs and most of all just before it breaks away.
    "  float rb = rad * (0.7 + 0.25 * swell + 0.2 * heavy) * appear;",
    "  if (rb > 0.05 && touch < 1.2) {",
    "    vec2 b = q - vec2(cx, H + L - rad * 0.4);",
    "    b.y /= 1.0 + 0.25 * u + (lets && !soak ? 0.6 * smoothstep(-1.5, 0.0, b0) : 0.0);",
    "    b.x *= 1.0 + 0.4 * clamp(-b.y / rb, 0.0, 1.0);",
    "    float db = length(b) - rb + 5.0 * (1.0 - smoothstep(0.0, 0.3, appear));",
    "    d = smin(d, db, max(r2, 0.3) * 1.3);",
    "  }",
    "  if (touch > 0.0) {",
    // Draining: the bloom holds while liquid keeps arriving, then fades like a drop's.
    "    float age = min(touch, 0.5) + max(touch - 5.0, 0.0);",
    "    d = smin(d, mound(p, hx, rad * 1.15, age), rad * 0.6);",
    "    gDrop = min(gDrop, d);",
    "  } else {",
    "    gAtt = min(gAtt, d);",
    "  }",
    "  return d;",
    "}",

    // Signed distance to the whole liquid shape: the image rectangle plus its drips, smoothly joined.
    "float shape(vec2 p) {",
    // Along the whole bottom edge the liquid sags a little, unevenly, before it breaks into drips.
    "  float sag = 2.2 * (0.5 + 0.5 * sin(p.x * 0.043 + 1.3) * sin(p.x * 0.019 + 4.1));",
    "  vec2 box = vec2(u_size.x, u_size.y + sag) * 0.5;",
    "  float d = sdBox(p - box, box);",
    "  gAtt = d;",
    "  gDrop = 1e5;",
    "  for (int i = 0; i < " + MAX_DRIPS + "; i++) {",
    "    if (i >= u_count) break;",
    "    d = smin(d, drip(p, u_drip[i], u_size.y), " + (6 * THICKNESS).toFixed(1) + ");", // thicker liquid: broader joins
    "  }",
    // Real liquid never has a perfectly smooth outline.
    "  d += (vnoise(p * 0.22) - 0.5) * 0.8 * smoothstep(u_size.y - 1.0, u_size.y + 6.0, p.y);",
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
    "  float hb = H;",
    "  gHit = vec3(0.0);",
    "  float d = shape(p);",
    "  vec3 hit = gHit;",
    "  bool loose = gDrop < gAtt;",                              // this pixel belongs to a loose drop
    "  bool lands = u_below.z > 0.0;",
    "  float alpha = 1.0 - smoothstep(-u_aa, u_aa, d);",
    "  if (loose && lands) alpha *= 1.0 - smoothstep(u_below.y - 0.5, u_below.y + 0.5, p.y);", // sinks into the image below
    // Soft shadow cast down and to the right, only below the image's bottom edge: it lifts pale drips
    // off the white page.
    "  float ds = shape(p - vec2(2.0, 4.0));",
    "  float shadow = (1.0 - smoothstep(-2.0, 4.0, ds)) * " + SHADOW.toFixed(2) + " * smoothstep(hb - 2.0, hb + 4.0, p.y);",
    // A landed drop has nothing left to cast a shadow with.
    "  if (lands && hit.z > 0.0) shadow *= 1.0 - smoothstep(0.0, 0.35, hit.z) * smoothstep(u_below.y - hit.y * 2.0, u_below.y - hit.y, p.y);",
    // Where a drop has just landed, its colour blooms into the image below and ripples it slightly,
    // then fades as it is absorbed.
    "  vec4 under = vec4(0.0);",
    "  vec2 bp = p - u_below.xy;",
    "  if (lands && hit.z > 0.0 && bp.x > 0.0 && bp.x < u_below.z && bp.y > 0.0 && bp.y < u_below.w - 18.0) {",
    "    vec2 e = vec2(p.x - hit.x, bp.y);",
    "    float r = length(e);",
    "    float R = hit.y * (1.0 + 2.6 * (1.0 - exp(-hit.z * 1.6)));",
    "    float env = (1.0 - smoothstep(R * 0.15, R, r)) * smoothstep(0.0, 0.2, hit.z) * (1.0 - smoothstep(0.3, 2.0, hit.z));",
    "    env *= smoothstep(-" + PAD.toFixed(1) + ", 0.0, p.x) * (1.0 - smoothstep(W, W + " + PAD.toFixed(1) + ", p.x));",
    "    vec2 wob = e / max(r, 1.0) * sin(r * 0.4 - hit.z * 8.0) * 2.0 * env;",
    "    vec3 base = texture2D(u_tex2, clamp((bp + wob) / u_below.zw, 0.0, 1.0)).rgb;",
    "    vec3 ink = texture2D(u_tex, vec2(clamp(hit.x / W, 0.0, 1.0), 1.0 - 0.5 / H)).rgb;",
    "    float cover = smoothstep(0.0, 0.2, env);",
    "    under = vec4(mix(base, ink, 0.7 * env) * cover, cover);",
    "  }",
    "  under = vec4(under.rgb * (1.0 - shadow), shadow + under.a * (1.0 - shadow));",
    "  if (alpha <= 0.001) {",
    "    if (under.a <= 0.001) discard;",
    "    gl_FragColor = under;",
    "    return;",
    "  }",
    // Surface: treat the liquid as a rounded bead, thickest in the middle.
    "  float gx = shape(p + vec2(1.0, 0.0)) - d;",
    "  float gy = shape(p + vec2(0.0, 1.0)) - d;",
    "  vec2 g = normalize(vec2(gx, gy) + 1e-5);",
    "  float th = clamp(-d / " + (6 * THICKNESS).toFixed(1) + ", 0.0, 1.0);",
    "  float hgt = sqrt(th);",
    "  vec3 n = normalize(vec3(g * (1.0 - hgt) * 1.8, max(hgt, 0.15)));",
    // Colour: the image itself stays put; below its edge the liquid carries the colours of the bottom
    // row of pixels, with a slight wobble, bent a little by the curve of the liquid like a lens.
    "  float below = max(p.y - hb, 0.0);",
    "  float k = smoothstep(hb, hb + 10.0, p.y);",
    "  vec2 bend = n.xy * 5.0 * (1.0 - hgt);",
    "  float sy = H - 0.5 - 3.0 * exp(-below / 20.0) - abs(bend.y) * 0.6;",
    "  float sx = p.x + (sin(p.y * 0.08 + u_time * 0.3) * 1.5 + bend.x) * k;",
    "  vec2 uv = clamp(vec2(sx, sy) / u_size, 0.5 / u_size, 1.0 - 0.5 / u_size);",
    "  vec3 col = texture2D(u_tex, p.y < hb ? clamp((p + bend * 0.3) / u_size, 0.0, 1.0) : uv).rgb;",
    // A drop that has landed takes on the colour of the image absorbing it.
    "  if (loose && lands && hit.z > 0.0) {",
    "    vec3 into = texture2D(u_tex2, clamp(vec2(bp.x / u_below.z, 1.0 / u_below.w), 0.0, 1.0)).rgb;",
    "    col = mix(col, into, smoothstep(0.1, 1.2, hit.z) * smoothstep(u_below.y - hit.y * 2.0, u_below.y, p.y));",
    "  }",
    // Thicker liquid absorbs more light, so the colour deepens towards the middle of a drop.
    "  col = mix(col, col * col, 0.3 * th * smoothstep(hb, hb + 4.0, p.y));",
    // Wet, not plastic: hardly any shading across the surface, just small sharp highlights. A key light
    // from the top left puts a bright spot on each drop; a lower one runs a thin streak down each trail.
    "  vec3 L1 = normalize(vec3(-0.4, -0.8, 0.7));",
    "  vec3 L2 = normalize(vec3(-0.6, -0.1, 0.8));",
    "  float n1 = max(dot(n, normalize(L1 + vec3(0.0, 0.0, 1.0))), 0.0);",
    "  float n2 = max(dot(n, normalize(L2 + vec3(0.0, 0.0, 1.0))), 0.0);",
    "  float diff = clamp(dot(n, L1), 0.0, 1.0);",
    "  float spec = pow(n1, 140.0) * 1.2 + pow(n2, 90.0) * 0.45 + pow(n1, 16.0) * 0.05;",
    "  vec3 lit = col * (0.9 + 0.14 * diff) + vec3(spec);",
    "  col = mix(col, lit, smoothstep(hb - 12.0, hb - 2.0, p.y));",
    "  gl_FragColor = vec4(col * alpha, alpha) + under * (1.0 - alpha);",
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
  if (!vs || !fs) return off("the shader did not compile on this GPU (see the warning above)");
  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return off("the shader did not link: " + gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  var aPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  var U = {};
  ["u_rect", "u_view", "u_origin", "u_tex", "u_size", "u_time", "u_aa", "u_drip", "u_count", "u_spread", "u_below", "u_tex2"].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, n);
  });
  gl.uniform1i(U.u_tex, 0);
  gl.uniform1i(U.u_tex2, 1);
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
    var count = Math.max(4, Math.min(MAX_DRIPS, Math.round(t.W / (22 * THICKNESS))));
    var data = new Float32Array(MAX_DRIPS * 4);
    var maxLen = 0;
    t.spread = t.W / count;
    for (var i = 0; i < count; i++) {
      var radius = (2.2 + 3.6 * rand()) * scale * THICKNESS;
      var r1 = radius * 1.25 * 1.9;
      var cx = t.W * (i + 0.15 + 0.7 * rand()) / count;
      cx = Math.min(t.W - r1, Math.max(r1, cx));
      var len = 8 + Math.pow(rand(), 2.2) * 0.42 * t.box;
      data[i * 4] = cx;
      data[i * 4 + 1] = radius;
      data[i * 4 + 2] = len;
      data[i * 4 + 3] = rand() * 100;
      maxLen = Math.max(maxLen, len * 1.25 + radius * 6); // longest drip
    }
    t.drips = data;
    t.count = count;
    t.dripRoom = t.ext = maxLen + 14; // room below the image for drips and shadow; findLanding() adds the fall
  }

  // Where a tile's drops land, measured from its image's top-left corner: on the image below it, or, when
  // there is none, out of sight behind the footer at the end of the page. Measured afresh every frame (from
  // the positions in t.r), because the page can still shift after the images load.
  function findLanding(t, b, pageBottom) {
    var left = t.r.left + t.offX, top = t.r.top + t.offY;
    t.below = b && b.ready ? b : null;
    if (t.below) t.land = [b.r.left + b.offX - left, b.r.top + b.offY - top, b.W, b.H];
    else t.land = [0, b ? 0 : pageBottom - top, 0, 0]; // 0: the image below is still loading, so no drops yet
    t.ext = Math.max(t.dripRoom, t.land[1] - t.H + 60); // 60: the bloom where a drop lands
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

  // Extra space under the grid so the last row's drips and falling drops aren't hidden behind the
  // footer: about half a tile, on top of the stylesheet's normal bottom padding.
  var basePadding = null;
  function roomForDrips() {
    var main = document.getElementById("main");
    var square = grid.querySelector(".tile a");
    if (!main || !square) return;
    if (basePadding === null) basePadding = parseFloat(getComputedStyle(main).paddingBottom) || 0;
    main.style.paddingBottom = Math.round(basePadding + square.clientWidth * 0.5) + "px";
  }

  function prepare(t) {
    if (dead || !t.img.naturalWidth || !t.img.clientWidth) return;
    try {
      layout(t);
      makeDrips(t);
      upload(t);
    } catch (e) {
      console.info("drip.js: tile left plain: " + e.message);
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
    roomForDrips();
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
  function refit() {
    resizeTimer = null;
    roomForDrips();
    tiles.forEach(function (t) { if (t.ready) { layout(t); makeDrips(t); upload(t); } });
  }
  window.addEventListener("resize", function () {
    resize();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refit, 150);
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
    var cols = 0; // tiles in a row
    for (var j = 0; j < tiles.length; j++) {
      tiles[j].r = tiles[j].img.getBoundingClientRect();
      if (cols === j && Math.abs(tiles[j].r.top - tiles[0].r.top) < 2) cols++;
      // The squares can change size without the window doing so (e.g. when a scrollbar appears).
      if (tiles[j].ready && Math.abs(tiles[j].img.clientWidth - tiles[j].box) > 0.5 && !resizeTimer) resizeTimer = setTimeout(refit, 150);
    }
    var pageBottom = document.documentElement.getBoundingClientRect().bottom;
    // Bottom rows first, so drips from the row above run over the images below.
    for (var i = tiles.length - 1; i >= 0; i--) {
      var t = tiles[i];
      if (!t.ready) continue;
      var r = t.r;
      findLanding(t, tiles[i + cols], pageBottom);
      var x = r.left + t.offX - PAD, y = r.top + t.offY;
      var w = t.W + PAD * 2, h = t.H + t.ext;
      if (y > vh || y + h < 0 || x > vw || x + w < 0) continue;
      gl.uniform4f(U.u_rect, x, y, w, h);
      gl.uniform2f(U.u_size, t.W, t.H);
      gl.uniform4fv(U.u_drip, t.drips);
      gl.uniform1i(U.u_count, t.count);
      gl.uniform1f(U.u_spread, t.spread);
      gl.uniform4fv(U.u_below, t.land);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, (t.below || t).tex);
      gl.activeTexture(gl.TEXTURE0);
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
