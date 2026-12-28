/**
 * TONIGHT: what a guest can order at this minute.
 *
 * The carte (names, prices, photos) is in Sanity. The night (sold out, limited,
 * how many are left, off the menu, the hour of a last order) is said by the team
 * in Mise, and asked there. Two answers, two owners, never two truths for one thing.
 *
 *   Mise holds this menu       its word, and nothing else.
 *   Mise does not (yet)        the Sold out switch of Sanity, and LAST_ORDERS.
 *   Mise does not answer       nobody knows: the page keeps what it shows.
 *
 * No job runs at the hour of a last order, and nothing is written. It is worked
 * out each time a guest looks, so it cannot be late.
 */

const MISE = process.env.MISE_NIGHT_URL || 'https://www.mise.systems/api/menu-night/bisou-phuket';
const LIMIT_MS = 2500;
/** The clock of the restaurant. Its day begins at five in the morning. */
const HERE = { timeZone: 'Asia/Bangkok', dayStartsAt: 300 };

/** Dishes that stop at an hour, every night, as long as Mise does not hold this menu: { id: '23:30' }. */
const LAST_ORDERS = {};

/** What Mise says: its rules, { on: false } when it does not hold this menu, or null when nobody knows. */
export async function askMise(url = MISE, send = fetch) {
  try {
    const r = await send(url, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(LIMIT_MS) });
    if (r.status >= 500 || r.status === 429) return null;
    const said = r.status === 200 ? await r.json() : null;
    return said && said.on === true && said.dishes && typeof said.dishes === 'object' ? said : { on: false };
  } catch {
    return null;
  }
}

/** What Sanity says, in the same shape: the day before Mise holds the menu. */
export function fromStore(soldOut) {
  const dishes = Object.fromEntries(Object.entries(LAST_ORDERS).map(([id, lastOrder]) => [id, { lastOrder }]));
  for (const id of soldOut) dishes[id] = { out: true };
  return { on: true, ...HERE, dishes };
}

const DAY = 24 * 60;
const minuteOf = (hour) => Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3, 5));
const wallMinute = (now, timeZone) =>
  minuteOf(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now));

/** The rules, worked out for this minute: { id: { off: 1 } | { out: 1 } | { left: 3 } | { few: 1 } }. */
export function tonightFrom(said, now = Date.now()) {
  const since = (minute) => (minute - said.dayStartsAt + DAY) % DAY;
  const wall = since(wallMinute(now, said.timeZone));
  const out = {};
  for (const [id, d] of Object.entries(said.dishes)) {
    const stopped = /^\d\d:\d\d$/.test(d.lastOrder || '') && wall >= since(minuteOf(d.lastOrder));
    if (d.off) out[id] = { off: 1 };
    else if (d.out || stopped) out[id] = { out: 1 };
    else if (Number.isInteger(d.left) && d.left > 0 && !(d.until && now >= Date.parse(d.until))) out[id] = { left: d.left };
    else if (d.few) out[id] = { few: 1 };
  }
  return out;
}
