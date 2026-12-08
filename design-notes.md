# Design notes: jamesirwin.net (current Squarespace site)

Captured 2026-12-06 from the live site's HTML, its theme stylesheet and headless-browser screenshots
(see `capture/screenshots/`). Values are taken from the theme CSS, not estimated, unless marked "approx."

## Overall feel

Stark, flat and loud. The whole page is one saturated neon green, with black system-sans text and
electric-blue links. There are no borders, cards, shadows or images in the chrome. The header and footer
are fixed and use the same green, so the content scrolls between two invisible bars.

## Colours

| Role                         | Value      |
|------------------------------|------------|
| Page, header, footer background | `#00ff2b` (neon green) |
| Body text and headings       | `#000`     |
| Links, active nav, hover     | `#001eff` (electric blue) |
| Social icons                 | `#001eff`  |
| Form inputs background       | `#fafafa`, border `1px solid #ccc` |
| "(required)" hint            | muted grey-green (approx. `#000` at ~60% opacity) |

## Typography

Squarespace used **Arial, Helvetica, sans-serif**. The rebuild uses **Work Sans** instead, self-hosted (regular and
bold, subset to Latin, about 15 KB per weight, SIL Open Font License) in `site/assets/fonts/`, so no request goes to
Google. The fallbacks are "Helvetica Neue", Helvetica, Arial, sans-serif.
Squarespace also loads Typekit and Work Sans, but nothing visible uses them. (The rebuild drops Typekit and now uses Work Sans deliberately, see above.)

| Element             | Size  | Weight | Line height | Other              |
|---------------------|-------|--------|-------------|--------------------|
| Base / body / `p`   | 13px  | 400    | 2em (26px)  | `p` margin `0 0 1.25em` |
| Site title "James Irwin" | 17px | 400 | 1      | `letter-spacing: 2px` (removed in the rebuild: the header shows only the nav, in uppercase, aligned with the content) |
| Nav links           | 13px  | 400    | 1.9em       |                    |
| Section labels on About (Bio, CV, Education…) | 13px | 700 | 2.7em | Same size as body, bold only |

Headings are not bigger than body text. The hierarchy comes from weight and spacing alone.

## Links

- Colour `#001eff`, no underline at rest.
- On hover: a 1px solid `#001eff` bottom border appears instantly and fades out over 0.5s.
- Active nav item: blue with the 1px bottom border, `padding-bottom: 2px`.
- Inactive nav items: black, turning blue with the underline on hover.

## Layout and spacing

### Header (fixed, full width, green)
- Site title at left, 35px from the left edge, with 35px padding above and below.
- Nav sits inline to the right of the title, 35px after it. Items are 24px apart.
  Order: **Latest** (home), **About**, **Contact**.
- Header height is approx. 85px.

### Main content
- `max-width: 1200px`, left-aligned (not centred).
- Top margin 85px to clear the header, plus padding `85px 30px 23px` inside, so content starts at approx. 170–180px from the top.
- Text runs to about 11/12 of the content width on About (approx. 1045px line length at 1280px wide).
- The Contact form sits in the left half (approx. 560px wide).

### Footer (fixed to the bottom, green)
- Padding `1.5em 0 .7em`, minimum height 32px.
- Social icons are right-aligned with 35px right padding and 12px gaps between them.
  Shown as Instagram, Vimeo, Facebook. Line glyphs at approx. 20px, in blue.
- No footer text.

### Home: Instagram grid
- Squarespace "grid" gallery: **3 columns** with a **20px gutter**, in **square slots** of approx. 366px at 1200px max width.
- Squarespace does *not* crop. Portrait images are fitted inside the square slot, which leaves green side gaps.
  The rebuild does the same (`object-fit: contain`). Unlike Squarespace, video tiles have no play icon, because every tile opens the post's own page.
- Squarespace shows title or excerpt metadata on hover. The rebuild leaves it out: no hover captions (captions stay in the alt text).
- Tiles open the post's own page on this site (`/p/<code>/`), in the same tab. (On Squarespace they opened the post
  on Instagram in a new tab.) The footer social icons open in a new tab. Links in the About text open in the same tab.

### Post pages (new; not on the Squarespace site)
- Desktop: a 1000px-wide block placed left of centre (the space to its right is twice the space to its left).
  The media column sits on the left, right-aligned against a fixed 340px text column, with a 50px gap. The text column
  is in the same place on every post and stays put while a carousel's images scroll past.
- Each image or video is sized to its own shape, never taller than the screen. Videos get a 2px #ccc border.
- Carousels: every image and video, stacked.
- Text column: date (bold, uppercase), full caption with #hashtags and @mentions linked to Instagram,
  "View on Instagram", then ← Newer / All work / Older →.
- Below 900px wide: media first, text below.
- Every post on the account is shown, and there is no "load more".
- Captions in use look like: "Images from LoRA-BOT stream: 07.06.2026 at 19:41 - GPU NODE 220.130.209.122".

### Contact form
- Labels sit above the fields. Each field has a 2em bottom margin.
- Inputs have 12px padding, square corners, 12px text, and a `#fafafa` background with a `#ccc` border.
- First and Last Name sit side by side at 48% width each.
- The message textarea is approx. 100px tall.
- The Submit button renders as a small, plain, native-looking grey button.

### About
- One long column. No images.
- Bold labels separate the sections. CV entries are lines starting with "- ".

## Responsive behaviour

- On mobile, the same inline page links stay at the top, as on desktop (confirmed by James on 2026-12-06).
  The theme CSS defines a "Menu" toggle below 640px, but the live site doesn't show one, so the rebuild doesn't have one either.
- The grid stays multi-column on mobile in the screenshot (Squarespace shrinks the slots).
- Header and footer stay fixed on mobile too.

## Page metadata

- `<html lang="en-GB">`
- Titles follow "Page — James Irwin" (Home is just "James Irwin").
- No meta description is set.
- Favicon: a 270×270 PNG of a twisting Möbius-like ribbon, saved as `assets/favicon.png`.

## Not carried over

All Squarespace scripts, YUI, class names, Typekit, the Work Sans font, the page fade-in on load
(`#navigator` opacity transition) and Squarespace's lazy-loader.
