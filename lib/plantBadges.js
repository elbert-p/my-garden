import plantsData from '@/plants_dynamic.json';
import { normalizeName } from './plantAutofill';

// --- Lookup helpers (same logic as plant page autofill) ---

const findByScientific = (name) => {
  if (!name) return null;
  const normalized = normalizeName(name);
  const key = Object.keys(plantsData).find(
    (k) => normalizeName(k) === normalized
  );
  return key ? plantsData[key] : null;
};

const findByCommon = (name) => {
  if (!name) return null;
  const normalized = normalizeName(name);
  return (
    Object.values(plantsData).find((entry) => {
      if (normalizeName(entry['Common name']) === normalized) return true;
      const alts = entry['Alternate common names'];
      if (Array.isArray(alts) && alts.some((a) => normalizeName(a) === normalized)) return true;
      return false;
    }) || null
  );
};

// Dr. Gegear's list columns, shared by the bee and Gegear badges.
const GEGEAR_CRITERIA = [
  {
    key: 'bumblebees',
    label: 'At-risk Bees (Pollen)',
    tooltip: 'Preferred pollen source of at-risk bumblebees and other bees in MA',
    check: (entry) => entry['Bumblebees'] === 1,
  },
  {
    key: 'nectarSource',
    label: 'At-risk Bees & Butterflies (Nectar)',
    tooltip: 'Preferred nectar source of at-risk bumblebees, other bees, and butterflies in MA',
    check: (entry) => entry['Native Plant recommended for bumblebees in MA'] === 1,
  },
  {
    key: 'gegearButterfliesBees',
    label: 'At-risk Butterflies & Bees',
    tooltip: 'Nectar/pollen source for butterflies and bees at-risk',
    // Some rows hold a list of hosted species instead of 1; those don't count.
    check: (entry) => entry['Gegear butterflies and other bees'] === 1,
  },
];

const [GEGEAR_POLLEN, GEGEAR_NECTAR, GEGEAR_BUTTERFLIES_BEES] = GEGEAR_CRITERIA;

// --- Badge definitions ---
// To add a new badge: append an object with { key, icon, filterLabel, criteria[] }.
// Each criterion has { key, label, check(entry) }.
// A badge is earned when ANY criterion passes.
// Badges (and their filter categories) appear in this order, left to right.

export const BADGE_DEFS = [
  {
    key: 'gegear',
    icon: '/Gegear Icon.svg',
    filterLabel: "Dr. Gegear's List",
    criteria: [
      ...GEGEAR_CRITERIA.map(c => ({ ...c, tooltip: `Dr. Gegear: ${c.tooltip}` })),
      {
        key: 'gegearHostPlant',
        label: 'At-risk Butterflies (Host)',
        tooltip: 'Dr. Gegear: Host plants for at-risk butterflies in MA',
        check: (entry) => entry['Gegear Host Plant'] === 1,
      },
    ],
  },
  {
    key: 'bee',
    icon: '/Bee Icon 3_85.png',
    filterLabel: 'Bees',
    criteria: [
      {
        key: 'specialistBees',
        label: 'Specialist Bees',
        tooltip: 'Top 30 Host plant for Pollen Specialist Bees',
        check: (entry) => {
          const khp = entry['Key Host Plant'];
          return Array.isArray(khp) && khp.includes('Specialist Bees');
        },
      },
      GEGEAR_POLLEN,
      GEGEAR_NECTAR,
      {
        key: 'pollenSource',
        label: 'Pollen Source',
        tooltip: 'Pollen source for MA Specialist, Endangered, Threatened, or At-risk bees',
        check: (entry) => !!entry['Pollen Source'],
      },
      GEGEAR_BUTTERFLIES_BEES,
    ],
  },
];

// --- Cache: keyed by "commonName\0scientificName" → badge array / reasons ---
// Entries persist for the session. A new key is generated if either name changes,
// so renamed plants are automatically rechecked.

const cache = new Map();
const reasonsCache = new Map();

export function getPlantBadges(commonName, scientificName) {
  const cacheKey = `${commonName || ''}\0${scientificName || ''}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const entry = findByScientific(scientificName) || findByCommon(commonName);
  const badges = [];
  if (entry) {
    for (const def of BADGE_DEFS) {
      if (def.criteria.some(c => c.check(entry))) {
        badges.push({ key: def.key, icon: def.icon });
      }
    }
  }
  cache.set(cacheKey, badges);
  return badges;
}

/** Returns an array of tooltip lines for a badge, e.g. ['Supports specialist bees', 'Supports bumblebees'] */
export function getBadgeTooltip(badgeKey, commonName, scientificName) {
  const reasons = getPlantBadgeReasons(commonName, scientificName);
  const matched = reasons[badgeKey] || [];
  const def = BADGE_DEFS.find(d => d.key === badgeKey);
  if (!def) return [badgeKey];
  const parts = def.criteria
    .filter(c => matched.includes(c.key))
    .map(c => c.tooltip);
  return parts.length > 0 ? parts : [badgeKey];
}

/** Returns matched criteria keys per badge, e.g. { bee: ['specialistBees', 'bumblebees'] } */
export function getPlantBadgeReasons(commonName, scientificName) {
  const cacheKey = `${commonName || ''}\0${scientificName || ''}`;
  if (reasonsCache.has(cacheKey)) return reasonsCache.get(cacheKey);

  const entry = findByScientific(scientificName) || findByCommon(commonName);
  const reasons = {};
  if (entry) {
    for (const def of BADGE_DEFS) {
      const matched = def.criteria.filter(c => c.check(entry)).map(c => c.key);
      if (matched.length > 0) reasons[def.key] = matched;
    }
  }
  reasonsCache.set(cacheKey, reasons);
  return reasons;
}
