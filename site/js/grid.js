// Renders the home-page Instagram grid from posts.json (written at build time
// by scripts/fetch-instagram.mjs). Images are local copies, never hotlinked.
(function () {
  "use strict";

  var grid = document.getElementById("grid");
  var message = document.getElementById("grid-message");
  if (!grid) return;

  var ALT_MAX = 150;
  var EAGER_COUNT = 3; // first row loads immediately; the rest lazy-load
  var SVG_NS = "http://www.w3.org/2000/svg";

  function showMessage() {
    if (message) message.hidden = false;
  }

  function clean(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function trim(text, max) {
    if (text.length <= max) return text;
    var cut = text.slice(0, max);
    var lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > max * 0.6) cut = cut.slice(0, lastSpace);
    return cut.replace(/[\s.,;:!?-]+$/, "") + "…";
  }

  function formatDate(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  }

  // Only accept what the build script produces: local images and Instagram permalinks.
  function isSafePost(p) {
    return p &&
      typeof p.image === "string" && /^ig\/[\w-]+\.(jpg|jpeg|png|webp|svg)$/.test(p.image) &&
      typeof p.permalink === "string" && /^https:\/\/(www\.)?instagram\.com\//.test(p.permalink);
  }

  function playIcon() {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "tile-play");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    var path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M8 5.5v13l11-6.5z");
    svg.appendChild(path);
    return svg;
  }

  function tile(post, index) {
    var caption = clean(post.caption);
    var isVideo = post.type === "VIDEO";
    var dateText = formatDate(post.timestamp);

    var li = document.createElement("li");
    li.className = "tile" + (isVideo ? " tile--video" : "");

    // Each square opens the post's own page on this site; without one (older data), the post on Instagram.
    var hasPage = typeof post.page === "string" && /^p\/[\w-]+\/$/.test(post.page);
    var a = document.createElement("a");
    a.href = hasPage ? post.page : post.permalink;
    if (!hasPage) {
      a.target = "_blank";
      a.rel = "noopener";
    }

    if (isVideo) {
      var label = document.createElement("span");
      label.className = "visually-hidden";
      label.textContent = "Video: ";
      a.appendChild(label);
    }

    var img = document.createElement("img");
    img.src = post.image;
    img.alt = caption ? trim(caption, ALT_MAX) : "Instagram post" + (dateText ? " from " + dateText : "");
    img.width = 640;
    img.height = 640;
    img.decoding = "async";
    if (index < EAGER_COUNT) {
      if (index === 0) img.setAttribute("fetchpriority", "high");
    } else {
      img.loading = "lazy";
    }
    a.appendChild(img);

    if (isVideo) a.appendChild(playIcon());

    if (!hasPage) {
      var newTab = document.createElement("span");
      newTab.className = "visually-hidden";
      newTab.textContent = " (opens in a new tab)";
      a.appendChild(newTab);
    }

    li.appendChild(a);
    return li;
  }

  fetch("posts.json")
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(function (data) {
      var posts = (Array.isArray(data) ? data : (data && data.posts) || []).filter(isSafePost);
      if (!posts.length) return showMessage();
      var frag = document.createDocumentFragment();
      posts.forEach(function (p, i) { frag.appendChild(tile(p, i)); });
      grid.appendChild(frag);
    })
    .catch(showMessage);
})();
