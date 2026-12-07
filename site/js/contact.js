// Contact form: sends to Formspree in the background, then goes to thanks.html.
// Without JavaScript the form still posts normally and Formspree shows its own
// confirmation page (custom redirects need a paid Formspree plan).
(function () {
  "use strict";

  var form = document.getElementById("contact-form");
  var status = document.getElementById("form-status");
  if (!form || !window.fetch || !window.FormData) return;

  var button = form.querySelector('button[type="submit"]');

  function say(text) {
    status.textContent = text;
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();

    var endpoint = form.getAttribute("action") || "";
    if (!/^https:\/\/formspree\.io\//.test(endpoint)) {
      say("This form isn’t connected yet: replace FORMSPREE_ENDPOINT in contact.html (see SETUP.md).");
      return;
    }

    // Honeypot filled in: almost certainly a bot. Pretend it worked.
    var trap = form.elements["_gotcha"];
    if (trap && trap.value) {
      window.location.href = form.dataset.thanks;
      return;
    }

    button.disabled = true;
    say("Sending…");

    fetch(endpoint, {
      method: "POST",
      body: new FormData(form),
      headers: { Accept: "application/json" }
    })
      .then(function (res) {
        if (res.ok) {
          window.location.href = form.dataset.thanks;
          return;
        }
        return res.json().catch(function () { return {}; }).then(function (data) {
          var detail = data && data.errors && data.errors.length
            ? data.errors.map(function (e) { return e.message; }).join(" ")
            : "";
          throw new Error(detail);
        });
      })
      .catch(function (err) {
        button.disabled = false;
        say("Sorry, your message couldn’t be sent. " +
          (err && err.message ? err.message + " " : "") +
          "Please try again in a moment.");
      });
  });
})();
