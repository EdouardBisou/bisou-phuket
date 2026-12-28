/**
 * The drawing of /menu: Sanity content in, HTML out. No file, no network, no
 * clock, so the same menu always draws the same page.
 *
 * Two callers, one drawing: scripts/build-site.mjs writes the static page, and
 * api/menu-live.mjs draws it again while guests read it (static/menu/live.js).
 * It lives apart from the build so the function ships without the build's
 * folders.
 */


import { createHash } from 'node:crypto';

// ---------- helpers ----------
export function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

export function fmtPrice(price, priceNote) {
  if (price == null && !priceNote) return '';
  if (price == null) return priceNote;
  const n = Number(price).toLocaleString('en-US');
  return priceNote ? `${n} THB, ${priceNote}` : `${n} THB`;
}

export function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Build a Sanity CDN URL with width/quality/format-auto. Falls through unchanged
// if the URL is not a Sanity CDN URL (e.g. legacy WordPress URLs in some fallbacks).
export function sanityImg(url, { width, quality = 80, autoFormat = true } = {}) {
  if (!url) return '';
  if (!url.includes('cdn.sanity.io')) return url;
  try {
    const u = new URL(url);
    if (width) u.searchParams.set('w', String(width));
    if (quality) u.searchParams.set('q', String(quality));
    if (autoFormat) u.searchParams.set('auto', 'format');
    return u.toString();
  } catch {
    return url;
  }
}

// ---------- renderers ----------
export function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Bilingual text: emits an English + Russian span pair; CSS shows one at a
// time based on html[data-menu-lang] (the /menu EN/РУС toggle). When no
// Russian exists yet, emits the English alone so it can never be hidden,
// a graceful fallback while the staff fills translations in Sanity.
export function bi(en, ru) {
  const r = ru == null ? '' : String(ru).trim();
  if (!r) return escHtml(en);
  return `<span class="i18n-en">${escHtml(en)}</span><span class="i18n-ru" lang="ru">${escHtml(r)}</span>`;
}

// Mobile photo menu (/menu): food categories only, rendered as a sticky chip
// bar + photo-grid sections. Each dish is photo + name + price; the full-res
// image goes on data-full for the tap-to-zoom lightbox. A dish without a photo
// still renders (discreet placeholder) so a category never shows a hole.
export function renderPhotoMenu(categories, { kinds = ['food'], exclude = [] } = {}) {
  if (!categories || categories.length === 0) return null;
  const food = categories.filter(
    (c) => kinds.includes(c.kind) && (c.items || []).length && !exclude.includes(slugify(c.title))
  );
  if (!food.length) return null;

  const chips = food
    .map(
      (cat) =>
        `<a class="pm-chip" href="#cat-${slugify(cat.title)}" data-chip="cat-${slugify(cat.title)}">${bi(cat.title, cat.titleRu)}</a>`
    )
    .join('\n        ');

  const sections = food
    .map((cat) => {
      const cards = (cat.items || [])
        .map((it) => {
          const price = fmtPrice(it.price, it.priceNote);
          const raw = it.image && it.image.url ? it.image.url : '';
          const thumb = raw ? sanityImg(raw, { width: 640, quality: 70 }) : '';
          const full = raw ? sanityImg(raw, { width: 1400, quality: 82 }) : '';
          const media = thumb
            ? `<button class="pm-dish__media" type="button" data-pm-zoom data-full="${escAttr(full)}" aria-label="${escAttr(it.name)}">
              <img class="pm-dish__img" src="${escAttr(thumb)}" alt="${escAttr(it.name)}" loading="lazy" decoding="async" />
            </button>`
            : `<div class="pm-dish__media pm-dish__media--empty" aria-hidden="true"></div>`;
          return `
          <figure class="pm-dish" data-item-id="${escAttr(it._id)}">
            <div class="pm-dish__media-wrap">${media}</div>
            <figcaption class="pm-dish__cap">
              <span class="pm-dish__name">${bi(it.name, it.nameRu)}</span>
              ${it.description ? `<span class="pm-dish__desc">${bi(it.description, it.descriptionRu)}</span>` : ''}
              <span class="pm-dish__price">${escHtml(price)}</span>
            </figcaption>
          </figure>`;
        })
        .join('');
      return `
      <section class="pm-cat" id="cat-${slugify(cat.title)}" data-pm-cat>
        <h2 class="pm-cat__label">${bi(cat.title, cat.titleRu)}</h2>
        <div class="pm-grid">${cards}
        </div>
      </section>`;
    })
    .join('\n');

  return `<nav class="pm-chips" aria-label="Menu categories" data-pm-chips>
        ${chips}
      </nav>
      <div class="pm-sections">${sections}
      </div>`;
}

export function renderMenu(categories, { kinds = ['food', 'drink', 'wine'] } = {}) {
  if (!categories || categories.length === 0) return null;

  return kinds
    .map((kind, idx) => {
      const cats = categories.filter((c) => c.kind === kind);
      const isActive = idx === 0 ? ' is-active' : '';
      const panelBody = cats
        .map((cat) => {
          const itemsHtml = (cat.items || [])
            .map((it) => {
              const price = fmtPrice(it.price, it.priceNote);
              const tag = it.tags && it.tags.length ? capitalize(it.tags[0]) : null;
              // For the hover preview the displayed size is ~240x170 desktop, ~80vw on mobile.
              // A 720w variant covers retina at the desktop size and looks crisp on phones.
              const rawImage = it.image && it.image.url ? it.image.url : '';
              const imageUrl = rawImage ? sanityImg(rawImage, { width: 720, quality: 80 }) : '';
              return `
              <li class="menu__item"
                  data-dish
                  data-item-id="${escAttr(it._id)}"
                  data-dish-name="${escAttr(it.name)}"
                  data-dish-price="${escAttr(price)}"
                  data-dish-image="${escAttr(imageUrl)}">
                <div class="menu__item-name">
                  <span>${bi(it.name, it.nameRu)}</span>
                  ${tag ? `<span class="menu__item-tag">${escHtml(tag)}</span>` : ''}
                </div>
                <div class="menu__item-price">${escHtml(price)}</div>
                ${it.description ? `<div class="menu__item-desc">${bi(it.description, it.descriptionRu)}</div>` : ''}
              </li>`;
            })
            .join('');
          return `
        <div class="menu__category">
          <header class="menu__category-head">
            <h3 class="menu__category-title">${bi(cat.title, cat.titleRu)}</h3>
            ${cat.description ? `<p class="menu__category-desc">${escHtml(cat.description)}</p>` : ''}
          </header>
          <ul class="menu__list">${itemsHtml}
          </ul>
          ${cat.footnote ? `<p class="menu__category-footnote">${escHtml(cat.footnote)}</p>` : ''}
        </div>`;
        })
        .join('');
      return `      <div class="menu__panel${isActive}" data-panel="${kind}">${panelBody}
      </div>`;
    })
    .join('\n');
}

/**
 * Tonight, in the words a guest reads, by dish: off the menu (the page hides
 * the card, there is nothing to read), sold out (the page greys the
 * card and says it), limited, or how many are left. Russian: to be proofread by
 * a native speaker, like every translation here.
 */
export function tonightWords(tonight) {
  return Object.fromEntries(
    Object.entries(tonight).map(([id, state]) => {
      if (state.off) return [id, { off: 1 }];
      if (state.out) return [id, { out: 1 }];
      const few = state.left == null ? bi('Limited', 'Количество ограничено') : bi(`${state.left} left`, `Осталось: ${state.left}`);
      return [id, { few }];
    })
  );
}

/**
 * Everything on /menu that comes from the menu, and one short mark of it. Two
 * pages with the same mark show the same menu, so a guest's phone only has to
 * compare marks (static/menu/live.js).
 */
export function menuParts(categories) {
  const parts = {
    food: renderMenu(categories),
    // Mocktails are excluded: they carry no dish photos, so they would render as
    // empty placeholder cards in the photo grid. They stay on the desktop list.
    photo: renderPhotoMenu(categories, { kinds: ['food', 'drink'], exclude: ['mocktails'] })
  };
  return { parts, mark: createHash('md5').update(JSON.stringify(parts)).digest('hex').slice(0, 12) };
}
