// Post pages: keeps the text column (date, caption, links) fixed at the position it starts in while the
// media scrolls past. If it's too tall to fit on screen from there (a very long caption), it scrolls with
// the page instead, so nothing is cut off. On narrow screens the CSS stacks the page and this has no effect.
(function () {
  "use strict";

  var text = document.querySelector(".post-text");
  if (!text) return;

  function place() {
    text.style.position = "static"; // measure where it sits in the page, not where it's stuck
    var start = text.getBoundingClientRect().top + window.scrollY;
    var fits = start + text.offsetHeight <= window.innerHeight - 70; // 70: room for the footer icons
    text.style.top = fits ? start + "px" : "";
    text.style.position = fits ? "" : "static";
  }

  place();
  window.addEventListener("resize", place);
  if (document.fonts) document.fonts.ready.then(place);
})();
