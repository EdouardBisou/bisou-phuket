/**
 * Sanity fetcher for the build script. Read-only public access.
 * No token required: project 5oq4q4y4 / dataset production are public reads.
 */

import { createClient } from '@sanity/client';

const projectId =
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ||
  process.env.SANITY_STUDIO_PROJECT_ID ||
  '5oq4q4y4';

const dataset =
  process.env.NEXT_PUBLIC_SANITY_DATASET ||
  process.env.SANITY_STUDIO_DATASET ||
  'production';

const apiVersion = '2024-10-01';

// Read live, never the CDN: a publish starts the build, so it runs seconds after
// the edit it exists to pick up. A cached read would bake yesterday's menu.
export const sanity = createClient({
  projectId,
  dataset,
  apiVersion,
  useCdn: false,
  perspective: 'published'
});

const SITE_SETTINGS_QUERY = `*[_type == "siteSettings"][0]{
  brandName,
  tagline,
  concept,
  address,
  phone,
  email,
  openingHours,
  reservationUrl,
  socials,
  mapsUrl
}`;

const MENU_QUERY = `*[_type == "menuCategory"] | order(order asc){
  _id,
  title,
  titleRu,
  "slug": slug.current,
  kind,
  order,
  description,
  footnote,
  "items": *[_type == "menuItem" && references(^._id) && suspended != true] | order(order asc){
    _id,
    name,
    nameRu,
    description,
    descriptionRu,
    price,
    priceNote,
    soldOut,
    limited,
    left,
    leftUntil,
    tags,
    "image": image{
      "url": asset->url,
      "lqip": asset->metadata.lqip,
      "alt": coalesce(alt, ^.name)
    }
  }
}`;

const TEAM_QUERY = `*[_type == "teamMember"] | order(order asc){
  _id,
  name,
  role,
  tagline,
  order,
  "photo": photo{
    "url": asset->url,
    "lqip": asset->metadata.lqip
  }
}`;

// Journal posts are NOT fetched from Sanity. They are authored in-repo as
// markdown (content/journal/*.md) and loaded by the build script. Sanity is
// the editing surface for menu + team + site settings only.

/**
 * THE CARTE, AND TONIGHT, APART. What a guest can order changes ten times a
 * night, and the carte once a month. So the pages are built from the carte
 * alone, and tonight is laid over it while guests read (api/menu-live.mjs,
 * static/menu/live.js): sold out, limited, or how many are left.
 *
 * A count of plates ends with the night it was made for (leftUntil). None left
 * is sold out, whoever wrote it.
 */
export function apart(categories, now = Date.now()) {
  const tonight = {};
  for (const cat of categories) {
    for (const it of cat.items || []) {
      const ended = Boolean(it.leftUntil) && now >= Date.parse(it.leftUntil);
      const left = Number.isInteger(it.left) && it.left >= 0 && !ended ? it.left : null;
      if (it.soldOut === true || left === 0) tonight[it._id] = { out: 1 };
      else if (left !== null) tonight[it._id] = { left };
      else if (it.limited === true) tonight[it._id] = { few: 1 };
      for (const field of ['soldOut', 'limited', 'left', 'leftUntil']) delete it[field];
    }
  }
  return { categories, tonight };
}

/**
 * The menu and tonight, read for a page a guest is looking at (api/menu-live.mjs).
 * Through Sanity's CDN: it is refreshed on every publish, and its monthly quota
 * is four times the direct one. Strict on purpose: it throws, it never answers
 * an empty menu in place of an error.
 */
export async function fetchMenu(client = sanity.withConfig({ useCdn: true })) {
  const categories = await client.fetch(MENU_QUERY);
  if (!Array.isArray(categories)) throw new Error('the menu read is not a list');
  return categories;
}

/**
 * Fetch everything the build needs in one round trip.
 * Returns an object with sensible defaults if Sanity is unreachable so the build never fails on a network blip.
 */
async function safeFetch(client, query, fallback) {
  try {
    const data = await client.fetch(query);
    return data == null ? fallback : data;
  } catch (err) {
    console.error('[sanity-fetch] query failed, using fallback:', err.message);
    return fallback;
  }
}

export async function fetchAll() {
  // Each source fails independently so a missing Phuket project (settings/team)
  // never breaks the Bangkok menu fetch, and vice versa.
  const [settings, categories, team] = await Promise.all([
    safeFetch(sanity, SITE_SETTINGS_QUERY, null),
    safeFetch(sanity, MENU_QUERY, []),
    safeFetch(sanity, TEAM_QUERY, [])
  ]);
  return {
    settings: settings || null,
    categories: Array.isArray(categories) ? apart(categories).categories : [],
    team: Array.isArray(team) ? team : []
  };
}
