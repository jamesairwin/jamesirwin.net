#!/usr/bin/env node
// Fetches the latest Instagram posts and copies their images into the build output.
//
//   IG_TOKEN=...  SITE_URL=https://www.jamesirwin.net  node scripts/fetch-instagram.mjs _site
//
// Writes  <out>/posts.json  and  <out>/ig/<id>.<ext>.  Needs Node 18+ (global fetch), no dependencies.
//
// Uses the Instagram API with Facebook Login. IG_TOKEN is a Facebook *Page* access token for the Page that
// @surfacecollider is linked to (see SETUP.md). The Instagram account is looked up from that Page, so the
// feed shows whichever Instagram account is linked to the Page.
//
// It never fails the build. In order of preference it publishes:
//   1. fresh posts from the Instagram API,
//   2. the last good data, copied back from the currently deployed site (SITE_URL),
//   3. an empty grid (the home page then shows a link to Instagram instead).
// The token is never printed: every log line passes through redact().

import { mkdir, rm, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const OUT_DIR = path.resolve(process.argv[2] ?? "_site");
const IMG_DIR = "ig";
const LIMIT = Infinity;   // every post on the account; set a number (e.g. 50) to show only the latest ones
const PAGE_SIZE = 100;    // posts per API request (the most Instagram allows)
const MAX_PAGES = 50;     // safety stop: 5,000 posts
const DOWNLOADS_AT_ONCE = 6;
// children{...} returns a carousel's items in the same request, so its first image needs no extra call.
const FIELDS = "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,children{media_type,media_url,thumbnail_url}";
const GRAPH_VERSION = "v27.0";
const TIMEOUT_MS = 20_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const CAPTION_MAX = 300;

const TOKEN = (process.env.IG_TOKEN ?? "").trim();
const SITE_URL = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
// Only for local testing against a mock server. Leave unset in CI.
const API_BASE = (process.env.IG_API_BASE ?? `https://graph.facebook.com/${GRAPH_VERSION}`).replace(/\/+$/, "");
const IN_ACTIONS = process.env.GITHUB_ACTIONS === "true";

const finalImgDir = path.join(OUT_DIR, IMG_DIR);
const tmpImgDir = path.join(OUT_DIR, ".ig-tmp");
const postsFile = path.join(OUT_DIR, "posts.json");

// ---------- logging (token-safe) ----------

function redact(value) {
  let s = String(value ?? "");
  if (TOKEN) s = s.split(TOKEN).join("***");
  return s.replace(/(access_token=)[^&\s"']+/gi, "$1***");
}
const log = (msg) => console.log(redact(msg));
const warn = (msg) => console.log(IN_ACTIONS ? `::warning::${redact(msg)}` : `WARNING: ${redact(msg)}`);

// ---------- helpers ----------

async function request(url) {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
  } catch (err) {
    // Never include the URL: it may carry the token.
    throw new Error(`network error (${err?.cause?.code ?? err?.name ?? "unknown"})`);
  }
}

async function getJson(url) {
  const res = await request(url);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status}, response was not JSON`);
  }
  if (!res.ok || body?.error) {
    const e = body?.error;
    const detail = e ? `${e.type ?? "error"} ${e.code ?? ""}: ${e.message ?? ""}`.trim() : "";
    throw new Error(`HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
  }
  return body;
}

function apiUrl(pathname, params) {
  const url = new URL(API_BASE + pathname);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("access_token", TOKEN);
  return url;
}

const EXT_BY_TYPE = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };

async function downloadImage(src, id, dir) {
  const res = await request(src);
  if (!res.ok) throw new Error(`image HTTP ${res.status}`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = EXT_BY_TYPE[type];
  if (!ext) throw new Error(`not a supported image (${type || "no content-type"})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error("empty image");
  if (buf.length > MAX_IMAGE_BYTES) throw new Error("image too large");
  const safeId = String(id).replace(/[^\w-]/g, "");
  if (!safeId) throw new Error("bad id");
  const name = `${safeId}.${ext}`;
  await writeFile(path.join(dir, name), buf);
  return `${IMG_DIR}/${name}`;
}

function cleanCaption(caption) {
  const text = String(caption ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= CAPTION_MAX) return text;
  let cut = text.slice(0, CAPTION_MAX);
  const space = cut.lastIndexOf(" ");
  if (space > CAPTION_MAX * 0.6) cut = cut.slice(0, space);
  return cut.replace(/[\s.,;:!?-]+$/, "") + "…";
}

const isInstagramPermalink = (u) => typeof u === "string" && /^https:\/\/(www\.)?instagram\.com\//.test(u);

async function resetTmp() {
  await rm(tmpImgDir, { recursive: true, force: true });
  await mkdir(tmpImgDir, { recursive: true });
}

// ---------- source 1: Instagram API ----------

// Picks the image to show: the photo, a video's thumbnail, or a carousel's first item.
function imageSourceFor(item) {
  switch (item.media_type) {
    case "IMAGE":
      return item.media_url;
    case "VIDEO": // Reels are returned as VIDEO too
      return item.thumbnail_url ?? item.media_url;
    case "CAROUSEL_ALBUM": {
      const first = item.children?.data?.[0];
      if (first) return first.media_type === "VIDEO" ? first.thumbnail_url : first.media_url;
      return item.media_url ?? item.thumbnail_url;
    }
    default:
      return undefined;
  }
}

// The token belongs to the Facebook Page; ask the Page which Instagram account is linked to it.
async function instagramAccount() {
  const page = await getJson(apiUrl("/me", { fields: "name,instagram_business_account{id,username}" }));
  const account = page?.instagram_business_account;
  if (!account?.id) {
    throw new Error(
      "no Instagram account found for this token. IG_TOKEN must be a Page access token " +
      "for a Facebook Page that @surfacecollider is linked to (see SETUP.md step 2)",
    );
  }
  log(`Instagram account: @${account.username ?? "?"} (via Facebook Page "${page.name ?? "?"}")`);
  return String(account.id);
}

async function fromInstagram() {
  if (!TOKEN) throw new Error("IG_TOKEN is not set");
  const igId = await instagramAccount();
  // The API returns posts a page at a time, so follow the "after" cursor until LIMIT or the last page is reached.
  const items = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES && items.length < LIMIT; page++) {
    const params = { fields: FIELDS, limit: String(Math.min(PAGE_SIZE, LIMIT - items.length)) };
    if (after) params.after = after;
    const body = await getJson(apiUrl(`/${encodeURIComponent(igId)}/media`, params));
    if (!Array.isArray(body?.data)) throw new Error("unexpected response shape (no data array)");
    items.push(...body.data);
    after = body.paging?.next ? body.paging?.cursors?.after : null;
    if (!after || body.data.length === 0) break;
  }
  items.splice(LIMIT);
  // Download several images at a time; results keep the feed's order.
  const results = new Array(items.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      const item = items[i];
      try {
        if (!isInstagramPermalink(item.permalink)) throw new Error("missing permalink");
        const src = imageSourceFor(item);
        if (!src) throw new Error(`no image available for ${item.media_type}`);
        const image = await downloadImage(src, item.id, tmpImgDir);
        results[i] = {
          id: String(item.id),
          type: item.media_type,
          caption: cleanCaption(item.caption),
          permalink: item.permalink,
          timestamp: item.timestamp ?? null,
          image,
        };
      } catch (err) {
        warn(`Skipping post ${item?.id ?? "?"}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(DOWNLOADS_AT_ONCE, items.length) }, worker));
  const posts = results.filter(Boolean);
  if (items.length > 0 && posts.length === 0) throw new Error("the API answered but no images could be downloaded");
  return posts;
}

// ---------- source 2: last good data from the live site ----------

async function fromLiveSite() {
  if (!SITE_URL) throw new Error("SITE_URL is not set");
  const body = await getJson(`${SITE_URL}/posts.json`);
  const list = Array.isArray(body) ? body : body?.posts;
  if (!Array.isArray(list)) throw new Error("live posts.json has no posts array");

  const posts = [];
  for (const p of list.slice(0, LIMIT)) {
    try {
      if (typeof p?.image !== "string" || !/^ig\/[\w-]+\.(jpg|png|webp)$/.test(p.image)) throw new Error("bad image path");
      if (!isInstagramPermalink(p.permalink)) throw new Error("bad permalink");
      const image = await downloadImage(`${SITE_URL}/${p.image}`, path.parse(p.image).name, tmpImgDir);
      posts.push({ ...p, caption: cleanCaption(p.caption), image });
    } catch (err) {
      warn(`Previous post ${p?.id ?? "?"} not restored: ${err.message}`);
    }
  }
  if (list.length > 0 && posts.length === 0) throw new Error("none of the live images could be copied");
  return posts;
}

// ---------- main ----------

async function writePosts(posts, source) {
  const data = { generated: new Date().toISOString(), source, posts };
  const tmpFile = `${postsFile}.tmp`;
  await writeFile(tmpFile, JSON.stringify(data, null, 2) + "\n");
  await rename(tmpFile, postsFile);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  // Safe default first: whatever happens next, the site deploys with a valid (empty) grid
  // and no leftover placeholder images.
  await rm(finalImgDir, { recursive: true, force: true });
  await writePosts([], "none");

  let posts = [];
  let source = "none";

  try {
    await resetTmp();
    posts = await fromInstagram();
    source = "instagram-api";
  } catch (err) {
    warn(`Instagram API unavailable: ${err.message}. Falling back to the last deployed posts.`);
    try {
      await resetTmp();
      posts = await fromLiveSite();
      source = "previous-deploy";
    } catch (err2) {
      warn(`Could not reuse the last deployed posts: ${err2.message}. Publishing an empty grid.`);
      await resetTmp();
      posts = [];
      source = "none";
    }
  }

  await rename(tmpImgDir, finalImgDir);
  await writePosts(posts, source);
  log(`posts.json: ${posts.length} post(s) from ${source}.`);
}

main().catch(async (err) => {
  warn(`Unexpected error: ${err?.message ?? err}. Publishing an empty grid.`);
  try {
    await rm(tmpImgDir, { recursive: true, force: true });
    await writePosts([], "none");
  } catch {
    /* the workflow wrote an empty posts.json before running this script */
  }
}).finally(() => {
  process.exitCode = 0;
});
