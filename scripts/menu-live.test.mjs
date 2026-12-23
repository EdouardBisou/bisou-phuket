/**
 * The live menu: node --test scripts/menu-live.test.mjs
 * No network: the store is a list written here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { menuLive } from '../api/menu-live.mjs';
import { menuParts } from './menu-render.mjs';
import { fetchMenu } from './sanity-fetch.mjs';

const menu = () => [
  { _id: 'c1', title: 'Plates', kind: 'food', slug: 'plates', order: 1, items: [
    { _id: 'd1', name: 'Onion soup', price: 290, order: 1 },
    { _id: 'd2', name: 'Beef tartare', price: 420, order: 2 }
  ] },
  { _id: 'c2', title: 'Cocktails', kind: 'drink', slug: 'cocktails', order: 2, items: [
    { _id: 'k1', name: 'Spritz', price: 350, order: 1 }
  ] }
];
const get = (read, part) => menuLive(read)(new Request('http://site/api/menu-live' + (part ? '?part=' + part : '')));
const quiet = async (run) => {
  const said = console.error;
  console.error = () => {};
  try { return await run(); } finally { console.error = said; }
};

test('the same menu has the same mark, and the answer is shared for ten seconds', async () => {
  const a = await get(async () => menu());
  const b = await get(async () => menu(), 'menu');
  const [x, y] = [await a.json(), await b.json()];
  assert.equal(x.mark, y.mark);
  assert.equal(x.mark, menuParts(menu()).mark);
  assert.deepEqual(y.parts, menuParts(menu()).parts);
  assert.match(a.headers.get('cache-control'), /s-maxage=10/);
});

test('each change a guest can see moves the mark', () => {
  const start = menuParts(menu()).mark;
  const changes = {
    price: (m) => { m[0].items[0].price = 310; },
    name: (m) => { m[0].items[0].name = 'French onion soup'; },
    soldOut: (m) => { m[0].items[1].soldOut = true; },
    order: (m) => { m[0].items.reverse(); },
    added: (m) => { m[0].items.push({ _id: 'd3', name: 'Leeks', price: 240 }); },
    removed: (m) => { m[0].items.pop(); },
    drink: (m) => { m[1].items[0].soldOut = true; }
  };
  for (const [what, change] of Object.entries(changes)) {
    const m = menu();
    change(m);
    assert.notEqual(menuParts(m).mark, start, what);
  }
});

test('a sold out dish carries the class and its id in both layouts', () => {
  const m = menu();
  m[0].items[0].soldOut = true;
  const { parts } = menuParts(m);
  assert.match(parts.food, /is-sold-out[^>]*data-item-id="d1"/s);
  assert.match(parts.photo, /is-sold-out[^>]*data-item-id="d1"/s);
  assert.doesNotMatch(parts.food, /is-sold-out[^>]*data-item-id="d2"/s);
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
  await fetchMenu({ fetch: async (q) => { asked = q; return menu(); } });
  assert.match(asked, /suspended != true/);
  await assert.rejects(fetchMenu({ fetch: async () => { throw new Error('down'); } }));
  await assert.rejects(fetchMenu({ fetch: async () => null }));
});
