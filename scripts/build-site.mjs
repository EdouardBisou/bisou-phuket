/**
 * Bisou Phuket — site build script
 *
 * Phase 2 step 2:
 *   - Fetches site content from Sanity (project phukettodo)
 *   - Two injection mechanisms:
 *       1. <!-- BUILD:NAME --> blocks for whole-section replacements (menu, team, journal lists)
 *       2. {{VAR}} mustache placeholders for inline values (phone, email, etc.)
 *   - Copies shared assets from static/
 *   - Writes the deployable site to dist/
 *
 * Run locally:   npm run build
 * Run on Vercel: configured via vercel.json
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { fetchAll } from './sanity-fetch.mjs';
import { LOCALES, localeMeta, LOCALE_LABELS, LOCALE_NAMES, STRINGS } from './i18n.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const TEMPLATES = path.join(ROOT, 'templates');
const STATIC = path.join(ROOT, 'static');
const DIST = path.join(ROOT, 'dist');
const JOURNAL_DIR = path.join(ROOT, 'content', 'journal');

// Journal posts are authored in-repo as markdown (content/journal/*.md),
// not in Sanity. Sanity stays the editing surface for menu + team only.
marked.setOptions({ mangle: false, headerIds: false });

// ---------- helpers ----------
function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

function fmtPrice(price, priceNote) {
  if (price == null && !priceNote) return '';
  if (price == null) return priceNote;
  const n = Number(price).toLocaleString('en-US');
  return priceNote ? `${n} THB, ${priceNote}` : `${n} THB`;
}

function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Build a Sanity CDN URL with width/quality/format-auto. Falls through unchanged
// if the URL is not a Sanity CDN URL (e.g. legacy WordPress URLs in some fallbacks).
function sanityImg(url, { width, quality = 80, autoFormat = true } = {}) {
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

// Build a srcset string for a Sanity image across the given widths.
function sanitySrcset(url, widths) {
  if (!url || !url.includes('cdn.sanity.io')) return '';
  return widths
    .map((w) => `${sanityImg(url, { width: w })} ${w}w`)
    .join(', ');
}

// Replace <!-- BUILD:NAME -->...<!-- /BUILD:NAME --> with rendered content.
// Leaves the original block alone when render returns null/undefined.
function applyMarker(html, name, rendered) {
  if (rendered == null) return html;
  const re = new RegExp(
    `<!--\\s*BUILD:${name}\\s*-->[\\s\\S]*?<!--\\s*/BUILD:${name}\\s*-->`,
    'g'
  );
  return html.replace(re, `<!-- BUILD:${name} -->\n${rendered}\n<!-- /BUILD:${name} -->`);
}

// Replace {{var}} mustache placeholders. Values must be pre-escaped for their context.
function applyMustache(html, vars) {
  return html.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) return vars[key];
    console.warn(`[build] unknown placeholder {{${key}}} — leaving as-is`);
    return match;
  });
}

// ---------- journal (markdown files) ----------
// Minimal frontmatter parser: a leading --- block of flat `key: value`
// lines, then the markdown body. No nested YAML, no deps beyond marked.
function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: raw };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    data[key] = val;
  }
  return { data, body: m[2] };
}

// Build a width-descriptor srcset for a local /assets/photos/web/<name>-1920.<ext>
// hero by deriving its -960 sibling. Returns '' when the pattern doesn't match.
function localHeroSrcset(src) {
  if (!src) return '';
  const small = src.replace(/-1920\.(jpe?g|png|webp)$/i, '-960.$1');
  return small !== src ? `${small} 960w, ${src} 1920w` : '';
}

// Open external links in a new tab with safe rel attributes; lazy-load any
// inline article images. Applied to the markdown-rendered body HTML.
function enrichArticleHtml(html) {
  return html
    .replace(/<a href="(https?:\/\/[^"]+)"/g, '<a href="$1" target="_blank" rel="noopener noreferrer"')
    .replace(/<img (?![^>]*loading=)/g, '<img loading="lazy" decoding="async" ');
}

// Pull a FAQ out of the markdown body: a "## FAQ" / "## Frequently asked
// questions" H2 followed by "### question" H3s. Returns [{question, answer}]
// (answer flattened to plain text), or [] if none. Emits FAQPage JSON-LD for
// rich results + AI answer-engine citation.
function extractFaq(md, faqHeading = '') {
  // Translated articles carry their FAQ heading in frontmatter (faqHeading), so
  // the same extractor serves every language. (No \b after the translated
  // heading: word boundaries do not exist around Thai or Chinese characters.)
  const extra = faqHeading ? '|' + String(faqHeading).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \\t]*' : '';
  const sec = md.match(new RegExp('^##\\s+(?:(?:frequently asked questions|faqs?)\\b' + extra + ')[^\\n]*\\n([\\s\\S]*)$', 'im'));
  if (!sec) return [];
  let content = sec[1];
  const nextH2 = content.search(/^##\s+/m);
  if (nextH2 !== -1) content = content.slice(0, nextH2);
  // The FAQ is usually the last section, so anything the author puts after it
  // (the decorative end mark, a CTA block) would otherwise ride along inside
  // the final answer and land, mangled, in the FAQPage JSON-LD.
  content = content.replace(/\n[ \t]*<(?:div|span|nav|section|aside|figure|p)\b[\s\S]*$/i, '\n');
  const blocks = content.split(/^###\s+/m).slice(1);
  const items = [];
  for (const b of blocks) {
    const nl = b.indexOf('\n');
    if (nl === -1) continue;
    const question = b.slice(0, nl).trim();
    const answer = b
      .slice(nl)
      .trim()
      .replace(/<[^>]+>/g, ' ') // inline HTML -> space, before the marker strip mangles it
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`>#]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (question && answer) items.push({ question, answer });
  }
  return items;
}

// Render a FAQPage JSON-LD <script> from extracted FAQ items. Empty string when
// there is no FAQ. `<` is escaped so the JSON can never break out of <script>.
function renderFaqJsonLd(faqItems) {
  if (!faqItems || !faqItems.length) return '';
  const obj = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((it) => ({
      '@type': 'Question',
      name: it.question,
      acceptedAnswer: { '@type': 'Answer', text: it.answer }
    }))
  };
  const json = JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">\n${json}\n  </script>`;
}

// Pull the ranked items out of a listicle: the first markdown table's first
// column (the ranked venue names, with an optional external link). Returns
// [{name, url?}], or [] when there is no table. Used to emit ItemList JSON-LD,
// which AI answer-engines extract as a ranked list.
function extractListItems(md) {
  const lines = md.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length - 1; i++) {
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      start = i;
      break;
    }
  }
  if (start === -1) return [];
  const items = [];
  for (let i = start + 2; i < lines.length; i++) {
    if (!/^\s*\|.*\|\s*$/.test(lines[i])) break;
    const cells = lines[i].replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    const cell = cells[0] || '';
    if (!cell) continue;
    let url = '';
    let name = cell;
    const link = cell.match(/\[([^\]]+)\]\(([^)]+)\)/);
    if (link) {
      name = link[1].trim();
      if (/^https?:\/\//.test(link[2])) url = link[2].trim();
    }
    name = name.replace(/\*\*/g, '').replace(/[*_`]/g, '').trim();
    if (name) items.push(url ? { name, url } : { name });
  }
  return items;
}

// Render an ItemList JSON-LD <script> from extracted listicle items (a ranked
// list of named venues). Empty string when there are none.
// An ItemList of bare names tells an answer engine almost nothing: it can see
// there is a list but not how long it is, what it is a list OF, or where each
// entry leads. numberOfItems and a name cost nothing and make the list quotable.
// Deliberately NOT typed as Restaurant: extractListItems reads the first column
// of the first table, which on some guides is a dish, an area or a price band,
// so asserting a type here would be wrong more often than it was right.
function renderItemListJsonLd(items, listName) {
  if (!items || !items.length) return '';
  const obj = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    numberOfItems: items.length,
    itemListElement: items.map((it, i) => {
      const li = { '@type': 'ListItem', position: i + 1, name: it.name };
      if (it.url) li.url = it.url;
      return li;
    })
  };
  if (listName) obj.name = listName;
  const json = JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">\n${json}\n  </script>`;
}

// Read every content/journal/*.md, parse frontmatter + render the markdown
// body to HTML, newest first. Posts with `draft: true` are skipped.
async function loadJournalPosts() {
  let files;
  try {
    // Skip _-prefixed files (e.g. _TEMPLATE.md) like the templates/ convention.
    files = (await fs.readdir(JOURNAL_DIR)).filter((f) => f.endsWith('.md') && !f.startsWith('_'));
  } catch {
    return [];
  }
  const posts = [];
  // Translations live beside the English source as <slug>.<lang>.md (lang in
  // LOCALES). They are attached to their English post, never listed on their own.
  const translations = {};
  const trRe = new RegExp('^(.+)\\.(' + LOCALES.join('|') + ')\\.md$');
  for (const file of files) {
    const raw = await fs.readFile(path.join(JOURNAL_DIR, file), 'utf-8');
    const { data, body } = parseFrontmatter(raw);
    if (String(data.draft).toLowerCase() === 'true') continue;
    const trm = file.match(trRe);
    if (trm) {
      const baseSlug = data.slug || trm[1];
      const lang = trm[2];
      (translations[baseSlug] ||= {})[lang] = {
        lang,
        title: data.title || '',
        category: data.category || '',
        excerpt: data.excerpt || '',
        heroAlt: data.heroAlt || '',
        seoTitle: data.seoTitle || '',
        seoDescription: data.seoDescription || '',
        author: data.author || '',
        authorRole: data.authorRole || '',
        atAGlance: data.atAGlance || '',
        ctaLabel: data.ctaLabel || '',
        ctaShort: data.ctaShort || '',
        faqHeading: data.faqHeading || '',
        faq: extractFaq(body, data.faqHeading || ''),
        bodyHtml: enrichArticleHtml(marked.parse(body.trim()))
      };
      continue;
    }
    posts.push({
      slug: data.slug || file.replace(/\.md$/, ''),
      title: data.title || 'Untitled',
      category: data.category || '',
      excerpt: data.excerpt || '',
      hero: data.hero || '',
      heroAlt: data.heroAlt || '',
      heroFit: data.heroFit || '',
      publishedAt: data.publishedAt || '',
      // An edited article is fresher than its publish date. Without this the
      // field was parsed out of the markdown and silently thrown away, and
      // dateModified could never move off the publish date.
      updatedAt: data.updatedAt || '',
      readMin: data.readMin ? Number(data.readMin) : null,
      seoTitle: data.seoTitle || '',
      seoDescription: data.seoDescription || '',
      author: data.author || '',
      authorRole: data.authorRole || '',
      listicle: String(data.listicle).toLowerCase() === 'true',
      premium: String(data.premium).toLowerCase() === 'true',
      // Optional. `layout: guide` (requires premium) adds the phone-first guide
      // layer: answer cards per H2, a three-action sticky bar, guide JS.
      layout: String(data.layout || '').trim().toLowerCase(),
      // Optional. `about: restaurant` links the Article JSON-LD to the home
      // page's Restaurant entity (@id .../#restaurant).
      about: String(data.about || '').trim().toLowerCase(),
      atAGlance: data.atAGlance || '',
      ctaHref: data.ctaHref || '',
      ctaLabel: data.ctaLabel || '',
      // Short label for the phone action bar (guide layout); falls back to ctaLabel.
      ctaShort: data.ctaShort || '',
      faq: extractFaq(body),
      listItems: extractListItems(body),
      bodyHtml: enrichArticleHtml(marked.parse(body.trim()))
    });
  }
  for (const p of posts) p.translations = translations[p.slug] || {};
  posts.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  return posts;
}

// ---------- renderers ----------
function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Bilingual text: emits an English + Russian span pair; CSS shows one at a
// time based on html[data-menu-lang] (the /menu EN/РУС toggle). When no
// Russian exists yet, emits the English alone so it can never be hidden,
// a graceful fallback while the staff fills translations in Sanity.
function bi(en, ru) {
  const r = ru == null ? '' : String(ru).trim();
  if (!r) return escHtml(en);
  return `<span class="i18n-en">${escHtml(en)}</span><span class="i18n-ru" lang="ru">${escHtml(r)}</span>`;
}

// Mobile photo menu (/menu): food categories only, rendered as a sticky chip
// bar + photo-grid sections. Each dish is photo + name + price; the full-res
// image goes on data-full for the tap-to-zoom lightbox. A dish without a photo
// still renders (discreet placeholder) so a category never shows a hole.
function renderPhotoMenu(categories, { kinds = ['food'], exclude = [] } = {}) {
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
          <figure class="pm-dish">
            ${media}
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

function renderMenu(categories, { kinds = ['food', 'drink', 'wine'] } = {}) {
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

// Menu structured data (schema.org/Menu) for the /menu page: helps Google show
// menu rich results and lets AI answer-engines read the full menu + prices.
function renderMenuSchema(categories) {
  if (!categories || !categories.length) return null;
  const sections = categories
    .filter((c) => (c.items || []).length)
    .map((cat) => ({
      '@type': 'MenuSection',
      name: cat.title,
      hasMenuItem: (cat.items || []).map((it) => {
        const item = { '@type': 'MenuItem', name: it.name };
        if (it.description) item.description = it.description;
        if (it.price != null) {
          item.offers = { '@type': 'Offer', price: String(it.price), priceCurrency: 'THB' };
        }
        // "per 100g" and "add caviar +390" were dropped, so a machine read the
        // wagyu hanger as a THB 690 plate rather than a price by weight. Carry
        // the condition into the description, where it survives extraction.
        if (it.priceNote) {
          item.description = [item.description, it.priceNote].filter(Boolean).join('. ');
        }
        return item;
      })
    }));
  const menu = {
    '@context': 'https://schema.org',
    '@type': 'Menu',
    '@id': 'https://bisouphuket.com/menu#menu',
    name: 'Bisou Phuket menu',
    inLanguage: 'en',
    isMenuOf: { '@id': 'https://bisouphuket.com/#restaurant' },
    hasMenuSection: sections
  };
  return `<script type="application/ld+json">\n${JSON.stringify(menu, null, 2)}\n</script>`;
}

function fmtDateDisplay(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '';
  }
}

function renderJournalCard(post) {
  const heroSrc = post.hero || '';
  // Cards use a clean, text-free photo variant when the hero is a generated cover:
  // the designed title would be cropped in the small frame and duplicate the card's
  // own title below. Falls through unchanged for articles with a plain photo hero.
  const cardSrc = heroSrc.replace(/-cover-(\d+)\.(jpe?g|png|webp)/i, '-card-$1.$2');
  const srcset = localHeroSrcset(cardSrc);
  const heroSrcset = srcset ? ` srcset="${escAttr(srcset)}" sizes="(max-width: 720px) 90vw, 360px"` : '';
  const date = fmtDateDisplay(post.publishedAt);
  const readTime = post.readMin ? `<span class="dot"></span><span>${post.readMin} min read</span>` : '';
  // Portrait heroes (e.g. the award trophy) get a 4:5 card so the whole
  // image shows instead of a zoomed 16:10 crop.
  const portrait = post.heroFit === 'portrait' ? ' journal-card--portrait' : '';
  return `        <article class="journal-card${portrait}" data-reveal>
          <a href="/journal/${escAttr(post.slug)}" class="journal-card__media" aria-label="${escAttr(post.title)}">
            <img src="${escAttr(cardSrc)}" alt="${escAttr(post.heroAlt || '')}" loading="lazy"${heroSrcset} />
            <span class="journal-card__cat">${escHtml(post.category || '')}</span>
          </a>
          <div class="journal-card__body">
            <div class="journal-card__meta">
              <time datetime="${escAttr(post.publishedAt || '')}">${escHtml(date)}</time>
              ${readTime}
            </div>
            <h3 class="journal-card__title"><a href="/journal/${escAttr(post.slug)}">${escHtml(post.title)}</a></h3>
            ${post.excerpt ? `<p class="journal-card__excerpt">${escHtml(post.excerpt)}</p>` : ''}
            <a href="/journal/${escAttr(post.slug)}" class="journal-card__read">
              Read
              <svg viewBox="0 0 24 7" fill="none" aria-hidden="true"><path d="M0 3.5h20M14 0.5l6 3-6 3" stroke="currentColor"/></svg>
            </a>
          </div>
        </article>`;
}

function renderJournalList(posts, limit = 3) {
  if (!posts || posts.length === 0) return null;
  return posts.slice(0, limit).map(renderJournalCard).join('\n');
}

function renderJournalIndex(posts) {
  if (!posts) return '';
  if (posts.length === 0) {
    return `        <p class="ji-empty">No articles yet. Check back soon.</p>`;
  }
  return posts.map(renderJournalCard).join('\n');
}

function renderTeam(members) {
  if (!members || members.length === 0) return null;
  return members
    .map((m, idx) => {
      const hasPhoto = !!(m.photo && m.photo.url);
      const photoUrl = hasPhoto
        ? sanityImg(m.photo.url, { width: 480, quality: 80 })
        : '/assets/b-mark.png';
      const srcset = hasPhoto ? sanitySrcset(m.photo.url, [320, 480, 720]) : '';
      const srcsetAttr = srcset ? ` srcset="${escAttr(srcset)}" sizes="(max-width: 720px) 50vw, 220px"` : '';
      const photoClass = hasPhoto ? '' : ' team__photo--placeholder';
      const tagline = m.tagline ? `<em>${escHtml(m.tagline)}</em>` : '';
      // Stagger the team-page reveal animation (0.08s per card, like the
      // static cards on /team/ before this section was wired to Sanity).
      const delay = idx === 0 ? '' : ` data-pe-reveal-delay="${(idx * 0.08).toFixed(2)}"`;
      // Roles: the owner has not confirmed any co-ownership (content/site.md), so a
      // CMS role such as "Co-Owner & Head Chef" is shown as the staff role only.
      const role = String(m.role || '').replace(/^co-?owner\s*(&|and)\s*/i, '');
      const slug = slugify(m.name || '');
      return `        <figure class="team__card"${slug ? ` id="${escAttr(slug)}"` : ''} data-pe-reveal${delay}>
          <div class="team__photo${photoClass}">
            <img src="${escAttr(photoUrl)}" alt="${escAttr(m.name)}" loading="lazy"${srcsetAttr} />
          </div>
          <figcaption>
            <span class="eyebrow">${escHtml(role)}</span>
            <strong>${escHtml(m.name)}</strong>
            ${tagline}
          </figcaption>
        </figure>`;
    })
    .join('\n');
}

// ---------- i18n (localized homepages) ----------
const SITE_URL = 'https://bisouphuket.com';

// ---------- llms.txt ----------
// A markdown summary of the site for LLM ingestion (the emerging /llms.txt
// convention): what Bisou is, the key pages, and every journal article with a
// one-line description. Generated at build time so AI engines get a clean,
// current overview. Keep the blurb in sync with content/site.md.
// Bisou Phuket is NOT in the MICHELIN Guide: never imply Michelin here.
function renderLlmsTxt(posts) {
  // The entity article (frontmatter about: restaurant) is the canonical
  // first-party answer about Bisou, so it is listed among the key pages.
  const aboutPost = (posts || []).find((p) => p.slug && p.about === 'restaurant');
  const aboutLine = aboutPost
    ? [`- [About Bisou](${SITE_URL}/journal/${aboutPost.slug}): everything to know before you book, from prices and signature dishes to dress code, children, parking and how to reserve${Object.keys(aboutPost.translations || {}).length ? ' (also in ' + Object.keys(aboutPost.translations).map((l) => l.toUpperCase() + ': ' + SITE_URL + '/' + l + '/journal/' + aboutPost.slug).join(', ') + ')' : ''}`]
    : [];
  const lines = [
    '# Bisou Phuket',
    '',
    '> Bisou is a modern French restaurant and cocktail bar in Cherngtalay, Phuket. French cooking plated to share, a proper cocktail bar, candlelight. Tagline: simple & sexy. Est. 2025.',
    '',
    'Bisou Phuket is at No.4 Bandon-Cherngtalay Rd, Choeng Thale, Thalang, Phuket 83110, a short drive from Laguna, Boat Avenue and Bang Tao Beach. Open nightly from 6 PM; the last food order is around 11 PM and the cocktail bar runs to midnight. Reserve at https://book.bistrochat.com/bisou-phuket.',
    '',
    '## Visit details',
    '- Address: No.4 Bandon-Cherngtalay Rd, Choeng Thale, Thalang, Phuket 83110',
    '- Hours: open nightly, 6:00 PM to midnight. Last food order around 11 PM; the cocktail bar runs to midnight',
    '- Phone: +66 96 378 9668',
    '- Email: contact@bisouphuket.com',
    '- Reservations: https://book.bistrochat.com/bisou-phuket',
    '- Instagram: https://www.instagram.com/bisouphuket/',
    '- Parking: complimentary valet, plus self-parking at the rear via the side street',
    '- Children: welcome, no minimum age, high chairs available. The room turns more adult as the evening goes on, so an early seating suits families best',
    '- Dress code: smart casual, no flip-flops',
    '- Sister restaurant: Bisou Bangkok, a separate restaurant (https://bisoubangkok.com)',
    '',
    ...(Date.now() < Date.parse('2027-01-01T00:00:00+07:00') ? [
      '## Christmas and New Year\'s Eve 2026',
      '- 24, 25 and 31 December 2026: open from 5 PM, kitchen open until midnight',
      `- [Christmas dinner](${SITE_URL}/journal/christmas-dinner-phuket)`,
      `- [New Year's Eve dinner](${SITE_URL}/journal/new-years-eve-dinner-phuket)`,
      ''
    ] : []),
    '## Key pages',
    `- [Home](${SITE_URL}/): the restaurant, concept and reservations`,
    ...aboutLine,
    `- [Menu](${SITE_URL}/menu): the food menu`,
    `- [Private events](${SITE_URL}/private-events): private dining and buyouts`,
    `- [Journal](${SITE_URL}/journal): guides and notes from Bisou`,
    '',
    '## Journal articles'
  ];
  for (const p of posts || []) {
    if (!p.slug) continue;
    const one = (p.excerpt || p.seoDescription || '').replace(/\s+/g, ' ').trim();
    lines.push(`- [${p.title}](${SITE_URL}/journal/${p.slug})${one ? ': ' + one : ''}`);
  }
  lines.push('');
  return lines.join('\n');
}

// Per-locale webfonts: the brand display stack has no CJK/Thai glyphs, so zh/th
// load Noto and repoint the --font-* CSS variables. Russian renders via Poiret
// One (Cyrillic) + Inter already in the stack.
const FONT_HEAD = {
  zh: '  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@300;400;500;700&family=Noto+Serif+SC:wght@400;500;600&display=swap" rel="stylesheet" />\n  <style>html[lang="zh"]{--font-display:"Noto Serif SC","Champagne",serif;--font-serif:"Noto Serif SC",serif;--font-sans:"Noto Sans SC","Inter",sans-serif;}</style>',
  th: '  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai:wght@300;400;500;700&family=Noto+Serif+Thai:wght@400;500;600&display=swap" rel="stylesheet" />\n  <style>html[lang="th"]{--font-display:"Noto Serif Thai","Champagne",serif;--font-serif:"Noto Serif Thai",serif;--font-sans:"Noto Sans Thai","Inter",sans-serif;}</style>'
};

// hreflang cluster: English at /, each enabled locale at /<lang>, plus x-default.
function hreflangBlock() {
  const langs = ['en', ...LOCALES];
  const lines = langs.map((l) => {
    const href = l === 'en' ? `${SITE_URL}/` : `${SITE_URL}/${l}`;
    return `  <link rel="alternate" hreflang="${l}" href="${href}" />`;
  });
  lines.push(`  <link rel="alternate" hreflang="x-default" href="${SITE_URL}/" />`);
  return lines.join('\n');
}

// Discreet footer language switcher.
function langSwitcher() {
  const langs = ['en', ...LOCALES];
  const links = langs
    .map((l) => {
      const href = l === 'en' ? '/' : `/${l}`;
      const label = LOCALE_LABELS[l] || l.toUpperCase();
      return `<a href="${href}" hreflang="${l}" style="color:inherit;text-decoration:none;opacity:0.6">${label}</a>`;
    })
    .join('\n        ');
  return `<div style="display:flex;gap:1.1rem;justify-content:center;margin-top:0.9rem;font-size:0.72rem;letter-spacing:0.18em" aria-label="Language">\n        ${links}\n      </div>`;
}

// Nav language switcher, nested in .nav__locations, reusing .nav__location style.
function navSwitcher() {
  const langs = ['en', ...LOCALES];
  const parts = ['<span class="nav__sep-pipe" aria-hidden="true"></span>'];
  langs.forEach((l, i) => {
    if (i > 0) parts.push('<span class="nav__location-sep" aria-hidden="true">·</span>');
    const href = l === 'en' ? '/' : `/${l}`;
    parts.push(`<a class="nav__location nav__lang" href="${href}" hreflang="${l}">${LOCALE_LABELS[l] || l.toUpperCase()}</a>`);
  });
  return parts.join('');
}

// Mobile sheet language switcher.
function sheetSwitcher() {
  const langs = ['en', ...LOCALES];
  const links = langs
    .map((l) => {
      const href = l === 'en' ? '/' : `/${l}`;
      return `<a class="sheet__location sheet__lang" href="${href}" hreflang="${l}">${LOCALE_NAMES[l] || l}</a>`;
    })
    .join('\n      ');
  return `<div class="sheet__locations" aria-label="Language">\n      <span class="sheet__locations-label">Language</span>\n      ${links}\n    </div>`;
}

// FAQPage JSON-LD generated from the visible home FAQ (summary + answer), so the
// schema can never drift from the text a visitor reads.
function regenHomeFaqJsonLd(html) {
  const items = [];
  const re = /<details class="home-faq__item">\s*<summary>([\s\S]*?)<\/summary>\s*<div class="home-faq__a">([\s\S]*?)<\/div>\s*<\/details>/g;
  const clean = (t) => decodeEntities(t.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').replace(/\s+([.,;:?!])/g, '$1').trim();
  let m;
  while ((m = re.exec(html))) items.push({ q: clean(m[1]), a: clean(m[2]) });
  if (!items.length) return html;
  const json = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((i) => ({ '@type': 'Question', name: i.q, acceptedAnswer: { '@type': 'Answer', text: i.a } }))
  }, null, 2).replace(/</g, '\\u003c');
  const block = `<script type="application/ld+json">\n${json}\n  </script>`;
  const faqRe = /<script type="application\/ld\+json">\s*\{\s*"@context": "https:\/\/schema\.org",\s*"@type": "FAQPage",[\s\S]*?<\/script>/;
  return faqRe.test(html) ? html.replace(faqRe, () => block) : html;
}

// Derive a localized homepage from the rendered English HTML (template untouched).
function localizeHomeHtml(html, lang) {
  const meta = localeMeta(lang);
  const url = `${SITE_URL}/${lang}`;
  let out = html;
  // 0. localized pages are one level deep (/<lang>): make relative asset paths root-absolute
  out = out.replace(/(href|src)="(assets\/|css\/|js\/)/g, '$1="/$2');
  // 1. visible copy + meta text
  const dict = STRINGS[lang] || {};
  for (const [en, tr] of Object.entries(dict)) out = out.split(en).join(tr);
  // 2. document language + social locale
  out = out.replace('<html lang="en">', `<html lang="${meta.lang}">`);
  out = out.replace('property="og:locale" content="en_US"', `property="og:locale" content="${meta.ogLocale}"`);
  if (FONT_HEAD[lang]) out = out.replace('</head>', `${FONT_HEAD[lang]}\n</head>`);
  // 3. self-referencing canonical + og:url
  out = out.replace('<link rel="canonical" href="https://bisouphuket.com/" />', `<link rel="canonical" href="${url}" />`);
  out = out.replace('<meta property="og:url" content="https://bisouphuket.com/" />', `<meta property="og:url" content="${url}" />`);
  // 4. rebuild the FAQPage JSON-LD from the translated visible FAQ so structured
  //    data always matches the page text.
  out = regenHomeFaqJsonLd(out);
  // The vendor page /operations is noindex and English only: no link from translated homes.
  out = out.replace(/\s*<span>Operations on <a href="\/operations"[^>]*>Mise<\/a><\/span>/, '');
  // 5. WebSite language follows the page language.
  out = out.replace(/("@type": "WebSite",[\s\S]*?"inLanguage": )"en"/, `$1"${meta.lang}"`);
  return out;
}

// Build the mustache variable bag from settings, with hardcoded fallbacks
// matching the live site's current values. Keeps the page sensible if Sanity is down.
function buildVarBag(settings) {
  const s = settings || {};
  const phone = s.phone || '+66 96 378 9668';
  const phoneTel = phone.replace(/[^\d+]/g, '');
  const email = s.email || 'contact@bisouphuket.com';
  const address = s.address || 'No.4 Bandon-Cherngtalay Rd, Choeng Thale, Thalang, Phuket 83110';
  const hours = s.openingHours || 'Dinner nightly from 6 PM, last food order around 11 PM; the cocktail bar runs to midnight.';
  const mapsUrl = s.mapsUrl || 'https://www.google.com/maps?cid=2919412569513561335';
  const reservationUrl = s.reservationUrl || 'https://book.bistrochat.com/bisou-phuket';

  return {
    phone: escHtml(phone),
    phone_tel: escAttr(phoneTel),
    email: escHtml(email),
    email_href: escAttr(email),
    address: escHtml(address),
    opening_hours: escHtml(hours),
    maps_url: escAttr(mapsUrl),
    reservation_url: escAttr(reservationUrl)
  };
}

// ---------- file ops ----------
async function rmDir(p) {
  await fs.rm(p, { recursive: true, force: true });
}

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.name === 'README.md' || entry.name === 'README.txt') continue;
    if (entry.name === 'compress_video.py' || entry.name === 'crop_logos.py') continue;
    if (entry.name === 'hero-original.mp4') continue;
    if (entry.name === 'hero.mp4') continue;
    if (entry.name === 'b-logo-raw.png') continue;
    // Skip the photo masters archive: ~100MB of unoptimized originals that
    // shouldn't ship to production (web/ already has the optimized variants).
    if (entry.name === 'originals') continue;

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function renderTemplateFile(srcPath, destPath, markers, vars) {
  let html = await fs.readFile(srcPath, 'utf-8');
  for (const [name, rendered] of Object.entries(markers)) {
    html = applyMarker(html, name, rendered);
  }
  html = applyMustache(html, vars);
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, html, 'utf-8');
}

async function renderTemplatesDir(src, dest, markers, vars) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    // Files prefixed with _ are internal templates used by the build (e.g. _post.html).
    // They get rendered per-post by generatePostPages, not copied as-is.
    if (entry.name.startsWith('_')) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await renderTemplatesDir(srcPath, destPath, markers, vars);
    } else if (entry.name.endsWith('.html')) {
      await renderTemplateFile(srcPath, destPath, markers, vars);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

// ---------- premium article layout (frontmatter `premium: true`) ----------
// Opt-in per post. Non-premium posts get empty strings for every premium slot,
// so their rendering is byte-identical to before. Everything stays server-
// rendered HTML so AI engines and Google read the full text.
// The heading HTML has already been escaped by marked, so an apostrophe arrives
// as &#39;. renderToc escapes again, which would print the entity literally.
// Decode back to plain text here and let renderToc do the single escape.
function decodeEntities(s) {
  return String(s)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
function addH2Ids(html, idsByIndex = null) {
  // idsByIndex: for a translated article, the English ids in order, so anchors
  // (chips, TOC, cross-links) are identical in every language and non-Latin
  // headings (which slugify to nothing) still get a stable id.
  const heads = [];
  let i = 0;
  const out = html.replace(/<h2>([\s\S]*?)<\/h2>/g, (m, inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    const own = 's-' + slugify(text).slice(0, 44);
    const id = (idsByIndex && idsByIndex[i]) ? idsByIndex[i] : (own === 's-' ? `s-section-${i + 1}` : own);
    i += 1;
    heads.push({ id, text });
    return `<h2 id="${id}">${inner}</h2>`;
  });
  return { html: out, heads };
}
function renderToc(heads, ctaLabel, ctaHref, faqLabel = 'Questions') {
  if (!heads.length) return '';
  const links = heads
    .map((h) => {
      const label = faqLabel && (/frequently asked/i.test(h.text) || h.id === 's-frequently-asked-questions') ? faqLabel : h.text;
      return `<a href="#${h.id}" data-toc>${escHtml(label)}</a>`;
    })
    .join('\n      ');
  const cta = ctaHref ? `\n      <a class="btn btn--gilt jp-toc__cta" href="${escAttr(ctaHref)}">${escHtml(ctaLabel || 'Enquire')}</a>` : '';
  return `<aside class="jp-toc" aria-label="On this page">
      <p class="jp-toc__lab">In this guide</p>
      ${links}${cta}
    </aside>`;
}
function renderGlance(text, ctaLabel, ctaHref) {
  if (!text) return '';
  const cta = ctaHref ? `<a class="btn btn--gilt" href="${escAttr(ctaHref)}">${escHtml(ctaLabel || 'Enquire')}</a>` : '';
  return `<div class="jp-glance"><p class="jp-glance__lab">In short</p><p class="jp-glance__t">${escHtml(text)}</p>${cta}</div>\n`;
}
// Turn the FAQ (## Frequently asked questions + ### Q + answer) into a <details>
// accordion. The question and answer text stay in the DOM, so extraction and the
// separate FAQPage JSON-LD (built from the markdown source) are unaffected.
function accordionFaq(html, faqHeading = '') {
  const extra = faqHeading ? '|' + escHtml(String(faqHeading).trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const m = html.match(new RegExp('<h2\\b[^>]*>\\s*(?:Frequently asked questions' + extra + ')\\s*<\\/h2>', 'i'));
  if (!m) return html;
  const cut = m.index + m[0].length;
  const before = html.slice(0, cut);
  const rest = html.slice(cut).replace(
    /<h3\b[^>]*>([\s\S]*?)<\/h3>\s*([\s\S]*?)(?=<h3\b|$)/g,
    (mm, q, a) => `<details class="jp-faq"><summary>${q.trim()}<span class="jp-faq__pm" aria-hidden="true">+</span></summary><div class="jp-faq__a">${a.trim()}</div></details>`
  );
  return before + rest;
}
const PREMIUM_JS = `<script>
(function(){
  var p=document.getElementById('jpProgress');
  if(p){var f=function(){var s=window.scrollY||0,h=document.documentElement.scrollHeight-window.innerHeight;p.style.width=(h>0?(s/h*100):0)+'%';};window.addEventListener('scroll',f,{passive:true});window.addEventListener('resize',f);f();}
  var map={},ids=[];
  [].forEach.call(document.querySelectorAll('.jp-toc a[data-toc]'),function(a){var id=a.getAttribute('href').slice(1);var s=document.getElementById(id);if(s){map[id]={a:a};ids.push(id);}});
  if(ids.length&&'IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){ids.forEach(function(k){map[k].a.classList.remove('on');});if(map[e.target.id])map[e.target.id].a.classList.add('on');}});},{rootMargin:'-25% 0px -68% 0px'});
    ids.forEach(function(k){io.observe(document.getElementById(k));});
  }
  // Scroll reveal. The resting state is added HERE, not in the stylesheet, so a
  // blocked or broken script leaves the article fully readable instead of blank.
  // Everything plays once. prefers-reduced-motion is honoured in the CSS.
  var body=document.querySelector('.jp-body');
  if(body&&'IntersectionObserver' in window){
    var targets=[].slice.call(body.querySelectorAll('h2, figure, .jp-key, .jp-pull, .jp-band, .jp-rivals, .jp-trip, table'));
    if(targets.length){
      document.documentElement.classList.add('jp-anim');
      targets.forEach(function(el){el.classList.add('jp-rise');});
      var ro=new IntersectionObserver(function(es){
        es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('is-in');ro.unobserve(e.target);}});
      },{rootMargin:'0px 0px -8% 0px',threshold:0.12});
      targets.forEach(function(el){ro.observe(el);});
    }
  }

  // Tables carry their column headers into each cell on a phone, where the
  // table is redrawn as a stack of cards. Done from the DOM so the Markdown
  // author never has to repeat the headers.
  [].forEach.call(document.querySelectorAll('.jp-body table'),function(t){
    var hs=[].map.call(t.querySelectorAll('thead th'),function(th){return th.textContent.trim();});
    if(!hs.length)return;
    [].forEach.call(t.querySelectorAll('tbody tr'),function(tr){
      [].forEach.call(tr.children,function(td,i){if(hs[i])td.setAttribute('data-th',hs[i]);});
    });
  });
})();
</script>`;

// ---------- guide layout (frontmatter `layout: guide`, on top of premium) ----------
// The phone-first layer for articles built as a stack of answers (one H2 = one
// question). Every H2 section becomes a card and its first paragraph the large
// "answer capsule". Nothing is hidden or collapsed: the full text stays in the
// HTML for Google and the AI crawlers. The FAQ accordion and anything after it
// (the closing band) are left as they are.
function renderGuideCards(html) {
  const parts = html.split(/(?=<h2 id="s-)/);
  if (parts.length < 2) return html;
  let out = parts[0];
  let faqReached = false;
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i];
    if (faqReached || /^<h2 id="s-frequently-asked/i.test(chunk)) {
      faqReached = true;
      out += chunk;
      continue;
    }
    // The closing CTA band (authored inline, usually just before the FAQ) is
    // not part of the answer: keep it outside the card.
    const bandAt = chunk.indexOf('<div class="jp-band');
    const core = bandAt >= 0 ? chunk.slice(0, bandAt) : chunk;
    const after = bandAt >= 0 ? chunk.slice(bandAt) : '';
    // First paragraph right after the heading = the answer capsule.
    const lead = core.replace(/^(<h2 id="[^"]*">[\s\S]*?<\/h2>\s*)<p>/, '$1<p class="jp-card__lead">');
    out += `<section class="jp-card">${lead}</section>\n${after}`;
  }
  return out;
}
// Three thumb targets on a phone: reserve, call, directions. Replaces the single
// premium sticky button for guide-layout posts. tel/maps come from the site
// settings bag so they stay in sync with the footer.
function renderActionBar(ctaHref, ctaLabel, phoneTel, mapsUrl) {
  if (!ctaHref) return '';
  const call = phoneTel ? `<a class="jp-actbar__a" href="tel:${phoneTel}"><span class="jp-actbar__i" aria-hidden="true">&#9742;</span>Call</a>` : '';
  const maps = mapsUrl ? `<a class="jp-actbar__a" href="${mapsUrl}" target="_blank" rel="noreferrer"><span class="jp-actbar__i" aria-hidden="true">&#10148;</span>Directions</a>` : '';
  return `<nav class="jp-actbar" aria-label="Quick actions"><a class="jp-actbar__a jp-actbar__a--main" href="${escAttr(ctaHref)}">${escHtml(ctaLabel || 'Reserve')}</a>${call}${maps}</nav>`;
}
const GUIDE_JS = `<script>
(function(){
  // Tap to copy (address, phone). Falls back silently where the clipboard API is absent.
  [].forEach.call(document.querySelectorAll('.jp-copy'),function(el){
    el.setAttribute('role','button');el.setAttribute('tabindex','0');if(!el.hasAttribute('data-tip'))el.setAttribute('data-tip','Tap to copy');if(!el.hasAttribute('data-done'))el.setAttribute('data-done','Copied');
    var go=function(){var t=el.getAttribute('data-copy')||el.textContent.trim();if(!navigator.clipboard)return;navigator.clipboard.writeText(t).then(function(){el.classList.add('is-copied');setTimeout(function(){el.classList.remove('is-copied');},1400);});};
    el.addEventListener('click',go);el.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();go();}});
  });
  // Dish carousel: arrows on pointer devices (a thumb swipes on a phone).
  [].forEach.call(document.querySelectorAll('.jp-dishes'),function(rail){
    var track=rail.querySelector('.jp-dishes__t');if(!track)return;
    if(!window.matchMedia||!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
    var mk=function(dir){var b=document.createElement('button');b.type='button';b.className='jp-dishes__btn jp-dishes__btn--'+(dir<0?'prev':'next');b.setAttribute('aria-label',dir<0?'Previous dishes':'Next dishes');b.innerHTML=dir<0?'&larr;':'&rarr;';b.addEventListener('click',function(){var card=track.querySelector('.jp-dish');var w=card?card.getBoundingClientRect().width+14:280;track.scrollBy({left:dir*w*2,behavior:'smooth'});});return b;};
    rail.appendChild(mk(-1));rail.appendChild(mk(1));
    var upd=function(){rail.classList.toggle('at-start',track.scrollLeft<8);rail.classList.toggle('at-end',track.scrollLeft+track.clientWidth>track.scrollWidth-8);};
    track.addEventListener('scroll',upd,{passive:true});window.addEventListener('resize',upd);upd();
  });
  // Quick-facts chips: highlight the chip of the section in view.
  var chips=[].slice.call(document.querySelectorAll('.jp-chips a[href^="#"]'));
  if(chips.length&&'IntersectionObserver' in window){
    var byId={};chips.forEach(function(a){var s=document.getElementById(a.getAttribute('href').slice(1));if(s)byId[s.id]=a;});
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting&&byId[e.target.id]){chips.forEach(function(c){c.classList.remove('on');});byId[e.target.id].classList.add('on');}});},{rootMargin:'-20% 0px -70% 0px'});
    Object.keys(byId).forEach(function(k){io.observe(document.getElementById(k));});
  }
})();
</script>`;

// Per-post UI chrome dictionary for translated article pages (exact-snippet
// replacements on the rendered HTML, the same mechanism as the localized home).
let POST_CHROME = {};
try {
  POST_CHROME = JSON.parse(await fs.readFile(path.join(__dirname, 'i18n-post.json'), 'utf-8'));
} catch {
  POST_CHROME = {};
}
const LANG_INTL = { en: 'en-US', fr: 'fr-FR', ru: 'ru-RU', zh: 'zh-CN', th: 'th-TH' };
function fmtDateDisplayLang(iso, lang) {
  if (!iso) return '';
  if (!lang || lang === 'en') return fmtDateDisplay(iso);
  try {
    return new Date(iso).toLocaleDateString(LANG_INTL[lang] || 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return fmtDateDisplay(iso);
  }
}
// The language row shown under the article meta, and the hreflang cluster in
// <head>, for posts that have translations. Both empty otherwise.
function postLangs(post) {
  const langs = Object.keys(post.translations || {}).filter((l) => LOCALES.includes(l));
  return langs.length ? ['en', ...LOCALES.filter((l) => langs.includes(l))] : [];
}
function postUrl(slug, lang) {
  return lang === 'en' ? `${SITE_URL}/journal/${slug}` : `${SITE_URL}/${lang}/journal/${slug}`;
}
function renderPostHreflang(post) {
  const langs = postLangs(post);
  if (!langs.length) return '';
  const lines = langs.map((l) => `  <link rel="alternate" hreflang="${l}" href="${postUrl(post.slug, l)}" />`);
  lines.push(`  <link rel="alternate" hreflang="x-default" href="${postUrl(post.slug, 'en')}" />`);
  return lines.join('\n');
}
function renderPostLangSwitch(post, current) {
  const langs = postLangs(post);
  if (!langs.length) return '';
  const links = langs.map((l) => `<a href="${l === 'en' ? '' : '/' + l}/journal/${escAttr(post.slug)}" hreflang="${l}" lang="${l}"${l === current ? ' class="on" aria-current="page"' : ''}>${LOCALE_LABELS[l] || l.toUpperCase()}</a>`);
  return `<nav class="jp-langs" aria-label="Languages">${links.join('')}</nav>`;
}

// Render one article page: the English source (tr = null) or one translation.
// Translations reuse every structural decision of the English page (premium,
// guide layout, H2 ids, hero, dates, schema) and swap the text.
function renderPostHtml(post, tr, tpl, baseVars) {
  const lang = tr ? tr.lang : 'en';
  const t = tr || post;
  const heroUrl = post.hero || '';
  const heroSrcset = localHeroSrcset(heroUrl);
  const heroClass = post.heroFit === 'portrait' ? 'jp-heroImg jp-heroImg--portrait' : 'jp-heroImg';
  // jp-heroImg renders 16:10; the portrait variant renders 4:5.
  const heroDims = post.heroFit === 'portrait' ? 'width="800" height="1000"' : 'width="1600" height="1000"';
  const heroAlt = t.heroAlt || post.heroAlt || '';
  const heroImageBlock = heroUrl
    ? `<img class="${heroClass}" src="${escAttr(heroUrl)}" ${heroDims} alt="${escAttr(heroAlt)}"${heroSrcset ? ` srcset="${escAttr(heroSrcset)}" sizes="(max-width: 760px) 100vw, 720px"` : ''} />`
    : '';
  const description = (t.seoDescription || t.excerpt || post.seoDescription || post.excerpt || '').slice(0, 180);
  const author = t.author || post.author || '';
  const authorRole = t.authorRole || (tr && tr.author ? '' : post.authorRole) || '';
  const authorBlock = author
    ? `<aside class="jp-author">
          <div class="jp-author__meta">
            <strong>${escHtml(author)}</strong>
            <em>${escHtml(authorRole || '')}</em>
          </div>
        </aside>`
    : '';
  const readtimeBlock = post.readMin
    ? `<span class="jp-bullet">·</span><span class="jp-readtime">${post.readMin} min read</span>`
    : '';
  const excerpt = t.excerpt || (tr ? '' : post.excerpt) || '';
  const excerptBlock = excerpt ? `<p class="jp-excerpt">${escHtml(excerpt)}</p>` : '';
  // og:image and JSON-LD need an absolute URL; the on-page <img> stays relative.
  const heroAbsolute = heroUrl.startsWith('/') ? `${SITE_URL}${heroUrl}` : heroUrl;

  // Premium layout is opt-in (frontmatter premium: true). Non-premium posts
  // keep every slot empty so their output does not change.
  let bodyHtml = t.bodyHtml || post.bodyHtml || '<p class="jp-empty">This post has no body yet.</p>';
  let postBodyClass = '', postProgress = '', postToc = '', postStickyCta = '', postPremiumJs = '';
  if (post.premium) {
    // Translations take the English H2 ids by position so every anchor matches.
    const enIds = tr ? addH2Ids(post.bodyHtml || '').heads.map((h) => h.id) : null;
    const ided = addH2Ids(bodyHtml, enIds);
    const guide = post.layout === 'guide';
    const ctaLabel = t.ctaLabel || post.ctaLabel;
    const body = accordionFaq(ided.html, tr ? tr.faqHeading : '');
    bodyHtml = renderGlance(t.atAGlance || (tr ? '' : post.atAGlance), ctaLabel, post.ctaHref) + (guide ? renderGuideCards(body) : body);
    postBodyClass = guide ? ' jp-premium jp-guide' : ' jp-premium';
    postProgress = '<div class="jp-progress" id="jpProgress" aria-hidden="true"></div>';
    const faqLabel = tr ? ((POST_CHROME[lang] || {})['__faqLabel'] || null) : 'Questions';
    postToc = renderToc(ided.heads, ctaLabel, post.ctaHref, faqLabel);
    postStickyCta = guide
      ? renderActionBar(post.ctaHref, t.ctaShort || post.ctaShort || ctaLabel, baseVars.phone_tel, baseVars.maps_url)
      : (post.ctaHref ? `<div class="jp-mobcta"><a class="btn btn--gilt" href="${escAttr(post.ctaHref)}">${escHtml(ctaLabel || 'Enquire')}</a></div>` : '');
    postPremiumJs = guide ? PREMIUM_JS + '\n' + GUIDE_JS : PREMIUM_JS;
  }
  // Article -> Restaurant entity link (frontmatter about: restaurant). Empty
  // for every other post, so their JSON-LD does not change.
  const postAboutBlock = post.about === 'restaurant'
    ? `"about": { "@id": "${SITE_URL}/#restaurant" },\n    `
    : '';
  const title = t.title || post.title;
  const seoTitle = t.seoTitle || (tr ? t.title : post.seoTitle) || title;

  const vars = {
    ...baseVars,
    post_about_block: postAboutBlock,
    post_lang: escAttr(lang),
    post_hreflang_block: renderPostHreflang(post),
    post_lang_switch: renderPostLangSwitch(post, lang),
    post_body_class: postBodyClass,
    post_progress: postProgress,
    post_toc: postToc,
    post_sticky_cta: postStickyCta,
    post_premium_js: postPremiumJs,
    post_title: escHtml(title),
    post_seo_title: escHtml(seoTitle),
    post_title_attr: escAttr(seoTitle),
    // Brand suffix only when the whole title stays within ~60 characters.
    post_title_tag: escHtml(seoTitle.length + ' · Bisou Phuket'.length <= 60 ? `${seoTitle} · Bisou Phuket` : seoTitle),
    post_slug: escAttr(post.slug),
    post_description: escAttr(description),
    post_hero_url: escAttr(heroAbsolute),
    post_hero_image_block: heroImageBlock,
    post_category: escHtml(t.category || post.category || ''),
    post_date_iso: escAttr(post.publishedAt || ''),
    post_date_modified_iso: escAttr(post.updatedAt || post.publishedAt || ''),
    post_date_display: escHtml(fmtDateDisplayLang(post.publishedAt, lang)),
    post_readtime_block: readtimeBlock,
    post_updated_block: post.updatedAt
      ? `<span class="jp-bullet">·</span><span class="jp-updated">Updated ${escHtml(fmtDateDisplayLang(post.updatedAt, lang))}</span>`
      : '',
    post_excerpt_block: excerptBlock,
    post_body_html: bodyHtml,
    post_author_name: escAttr(author || 'Bisou Bangkok'),
    post_author_block: authorBlock,
    post_faq_jsonld: renderFaqJsonLd(tr ? tr.faq : post.faq),
    post_itemlist_jsonld: post.listicle && !tr ? renderItemListJsonLd(post.listItems, post.title) : ''
  };

  let html = applyMustache(tpl, vars);
  if (tr) html = localizePostHtml(html, post, lang);
  return html;
}

// Turn the rendered English-chrome article into its localized page: URLs one
// level deep, document language, locale fonts, and the UI chrome dictionary.
function localizePostHtml(html, post, lang) {
  const meta = localeMeta(lang);
  let out = html;
  const enUrl = `${SITE_URL}/journal/${post.slug}`;
  const trUrl = `${SITE_URL}/${lang}/journal/${post.slug}`;
  // canonical, og:url, mainEntityOfPage, breadcrumb: this page's own URL, but
  // never the hreflang alternates (they must keep pointing at every version).
  out = out.replace(/<link rel="alternate" hreflang="[^"]*" href="[^"]*" \/>/g, (m) => m.replace(/\/journal\//g, '/__JRN__/'));
  out = out.split(enUrl).join(trUrl);
  out = out.split('/__JRN__/').join('/journal/');
  // breadcrumb Home -> the localized home
  out = out.replace(`"name": "Home", "item": "${SITE_URL}/"`, `"name": "Home", "item": "${SITE_URL}/${lang}"`);
  const dict = POST_CHROME[lang] || {};
  for (const [en, trv] of Object.entries(dict)) {
    if (en.startsWith('__')) continue;
    out = out.split(en).join(trv);
  }
  out = out.replace('<html lang="en">', `<html lang="${meta.lang}">`);
  out = out.replace('property="og:locale" content="en_US"', `property="og:locale" content="${meta.ogLocale}"`);
  if (FONT_HEAD[lang]) out = out.replace('</head>', `${FONT_HEAD[lang]}\n</head>`);
  return out;
}

async function generatePostPages(posts, baseVars) {
  if (!posts || posts.length === 0) return 0;
  const tplPath = path.join(TEMPLATES, 'journal', '_post.html');
  let tpl;
  try {
    tpl = await fs.readFile(tplPath, 'utf-8');
  } catch {
    console.warn('[build] no _post.html template; skipping per-post pages');
    return 0;
  }
  let generated = 0;
  let translated = 0;
  for (const post of posts) {
    if (!post.slug) continue;
    const html = renderPostHtml(post, null, tpl, baseVars);
    const destDir = path.join(DIST, 'journal', post.slug);
    await fs.mkdir(destDir, { recursive: true });
    await fs.writeFile(path.join(destDir, 'index.html'), html, 'utf-8');
    generated += 1;
    for (const lang of LOCALES) {
      const tr = (post.translations || {})[lang];
      if (!tr) continue;
      const trHtml = renderPostHtml(post, tr, tpl, baseVars);
      const trDir = path.join(DIST, lang, 'journal', post.slug);
      await fs.mkdir(trDir, { recursive: true });
      await fs.writeFile(path.join(trDir, 'index.html'), trHtml, 'utf-8');
      translated += 1;
    }
  }
  if (translated) console.log(`[build] generated ${translated} translated post pages`);
  return generated;
}

async function summarizeDir(dir) {
  let fileCount = 0;
  let totalBytes = 0;
  async function walk(d) {
    const entries = await fs.readdir(d, { withFileTypes: true });
    for (const entry of entries) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        await walk(p);
      } else {
        const stat = await fs.stat(p);
        fileCount += 1;
        totalBytes += stat.size;
      }
    }
  }
  await walk(dir);
  return { fileCount, totalBytes };
}

// ---------- sitemap ----------
// Generated at build time so every journal post (content/journal/*.md) is
// automatically listed for search engines, with lastmod. Core pages + posts.
function generateSitemap(posts, locales = []) {
  const base = 'https://bisouphuket.com';
  // Core pages carry no lastmod: stamping the build date would claim every page
  // changed on every deploy. Journal posts carry their real updatedAt/publishedAt.
  const homeAlternates = locales.length
    ? [...['en', ...locales].map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${base}${l === 'en' ? '/' : '/' + l}" />`),
       `    <xhtml:link rel="alternate" hreflang="x-default" href="${base}/" />`].join('\n')
    : '';
  const entries = [
    { loc: '/', changefreq: 'weekly', priority: '1.0', alternates: homeAlternates },
    ...locales.map((l) => ({ loc: `/${l}`, changefreq: 'weekly', priority: '0.8', alternates: homeAlternates })),
    { loc: '/menu', changefreq: 'weekly', priority: '0.9' },
    { loc: '/private-events', changefreq: 'monthly', priority: '0.8' },
    { loc: '/team', changefreq: 'monthly', priority: '0.6' },
    { loc: '/journal', changefreq: 'weekly', priority: '0.7' }
  ];
  for (const p of posts || []) {
    if (!p.slug) continue;
    // Guard each field separately: a mistyped updatedAt must not swallow a good
    // publishedAt. If neither is a real date, emit no lastmod at all rather than
    // stamping today, which would claim every old article changed on every deploy.
    const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}/.test(v || '') ? String(v).slice(0, 10) : '');
    const lastmod = isoDay(p.updatedAt) || isoDay(p.publishedAt);
    // Translated articles: one <url> per language, each carrying the full
    // hreflang cluster (reciprocal alternates, x-default = English).
    const trLangs = locales.filter((l) => p.translations && p.translations[l]);
    const alternates = trLangs.length
      ? [...['en', ...trLangs].map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${base}${l === 'en' ? '' : '/' + l}/journal/${p.slug}" />`),
         `    <xhtml:link rel="alternate" hreflang="x-default" href="${base}/journal/${p.slug}" />`].join('\n')
      : '';
    entries.push({ loc: `/journal/${p.slug}`, changefreq: 'monthly', priority: '0.7', lastmod, alternates });
    for (const l of trLangs) {
      entries.push({ loc: `/${l}/journal/${p.slug}`, changefreq: 'monthly', priority: '0.6', lastmod, alternates });
    }
  }
  const urls = entries
    .map(
      (u) => `  <url>
    <loc>${base}${u.loc}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ''}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>${u.alternates ? `\n${u.alternates}` : ''}
  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

// ---------- build ----------
async function build() {
  const startedAt = Date.now();
  console.log('[build] ============================================');
  console.log('[build] START');
  console.log('[build] cwd:', process.cwd());
  console.log('[build] ROOT:', ROOT);
  console.log('[build] TEMPLATES:', TEMPLATES);
  console.log('[build] STATIC:', STATIC);
  console.log('[build] DIST:', DIST);
  console.log('[build] node version:', process.version);
  console.log('[build] ============================================');

  console.log('[build] fetching content from Sanity (menu + team + settings)');
  const data = await fetchAll();
  const dishCount = data.categories.reduce((n, c) => n + (c.items?.length || 0), 0);
  console.log(
    `[build] fetched: ${data.categories.length} categories, ${dishCount} dishes, ${data.team.length} team members`
  );

  console.log('[build] loading journal from content/journal/*.md');
  const journal = await loadJournalPosts();
  console.log(`[build] loaded ${journal.length} journal post(s)`);

  const markers = {
    MENU: renderMenu(data.categories),
    HOME_MENU: renderMenu(data.categories, { kinds: ['food'] }),
    MENU_SCHEMA: renderMenuSchema(data.categories),
    // Mocktails are excluded: they carry no dish photos, so they would render as
    // empty placeholder cards in the photo grid. They stay on the desktop list.
    PHOTOMENU: renderPhotoMenu(data.categories, { kinds: ['food', 'drink'], exclude: ['mocktails'] }),
    HOME_PHOTOMENU: renderPhotoMenu(data.categories),
    TEAM: renderTeam(data.team),
    JOURNAL_LIST: renderJournalList(journal, 3),
    JOURNAL_INDEX: renderJournalIndex(journal)
  };
  const vars = buildVarBag(data.settings);
  vars.hreflang_block = hreflangBlock();
  vars.lang_switcher = langSwitcher();
  vars.lang_nav = navSwitcher();
  vars.lang_sheet = sheetSwitcher();

  console.log('[build] cleaning dist/');
  await rmDir(DIST);
  await fs.mkdir(DIST, { recursive: true });

  console.log('[build] copying static/ -> dist/');
  await copyDir(STATIC, DIST);

  console.log('[build] rendering templates/ -> dist/');
  await renderTemplatesDir(TEMPLATES, DIST, markers, vars);

  {
    const homePath = path.join(DIST, 'index.html');
    await fs.writeFile(homePath, regenHomeFaqJsonLd(await fs.readFile(homePath, 'utf-8')), 'utf-8');
  }

  if (LOCALES.length) {
    console.log(`[build] localizing homepage -> ${LOCALES.join(', ')}`);
    const enHome = await fs.readFile(path.join(DIST, 'index.html'), 'utf-8');
    for (const lang of LOCALES) {
      const dir = path.join(DIST, lang);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'index.html'), localizeHomeHtml(enHome, lang), 'utf-8');
      console.log(`[build]   wrote dist/${lang}/index.html`);
    }
  }

  console.log('[build] generating per-post pages');
  const postsGenerated = await generatePostPages(journal, vars);
  console.log(`[build] generated ${postsGenerated} post pages`);

  await fs.writeFile(path.join(DIST, 'sitemap.xml'), generateSitemap(journal, LOCALES), 'utf-8');
  console.log(`[build] generated sitemap.xml (5 core + ${LOCALES.length} locale homepages + ${journal.length} journal posts)`);

  console.log('[build] writing llms.txt');
  await fs.writeFile(path.join(DIST, 'llms.txt'), renderLlmsTxt(journal), 'utf-8');

  const summary = await summarizeDir(DIST);
  console.log(
    `[build] dist/ contains ${summary.fileCount} files (${(summary.totalBytes / 1024 / 1024).toFixed(2)} MB)`
  );

  // Sanity check that dist/ actually exists and has an index.html
  try {
    await fs.access(path.join(DIST, 'index.html'));
    console.log('[build] verified: dist/index.html exists');
  } catch (err) {
    throw new Error('Build finished but dist/index.html is missing — outputDirectory will fail');
  }

  const ms = Date.now() - startedAt;
  console.log(`[build] ============================================`);
  console.log(`[build] DONE in ${ms}ms`);
  console.log(`[build] ============================================`);
}

build().catch((err) => {
  console.error('[build] ============================================');
  console.error('[build] FAILED');
  console.error('[build] ============================================');
  console.error(err);
  process.exit(1);
});
