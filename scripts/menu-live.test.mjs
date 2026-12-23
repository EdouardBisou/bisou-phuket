/**
 * The live menu: node --test scripts/menu-live.test.mjs
 * No network: the store is a list written here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { menuLive } from '../api/menu-live.mjs';
import { menuParts } from './menu-render.mjs';
import { apart, fetchMenu } from './sanity-fetch.mjs';
import { markOf, skips } from './build-mark.mjs';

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

test('tonight travels apart from the carte, and never moves its mark', async () => {
  const m = menu();
  m[0].items[0].soldOut = true;
  Object.assign(m[0].items[1], { left: 3, leftUntil: new Date(Date.now() + 60_000).toISOString() });
  m[1].items[0].limited = true;
  const now = await (await get(async () => m)).json();
  assert.equal(now.mark, menuParts(menu()).mark);
  assert.deepEqual(Object.keys(now.tonight).sort(), ['d1', 'd2', 'k1']);
  assert.deepEqual(now.tonight.d1, { out: 1 });
  assert.match(now.tonight.d2.few, /3 left/);
  assert.match(now.tonight.k1.few, /Limited/);
});

test('a count ends with its night, and none left is sold out', () => {
  const at = Date.parse('2026-12-24T22:00:00Z');
  const one = (over, now = at) => {
    const m = menu();
    Object.assign(m[0].items[0], over);
    return apart(m, now).tonight.d1;
  };
  assert.deepEqual(one({ left: 4, leftUntil: '2026-12-24T22:00:01Z' }), { left: 4 });
  assert.equal(one({ left: 4, leftUntil: '2026-12-24T22:00:00Z' }), undefined);
  assert.deepEqual(one({ left: 4 }, at + 1e12), { left: 4 });
  assert.deepEqual(one({ left: 0 }), { out: 1 });
  assert.deepEqual(one({ left: 4, soldOut: true }), { out: 1 });
  assert.equal(one({ left: -2 }), undefined);
  assert.equal(one({ left: '4' }), undefined);
});

test('the pages are built from the carte alone', () => {
  const m = menu();
  Object.assign(m[0].items[0], { soldOut: true, limited: true, left: 2 });
  const { categories } = apart(m);
  assert.deepEqual(menuParts(categories).parts, menuParts(menu()).parts);
});

test('a build is skipped when only tonight changed, and never when in doubt', () => {
  const docs = [{ _id: 'd1', _rev: 'a', _updatedAt: 'x', name: 'Soup', price: 290, soldOut: false }];
  const mark = markOf(docs);
  assert.equal(markOf([{ ...docs[0], _rev: 'b', _updatedAt: 'y', soldOut: true, autoSoldOut: true, left: 3, leftUntil: 'z', limited: true }]), mark);
  assert.equal(markOf([{ price: 290, name: 'Soup', _id: 'd1' }]), mark);
  assert.notEqual(markOf([{ ...docs[0], price: 310 }]), mark);
  const env = { VERCEL_ENV: 'production', VERCEL_GIT_PREVIOUS_SHA: 'c1', VERCEL_GIT_COMMIT_SHA: 'c1' };
  assert.equal(skips({ env, live: mark, now: mark }), true);
  assert.equal(skips({ env, live: mark, now: 'other' }), false);
  assert.equal(skips({ env, live: undefined, now: undefined }), false);
  assert.equal(skips({ env: { ...env, VERCEL_GIT_COMMIT_SHA: 'c2' }, live: mark, now: mark }), false);
  assert.equal(skips({ env: { ...env, VERCEL_GIT_PREVIOUS_SHA: '' }, live: mark, now: mark }), false);
  assert.equal(skips({ env: { ...env, VERCEL_ENV: 'preview' }, live: mark, now: mark }), false);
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
