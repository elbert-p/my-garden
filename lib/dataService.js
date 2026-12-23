import { supabase } from './supabaseClient';
import localforage from 'localforage';
import { buildAutofillImageUrl } from './autofillImages';
import { findData } from './plantAutofill';

const DEFAULT_GARDEN_IMAGE = '/default-garden.jpg';

/**
 * In-memory cache for Supabase data
 * Cleared on page reload, persists across navigation
 */
const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours

const cache = {
  // The signed-in user's own data, complete (hidden items included).
  gardens: null,              // { userId, data, timestamp }
  gardenDetails: new Map(),   // gardenId -> { data, timestamp }
  plants: new Map(),          // gardenId -> { data, timestamp }
  plantDetails: new Map(),    // plantId -> { data, timestamp }
  plantCounts: new Map(),     // gardenId -> { count, timestamp }
  // Shared views: what visitors see, with whatever owners hid already removed
  // by the server (sql/privacy-1-shared-read-functions.sql). Kept apart from
  // the owner's data so a stripped copy can never end up in an editor.
  publicGardens: new Map(),      // gardenId -> { data, timestamp }
  publicPlants: new Map(),       // gardenId -> { data, timestamp }
  publicPlantDetails: new Map(), // plantId -> { data, timestamp }
  publicPlantCounts: new Map(),  // gardenId -> { count, timestamp }
  profiles: new Map(),           // userId -> { data, timestamp } (public fields)
  // Home page lists. Refetched on every home visit, but kept so a revisit can
  // render straight away; save/unsave/view/visibility writes keep them current.
  savedGardens: null,         // { userId, data: [garden summary], timestamp }
  recentGardens: null,        // { userId, data: [garden summary], timestamp }
  visibility: null,           // { userId, data, timestamp }
};

const RECENT_LIMIT = 20;

// In-flight requests by key, so callers asking for the same data at the same
// time (say, a preload and the page being opened) share one request.
const inflight = new Map();
const dedupe = (key, fn) => {
  if (inflight.has(key)) return inflight.get(key);
  const promise = fn().finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
};

// Writes that a following read of the same list waits for, so a background
// refresh can't fetch the list from before the write and undo it.
const pendingWrites = {
  saved: Promise.resolve(),
  recent: Promise.resolve(),
  visibility: Promise.resolve(),
};
const trackWrite = (list, write) => {
  pendingWrites[list] = Promise.allSettled([pendingWrites[list], write]);
  return write;
};

// Ids that aren't UUIDs would make Postgres reject a whole batch, so they're
// dropped first. `.in()` filters go in the URL, so long lists are split.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toValidIds = (ids) => [...new Set(ids)].filter(id => UUID_RE.test(id));
const IN_BATCH_SIZE = 100;
const toIdBatches = (ids) => {
  const valid = toValidIds(ids);
  const batches = [];
  for (let i = 0; i < valid.length; i += IN_BATCH_SIZE) batches.push(valid.slice(i, i + IN_BATCH_SIZE));
  return batches;
};

// Helper: check if error is an AbortError
const isAbortError = (error) => {
  if (!error) return false;
  return error.name === 'AbortError' || 
         error.message?.includes('AbortError') ||
         error.code === 'ABORT_ERR';
};

// Helper: safely execute Supabase query, returning null on abort
const safeQuery = async (queryFn) => {
  try {
    return await queryFn();
  } catch (error) {
    if (isAbortError(error)) return null;
    throw error;
  }
};

const isCacheValid = (entry) => entry && (Date.now() - entry.timestamp < CACHE_MAX_AGE_MS);

// Clear autofill image URLs that don't match actual autofill data.
// Prevents broken 404 images from plants autofilled before imageExists() validation.
// Resolves the reference entry exactly the way autofill does (findData:
// case-insensitive scientific name, falling back to common name), so a plant
// whose name differs only in casing from the JSON key doesn't lose a valid image.
const cleanAutofillImages = (plants) => {
  return plants.map(plant => {
    if (!plant.mainImage || !plant.mainImage.includes('autofill_images')) {
      return plant;
    }
    const entry = findData(plant.scientificName, plant.commonName)?.data;
    if (!entry) return { ...plant, mainImage: '' };
    const paths = entry['Autofill image paths'];
    if (!Array.isArray(paths) || !paths[0]) return { ...plant, mainImage: '' };
    const validUrl = buildAutofillImageUrl(paths[0]);
    return plant.mainImage === validUrl ? plant : { ...plant, mainImage: '' };
  });
};

// ============ CACHE HELPERS ============

// A garden's shared view from memory, or null if it isn't cached.
const peekPublicGarden = (gardenId) => {
  const entry = cache.publicGardens.get(gardenId);
  return isCacheValid(entry) ? entry.data : null;
};

// What a tile needs for a garden (no private fields), from either cache.
const peekGardenSummary = (gardenId) => {
  const owned = cache.gardenDetails.get(gardenId);
  const garden = peekPublicGarden(gardenId) || (isCacheValid(owned) ? owned.data : null);
  return garden ? toGardenSummary(garden) : null;
};

// Store an owner's freshly fetched plant list, which also settles its count.
const cachePlantList = (gardenId, plants, now = Date.now()) => {
  cache.plants.set(gardenId, { data: plants, timestamp: now });
  cache.plantCounts.set(gardenId, { count: plants.length, timestamp: now });
  plants.forEach(p => cache.plantDetails.set(p.id, { data: p, timestamp: now }));
};

// Same for a garden's shared view.
const cachePublicPlantList = (gardenId, plants, now = Date.now()) => {
  cache.publicPlants.set(gardenId, { data: plants, timestamp: now });
  cache.publicPlantCounts.set(gardenId, { count: plants.length, timestamp: now });
  plants.forEach(p => cache.publicPlantDetails.set(p.id, { data: p, timestamp: now }));
};

// When an owner changes a garden or its plants, its shared view is dropped
// and fetched again when next needed, rather than patched here: the server
// decides what visitors see.
const forgetPublicGarden = (gardenId) => {
  cache.publicGardens.delete(gardenId);
  cache.publicPlants.delete(gardenId);
  cache.publicPlantCounts.delete(gardenId);
  for (const [plantId, entry] of cache.publicPlantDetails) {
    if (entry.data?.gardenId === gardenId) cache.publicPlantDetails.delete(plantId);
  }
};

const adjustPlantCount = (gardenId, delta) => {
  const entry = cache.plantCounts.get(gardenId);
  if (entry) cache.plantCounts.set(gardenId, { ...entry, count: Math.max(0, entry.count + delta) });
};

// Apply `fn` to the cached saved and recently viewed lists.
const patchGardenLists = (fn) => {
  for (const key of ['savedGardens', 'recentGardens']) {
    if (cache[key]) cache[key] = { ...cache[key], data: fn(cache[key].data) };
  }
};

// Move a garden to the front of a cached saved/recent list (newest first, as
// the queries return them). If the garden's details aren't in memory, drop the
// list instead, so the next read fetches it rather than showing it stale.
const promoteInCachedList = (key, userId, gardenId, fields, limit) => {
  const entry = cache[key];
  if (entry?.userId !== userId) return;
  const garden = entry.data.find(g => g.id === gardenId) || peekGardenSummary(gardenId);
  if (!garden) {
    cache[key] = null;
    return;
  }
  const data = [{ ...garden, ...fields }, ...entry.data.filter(g => g.id !== gardenId)];
  cache[key] = { ...entry, data: limit ? data.slice(0, limit) : data };
};

const updateGardenInCache = (gardenId, updatedGarden) => {
  const now = Date.now();
  cache.gardenDetails.set(gardenId, { data: updatedGarden, timestamp: now });

  if (cache.gardens?.data) {
    cache.gardens.data = cache.gardens.data.map(g => g.id === gardenId ? updatedGarden : g);
    cache.gardens.timestamp = now;
  }

  forgetPublicGarden(gardenId);
  patchGardenLists(list => list.map(g =>
    g.id === gardenId ? { ...g, name: updatedGarden.name, image: updatedGarden.image } : g
  ));
};

const updatePlantInCache = (plantId, updatedPlant) => {
  const now = Date.now();
  cache.plantDetails.set(plantId, { data: updatedPlant, timestamp: now });

  const gardenId = updatedPlant.gardenId;
  if (gardenId) {
    const plantsCached = cache.plants.get(gardenId);
    if (plantsCached?.data) {
      cache.plants.set(gardenId, {
        data: plantsCached.data.map(p => p.id === plantId ? updatedPlant : p),
        timestamp: now,
      });
    }
    forgetPublicGarden(gardenId);
  }
};

// `plantCount`: how many plants the new garden starts with (null if unknown).
const addGardenToCache = (newGarden, plantCount = 0) => {
  const now = Date.now();
  cache.gardenDetails.set(newGarden.id, { data: newGarden, timestamp: now });
  if (cache.gardens?.data) {
    cache.gardens.data = [...cache.gardens.data, newGarden];
    cache.gardens.timestamp = now;
  }
  if (plantCount != null) cache.plantCounts.set(newGarden.id, { count: plantCount, timestamp: now });
};

const addPlantToCache = (newPlant) => {
  const now = Date.now();
  cache.plantDetails.set(newPlant.id, { data: newPlant, timestamp: now });

  const gardenId = newPlant.gardenId;
  if (gardenId) {
    adjustPlantCount(gardenId, 1);
    const plantsCached = cache.plants.get(gardenId);
    if (plantsCached?.data) {
      cache.plants.set(gardenId, { data: [...plantsCached.data, newPlant], timestamp: now });
    }
    forgetPublicGarden(gardenId);
  }
};

const removeGardenFromCache = (gardenId) => {
  cache.gardenDetails.delete(gardenId);
  cache.plants.delete(gardenId);
  cache.plantCounts.delete(gardenId);
  forgetPublicGarden(gardenId);

  if (cache.gardens?.data) {
    cache.gardens.data = cache.gardens.data.filter(g => g.id !== gardenId);
  }
  patchGardenLists(list => list.filter(g => g.id !== gardenId));

  for (const [plantId, entry] of cache.plantDetails.entries()) {
    if (entry.data?.gardenId === gardenId) cache.plantDetails.delete(plantId);
  }
};

const removePlantFromCache = (plantId, gardenId) => {
  cache.plantDetails.delete(plantId);
  cache.publicPlantDetails.delete(plantId);

  if (gardenId) {
    adjustPlantCount(gardenId, -1);
    const plantsCached = cache.plants.get(gardenId);
    if (plantsCached?.data) {
      cache.plants.set(gardenId, {
        ...plantsCached,
        data: plantsCached.data.filter(p => p.id !== plantId),
      });
    }
    forgetPublicGarden(gardenId);
  }
};

// ============ DATA CONVERTERS ============

const gardenFromSupabase = (row) => ({
  id: row.id,
  name: row.name,
  image: row.image || DEFAULT_GARDEN_IMAGE,
  createdAt: row.created_at,
  userId: row.user_id,
  aboutBlocks: row.about_blocks || [],
  todoContent: row.todo_content || '',
  customization: row.customization || {}
});

// Just what a garden tile needs, as lists of gardens (saved, recent, shared
// profiles) are returned. Summaries must never be stored in gardenDetails
// (which holds full rows).
const gardenSummaryFromSupabase = (row) => ({
  id: row.id,
  name: row.name,
  image: row.image || DEFAULT_GARDEN_IMAGE,
  createdAt: row.created_at,
  userId: row.user_id,
});

const toGardenSummary = (garden) => ({
  id: garden.id,
  name: garden.name,
  image: garden.image,
  createdAt: garden.createdAt,
  userId: garden.userId,
});

const gardenToSupabase = (garden, userId) => ({
  user_id: userId,
  name: garden.name,
  image: garden.image,
});

const plantFromSupabase = (row) => ({
  id: row.id,
  gardenId: row.garden_id,
  userId: row.user_id,
  type: row.type || 'plant',
  commonName: row.common_name,
  scientificName: row.scientific_name,
  mainImage: row.main_image,
  datePlanted: row.date_planted,
  bloomTime: row.bloom_time || [],
  height: row.height,
  sunlight: row.sunlight || [],
  moisture: row.moisture || [],
  nativeRange: row.native_range || [],
  plantType: row.plant_type || [],
  hostedInsects: row.hosted_insects || '',
  plantPrivacy: row.plant_privacy || null,
  notes: row.notes,
  images: row.images || [],
  hasAutofilled: row.has_autofilled,
  autofillSig: row.autofill_sig || null,
});

// Exported so every insert path (including the local -> account migration in
// AuthContext) writes the same columns; a second hand-written column list is
// how plant_type/hosted_insects/autofill_sig silently went missing on migrated
// plants after those columns were added.
export const plantToSupabase = (plant, userId) => ({
  user_id: userId,
  garden_id: plant.gardenId,
  type: plant.type || 'plant',
  common_name: plant.commonName,
  scientific_name: plant.scientificName,
  main_image: plant.mainImage,
  date_planted: plant.datePlanted || null,
  bloom_time: plant.bloomTime || [],
  height: plant.height,
  sunlight: plant.sunlight || [],
  moisture: plant.moisture || [],
  native_range: plant.nativeRange || [],
  plant_type: plant.plantType || [],
  hosted_insects: plant.hostedInsects || '',
  plant_privacy: plant.plantPrivacy || null,
  notes: plant.notes,
  images: plant.images || [],
  has_autofilled: plant.hasAutofilled || false,
  autofill_sig: plant.autofillSig || null,
});

// ============ PROFILE HELPER ============

async function getCachedProfile(userId) {
  if (!userId) return null;
  
  const cached = cache.profiles.get(userId);
  if (isCacheValid(cached)) return cached.data;

  // Other people's profiles are only readable through this function, which
  // returns the public fields.
  return dedupe(`profile:${userId}`, async () => {
    const result = await safeQuery(() =>
      supabase.rpc('get_public_profiles', { user_ids: [userId] })
    );
    const row = result?.data?.[0];
    if (!row) return null;

    const profile = {
      id: row.id,
      email: row.email,
      display_name: row.display_name,
      avatar_url: row.avatar_url,
    };

    cache.profiles.set(userId, { data: profile, timestamp: Date.now() });
    return profile;
  });
}

// ============ ON-SCREEN PRELOAD ============
// The home page preloads gardens as their tiles come on screen, so opening one
// is instant. A few run at a time; the queue is dropped when the page closes.

const PRELOAD_CONCURRENCY = 3;
const preloadQueue = [];        // [{ key, run }] not started yet
const preloadKeys = new Set();  // keys queued or running
let preloadsRunning = 0;

const runPreloads = () => {
  while (preloadsRunning < PRELOAD_CONCURRENCY && preloadQueue.length > 0) {
    const { key, run } = preloadQueue.shift();
    preloadsRunning++;
    run().catch(() => {}).finally(() => {
      preloadsRunning--;
      preloadKeys.delete(key);
      runPreloads();
    });
  }
};

/**
 * Queue a garden's data to be loaded in the background. With `userId` it's
 * that user's own garden (what /garden/[id] loads); without, the shared view
 * (what /share/[id] loads). Cached gardens finish instantly, and a garden
 * already queued or loading isn't queued twice.
 */
export function preloadGarden(gardenId, userId) {
  const key = `${userId || 'shared'}:${gardenId}`;
  if (preloadKeys.has(key)) return;
  preloadKeys.add(key);
  preloadQueue.push({
    key,
    run: userId
      ? () => getPlants(gardenId, userId)
      : async () => {
          await getSharedGardenInfo(gardenId);
          await getSharedGardenPlants(gardenId);
        },
  });
  runPreloads();
}

/** Drop queued preloads that haven't started (ones already loading finish). */
export function cancelQueuedPreloads() {
  for (const { key } of preloadQueue) preloadKeys.delete(key);
  preloadQueue.length = 0;
}

// ============ PUBLIC/SHARED ACCESS ============
// Shared views only ever come from the get_shared_* database functions,
// which leave out whatever the owner hid. The tables themselves are readable
// only by their owner.

/**
 * Get just the garden info and owner for a shared garden (fast, for navbar)
 */
export async function getSharedGardenInfo(gardenId) {
  const garden = (await getGardensByIds([gardenId])).get(gardenId);
  if (!garden) throw new Error('Garden not found');
  const owner = await getCachedProfile(garden.userId);
  return { garden, owner };
}

/**
 * Get just the owner's user id for a garden — a cheap ownership check that
 * doesn't pull the owner profile. Returns null if the garden doesn't exist.
 */
export async function getGardenOwnerId(gardenId) {
  if (!gardenId) return null;

  const cachedGarden = cache.gardenDetails.get(gardenId);
  if (isCacheValid(cachedGarden)) return cachedGarden.data?.userId || null;

  try {
    const garden = (await getGardensByIds([gardenId])).get(gardenId);
    return garden?.userId || null;
  } catch {
    return null;
  }
}

/**
 * Get the plants visitors see in a shared garden (call after getSharedGardenInfo)
 */
export async function getSharedGardenPlants(gardenId) {
  const cached = cache.publicPlants.get(gardenId);
  if (isCacheValid(cached)) return cached.data;

  return dedupe(`shared-plants:${gardenId}`, async () => {
    const result = await safeQuery(() =>
      supabase.rpc('get_shared_plants', { garden_id: gardenId })
    );
    // Don't cache a failed load as an empty garden
    if (!result || result.error) return [];

    const plants = cleanAutofillImages((result.data || []).map(plantFromSupabase));
    cachePublicPlantList(gardenId, plants);
    return plants;
  });
}

/**
 * Get one plant as visitors see it, and its owner. Throws if the plant
 * doesn't exist or its owner hid it.
 */
export async function getSharedPlant(plantId) {
  const cached = cache.publicPlantDetails.get(plantId);
  const plant = isCacheValid(cached) ? cached.data : await dedupe(`shared-plant:${plantId}`, async () => {
    const result = await safeQuery(() =>
      supabase.rpc('get_shared_plant', { plant_id: plantId })
    );
    if (!result?.data) return null;
    const [cleaned] = cleanAutofillImages([plantFromSupabase(result.data)]);
    cache.publicPlantDetails.set(plantId, { data: cleaned, timestamp: Date.now() });
    return cleaned;
  });

  if (!plant) throw new Error('Plant not found');
  const owner = await getCachedProfile(plant.userId);
  return { plant, owner };
}

// ============ GARDENS ============

/**
 * The user's own gardens. `refresh` skips the cache, so gardens created,
 * edited or deleted on another device show up (the home page refreshes this
 * way in the background on every visit).
 */
export async function getGardens(userId, { refresh = false } = {}) {
  if (userId) {
    const cachedList = cache.gardens?.userId === userId && isCacheValid(cache.gardens)
      ? cache.gardens.data
      : null;
    if (cachedList && !refresh) return cachedList;

    const startedAt = Date.now();
    const result = await safeQuery(() =>
      supabase.from('gardens').select('*').eq('user_id', userId).order('created_at', { ascending: true })
    );

    // Don't cache a failed load as "no gardens"; keep showing what we had
    if (!result || result.error) return cachedList ?? [];

    // A garden saved or created while this was loading is newer in the cache
    // than in the response, so that version wins.
    const changedMeanwhile = (id) => {
      const entry = cache.gardenDetails.get(id);
      return entry?.data?.userId === userId && entry.timestamp >= startedAt ? entry.data : null;
    };

    const fetched = (result.data || []).map(gardenFromSupabase);
    const fetchedIds = new Set(fetched.map(g => g.id));
    const gardens = fetched.map(g => changedMeanwhile(g.id) || g);
    for (const [id] of cache.gardenDetails) {
      const created = !fetchedIds.has(id) && changedMeanwhile(id);
      if (created) gardens.push(created);
    }
    const now = Date.now();

    // Forget gardens of this user's that no longer exist (deleted elsewhere)
    const current = new Set(gardens.map(g => g.id));
    for (const [id, entry] of cache.gardenDetails) {
      if (entry.data?.userId === userId && !current.has(id)) removeGardenFromCache(id);
    }

    cache.gardens = { userId, data: gardens, timestamp: now };
    gardens.forEach(g => {
      if (!changedMeanwhile(g.id)) cache.gardenDetails.set(g.id, { data: g, timestamp: now });
    });

    return gardens;
  } else {
    // Local storage path
    return (await localforage.getItem('gardens')) || [];
  }
}

export async function getGarden(gardenId, userId) {
  if (userId) {
    const cached = cache.gardenDetails.get(gardenId);
    if (isCacheValid(cached)) return cached.data;

    const result = await safeQuery(() =>
      supabase.from('gardens').select('*').eq('id', gardenId).eq('user_id', userId).single()
    );
    
    if (!result?.data) return null;
    
    const garden = gardenFromSupabase(result.data);
    cache.gardenDetails.set(gardenId, { data: garden, timestamp: Date.now() });
    return garden;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    return gardens.find(g => g.id === gardenId);
  }
}

export async function createGarden(garden, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens').insert(gardenToSupabase(garden, userId)).select().single()
    );
    
    if (!result?.data) throw new Error('Failed to create garden');
    
    const newGarden = gardenFromSupabase(result.data);
    addGardenToCache(newGarden);
    return newGarden;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const newGarden = { ...garden, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    gardens.push(newGarden);
    await localforage.setItem('gardens', gardens);
    return newGarden;
  }
}

export async function updateGarden(gardenId, updates, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens')
        .update({ name: updates.name, image: updates.image })
        .eq('id', gardenId)
        .eq('user_id', userId)
        .select()
        .single()
    );
    
    if (!result?.data) throw new Error('Failed to update garden');
    
    const updated = gardenFromSupabase(result.data);
    updateGardenInCache(gardenId, updated);
    return updated;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const updated = gardens.map(g => g.id === gardenId ? { ...g, ...updates } : g);
    await localforage.setItem('gardens', updated);
    return updated.find(g => g.id === gardenId);
  }
}

export async function deleteGarden(gardenId, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens').delete().eq('id', gardenId).eq('user_id', userId)
    );
    if (result) removeGardenFromCache(gardenId);
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const plants = (await localforage.getItem('plants')) || [];
    await localforage.setItem('gardens', gardens.filter(g => g.id !== gardenId));
    await localforage.setItem('plants', plants.filter(p => p.gardenId !== gardenId));
  }
}

// ============ PLANTS ============

export async function getPlants(gardenId, userId) {
  if (userId) {
    const cached = cache.plants.get(gardenId);
    if (isCacheValid(cached)) return cached.data;

    return dedupe(`plants:${gardenId}`, async () => {
      const result = await safeQuery(() =>
        supabase.from('plants')
          .select('*')
          .eq('garden_id', gardenId)
          .eq('user_id', userId)
          .order('created_at', { ascending: true })
      );

      // Don't cache a failed load as an empty garden
      if (!result || result.error) return [];

      let plants = (result.data || []).map(plantFromSupabase);
      plants = cleanAutofillImages(plants);
      cachePlantList(gardenId, plants);

      return plants;
    });
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    return plants.filter(p => p.gardenId === gardenId);
  }
}

export async function getPlant(plantId, userId) {
  if (userId) {
    const cached = cache.plantDetails.get(plantId);
    if (isCacheValid(cached)) return cached.data;

    const result = await safeQuery(() =>
      supabase.from('plants').select('*').eq('id', plantId).eq('user_id', userId).single()
    );
    
    if (!result?.data) return null;

    let plant = plantFromSupabase(result.data);
    const [cleaned] = cleanAutofillImages([plant]);
    plant = cleaned;
    cache.plantDetails.set(plantId, { data: plant, timestamp: Date.now() });
    return plant;
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    return plants.find(p => p.id === plantId);
  }
}

export async function createPlant(plant, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('plants').insert(plantToSupabase(plant, userId)).select().single()
    );
    
    if (!result?.data) throw new Error('Failed to create plant');
    
    const newPlant = plantFromSupabase(result.data);
    addPlantToCache(newPlant);
    return newPlant;
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    const newPlant = { ...plant, id: crypto.randomUUID() };
    plants.push(newPlant);
    await localforage.setItem('plants', plants);
    return newPlant;
  }
}

// Create many plants at once (bulk upload). Returns the created plants in the
// same shape as createPlant. Signed-in users get a single batch insert.
export async function createPlants(plantList, userId) {
  if (!plantList || plantList.length === 0) return [];

  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('plants').insert(plantList.map(p => plantToSupabase(p, userId))).select()
    );

    if (!result?.data) throw new Error('Failed to create plants');

    const newPlants = result.data.map(plantFromSupabase);
    newPlants.forEach(addPlantToCache);
    return newPlants;
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    const newPlants = plantList.map(p => ({ ...p, id: crypto.randomUUID() }));
    await localforage.setItem('plants', [...plants, ...newPlants]);
    return newPlants;
  }
}

export async function updatePlant(plantId, updates, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('plants')
        .update({
          type: updates.type || 'plant',
          common_name: updates.commonName,
          scientific_name: updates.scientificName,
          main_image: updates.mainImage,
          date_planted: updates.datePlanted || null,
          bloom_time: updates.bloomTime || [],
          height: updates.height,
          sunlight: updates.sunlight || [],
          moisture: updates.moisture || [],
          native_range: updates.nativeRange || [],
          plant_type: updates.plantType || [],
          hosted_insects: updates.hostedInsects || '',
          plant_privacy: updates.plantPrivacy || null,
          notes: updates.notes,
          images: updates.images || [],
          has_autofilled: updates.hasAutofilled || false,
          autofill_sig: updates.autofillSig || null,
        })
        .eq('id', plantId)
        .eq('user_id', userId)
        .select()
        .single()
    );
    
    if (!result?.data) throw new Error('Failed to update plant');
    
    const updated = plantFromSupabase(result.data);
    updatePlantInCache(plantId, updated);
    return updated;
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    const updated = plants.map(p => p.id === plantId ? { ...p, ...updates } : p);
    await localforage.setItem('plants', updated);
    return updated.find(p => p.id === plantId);
  }
}

export async function deletePlant(plantId, userId) {
  if (userId) {
    const cached = cache.plantDetails.get(plantId);
    const gardenId = cached?.data?.gardenId;
    
    const result = await safeQuery(() =>
      supabase.from('plants').delete().eq('id', plantId).eq('user_id', userId)
    );

    if (result && !result.error) removePlantFromCache(plantId, gardenId);
  } else {
    const plants = (await localforage.getItem('plants')) || [];
    await localforage.setItem('plants', plants.filter(p => p.id !== plantId));
  }
}

// ============ ABOUT BLOCKS ============

export async function updateGardenAbout(gardenId, aboutBlocks, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens')
        .update({ about_blocks: aboutBlocks })
        .eq('id', gardenId)
        .eq('user_id', userId)
        .select()
        .single()
    );
    if (!result?.data) throw new Error('Failed to update garden about');
    const updated = gardenFromSupabase(result.data);
    updateGardenInCache(gardenId, updated);
    return updated;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const updatedList = gardens.map(g =>
      g.id === gardenId ? { ...g, aboutBlocks } : g
    );
    await localforage.setItem('gardens', updatedList);
    return updatedList.find(g => g.id === gardenId);
  }
}

export async function updateGardenCustomization(gardenId, customization, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens')
        .update({ customization })
        .eq('id', gardenId)
        .eq('user_id', userId)
        .select()
        .single()
    );
    if (!result?.data) throw new Error('Failed to update garden customization');
    const updated = gardenFromSupabase(result.data);
    updateGardenInCache(gardenId, updated);
    return updated;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const updatedList = gardens.map(g =>
      g.id === gardenId ? { ...g, customization } : g
    );
    await localforage.setItem('gardens', updatedList);
    return updatedList.find(g => g.id === gardenId);
  }
}

export async function getProfileAboutBlocks(userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('profiles')
        .select('about_blocks')
        .eq('id', userId)
        .single()
    );
    return result?.data?.about_blocks || [];
  } else {
    return (await localforage.getItem('profileAboutBlocks')) || [];
  }
}

export async function updateProfileAboutBlocks(userId, aboutBlocks) {
  if (userId) {
    const { error } = await supabase
      .from('profiles')
      .update({ about_blocks: aboutBlocks })
      .eq('id', userId);
    if (error) throw error;
  } else {
    await localforage.setItem('profileAboutBlocks', aboutBlocks);
  }
}

export async function updateGardenTodo(gardenId, todoContent, userId) {
  if (userId) {
    const result = await safeQuery(() =>
      supabase.from('gardens')
        .update({ todo_content: todoContent })
        .eq('id', gardenId)
        .eq('user_id', userId)
        .select()
        .single()
    );
    if (!result?.data) throw new Error('Failed to update garden todo');
    const updated = gardenFromSupabase(result.data);
    updateGardenInCache(gardenId, updated);
    return updated;
  } else {
    const gardens = (await localforage.getItem('gardens')) || [];
    const updatedList = gardens.map(g =>
      g.id === gardenId ? { ...g, todoContent } : g
    );
    await localforage.setItem('gardens', updatedList);
    return updatedList.find(g => g.id === gardenId);
  }
}

// ============ CACHE MANAGEMENT ============

export function clearAllCaches() {
  cache.gardens = null;
  cache.gardenDetails.clear();
  cache.plants.clear();
  cache.plantDetails.clear();
  cache.plantCounts.clear();
  cache.publicGardens.clear();
  cache.publicPlants.clear();
  cache.publicPlantDetails.clear();
  cache.publicPlantCounts.clear();
  cache.profiles.clear();
  cache.savedGardens = null;
  cache.recentGardens = null;
  cache.visibility = null;
  inflight.clear();
  cancelQueuedPreloads();
}

export function getCacheStats() {
  return {
    hasGardens: !!cache.gardens,
    gardenDetailsCount: cache.gardenDetails.size,
    plantsCount: cache.plants.size,
    plantDetailsCount: cache.plantDetails.size,
    publicGardensCount: cache.publicGardens.size,
    publicPlantsCount: cache.publicPlants.size,
    profilesCount: cache.profiles.size,
  };
}

// ============================================================
// Add these functions to the END of dataService.js
// (before the cache management section, or after — they're self-contained)
// ============================================================

// ============ SAVED GARDENS ============

export async function saveGarden(gardenId, userId) {
  if (!userId) return;
  const savedAt = new Date().toISOString();
  promoteInCachedList('savedGardens', userId, gardenId, { savedAt });
  const result = await trackWrite('saved', safeQuery(() =>
    supabase.from('saved_gardens')
      .upsert({ user_id: userId, garden_id: gardenId, saved_at: savedAt }, { onConflict: 'user_id,garden_id' })
  ));
  return !!result;
}

export async function unsaveGarden(gardenId, userId) {
  if (!userId) return;
  if (cache.savedGardens?.userId === userId) {
    cache.savedGardens = {
      ...cache.savedGardens,
      data: cache.savedGardens.data.filter(g => g.id !== gardenId),
    };
  }
  await trackWrite('saved', safeQuery(() =>
    supabase.from('saved_gardens')
      .delete()
      .eq('user_id', userId)
      .eq('garden_id', gardenId)
  ));
}

export async function isGardenSaved(gardenId, userId) {
  if (!userId) return false;
  const result = await safeQuery(() =>
    supabase.from('saved_gardens')
      .select('garden_id')
      .eq('user_id', userId)
      .eq('garden_id', gardenId)
      .maybeSingle()
  );
  return !!result?.data;
}

// The user's cached saved/recent list, or null if it isn't theirs or is stale.
const cachedListFor = (key, userId) => {
  const entry = cache[key];
  return entry?.userId === userId && isCacheValid(entry) ? entry.data : null;
};

/**
 * Always fetches (and re-caches) the saved list, as garden summaries. Waits
 * for any save/unsave still being written so it can't return the old list.
 */
export async function getSavedGardens(userId) {
  if (!userId) return [];
  await pendingWrites.saved;
  // Saved gardens belong to other people, so they come through the public
  // function (summaries only, newest first) rather than the gardens table
  const result = await safeQuery(() => supabase.rpc('get_my_saved_gardens'));
  // On failure keep showing what we had rather than an empty section
  if (!result?.data) return cachedListFor('savedGardens', userId) ?? [];
  const gardens = result.data.map(row => ({
    ...gardenSummaryFromSupabase(row),
    savedAt: row.saved_at,
  }));
  cache.savedGardens = { userId, data: gardens, timestamp: Date.now() };
  return gardens;
}

// ============ RECENTLY VIEWED ============

export async function recordGardenView(gardenId, userId) {
  if (!userId) return;
  const viewedAt = new Date().toISOString();
  promoteInCachedList('recentGardens', userId, gardenId, { viewedAt }, RECENT_LIMIT);
  await trackWrite('recent', safeQuery(() =>
    supabase.from('recently_viewed_gardens')
      .upsert(
        { user_id: userId, garden_id: gardenId, viewed_at: viewedAt },
        { onConflict: 'user_id,garden_id' }
      )
  ));
}

/**
 * Always fetches (and re-caches) the recently viewed list, as garden
 * summaries. Waits for a view still being recorded so it isn't left out.
 */
export async function getRecentlyViewedGardens(userId) {
  if (!userId) return [];
  await pendingWrites.recent;
  const result = await safeQuery(() =>
    supabase.rpc('get_my_recent_gardens', { max_rows: RECENT_LIMIT })
  );
  // On failure keep showing what we had rather than an empty section
  if (!result?.data) return cachedListFor('recentGardens', userId) ?? [];
  const gardens = result.data.map(row => ({
    ...gardenSummaryFromSupabase(row),
    viewedAt: row.viewed_at,
  }));
  cache.recentGardens = { userId, data: gardens, timestamp: Date.now() };
  return gardens;
}

// ============ PROFILE VISIBILITY ============

const LOCAL_PROFILE_VISIBILITY_KEY = 'profileVisibility';

const normalizeVisibility = (vis) => ({
  hiddenCreatedIds: vis?.hiddenCreatedIds || [],
  visibleSavedIds: vis?.visibleSavedIds || [],
  visibleRecentIds: vis?.visibleRecentIds || [],
  createdOrder: vis?.createdOrder || [],
  savedOrder: vis?.savedOrder || [],
  recentOrder: vis?.recentOrder || [],
  hiddenAboutBlockIds: vis?.hiddenAboutBlockIds || [],
});

/**
 * Whether a set of profile "about" blocks contains anything worth showing
 * publicly. Returns false for the default/empty state (no blocks, or blocks
 * with only placeholder titles and no real body text or images), so the
 * shared profile can hide the About tab entirely.
 */
export function hasPublicAboutContent(blocks) {
  if (!Array.isArray(blocks)) return false;
  return blocks.some(b =>
    (b.type === 'text' && typeof b.content === 'string' && b.content.trim() !== '') ||
    (b.type === 'image' && b.content)
  );
}

export async function getProfileVisibility(userId) {
  if (!userId) {
    const local = await localforage.getItem(LOCAL_PROFILE_VISIBILITY_KEY);
    return normalizeVisibility(local);
  }
  await pendingWrites.visibility;
  const result = await safeQuery(() =>
    supabase.from('profiles')
      .select('profile_visibility')
      .eq('id', userId)
      .single()
  );
  // PGRST116 = no profile row yet, which just means default settings
  if (!result || (result.error && result.error.code !== 'PGRST116')) {
    return cache.visibility?.userId === userId ? cache.visibility.data : normalizeVisibility(null);
  }
  const visibility = normalizeVisibility(result.data?.profile_visibility);
  cache.visibility = { userId, data: visibility, timestamp: Date.now() };
  return visibility;
}

/**
 * Reorder a list of items according to an array of ids.
 * Items whose id appears in `orderIds` are returned first, in that order.
 * Items not in `orderIds` are appended in their original order.
 */
export function applyManualOrder(items, orderIds, getId = (i) => i.id) {
  if (!Array.isArray(orderIds) || orderIds.length === 0) return items;
  const map = new Map(items.map(i => [getId(i), i]));
  const ordered = [];
  for (const id of orderIds) {
    if (map.has(id)) {
      ordered.push(map.get(id));
      map.delete(id);
    }
  }
  for (const item of map.values()) ordered.push(item);
  return ordered;
}

export async function updateProfileVisibility(userId, visibility) {
  if (!userId) {
    await localforage.setItem(LOCAL_PROFILE_VISIBILITY_KEY, visibility);
    return;
  }
  await trackWrite('visibility', (async () => {
    const { error } = await supabase
      .from('profiles')
      .update({ profile_visibility: visibility })
      .eq('id', userId);
    if (error) throw error;
  })());
  cache.visibility = { userId, data: normalizeVisibility(visibility), timestamp: Date.now() };
}

// ============ PLANT VISIBILITY (garden-level) ============

export function getHiddenPlantIds(garden) {
  return garden?.customization?.hiddenPlantIds || [];
}

// ============ DISPLAY CUSTOMIZATION (plant vs wildlife) ============

export const DEFAULT_DISPLAY = { columns: 4, bgColor: '#f4f4f9', hideBadges: false };

// Plant display settings live at the top level of customization.
export function getPlantDisplay(customization) {
  const c = customization || {};
  return {
    columns: c.columns ?? DEFAULT_DISPLAY.columns,
    bgColor: c.bgColor ?? DEFAULT_DISPLAY.bgColor,
    hideBadges: c.hideBadges ?? DEFAULT_DISPLAY.hideBadges,
  };
}

// Wildlife display settings live under customization.wildlife. Until saved, they
// derive from the plant settings but force columns to 4.
export function getWildlifeDisplay(customization) {
  const c = customization || {};
  if (c.wildlife) return { ...DEFAULT_DISPLAY, ...c.wildlife };
  const plant = getPlantDisplay(customization);
  return { ...plant, columns: 4 };
}

export async function updateHiddenPlantIds(gardenId, hiddenPlantIds, userId) {
  if (!userId) return;
  // Merge with existing customization
  const existing = cache.gardenDetails.get(gardenId)?.data?.customization || {};
  const newCustomization = { ...existing, hiddenPlantIds };
  const result = await safeQuery(() =>
    supabase.from('gardens')
      .update({ customization: newCustomization })
      .eq('id', gardenId)
      .eq('user_id', userId)
      .select()
      .single()
  );
  if (!result?.data) throw new Error('Failed to update plant visibility');
  const updated = gardenFromSupabase(result.data);
  updateGardenInCache(gardenId, updated);
  return updated;
}

export function getHiddenAboutBlockIds(garden) {
  return garden?.customization?.hiddenAboutBlockIds || [];
}
 
// Todo is private by default — only public when explicitly set to false
export function isTodoPrivate(garden) {
  return garden?.customization?.todoPrivate !== false;
}

// ============ SHARED PROFILE DATA ============

/**
 * Everything a user's shared profile page shows, in one request. The server
 * applies the owner's choices (hidden gardens and about blocks, which saved
 * and recent gardens to show, manual order) and counts only visible plants.
 * Returns: { profile, createdGardens, savedGardens, recentGardens, plantCounts }
 */
export async function getSharedProfileData(userId) {
  const result = await safeQuery(() =>
    supabase.rpc('get_shared_profile', { profile_id: userId })
  );
  if (!result?.data) throw new Error('Profile not found');

  const { profile, created, saved, recent } = result.data;
  const now = Date.now();
  const plantCounts = {};
  const toTiles = (rows, extra) => (rows || []).map(row => {
    plantCounts[row.id] = row.plant_count ?? 0;
    cache.publicPlantCounts.set(row.id, { count: row.plant_count ?? 0, timestamp: now });
    return { ...gardenSummaryFromSupabase(row), ...extra(row) };
  });

  return {
    profile: {
      id: profile.id,
      email: profile.email,
      display_name: profile.display_name,
      avatar_url: profile.avatar_url,
      about_blocks: profile.about_blocks || [],
    },
    createdGardens: toTiles(created, () => ({})),
    savedGardens: toTiles(saved, row => ({ savedAt: row.saved_at })),
    recentGardens: toTiles(recent, row => ({ viewedAt: row.viewed_at })),
    plantCounts,
  };
}

// ============ HOME PAGE ============

/**
 * Gardens as visitors see them (the shared view: hidden blocks, plant ids and
 * a private to-do list removed), by id: cached ones from memory, the rest in
 * one request per 100 ids. Returns a Map of id -> garden; gardens that don't
 * exist are simply absent. Used for featured gardens and shared pages, never
 * for the owner's editor.
 */
export async function getGardensByIds(gardenIds) {
  const found = new Map();
  const missing = [];
  for (const id of new Set(gardenIds)) {
    const garden = peekPublicGarden(id);
    if (garden) found.set(id, garden);
    else missing.push(id);
  }

  const results = await Promise.all(toIdBatches(missing).map(ids =>
    dedupe(`shared-gardens:${ids.join(',')}`, () =>
      safeQuery(() => supabase.rpc('get_shared_gardens', { garden_ids: ids }))
    )
  ));
  const now = Date.now();
  for (const result of results) {
    for (const row of result?.data || []) {
      const garden = gardenFromSupabase(row);
      cache.publicGardens.set(garden.id, { data: garden, timestamp: now });
      found.set(garden.id, garden);
    }
  }
  return found;
}

/**
 * Plant counts of the user's own gardens as { [gardenId]: count }. Cached
 * counts are used as they are; the rest come from one aggregate query per
 * 100 ids instead of downloading every plant. Other people's gardens are left
 * out (use getSharedPlantCounts for those).
 */
export async function getPlantCounts(gardenIds) {
  const counts = {};
  const missing = [];
  for (const id of new Set(gardenIds)) {
    const entry = cache.plantCounts.get(id);
    if (isCacheValid(entry)) counts[id] = entry.count;
    else missing.push(id);
  }

  const results = await Promise.all(toIdBatches(missing).map(ids =>
    safeQuery(() => supabase.from('gardens').select('id, plants(count)').in('id', ids))
  ));
  const now = Date.now();
  for (const result of results) {
    for (const row of result?.data || []) {
      const count = row.plants?.[0]?.count;
      if (typeof count !== 'number') continue;
      counts[row.id] = count;
      cache.plantCounts.set(row.id, { count, timestamp: now });
    }
  }
  return counts;
}

/**
 * How many plants visitors see in each garden (hidden plants not counted), as
 * { [gardenId]: count }, for featured, saved and recently viewed tiles.
 */
export async function getSharedPlantCounts(gardenIds) {
  const counts = {};
  const missing = [];
  for (const id of new Set(gardenIds)) {
    const entry = cache.publicPlantCounts.get(id);
    if (isCacheValid(entry)) counts[id] = entry.count;
    else missing.push(id);
  }

  const results = await Promise.all(toIdBatches(missing).map(ids =>
    safeQuery(() => supabase.rpc('get_shared_plant_counts', { garden_ids: ids }))
  ));
  const now = Date.now();
  for (const result of results) {
    for (const [id, count] of Object.entries(result?.data || {})) {
      if (typeof count !== 'number') continue;
      counts[id] = count;
      cache.publicPlantCounts.set(id, { count, timestamp: now });
    }
  }
  return counts;
}

/** Plant counts for a signed-out user's local gardens, from one local read. */
export async function getLocalPlantCounts(gardenIds) {
  const plants = (await localforage.getItem('plants')) || [];
  const counts = Object.fromEntries(gardenIds.map(id => [id, 0]));
  for (const plant of plants) {
    if (plant.gardenId in counts) counts[plant.gardenId]++;
  }
  return counts;
}

/**
 * Everything the signed-in home page shows, straight from memory, or null if
 * part of it hasn't been loaded this session. Lets a revisit render at once
 * while the page refreshes in the background.
 */
export function getCachedHomeData(userId, featuredIds) {
  if (!userId) return null;
  const isMine = (entry) => entry?.userId === userId && isCacheValid(entry);
  if (![cache.gardens, cache.savedGardens, cache.recentGardens, cache.visibility].every(isMine)) {
    return null;
  }

  const featuredById = new Map();
  for (const id of featuredIds) {
    const garden = peekPublicGarden(id);
    if (garden) featuredById.set(id, garden);
  }
  const countsFrom = (map) => {
    const counts = {};
    for (const [id, entry] of map) {
      if (isCacheValid(entry)) counts[id] = entry.count;
    }
    return counts;
  };

  return {
    gardens: cache.gardens.data,
    featuredById,
    saved: cache.savedGardens.data,
    recent: cache.recentGardens.data,
    visibility: cache.visibility.data,
    counts: countsFrom(cache.plantCounts),
    sharedCounts: countsFrom(cache.publicPlantCounts),
  };
}

// ============ COPY GARDEN ============

/**
 * Copy a garden (with all visible plants and about blocks) into the current user's account.
 * @param {string} sourceGardenId - The garden to copy from
 * @param {string} newName - Name for the new garden
 * @param {string} newImage - Image URL for the new garden
 * @param {string} userId - The user creating the copy
 * @param {boolean} isShared - If true, copy from shared view (respect hidden plants)
 */
export async function copyGardenWithPlants(sourceGardenId, newName, newImage, userId, isShared = false) {
  if (!userId) throw new Error('Must be signed in to copy a garden');

  // 1-2. Get the source garden and its plants. From a shared page that is
  // what visitors see (hidden plants, fields, photos and blocks left out);
  // otherwise it's the user's own garden, copied whole.
  let sourceGarden;
  let sourcePlants;
  if (isShared) {
    sourceGarden = (await getGardensByIds([sourceGardenId])).get(sourceGardenId);
    if (!sourceGarden) throw new Error('Source garden not found');
    sourcePlants = await getSharedGardenPlants(sourceGardenId);
  } else {
    const gardenResult = await safeQuery(() =>
      supabase.from('gardens').select('*').eq('id', sourceGardenId).single()
    );
    if (!gardenResult?.data) throw new Error('Source garden not found');
    sourceGarden = gardenFromSupabase(gardenResult.data);

    const plantsResult = await safeQuery(() =>
      supabase.from('plants')
        .select('*')
        .eq('garden_id', sourceGardenId)
        .order('created_at', { ascending: true })
    );
    sourcePlants = cleanAutofillImages((plantsResult?.data || []).map(plantFromSupabase));
  }

  // 3. Create new garden
  const createResult = await safeQuery(() =>
    supabase.from('gardens')
      .insert({
        user_id: userId,
        name: newName,
        image: newImage || sourceGarden.image,
        about_blocks: sourceGarden.aboutBlocks || [],
        customization: {
          columns: sourceGarden.customization?.columns || 4,
          bgColor: sourceGarden.customization?.bgColor || '#f4f4f9',
          hideBadges: sourceGarden.customization?.hideBadges || false,
          ...(sourceGarden.customization?.wildlife ? { wildlife: sourceGarden.customization.wildlife } : {}),
        },
      })
      .select()
      .single()
  );
  if (!createResult?.data) throw new Error('Failed to create garden copy');
  const newGarden = gardenFromSupabase(createResult.data);

  // 4. Copy plants
  let copiedCount = 0;
  if (sourcePlants.length > 0) {
    const plantInserts = sourcePlants.map(p => ({
      user_id: userId,
      garden_id: newGarden.id,
      type: p.type || 'plant',
      common_name: p.commonName,
      scientific_name: p.scientificName,
      main_image: p.mainImage,
      date_planted: p.datePlanted || null,
      bloom_time: p.bloomTime || [],
      height: p.height,
      sunlight: p.sunlight || [],
      moisture: p.moisture || [],
      native_range: p.nativeRange || [],
      plant_type: p.plantType || [],
      hosted_insects: p.hostedInsects || '',
      notes: p.notes,
      images: p.images || [],
      has_autofilled: p.hasAutofilled || false,
      autofill_sig: p.autofillSig || null,
    }));

    const insertResult = await safeQuery(() =>
      supabase.from('plants').insert(plantInserts)
    );
    // Count unknown if the insert failed; the home page fetches it then
    copiedCount = insertResult && !insertResult.error ? sourcePlants.length : null;
  }

  // 5. Update caches
  addGardenToCache(newGarden, copiedCount);

  return newGarden;
}