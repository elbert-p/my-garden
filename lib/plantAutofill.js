// Shared plant autofill logic: look a plant up in the reference database
// (plants_dynamic.json, keyed by Latin name) and build the field updates to
// apply. Used by the plant detail page's Autofill action and by bulk upload.
import plantsData from '@/plants_dynamic.json';
import { getAutofillImageUrl, imageExists } from './autofillImages';

/**
 * Normalize a plant name for matching: trim, lowercase, and map curly/smart
 * quotes (and similar apostrophe-like characters) to straight ones, so a name
 * typed as Astrantia major ‘Roma’ matches the database's 'Roma'.
 */
export const normalizeName = (s) => (s || '')
  .replace(/[\u2018\u2019\u201A\u201B\u2032\u00B4\u0060]/g, "'")
  .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
  .trim()
  .toLowerCase();

// Normalized JSON key -> entry, built once. findByScientific runs once per plant
// on every plant-list load (see cleanAutofillImages), so keep the lookup O(1).
// First key wins, matching the previous Object.keys().find() behaviour if two
// keys ever normalize to the same string.
let entriesByScientific = null;
const getEntriesByScientific = () => {
  if (entriesByScientific) return entriesByScientific;
  entriesByScientific = new Map();
  for (const [key, entry] of Object.entries(plantsData)) {
    const k = normalizeName(key);
    if (!entriesByScientific.has(k)) entriesByScientific.set(k, entry);
  }
  return entriesByScientific;
};

/** Case-insensitive lookup by Latin/scientific name (the JSON key). */
export const findByScientific = (name) => {
  if (!name) return null;
  return getEntriesByScientific().get(normalizeName(name)) || null;
};

/** Lookup by common name, matching the primary or any alternate common name. */
export const findByCommon = (name) => {
  if (!name) return null;
  const normalized = normalizeName(name);
  return Object.values(plantsData).find(entry => {
    if (normalizeName(entry['Common name']) === normalized) return true;
    const alts = entry['Alternate common names'];
    if (Array.isArray(alts) && alts.some(a => normalizeName(a) === normalized)) return true;
    return false;
  }) || null;
};

// Scientific name takes priority; returns { data, matchedBy } or null.
export const findData = (scientificName, commonName) => {
  const byScientific = findByScientific(scientificName);
  if (byScientific) return { data: byScientific, matchedBy: 'scientific' };
  const byCommon = findByCommon(commonName);
  if (byCommon) return { data: byCommon, matchedBy: 'common' };
  return null;
};

/**
 * Build the autofilled field updates for `plant` given a `findData` result.
 * Existing values on the plant are preserved when the reference has none.
 * Returns an object of updates (camelCase) including `hasAutofilled: true`.
 *
 * @param {object} plant - current plant (camelCase model)
 * @param {{data: object, matchedBy: 'scientific'|'common'}} result
 * @param {object} [opts] - { validateImage: boolean } — when true (default),
 *   a reference image is only used if it actually loads (needs a browser).
 */
export async function buildAutofillUpdates(plant, result, opts = {}) {
  const { validateImage = true } = opts;
  const data = result.data;

  const dataUpdates = buildAutofillDataUpdates(plant, result);

  // Use the reference image (first path) only if the user has no image — and,
  // when validating, only if it actually loads, so we never store a dead URL.
  let mainImage = plant.mainImage;
  if (!mainImage) {
    const candidate = getAutofillImageUrl(data);
    if (validateImage) {
      mainImage = (candidate && await imageExists(candidate)) ? candidate : '';
    } else {
      mainImage = candidate || '';
    }
  }

  return { ...dataUpdates, mainImage };
}

/**
 * The non-image field updates autofill would apply (synchronous). Never touches
 * the image (that needs a browser fetch) or notes. Used both by
 * buildAutofillUpdates and by autofillWouldChange.
 */
export function buildAutofillDataUpdates(plant, result) {
  const { data, matchedBy } = result;

  // Determine common name:
  // - Matched by common name: keep the user's entered name (already recognized)
  // - Matched by scientific name: replace with the DB common name unless the
  //   user's current common name matches the DB common/alternate names
  let commonName = plant.commonName?.trim() || '';
  if (matchedBy === 'scientific' && data['Common name']) {
    const userCommon = normalizeName(commonName);
    const dbCommon = normalizeName(data['Common name']);
    const dbAlts = (data['Alternate common names'] || []).map(normalizeName);
    const isRecognized = userCommon && (userCommon === dbCommon || dbAlts.includes(userCommon));
    if (!isRecognized) commonName = data['Common name'].trim();
  }

  return {
    commonName,
    scientificName: data['Latin name']?.trim() || plant.scientificName,
    bloomTime: data['Bloom time'] || plant.bloomTime,
    height: data['Height'] || plant.height,
    sunlight: data['Sunlight'] || plant.sunlight,
    moisture: data['Moisture'] || plant.moisture,
    plantType: data['plantType'] || plant.plantType,
    nativeRange: data['Native Range'] || plant.nativeRange,
    hostedInsects: data['Hosted Butterflies and Moths'] || plant.hostedInsects,
    hasAutofilled: true,
  };
}

const sameArray = (a, b) => {
  a = a || []; b = b || [];
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
};

/**
 * Would autofill supply a reference image this plant is currently missing?
 * Mirrors the image rule in buildAutofillUpdates: the reference image is only
 * used when the plant has none. Checked separately from the data fields so an
 * image-only reference change (e.g. a corrected image path) is still visible to
 * autofillWouldChange. The URL is not fetched here — the apply path still
 * validates it with imageExists before storing.
 */
export function autofillWouldAddImage(plant, result) {
  return !plant.mainImage && !!getAutofillImageUrl(result.data);
}

/**
 * Would autofilling this plant from `result` actually change anything (ignoring
 * notes)? True means there's something new to apply — either a differing data
 * field or a reference image the plant is missing.
 */
export function autofillWouldChange(plant, result) {
  const u = buildAutofillDataUpdates(plant, result);
  return (u.commonName || '') !== (plant.commonName || '')
    || (u.scientificName || '') !== (plant.scientificName || '')
    || (u.height || '') !== (plant.height || '')
    || (u.hostedInsects || '') !== (plant.hostedInsects || '')
    || !sameArray(u.bloomTime, plant.bloomTime)
    || !sameArray(u.sunlight, plant.sunlight)
    || !sameArray(u.moisture, plant.moisture)
    || !sameArray(u.plantType, plant.plantType)
    || !sameArray(u.nativeRange, plant.nativeRange)
    || autofillWouldAddImage(plant, result);
}
