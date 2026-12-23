/**
 * The menu as it is now, for a page a guest already has open.
 *
 *   GET /api/menu-live?part=version   { mark }          asked often, a few bytes
 *   GET /api/menu-live?part=menu      { mark, parts }   asked when the mark moved
 *
 * Drawn by the code that writes the static page (scripts/menu-render.mjs), so a
 * fresh card and a built card are the same card. Every phone in the room shares
 * one answer for ten seconds, whatever the number of guests: Sanity counts the
 * reads. An error or an empty menu is a 503, and the page then keeps what it
 * shows. Read by static/menu/live.js.
 */

import { fetchMenu } from '../scripts/sanity-fetch.mjs';
import { menuParts } from '../scripts/menu-render.mjs';

const SHARED = 'public, max-age=0, s-maxage=10, must-revalidate';

function answer(body, status, cache) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache, 'x-robots-tag': 'noindex' }
  });
}

export function menuLive(read) {
  return async function handle(request) {
    if (request.method !== 'GET') return answer({ error: 'method not allowed' }, 405, 'no-store');
    const part = new URL(request.url, 'http://site').searchParams.get('part') || 'version';
    if (!['version', 'menu'].includes(part)) return answer({ error: 'unknown part' }, 400, 'no-store');
    try {
      const categories = await read();
      const dishes = categories.filter((c) => c.kind === 'food').reduce((n, c) => n + (c.items || []).length, 0);
      if (!dishes) throw new Error('the menu came back with no dish');
      const live = menuParts(categories);
      return answer(part === 'menu' ? { mark: live.mark, parts: live.parts } : { mark: live.mark }, 200, SHARED);
    } catch (error) {
      console.error('[menu-live]', error && error.message);
      return answer({ error: 'the menu could not be read' }, 503, 'no-store');
    }
  };
}

export default { fetch: menuLive(fetchMenu) };
