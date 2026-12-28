/**
 * The live menu: node --test scripts/menu-live.test.mjs
 * No network: the store is a list written here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { menuLive } from '../api/menu-live.mjs';
import { menuParts } from './menu-render.mjs';
import { apart, fetchMenu } from './sanity-fetch.mjs';
import { askMise, tonightFrom } from './tonight.mjs';

const menu = () => [
  { _id: 'c1', title: 'Plates', kind: 'food', slug: 'plates', order: 1, items: [
    { _id: 'd1', name: 'Onion soup', price: 290, order: 1 },
    { _id: 'd2', name: 'Beef tartare', price: 420, order: 2 }
  ] },
  { _id: 'c2', title: 'Cocktails', kind: 'drink', slug: 'cocktails', order: 2, items: [
    { _id: 'k1', name: 'Spritz', price: 350, order: 1 }
  ] }
];
const NOT_YET = async () => ({ on: false });
const get = (read, part, night = NOT_YET) => menuLive(read, night)(new Request('http://site/api/menu-live' + (part ? '?part=' + part : '')));
const quiet = async (run) => {
  const said = console.error;
  console.error = () => {};
  try { return await run(); } finally { console.error = said; }
};

test('the same menu has the same mark, and the answer is shared for five seconds', async () => {
  const a = await get(async () => menu());
  const b = await get(async () => menu(), 'menu');
  const [x, y] = [await a.json(), await b.json()];
  assert.equal(x.mark, y.mark);
  assert.equal(x.mark, menuParts(menu()).mark);
  assert.deepEqual(y.parts, menuParts(menu()).parts);
  assert.match(a.headers.get('cache-control'), /s-maxage=5/);
});

test('each change of the carte moves the mark', () => {
  const start = menuParts(menu()).mark;
  const changes = {
    price: (m) => { m[0].items[0].price = 310; },
    name: (m) => { m[0].items[0].name = 'French onion soup'; },
    order: (m) => { m[0].items.reverse(); },
    added: (m) => { m[0].items.push({ _id: 'd3', name: 'Leeks', price: 240 }); },
    removed: (m) => { m[0].items.pop(); }
  };
  for (const [what, change] of Object.entries(changes)) {
    const m = menu();
    change(m);
    assert.notEqual(menuParts(m).mark, start, what);
  }
});

const mise = (dishes) => async () => ({ on: true, timeZone: 'Asia/Bangkok', dayStartsAt: 300, dishes });

test('tonight comes from Mise once it holds the menu, and never moves the mark', async () => {
  const m = menu();
  m[0].items[0].soldOut = true; // the studio's switch is not read any more
  const until = new Date(Date.now() + 60_000).toISOString();
  const now = await (await get(async () => m, 'version', mise({ d2: { left: 3, until }, k1: { few: true } }))).json();
  assert.equal(now.mark, menuParts(menu()).mark);
  assert.deepEqual(Object.keys(now.tonight).sort(), ['d2', 'k1']);
  assert.match(now.tonight.d2.few, /3 left/);
  assert.match(now.tonight.k1.few, /Limited/);
});

test('until then the switch of the studio says it, but never one a timed job turned on', async () => {
  const m = menu();
  m[0].items[0].soldOut = true;
  Object.assign(m[0].items[1], { soldOut: true, autoSoldOut: true });
  // by name: after the hour of a last order the dishes of LAST_ORDERS are out as well
  const { d1, d2 } = (await (await get(async () => m)).json()).tonight;
  assert.deepEqual([d1, d2], [{ out: 1 }, undefined]);
});

test('one that fails leaves the other standing', async () => {
  await quiet(async () => {
    const lost = await (await get(async () => menu(), 'version', async () => null)).json();
    assert.equal(lost.tonight, null);
    assert.equal(lost.mark, menuParts(menu()).mark);
    const down = async () => { throw new Error('down'); };
    const night = await get(down, 'version', mise({ d1: { out: true } }));
    assert.deepEqual(await night.json(), { mark: null, tonight: { d1: { out: 1 } } });
    assert.equal((await get(down, 'menu', mise({ d1: { out: true } }))).status, 503);
  });
});

test('a last order stops the dish at its hour, through midnight, until the day begins', () => {
  const at = (iso) => tonightFrom({ timeZone: 'Asia/Bangkok', dayStartsAt: 300, dishes: { d1: { lastOrder: '23:30' } } }, Date.parse(iso)).d1;
  assert.equal(at('2026-12-26T16:29:59Z'), undefined);
  assert.deepEqual(at('2026-12-26T16:30:00Z'), { out: 1 });
  assert.deepEqual(at('2026-12-26T21:59:00Z'), { out: 1 });
  assert.equal(at('2026-12-26T22:00:00Z'), undefined);
});

test('off the menu rules over everything else, and the page is told to hide the card', async () => {
  const said = { on: true, timeZone: 'Asia/Bangkok', dayStartsAt: 300, dishes: { d1: { off: true, out: true, lastOrder: '00:01' }, d2: { out: true } } };
  assert.deepEqual(tonightFrom(said), { d1: { off: 1 }, d2: { out: 1 } });
  const r = await get(async () => menu(), 'version', async () => said);
  assert.deepEqual((await r.json()).tonight, { d1: { off: 1 }, d2: { out: 1 } });
});

test('a count ends with its night', () => {
  const at = (now) => tonightFrom({ timeZone: 'Asia/Bangkok', dayStartsAt: 300, dishes: { d1: { left: 4, until: '2026-12-26T22:00:00Z' } } }, Date.parse(now)).d1;
  assert.deepEqual(at('2026-12-26T21:59:59Z'), { left: 4 });
  assert.equal(at('2026-12-26T22:00:00Z'), undefined);
});

test('Mise is believed, not there, or silent, and nothing else', async () => {
  const says = (r) => askMise('http://mise', async () => r);
  assert.equal((await says(Response.json({ on: true, dishes: {} }))).on, true);
  for (const r of [new Response('', { status: 404 }), new Response('', { status: 307, headers: { location: '/login' } }), Response.json({ on: false })]) assert.deepEqual(await says(r), { on: false });
  for (const status of [500, 503, 429]) assert.equal(await says(new Response('', { status })), null);
  assert.equal(await says(new Response('<html>', { status: 200 })), null);
  assert.equal(await askMise('http://mise', async () => { throw new TypeError('no network'); }), null);
});

test('the pages are built from the carte alone', () => {
  const m = menu();
  m[0].items[0].soldOut = true;
  assert.deepEqual(menuParts(apart(m).categories).parts, menuParts(menu()).parts);
});

test('an error or an empty menu is a 503 nobody keeps', async () => {
  await quiet(async () => {
    const reads = [
      async () => { throw new Error('down'); },
      async () => [],
      async () => menu().map((c) => (c.kind === 'food' ? { ...c, items: [] } : c))
    ];
    for (const read of reads) {
      const r = await get(read, 'menu');
      assert.equal(r.status, 503);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal((await r.json()).parts, undefined);
    }
  });
});

test('only reading, and only the known parts', async () => {
  const post = await menuLive(async () => menu())(new Request('http://site/api/menu-live', { method: 'POST' }));
  assert.equal(post.status, 405);
  assert.equal((await get(async () => menu(), 'secrets')).status, 400);
});

test('the menu read leaves out what is taken off, and never turns an error into an empty menu', async () => {
  let asked = '';
  await fetchMenu(undefined, { fetch: async (q) => { asked = q; return menu(); } });
  assert.match(asked, /suspended != true/);
  await assert.rejects(fetchMenu(undefined, { fetch: async () => { throw new Error('down'); } }));
  await assert.rejects(fetchMenu(undefined, { fetch: async () => null }));
});

test('a change made in Mise makes a new question for Sanity, which keeps its answers for a minute', async () => {
  const asked = [];
  const read = (at) => fetchMenu(at, { fetch: async (q, params) => { asked.push(params); return menu(); } });
  const said = (at) => async () => ({ on: true, timeZone: 'Asia/Bangkok', dayStartsAt: 300, at, dishes: {} });
  await get(read, 'version', said(1798490000123));
  await get(read, 'menu', said(1798490007456));
  await get(read, 'version', NOT_YET);
  await get(read, 'version', async () => null);
  assert.deepEqual(asked, [{ at: 1798490000123 }, { at: 1798490007456 }, {}, {}]);
});
