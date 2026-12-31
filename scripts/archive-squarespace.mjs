// Saves everything in a Squarespace export (WordPress .xml) as plain files,
// before the Squarespace account is closed and its image links stop working.
//
//   node --experimental-fetch scripts/archive-squarespace.mjs capture/squarespace-export.xml squarespace-archive
//
// For each page and post it writes <out>/<pages|posts>/<slug>/index.html with the
// original text, the images downloaded beside it at full size, and video embeds
// (YouTube, Vimeo, SoundCloud, Instagram) kept as links. <out>/index.html lists them all.
// Safe to re-run: images already saved are skipped.

import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";

const [xmlPath = "capture/squarespace-export.xml", outDir = "squarespace-archive"] = process.argv.slice(2);
const AT_ONCE = 6;

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  if (!m) return "";
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return cdata ? cdata[1] : m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// Full-size https address for a Squarespace image, without its query string.
function imageUrl(src) {
  const u = new URL(src.replace(/&amp;/g, "&").replace(/^\/\//, "https://"));
  u.protocol = "https:";
  u.search = "";
  return u.toString();
}

function fileName(url, n) {
  let base = decodeURIComponent(url.split("/").filter(Boolean).pop() || "image");
  if (base === "img.png") base = decodeURIComponent(url.split("/").slice(-2, -1)[0]);
  base = base.replace(/\+/g, " ").replace(/[^\w.() -]+/g, "_").replace(/\s+/g, "_");
  if (!/\.(jpe?g|png|gif|webp)$/i.test(base)) base += ".jpg";
  return String(n).padStart(2, "0") + "-" + base;
}

async function exists(p) {
  try { return (await stat(p)).size > 0; } catch { return false; }
}

async function download(url, dest) {
  if (await exists(dest)) return "cached";
  for (const attempt of [1, 2, 3]) {
    try {
      // Without this Accept header Squarespace sends a smaller WebP copy instead of the original file
      const res = await fetch(url + "?format=original", { headers: { Accept: "image/jpeg,image/png,image/gif,*/*;q=0.1" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (/webp/.test(res.headers.get("content-type") || "")) throw new Error("got a WebP copy, not the original");
      await writeFile(dest, Buffer.from(await res.arrayBuffer()));
      return "saved";
    } catch (err) {
      if (attempt === 3) return "failed: " + err.message;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

// Turn embeds into something that still works offline: a link plus the embed itself.
function embedLinks(html) {
  const links = [];
  for (const m of html.matchAll(/(?:src|value)="((?:https?:)?\/\/[^"]*(?:youtube\.com|vimeo\.com|soundcloud\.com|instagram\.com)[^"]*)"/g)) {
    let u = m[1].replace(/&amp;/g, "&").replace(/^\/\//, "https://");
    let y = u.match(/youtube\.com\/(?:embed|v)\/([\w-]+)/);
    if (y) u = "https://www.youtube.com/watch?v=" + y[1];
    let v = u.match(/player\.vimeo\.com\/video\/(\d+)/);
    if (v) u = "https://vimeo.com/" + v[1];
    let s = u.match(/url=([^&]+)/);
    if (/soundcloud/.test(u) && s) u = decodeURIComponent(s[1]);
    let i = u.match(/instagram\.com\/(reel|p)\/([\w-]+)/);
    if (i) u = `https://www.instagram.com/${i[1]}/${i[2]}/`;
    if (!links.includes(u)) links.push(u);
  }
  for (const m of html.matchAll(/data-html="([^"]*)"/g)) links.push(...embedLinks(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")));
  return [...new Set(links)];
}

function pageHtml({ title, date, status, link, body, embeds }) {
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { max-width: 900px; margin: 40px auto; padding: 0 20px; font: 15px/1.6 "Work Sans", Helvetica, Arial, sans-serif; }
  img, iframe { display: block; max-width: 100%; height: auto; margin: 20px 0; }
  iframe { aspect-ratio: 16 / 9; width: 100%; }
  .meta { color: #555; }
</style>
</head>
<body>
<p><a href="../../index.html">All archived pages</a></p>
<h1>${esc(title)}</h1>
<p class="meta">${esc(date)}${status !== "publish" ? " · " + esc(status) : ""} · was at jamesirwin.net${esc(link)}</p>
${embeds.length ? `<p><strong>Videos and sound (hosted elsewhere, not on Squarespace):</strong></p>\n<ul>\n${embeds.map((u) => `  <li><a href="${esc(u)}">${esc(u)}</a></li>`).join("\n")}\n</ul>\n` : ""}
${body}
</body>
</html>
`;
}

const xml = await readFile(xmlPath, "utf8");
const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
const entries = [];
const seenSlugs = new Set();

for (const it of items) {
  const type = tag(it, "wp:post_type");
  if (type !== "page" && type !== "post") continue;
  const link = tag(it, "link").trim();
  const title = tag(it, "title").trim() || "(untitled)";
  let slug = (link.split("/").filter(Boolean).pop() || "page").replace(/[^\w-]+/g, "-");
  while (seenSlugs.has(type + slug)) slug += "-2";
  seenSlugs.add(type + slug);
  const pub = tag(it, "pubDate").trim();
  const d = new Date(pub);
  entries.push({
    type, link, title, slug,
    when: isNaN(d) ? 0 : d.getTime(),
    date: isNaN(d) ? "" : d.toISOString().slice(0, 10),
    status: tag(it, "wp:status").trim(),
    content: tag(it, "content:encoded"),
  });
}

let saved = 0, cached = 0;
const failures = [];
const emptyEntries = [];

for (const e of entries) {
  const dir = path.join(outDir, e.type === "page" ? "pages" : "posts", e.slug);
  await mkdir(dir, { recursive: true });

  let body = e.content
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<noscript>[\s\S]*?<\/noscript>/g, "")
    // Squarespace video slides keep their embed in data-html; show the cover image only
    .replace(/<div class="sqs-video-overlay"[^>]*>/g, "<div>")
    // Old Flash embeds no longer play anywhere: links replace them below
    .replace(/<object[\s\S]*?<\/object>/g, "");
  const embeds = embedLinks(e.content);

  const urls = [];
  for (const m of body.matchAll(/<img\b[^>]*?\bsrc="([^"]+)"/g)) {
    if (!/squarespace-cdn\.com/.test(m[1])) continue;
    const u = imageUrl(m[1]);
    if (!urls.includes(u)) urls.push(u);
  }
  const names = new Map(urls.map((u, i) => [u, fileName(u, i + 1)]));

  for (let i = 0; i < urls.length; i += AT_ONCE) {
    await Promise.all(urls.slice(i, i + AT_ONCE).map(async (u) => {
      const r = await download(u, path.join(dir, names.get(u)));
      if (r === "saved") saved++;
      else if (r === "cached") cached++;
      else failures.push(`${e.title}: ${u} (${r})`);
    }));
  }

  body = body.replace(/(<img\b[^>]*?\bsrc=")([^"]+)(")/g, (all, a, src, b) =>
    /squarespace-cdn\.com/.test(src) ? a + names.get(imageUrl(src)) + b : all)
    .replace(/\s(data-image|data-load|data-image-id|data-image-dimensions|data-image-focal-point|elementtiming)="[^"]*"/g, "");

  const text = body.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").trim();
  e.images = urls.length;
  e.embeds = embeds.length;
  if (!urls.length && !embeds.length && !text) emptyEntries.push(e);

  await writeFile(path.join(dir, "index.html"), pageHtml({ ...e, body, embeds }));
}

const row = (e) => `  <li><a href="${e.type === "page" ? "pages" : "posts"}/${esc(e.slug)}/index.html">${esc(e.title)}</a> <span>${esc(e.date)}${e.status !== "publish" ? " · " + esc(e.status) : ""} · ${e.images} image(s)${e.embeds ? ", " + e.embeds + " video/sound link(s)" : ""}</span></li>`;
const pages = entries.filter((e) => e.type === "page");
const posts = entries.filter((e) => e.type === "post").sort((a, b) => b.when - a.when);

await writeFile(path.join(outDir, "index.html"), `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>jamesirwin.net: Squarespace archive</title>
<style>
  body { max-width: 900px; margin: 40px auto; padding: 0 20px; font: 15px/1.6 "Work Sans", Helvetica, Arial, sans-serif; }
  li { margin: 4px 0; } span { color: #555; }
</style>
</head>
<body>
<h1>jamesirwin.net: Squarespace archive</h1>
<p>Saved ${new Date().toISOString().slice(0, 10)} from the Squarespace export, before the account was closed.</p>
<h2>Pages (${pages.length})</h2>
<ul>
${pages.map(row).join("\n")}
</ul>
<h2>Blog posts (${posts.length})</h2>
<ul>
${posts.map(row).join("\n")}
</ul>
</body>
</html>
`);

console.log(`Archived ${pages.length} page(s) and ${posts.length} post(s) to ${outDir}.`);
console.log(`Images: ${saved} downloaded, ${cached} already saved, ${failures.length} failed.`);
if (failures.length) console.log("Failed:\n  " + failures.join("\n  "));
if (emptyEntries.length) console.log("Empty in the export (nothing to save):\n  " + emptyEntries.map((e) => `${e.title} [${e.status}] ${e.link}`).join("\n  "));
