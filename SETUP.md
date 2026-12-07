# Setup guide

These are the one-off steps only you can do, because they need your Instagram, Meta, GitHub, Formspree and
domain accounts. Do them in order. Plan for about an hour, plus some waiting for DNS at the end.

Meta and GitHub change their screens often, so the button names here may not match exactly. The steps
themselves stay the same.

**Keep your Squarespace site running until the very last step.** Nothing below affects it until you change DNS.

---

## 1. Make @surfacecollider a professional account and link it to a Facebook Page

The home-page grid shows the posts from **@surfacecollider** (<https://www.instagram.com/surfacecollider/>).
The site uses the *Instagram API with Facebook Login*. It reads the posts through a Facebook Page that
@surfacecollider is linked to, so the account needs to be professional and linked to a Page you manage.

**1a. Switch to a Creator account** (skip if it already is one)

1. In the Instagram app, switch to **@surfacecollider**, open its profile and tap **☰** (top right).
2. Go to **Settings and activity → Account type and tools → Switch to professional account**.
3. Pick a category (for example *Artist*) and choose **Creator**.

Your posts and followers stay the same.

**1b. Link it to a Facebook Page**

Use a Page you already manage, or create a new one (for example *Surface Collider*) at
<https://www.facebook.com/pages/create>. Linking doesn't post anything or change what visitors see.

- **From Facebook:** open the Page, switch into it, then go to **Settings → Linked accounts → Instagram → Connect** and
  log in as @surfacecollider.
- **Or from Instagram:** as @surfacecollider, go to **Edit profile → Page → Connect a Facebook Page** and pick the Page.

---

## 2. Get a Page access token from the Meta app

You need a **Page access token** for that Page. Made the way below, it **never expires**, so there's nothing to
refresh later.

**2a. The app** (skip if you've already created one)

1. Go to <https://developers.facebook.com> and log in with the Facebook account that manages the Page. If asked,
   register as a developer (free).
2. Click **My Apps → Create App**, give it any name (for example `jamesirwin.net feed`) and choose the use case
   **Manage messaging & content on Instagram**. You don't need a business portfolio. The app stays in
   **Development** mode. Because you're only reading your own account, you don't need App Review or to publish it.

**2b. Permissions**

1. In the app, open **Use cases → Manage messaging & content on Instagram → Customize → API setup with Facebook login**.
2. Make sure these permissions are added (status *Ready for testing*):
   `instagram_basic`, `pages_show_list`, `pages_read_engagement`.
   If your Page belongs to a business portfolio (Meta Business Suite), add `business_management` too.
   Ignore the rest.

**2c. Short-lived user token**

1. Open the **Graph API Explorer**: <https://developers.facebook.com/tools/explorer/>
2. On the right:
   - **Meta App:** your app
   - **User or Page:** *Get User Access Token*
   - **Permissions:** add the same permissions as in 2b
3. Click **Generate Access Token**. In the pop-up, continue as yourself and, when asked, tick **the Page** and
   **@surfacecollider**. Allow the access it asks for.

**2d. Make it long-lived**

1. Copy the token from the **Access Token** box.
2. Paste it into the **Access Token Debugger**: <https://developers.facebook.com/tools/debug/accesstoken/>,
   click **Debug**, then at the bottom click **Extend Access Token**. Copy the new token it shows. This user
   token lasts 60 days, but you only need it for the next step.

**2e. Get the Page token** (this is the one the site uses)

1. Back in the Graph API Explorer, paste the extended token into the **Access Token** box.
2. In the query field enter the following and click **Submit**:

   ```
   me/accounts?fields=name,access_token,instagram_business_account{username}
   ```

3. Find the Page whose `instagram_business_account` shows `"username": "surfacecollider"`, and copy **that Page's**
   `access_token`.
4. Check it in the Access Token Debugger: it should say **Type: Page** and **Expires: Never**.
5. Test it by opening this in your browser, with the Page token in place of `YOUR_TOKEN`:

   ```
   https://graph.facebook.com/v27.0/me?fields=name,instagram_business_account{username}&access_token=YOUR_TOKEN
   ```

   You should see your Page's name and `"username":"surfacecollider"`. Then close the tab and clear it from your
   browser history.

> Treat the token like a password. Don't email it, commit it or paste it anywhere except the GitHub secret in step 3.
> It stops working if you change your **Facebook** password, stop being an admin of the Page, unlink @surfacecollider
> from the Page, or remove the app. If that happens, repeat 2c–2e and update the `IG_TOKEN` secret.

---

## 3. GitHub: repository, secrets and Pages

### 3a. Create the repository and push the code

1. On <https://github.com/new> create a **public** repository, for example `jamesirwin.net`. Don't add a README.
2. In a terminal in this project folder:

   ```sh
   git init -b main
   git add .
   git commit -m "Static rebuild of jamesirwin.net"
   git remote add origin https://github.com/jamesairwin/jamesirwin.net.git
   git push -u origin main
   ```

   The first deploy will fail until steps 3b–3d are done. That's expected.

### 3b. Turn on Pages with GitHub Actions

Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
Leave **Custom domain** empty for now. You'll add it in step 5.

### 3c. Add the `IG_TOKEN` secret

**Settings → Secrets and variables → Actions → New repository secret**

- Name: `IG_TOKEN`
- Secret: the **Page** token from step 2e

### 3d. Run the first deploy

**Actions → Build and deploy site → Run workflow**. When it goes green, your site is live at
`https://YOUR-USERNAME.github.io/jamesirwin.net/`.

In the run's log, the **Fetch Instagram posts** step should show `Instagram account: @surfacecollider` and end with
`posts.json: N post(s) from instagram-api.`, where N is the number of posts on the account. A yellow warning there means it fell back to older posts or an empty
grid. The warning says why.

From now on the site rebuilds automatically: on every push to `main`, and every 6 hours to pick up new posts.

---

## 4. Formspree (contact form)

The free plan allows 50 submissions a month.

1. Sign up at <https://formspree.io> with the email address that should receive messages, and confirm it.
2. Click **New form**, name it `jamesirwin.net contact`, and send submissions to that email address.
3. Copy the form's endpoint. It looks like `https://formspree.io/f/abcdwxyz`.
4. Open `site/contact.html`, find **FORMSPREE_ENDPOINT** (there's a marked comment just above it) and replace it
   with the full endpoint:

   ```html
   <form class="contact-form" id="contact-form" action="https://formspree.io/f/xkjbgglo" method="POST" data-thanks="thanks.html">
   ```

5. Commit and push. The site redeploys by itself.
6. Send yourself a test message from the live site. You should land on the "Thank you!" page and receive an email.
   Formspree may ask you to confirm the very first submission.

How it behaves:
- **With JavaScript** (almost everyone), the form sends in the background and then shows `thanks.html`.
- **Without JavaScript**, it still sends, but Formspree shows its own thank-you page. A custom redirect there needs a
  paid plan.
- A hidden *honeypot* field catches simple spam bots. Formspree silently drops any submission where it's filled in.

---

## 5. Point jamesirwin.net at GitHub Pages

The site will use **www.jamesirwin.net** as its main address, as Squarespace does now, so existing links and search
results keep working. Visitors to `jamesirwin.net` are redirected to it. Old addresses like `/about` and `/contact`
also keep working.

### 5a. Test on the github.io address first

Go through this checklist on `https://YOUR-USERNAME.github.io/jamesirwin.net/`, on a computer **and** on your phone:

- [ ] Home shows all the **@surfacecollider** posts, as square tiles in a grid.
- [ ] Clicking a tile opens the post on Instagram in a new tab.
- [ ] Video and Reel tiles show the small play icon.
- [ ] About: the text is complete and correct, and the links work.
- [ ] Contact: a test message arrives in your inbox and you land on the thank-you page.
- [ ] Contact: submitting with an empty field is blocked with a message.
- [ ] Footer icons go to Instagram, Vimeo and Facebook, each in a new tab.
- [ ] Nav links work on every page, and the current page is highlighted in blue.
- [ ] Open the latest **Build and deploy site** run and check that the token doesn't appear anywhere in the log.
      Masked values show as `***`.

Only continue once everything is ticked.

### 5b. Verify the domain with GitHub (recommended)

This stops anyone else from claiming your domain on GitHub Pages.

**Profile picture → Settings → Pages → Add a domain**, enter `jamesirwin.net`, and add the TXT record GitHub shows
you at your DNS provider. Wait until GitHub says it's verified.

### 5c. Add the custom domain to the repository

Repository **Settings → Pages → Custom domain**: enter `www.jamesirwin.net` and **Save**.
GitHub will report a DNS problem until 5d is done. That's expected.

> The repository includes a `site/CNAME` file containing `www.jamesirwin.net`. With an Actions-based deploy like
> this one, GitHub ignores that file. The **Custom domain** setting above is what actually counts. The file is kept
> only as a record of the intended domain.

### 5d. Change the DNS records

First, find out where your domain's DNS is managed. If you bought the domain through Squarespace, it's under
**Squarespace → Domains → jamesirwin.net → DNS**. Otherwise it's at your registrar.

**Don't touch MX records, or TXT records used for email** (SPF, DKIM, DMARC, Google Workspace, etc.).
They run your `@jamesirwin.net` email, which is separate from the website.

1. **A day before:** if your provider lets you, lower the TTL on the records below to 5 minutes. This makes the
   switch, and any rollback, quick.
2. **Delete the Squarespace website records:**
   - A records on `@` pointing to `198.185.159.x` or `198.49.23.x`
   - the `www` CNAME pointing to `ext-cust.squarespace.com`
   - in Squarespace Domains, the **Squarespace Defaults** preset that contains these
3. **Add the GitHub Pages records:**

   | Type  | Host / Name | Value                    |
   |-------|-------------|--------------------------|
   | A     | `@`         | `185.199.108.153`        |
   | A     | `@`         | `185.199.109.153`        |
   | A     | `@`         | `185.199.110.153`        |
   | A     | `@`         | `185.199.111.153`        |
   | AAAA  | `@`         | `2606:50c0:8000::153`    |
   | AAAA  | `@`         | `2606:50c0:8001::153`    |
   | AAAA  | `@`         | `2606:50c0:8002::153`    |
   | AAAA  | `@`         | `2606:50c0:8003::153`    |
   | CNAME | `www`       | `YOUR-USERNAME.github.io` |

   The CNAME value is just your GitHub username plus `.github.io`, without the repository name.
   Double-check the IP addresses against GitHub's guide, which is the authoritative list:
   <https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site>

### 5e. Turn on HTTPS

1. Go back to **Settings → Pages**. Once the DNS check passes, which takes from a few minutes to a few hours,
   tick **Enforce HTTPS**.
2. If the box stays greyed out for more than 24 hours, remove the custom domain, save, add it back and save again.
   This retriggers the certificate.
3. Run **Build and deploy site** once more, so the feed's fallback points at the new address.

### 5f. Check the live domain

- [ ] `https://www.jamesirwin.net` loads the new site with a padlock.
- [ ] `http://jamesirwin.net` and `https://jamesirwin.net` both redirect to `https://www.jamesirwin.net`.
- [ ] `https://www.jamesirwin.net/about` and `/contact` work.
- [ ] The contact form still sends.
- [ ] Your `@jamesirwin.net` email still sends and receives.
- [ ] Check it on mobile data too, not just home Wi-Fi, which may have the old DNS cached.

### 5g. Only then: cancel Squarespace

1. Wait a few days with everything working.
2. In Squarespace, disconnect Instagram from the old site if it's still connected.
3. Cancel the **website** subscription.
4. **Keep the domain.** If it's registered through Squarespace, the domain is a separate yearly renewal. Cancelling
   the website doesn't cancel it, and letting it lapse would take the site and your email offline. You can keep it
   at Squarespace Domains or transfer it to another registrar later. If you transfer, recreate the DNS records above,
   plus your email records.

---

## Ongoing care

- **Nothing to do day to day.** New Instagram posts appear within about 6 hours.
- **Inactivity:** GitHub switches off scheduled workflows in public repositories after 60 days with no commits.
  The deploy workflow re-enables itself on its scheduled runs, to prevent this. GitHub also emails you before
  switching anything off. If you get that email, click the link to keep the workflow running, or just push any
  small change.
- **Token problems:** the Page token doesn't expire, but it stops working after a Facebook password change or if
  the Page link changes (see the note at the end of step 2). The site then keeps showing the last good posts, and
  the **Fetch Instagram posts** step shows a yellow warning. Repeat steps 2c–2e and update `IG_TOKEN`.
  If new posts stop appearing, that's the first place to look.
- **Every 2 months: renew Meta's data access.** Separately from the token, Meta limits an app's access to your data
  to 90 days after you last logged in to it (**Data Access Expires** in the Access Token Debugger). To restart that
  clock, open the Graph API Explorer, choose your app and click **Generate Access Token**. You don't need to change
  `IG_TOKEN`. Put a repeating reminder in your calendar.
- **Action updates:** Dependabot opens a pull request when the workflow actions have new versions. Merging those
  keeps the deploy working.
