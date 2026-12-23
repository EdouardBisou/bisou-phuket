/* =====================================================
   /menu · the menu follows the kitchen
   The page is built in advance. This asks the site for a short mark of the menu
   as it is now: at opening, when the guest comes back to the page, and every
   30 seconds while it is on screen. When the mark is not the page's own, it takes
   the fresh menu (api/menu-live.mjs, drawn by the same code as the build) and
   changes only what changed. No answer, an error or an empty menu changes
   nothing: the guest keeps the page she has.

   Loaded BEFORE menu.js, so it can note the page as built, untouched by scripts.
   ===================================================== */
(() => {
  const page = document.querySelector('[data-menu-mark]');
  if (!page || !window.fetch) return;

  const EVERY = 30000;
  const LIMIT = 8000;
  const zones = Array.from(document.querySelectorAll('[data-live]'));
  const built = new Map(zones.map((z) => [z, z.innerHTML]));
  let mark = page.dataset.menuMark;
  let asking = false;

  async function ask(query) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), LIMIT);
    try {
      const r = await fetch('/api/menu-live?part=' + query, { signal: stop.signal });
      if (!r.ok) throw new Error('menu ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // A template never loads its images, so comparing costs nothing on the network.
  function parse(html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    return t.content;
  }
  const cards = (root) => Array.from(root.querySelectorAll('[data-item-id]'));

  // The page without what is written on its cards: which dishes, in which order,
  // under which headings. The same skeleton means only cards have changed.
  function skeleton(content) {
    const copy = content.cloneNode(true);
    cards(copy).forEach((c) => c.replaceWith('[' + c.dataset.itemId + ']'));
    copy.querySelectorAll('[data-info-src]').forEach((v) => v.removeAttribute('data-info-src'));
    const box = document.createElement('div');
    box.append(copy);
    return box.innerHTML.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim();
  }

  // Bring one card up to date piece by piece, so its photo does not blink when
  // only the price moved.
  function match(now, next) {
    if (now.nodeName !== next.nodeName || now.childNodes.length !== next.childNodes.length) {
      now.replaceWith(document.importNode(next, true));
      return;
    }
    if (now.nodeType !== 1) {
      if (now.data !== next.data) now.data = next.data;
      return;
    }
    Array.from(now.attributes).forEach((a) => { if (!next.hasAttribute(a.name)) now.removeAttribute(a.name); });
    Array.from(next.attributes).forEach((a) => { if (now.getAttribute(a.name) !== a.value) now.setAttribute(a.name, a.value); });
    const kids = Array.from(now.childNodes);
    Array.from(next.childNodes).forEach((n, i) => match(kids[i], n));
  }

  // The dishes on screen, first one first: if the list is drawn again, the first
  // of them that is still there goes back to the same place.
  function reading() {
    return zones
      .flatMap(cards)
      .map((c) => ({ id: c.dataset.itemId, box: c.getBoundingClientRect() }))
      .filter((c) => c.box.height && c.box.bottom > 120 && c.box.top < window.innerHeight)
      .map((c) => ({ id: c.id, top: c.box.top }));
  }
  function putBack(places) {
    const shown = new Map();
    zones.flatMap(cards).forEach((c) => {
      const box = c.getBoundingClientRect();
      if (box.height && !shown.has(c.dataset.itemId)) shown.set(c.dataset.itemId, box.top);
    });
    const place = places.find((p) => shown.has(p.id));
    const by = place ? shown.get(place.id) - place.top : 0;
    if (Math.abs(by) > 1) window.scrollBy({ top: by, behavior: 'instant' });
  }

  function show(parts) {
    const places = reading();
    const tabs = Array.from(document.querySelectorAll('[data-menu-tabs] [aria-selected="true"]')).map((b) => b.dataset.tab);
    let redrawn = false;
    let infoSrc = null;

    zones.forEach((zone) => {
      const html = parts[zone.dataset.live];
      if (typeof html !== 'string') return;
      const before = parse(built.get(zone));
      const after = parse(html);
      const view = after.querySelector('[data-info-src]');
      if (view) infoSrc = view.dataset.infoSrc;

      const live = cards(zone);
      const old = cards(before);
      if (live.length === old.length && skeleton(before) === skeleton(after)) {
        cards(after).forEach((next, i) => { if (next.outerHTML !== old[i].outerHTML) match(live[i], next); });
      } else {
        zone.innerHTML = html;
        redrawn = true;
      }
      built.set(zone, html);
    });

    // menu.js and sheet.js pick the fresh page up from here.
    document.dispatchEvent(new CustomEvent('bisou:menu-fresh', { detail: { redrawn, infoSrc } }));
    if (redrawn) {
      tabs.forEach((t) => { const b = document.querySelector('[data-menu-tabs] [data-tab="' + t + '"]'); if (b) b.click(); });
      putBack(places);
    }
  }

  async function look() {
    if (asking || document.hidden) return;
    asking = true;
    try {
      const now = await ask('version');
      if (now.mark && now.mark !== mark) {
        const fresh = await ask('menu&v=' + encodeURIComponent(now.mark));
        if (fresh.mark && fresh.parts && fresh.mark !== mark) {
          show(fresh.parts);
          mark = fresh.mark;
          page.dataset.menuMark = mark;
        }
      }
    } catch (e) {
      // the page stays as it is, and asks again at the next turn
    } finally {
      asking = false;
    }
  }

  setTimeout(look, 0); // after menu.js has wired the page
  setInterval(look, EVERY);
  document.addEventListener('visibilitychange', look);
  window.addEventListener('pageshow', (e) => { if (e.persisted) look(); });
})();
