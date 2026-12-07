#!/usr/bin/env node
// Builds one page per Instagram post, from <out>/posts.json (written by fetch-instagram.mjs) and
// templates/post.html:
//
//   SITE_URL=https://www.jamesirwin.net  node scripts/build-pages.mjs _site
//
// Writes <out>/p/<code>/index.html for every post (the code is the one in the post's Instagram address),
// and <out>/sitemap.xml. Needs Node 16+, no dependencies.

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = path.resolve(process.argv[2] ?? "_site");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = path.join(ROOT, "templates", "post.html");
// The public address, for canonical links, sharing previews and the sitemap.
const SITE = (process.env.SITE_URL || "https://www.jamesirwin.net").replace(/\/+$/, "");
const PAGE_ROOT = "../../"; // from p/<code>/ back to the site root
const TITLE_MAX = 70;
const DESCRIPTION_MAX = 160;

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function shorten(text, max) {
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  if (space > max * 0.6) cut = cut.slice(0, space);
  return cut.replace(/[\s.,;:!?-]+$/, "") + "…";
}

function formatDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

// The caption as paragraphs, keeping single line breaks, with #hashtags and @mentions linked to Instagram.
function captionHtml(caption) {
  if (!caption) return "";
  const paras = caption.split(/\n{2,}/).map((para) => {
    let html = "";
    let last = 0;
    const re = /([#@])([\p{L}\p{N}_](?:[\p{L}\p{N}_.]*[\p{L}\p{N}_])?)/gu;
    for (let m; (m = re.exec(para)); ) {
      // Skip "@" inside email addresses and "#" glued to the end of a word.
      if (m.index > 0 && /[\p{L}\p{N}_]/u.test(para[m.index - 1])) continue;
      const href = m[1] === "#"
        ? `https://www.instagram.com/explore/tags/${encodeURIComponent(m[2])}/`
        : `https://www.instagram.com/${encodeURIComponent(m[2])}/`;
      html += esc(para.slice(last, m.index)) + `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(m[0])}</a>`;
      last = re.lastIndex;
    }
    return `        <p>${html + esc(para.slice(last))}</p>`;
  });
  return `      <div class="post-caption">\n${paras.join("\n")}\n      </div>`;
}

const PLAY_ICON = '<svg class="tile-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>';

function mediaHtml(post, title) {
  const n = post.media.length;
  return post.media.map((m, i) => {
    const label = n > 1 ? `${title} (${i + 1} of ${n})` : title;
    const lazy = i > 0 ? ' loading="lazy"' : "";
    if (m.type === "video") {
      const poster = m.poster ? ` poster="${esc(PAGE_ROOT + m.poster)}"` : "";
      return `      <video src="${esc(PAGE_ROOT + m.src)}"${poster} controls playsinline preload="metadata" aria-label="${esc(label)}"></video>`;
    }
    if (m.type === "video-link") {
      return `      <a class="post-video-link" href="${esc(post.permalink)}" target="_blank" rel="noopener">` +
        `<img src="${esc(PAGE_ROOT + m.poster)}" alt="${esc(label)}"${lazy} decoding="async">${PLAY_ICON}` +
        `<span class="visually-hidden">Play this video on Instagram (opens in a new tab)</span></a>`;
    }
    return `      <img src="${esc(PAGE_ROOT + m.src)}" alt="${esc(label)}"${lazy} decoding="async">`;
  }).join("\n");
}

const SAFE = /^(ig|media)\/[\w-]+\.(jpg|png|webp|mp4|svg)$/;

function isSafe(post) {
  return post && /^[\w-]+$/.test(post.code ?? "") &&
    /^https:\/\/(www\.)?instagram\.com\//.test(post.permalink ?? "") &&
    SAFE.test(post.image ?? "") &&
    Array.isArray(post.media) && post.media.length > 0 &&
    post.media.every((m) =>
      (m.type === "image" && SAFE.test(m.src)) ||
      (m.type === "video" && SAFE.test(m.src) && (!m.poster || SAFE.test(m.poster))) ||
      (m.type === "video-link" && SAFE.test(m.poster)));
}

async function main() {
  const template = await readFile(TEMPLATE, "utf8");
  const data = JSON.parse(await readFile(path.join(OUT_DIR, "posts.json"), "utf8"));
  const posts = (Array.isArray(data) ? data : data.posts ?? []).filter((p) => {
    if (isSafe(p)) return true;
    console.log(`Skipping a post with unexpected data (${p?.id ?? "?"})`);
    return false;
  });

  await rm(path.join(OUT_DIR, "p"), { recursive: true, force: true });

  for (const [i, post] of posts.entries()) {
    const firstLine = (post.caption ?? "").split("\n").find((l) => l.trim()) ?? "";
    const date = formatDate(post.timestamp);
    const title = shorten(firstLine, TITLE_MAX) || `Work from ${date || "Instagram"}`;
    const description = shorten(post.caption ?? "", DESCRIPTION_MAX) || title;
    const newer = posts[i - 1], older = posts[i + 1];
    const values = {
      root: PAGE_ROOT,
      title: esc(title),
      description: esc(description),
      url: esc(`${SITE}/p/${post.code}/`),
      image_url: esc(`${SITE}/${post.image}`),
      datetime: esc(post.timestamp ?? ""),
      date: esc(date),
      caption: captionHtml(post.caption ?? ""),
      media: mediaHtml(post, title),
      permalink: esc(post.permalink),
      newer: newer
        ? `<a class="post-prev" href="${PAGE_ROOT}p/${newer.code}/" rel="prev">← Newer</a>`
        : '<span class="post-prev" aria-hidden="true"></span>',
      older: older
        ? `<a class="post-next" href="${PAGE_ROOT}p/${older.code}/" rel="next">Older →</a>`
        : '<span class="post-next" aria-hidden="true"></span>',
    };
    const html = template.replace(/\{\{(\w+)\}\}/g, (all, key) => (key in values ? values[key] : all));
    const dir = path.join(OUT_DIR, "p", post.code);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), html);
  }

  // Sitemap: the main pages and every post page.
  const urls = ["", "about", "contact"].map((p) => `${SITE}/${p}`)
    .concat(posts.map((p) => `${SITE}/p/${p.code}/`));
  await writeFile(path.join(OUT_DIR, "sitemap.xml"),
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join("\n") + "\n</urlset>\n");

  console.log(`Built ${posts.length} post page(s) and sitemap.xml.`);
}

main().catch((err) => {
  console.log(`::warning::Post pages not built: ${err.message}`);
  process.exitCode = 0; // the rest of the site still deploys
});
