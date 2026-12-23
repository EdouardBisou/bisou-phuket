/**
 * DOES THIS DEPLOY CHANGE ANYTHING? (vercel.json, ignoreCommand)
 *
 * Every publish in Sanity asks Vercel for a build, and every build is paid. Most
 * publishes of a night change what guests can order, not the carte: a dish sold
 * out, three portions left. The page reads those live (api/menu-live.mjs), so a
 * build for them builds the same pages again.
 *
 * So the build writes a mark of the content it was made from, without tonight
 * (/build-mark.json), and this compares it with the content of now. Same content
 * and same code: the build is skipped.
 *
 * WHEN IN DOUBT IT BUILDS: an answer that does not come, a mark that is not
 * there, another commit, a preview. Exit 0 skips, exit 1 builds.
 *
 * No package is imported: it runs before npm install.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PROJECT = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || process.env.SANITY_STUDIO_PROJECT_ID || '5oq4q4y4';
const DATASET = process.env.NEXT_PUBLIC_SANITY_DATASET || process.env.SANITY_STUDIO_DATASET || 'production';
const SITE = 'https://bisouphuket.com';
/** The documents the build reads (scripts/sanity-fetch.mjs). */
const QUERY = '*[_type in ["siteSettings", "menuCategory", "menuItem", "teamMember"] && !(_id in path("drafts.**")) && !(_id in path("versions.**"))] | order(_id asc)';
/** Tonight, and what Sanity writes about itself. */
const NOT_THE_CARTE = new Set(['soldOut', 'autoSoldOut', 'limited', 'left', 'leftUntil', '_rev', '_updatedAt', '_createdAt', '_system']);

const sorted = (v) => {
  if (Array.isArray(v)) return v.map(sorted);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
};

/** One short mark of the content, whatever the order of its fields. */
export function markOf(documents) {
  const carte = documents.map((d) => sorted(Object.fromEntries(Object.entries(d).filter(([k]) => !NOT_THE_CARTE.has(k)))));
  return createHash('md5').update(JSON.stringify(carte)).digest('hex');
}

async function read(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}

/** The mark of the content as it is now, read live. */
export async function contentMark() {
  const { result } = await read(`https://${PROJECT}.api.sanity.io/v2024-10-01/data/query/${DATASET}?perspective=published&query=${encodeURIComponent(QUERY)}`);
  if (!Array.isArray(result) || result.length === 0) throw new Error('Sanity answered no content');
  return markOf(result);
}

/** The rule, alone, so it can be tested. */
export function skips({ env, live, now }) {
  const sameCode = Boolean(env.VERCEL_GIT_PREVIOUS_SHA) && env.VERCEL_GIT_PREVIOUS_SHA === env.VERCEL_GIT_COMMIT_SHA;
  return env.VERCEL_ENV === 'production' && sameCode && typeof live === 'string' && live !== '' && live === now;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [live, now] = await Promise.all([read(`${SITE}/build-mark.json?at=${Date.now()}`), contentMark()]);
    const skip = skips({ env: process.env, live: live.content, now });
    console.log(skip ? '[build-mark] only tonight changed, and the page reads it live. No build.' : '[build-mark] the carte or the code changed. Building.');
    process.exit(skip ? 0 : 1);
  } catch (error) {
    console.log(`[build-mark] cannot tell (${error.message}). Building.`);
    process.exit(1);
  }
}
