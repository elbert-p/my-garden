'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { FiPlus, FiShare2, FiEye, FiMenu, FiMove } from 'react-icons/fi';
import { useAuth, SHARE_INTENT_KEY } from '@/context/AuthContext';
import {
  getGardens, createGarden, getSavedGardens,
  getRecentlyViewedGardens, getProfileVisibility, updateProfileVisibility,
  copyGardenWithPlants, applyManualOrder, getGardensByIds, getPlantCounts,
  getSharedPlantCounts, getLocalPlantCounts, getCachedHomeData, preloadGarden, cancelQueuedPreloads,
} from '@/lib/dataService';
import { uploadImage } from '@/lib/imageStorage';
import {
  getLocalSavedGardens, getLocalRecentlyViewed,
  getCopyGardenSource, clearCopyGardenSource,
} from '@/lib/clipboardStorage';
import { FEATURED_SECTIONS } from '@/lib/featuredGardens';
import NavBar from '@/components/NavBar';
import ItemGrid, { ItemGridSection } from '@/components/ItemGrid';
import Modal from '@/components/Modal';
import FormInput, { ErrorMessage } from '@/components/FormInput';
import ImageUpload from '@/components/ImageUpload';
import Button from '@/components/Button';
import GoogleSignInButton from '@/components/GoogleSignInButton';
import styles from './page.module.css';

const DEFAULT_GARDEN_IMAGE = '/default-garden.jpg';

// Featured sections pack their tiles tighter than the rest of the page, which
// stays on the grid's default track width. A section can override this with its
// own `columns`. Narrow screens still collapse to fewer columns via auto-fill.
const FEATURED_COLUMNS = 5;

// A garden listed in more than one section is only fetched once.
const FEATURED_IDS = [...new Set(FEATURED_SECTIONS.flatMap(s => s.gardenIds))];

// Sections in FEATURED_SECTIONS order; missing/private gardens are skipped.
const buildFeaturedSections = (gardensById) => FEATURED_SECTIONS.map(section => ({
  title: section.title,
  columns: section.columns,
  gardens: section.gardenIds.map(id => gardensById.get(id)).filter(Boolean),
}));

// Page state for a set of loaded lists, with each section's manual order applied.
const toHomeState = ({ gardens, featuredById, saved, recent, visibility }) => ({
  gardens: applyManualOrder(gardens, visibility.createdOrder),
  featuredSections: buildFeaturedSections(featuredById),
  savedGardens: applyManualOrder(saved, visibility.savedOrder),
  recentGardens: applyManualOrder(recent, visibility.recentOrder),
  profileVisibility: visibility,
});

// Tiles preload what they link to once they're on screen, so opening a garden
// is instant. Featured/saved/recent tiles open the shared view.
const preloadSharedGarden = (id) => preloadGarden(id);

export default function Home() {
  const { user, isInitialized, isMigrating, isAuthenticated } = useAuth();
  const router = useRouter();

  // On a revisit everything this page shows is usually already in memory:
  // render it straight away, and refresh it in the background (see loadData).
  const [initial] = useState(() => {
    const cached = isInitialized && !isMigrating ? getCachedHomeData(user?.id, FEATURED_IDS) : null;
    return cached && {
      ...toHomeState(cached),
      plantCounts: cached.counts,
      sharedPlantCounts: cached.sharedCounts,
    };
  });

  // Data
  const [gardens, setGardens] = useState(initial?.gardens ?? []);
  // [{ title, gardens: [...] }] — mirrors FEATURED_SECTIONS, minus missing gardens
  const [featuredSections, setFeaturedSections] = useState(initial?.featuredSections ?? []);
  const [savedGardens, setSavedGardens] = useState(initial?.savedGardens ?? []);
  const [recentGardens, setRecentGardens] = useState(initial?.recentGardens ?? []);
  // Badges: own gardens count every plant; featured/saved/recent tiles open
  // the shared view, so they count only the plants visitors see.
  const [plantCounts, setPlantCounts] = useState(initial?.plantCounts ?? {});
  const [sharedPlantCounts, setSharedPlantCounts] = useState(initial?.sharedPlantCounts ?? {});
  const [isLoading, setIsLoading] = useState(!initial);
  const [searchQuery, setSearchQuery] = useState('');

  // Visibility / privacy
  const [profileVisibility, setProfileVisibility] = useState(initial?.profileVisibility ?? {
    hiddenCreatedIds: [], visibleSavedIds: [], visibleRecentIds: [],
    createdOrder: [], savedOrder: [], recentOrder: [],
  });
  const [privacyMode, setPrivacyMode] = useState(false);
  const [privacyDraft, setPrivacyDraft] = useState(null);

  // Rearrange
  const [rearrangeMode, setRearrangeMode] = useState(false);
  // { created: [ids], saved: [ids], recent: [ids] }
  const [rearrangeDraft, setRearrangeDraft] = useState(null);
  // When entered via long-press on a tile: { section, id } so that section's
  // ItemGrid can auto-start dragging the pressed tile in rearrange mode.
  const [pendingDrag, setPendingDrag] = useState(null);

  // Modals
  const [showModal, setShowModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSignInModal, setShowSignInModal] = useState(false);
  const [newGardenName, setNewGardenName] = useState('');
  const [newGardenImage, setNewGardenImage] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  // Copy-garden state (for "Make a Copy" flow)
  const [copySource, setCopySource] = useState(null);
  const [isCopying, setIsCopying] = useState(false);

  // Load all data. On a revisit the page is already showing cached data, and
  // this refreshes it: created/saved/recent/visibility are always refetched
  // (so gardens made on another device show up), the rest comes from the
  // cache unless it's missing.
  useEffect(() => {
    if (!isInitialized || isMigrating) return;
    const userId = user?.id;
    let cancelled = false;

    const loadData = async () => {
      try {
        // Signed-out users keep saved/recent garden ids locally; they're looked
        // up together with the featured gardens (handpicked, shown to everyone).
        const localSavedIds = userId ? [] : getLocalSavedGardens();
        const localRecentIds = userId ? [] : getLocalRecentlyViewed().slice(0, 10).map(e => e.id);

        // None of these depend on each other, so they all load at once.
        const [created, gardensById, saved, recent, visibility] = await Promise.all([
          getGardens(userId, { refresh: true }),
          getGardensByIds([...FEATURED_IDS, ...localSavedIds, ...localRecentIds]).catch(() => new Map()),
          userId ? getSavedGardens(userId) : null,
          userId ? getRecentlyViewedGardens(userId) : null,
          // Section orders: from the DB when signed in, localforage otherwise.
          getProfileVisibility(userId),
        ]);
        if (cancelled) return;

        const pick = (ids) => ids.map(id => gardensById.get(id)).filter(Boolean);
        const state = toHomeState({
          gardens: created,
          featuredById: gardensById,
          saved: saved ?? pick(localSavedIds),
          recent: recent ?? pick(localRecentIds),
          visibility,
        });
        setGardens(state.gardens);
        setFeaturedSections(state.featuredSections);
        setSavedGardens(state.savedGardens);
        setRecentGardens(state.recentGardens);
        setProfileVisibility(state.profileVisibility);
        setIsLoading(false);

        // Badge counts: one request each for whatever isn't cached yet. A
        // signed-out user's own gardens are local, so they're counted locally.
        const createdIds = state.gardens.map(g => g.id);
        const sharedIds = [
          ...gardensById.keys(),
          ...state.savedGardens.map(g => g.id),
          ...state.recentGardens.map(g => g.id),
        ];
        const [ownCounts, sharedCounts] = await Promise.all([
          userId ? getPlantCounts(createdIds) : getLocalPlantCounts(createdIds),
          getSharedPlantCounts(sharedIds),
        ]);
        if (cancelled) return;
        setPlantCounts(ownCounts);
        setSharedPlantCounts(sharedCounts);
      } catch (e) {
        console.error('Failed to load:', e);
        if (!cancelled) setIsLoading(false);
      }
    };

    loadData();
    return () => { cancelled = true; };
  }, [user?.id, isInitialized, isMigrating]);

  // Don't keep preloading gardens whose tiles are no longer on screen.
  useEffect(() => () => cancelQueuedPreloads(), []);

  // A signed-out user's own gardens are local, so there's nothing to preload.
  const preloadOwnGarden = useMemo(
    () => (user?.id ? (id) => preloadGarden(id, user.id) : undefined),
    [user?.id]
  );

  // Check for copy-garden source on mount
  useEffect(() => {
    if (!isInitialized || isLoading) return;
    const source = getCopyGardenSource();
    if (source) {
      setCopySource(source);
      setNewGardenName(`Copy of ${source.name}`);
      setNewGardenImage(source.image);
      setShowModal(true);
    }
  }, [isInitialized, isLoading]);

  // After signing in via the "Share Profile" prompt, reopen the share modal.
  useEffect(() => {
    if (!isInitialized || isMigrating || !user) return;
    const raw = localStorage.getItem(SHARE_INTENT_KEY);
    if (!raw) return;
    try {
      const intent = JSON.parse(raw);
      if (intent?.type === 'profile') {
        localStorage.removeItem(SHARE_INTENT_KEY);
        setShowShareModal(true);
        setCopied(false);
      }
    } catch {
      localStorage.removeItem(SHARE_INTENT_KEY);
    }
  }, [isInitialized, isMigrating, user]);

  // Filter gardens across all sections
  const filterBySearch = useCallback((list) => {
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase();
    return list.filter(g => g.name.toLowerCase().includes(q));
  }, [searchQuery]);

  const filteredCreated = useMemo(() => filterBySearch(gardens), [gardens, filterBySearch]);
  const filteredFeaturedSections = useMemo(
    () => featuredSections
      .map(s => ({ ...s, gardens: filterBySearch(s.gardens) }))
      .filter(s => s.gardens.length > 0),
    [featuredSections, filterBySearch]
  );
  const filteredSaved = useMemo(() => filterBySearch(savedGardens), [savedGardens, filterBySearch]);
  const filteredRecent = useMemo(() => filterBySearch(recentGardens), [recentGardens, filterBySearch]);

  // Privacy mode helpers
  const startPrivacyMode = () => {
    setPrivacyDraft({ ...profileVisibility });
    setPrivacyMode(true);
  };

  const cancelPrivacyMode = () => {
    setPrivacyDraft(null);
    setPrivacyMode(false);
  };

  const savePrivacyMode = async () => {
    if (user?.id && privacyDraft) {
      await updateProfileVisibility(user.id, privacyDraft);
      setProfileVisibility(privacyDraft);
    }
    setPrivacyDraft(null);
    setPrivacyMode(false);
  };

  // Rearrange mode helpers. `dragFrom` (optional) — when entered via long-press,
  // identifies which section's tile to auto-start dragging.
  const startRearrangeMode = (dragFrom) => {
    setRearrangeDraft({
      created: gardens.map(g => g.id),
      saved: savedGardens.map(g => g.id),
      recent: recentGardens.map(g => g.id),
    });
    setPendingDrag(
      dragFrom && typeof dragFrom === 'object' && dragFrom.section && dragFrom.id
        ? dragFrom
        : null
    );
    setRearrangeMode(true);
  };

  const cancelRearrangeMode = () => {
    setRearrangeDraft(null);
    setPendingDrag(null);
    setRearrangeMode(false);
  };

  const saveRearrangeMode = async () => {
    if (rearrangeDraft) {
      const newVis = {
        ...profileVisibility,
        createdOrder: rearrangeDraft.created,
        savedOrder: rearrangeDraft.saved,
        recentOrder: rearrangeDraft.recent,
      };
      await updateProfileVisibility(user?.id, newVis);
      setProfileVisibility(newVis);
      setGardens(prev => applyManualOrder(prev, rearrangeDraft.created));
      setSavedGardens(prev => applyManualOrder(prev, rearrangeDraft.saved));
      setRecentGardens(prev => applyManualOrder(prev, rearrangeDraft.recent));
    }
    setRearrangeDraft(null);
    setPendingDrag(null);
    setRearrangeMode(false);
  };

  const handleSectionReorder = (section, newIds) => {
    setRearrangeDraft(prev => prev ? { ...prev, [section]: newIds } : prev);
  };

  // In rearrange mode, items follow the live draft order rather than the saved list
  const rearrangedCreated = useMemo(
    () => rearrangeMode && rearrangeDraft ? applyManualOrder(gardens, rearrangeDraft.created) : null,
    [rearrangeMode, rearrangeDraft, gardens]
  );
  const rearrangedSaved = useMemo(
    () => rearrangeMode && rearrangeDraft ? applyManualOrder(savedGardens, rearrangeDraft.saved) : null,
    [rearrangeMode, rearrangeDraft, savedGardens]
  );
  const rearrangedRecent = useMemo(
    () => rearrangeMode && rearrangeDraft ? applyManualOrder(recentGardens, rearrangeDraft.recent) : null,
    [rearrangeMode, rearrangeDraft, recentGardens]
  );

  // Build per-section selected IDs for privacy mode
  // Each section is independent so the same garden can be checked in Created but unchecked in Saved
  const createdSelectedIds = useMemo(() => {
    if (!privacyMode || !privacyDraft) return new Set();
    const selected = new Set();
    gardens.forEach(g => {
      if (!privacyDraft.hiddenCreatedIds.includes(g.id)) selected.add(g.id);
    });
    return selected;
  }, [privacyMode, privacyDraft, gardens]);

  const savedSelectedIds = useMemo(() => {
    if (!privacyMode || !privacyDraft) return new Set();
    const selected = new Set();
    savedGardens.forEach(g => {
      if (privacyDraft.visibleSavedIds.includes(g.id)) selected.add(g.id);
    });
    return selected;
  }, [privacyMode, privacyDraft, savedGardens]);

  const recentSelectedIds = useMemo(() => {
    if (!privacyMode || !privacyDraft) return new Set();
    const selected = new Set();
    recentGardens.forEach(g => {
      if (privacyDraft.visibleRecentIds.includes(g.id)) selected.add(g.id);
    });
    return selected;
  }, [privacyMode, privacyDraft, recentGardens]);

  const togglePrivacySelection = (gardenId, section) => {
    if (!privacyDraft) return;
    setPrivacyDraft(prev => {
      const draft = { ...prev };
      if (section === 'created') {
        draft.hiddenCreatedIds = draft.hiddenCreatedIds.includes(gardenId)
          ? draft.hiddenCreatedIds.filter(id => id !== gardenId)
          : [...draft.hiddenCreatedIds, gardenId];
      } else if (section === 'saved') {
        draft.visibleSavedIds = draft.visibleSavedIds.includes(gardenId)
          ? draft.visibleSavedIds.filter(id => id !== gardenId)
          : [...draft.visibleSavedIds, gardenId];
      } else if (section === 'recent') {
        draft.visibleRecentIds = draft.visibleRecentIds.includes(gardenId)
          ? draft.visibleRecentIds.filter(id => id !== gardenId)
          : [...draft.visibleRecentIds, gardenId];
      }
      return draft;
    });
  };

  // Modal handlers
  const handleCloseModal = () => {
    setShowModal(false);
    setNewGardenName('');
    setNewGardenImage(null);
    setError('');
    if (copySource) {
      clearCopyGardenSource();
      setCopySource(null);
    }
  };

  const handleAddGarden = async () => {
    if (!newGardenName.trim()) {
      setError('Please enter a garden name.');
      return;
    }

    try {
      // If this is a copy operation
      if (copySource) {
        setIsCopying(true);
        let imageUrl = newGardenImage;
        if (imageUrl && user?.id && imageUrl.startsWith('data:')) {
          imageUrl = await uploadImage(imageUrl, user.id, 'gardens');
        }
        const newGarden = await copyGardenWithPlants(
          copySource.gardenId,
          newGardenName.trim(),
          imageUrl || copySource.image,
          user?.id,
          copySource.isShared
        );
        setGardens(prev => [...prev, newGarden]);
        handleCloseModal();
        setIsCopying(false);
        router.push(`/garden/${newGarden.id}`);
        return;
      }

      // Normal create
      let imageUrl = newGardenImage;
      if (imageUrl && user?.id) {
        imageUrl = await uploadImage(imageUrl, user.id, 'gardens');
      }
      const newGarden = await createGarden({
        name: newGardenName.trim(),
        image: imageUrl || DEFAULT_GARDEN_IMAGE,
      }, user?.id);
      setGardens(prev => [...prev, newGarden]);
      handleCloseModal();
      router.push(`/garden/${newGarden.id}`);
    } catch (e) {
      setError('An error occurred while saving the garden.');
      setIsCopying(false);
      console.error('Save error:', e);
    }
  };

  const handleShare = () => {
    if (!isAuthenticated) {
      setShowSignInModal(true);
      return;
    }
    setShowShareModal(true);
    setCopied(false);
  };

  const copyShareLink = async () => {
    await navigator.clipboard.writeText(`${window.location.origin}/share/user/${user.id}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const showLoading = !isInitialized || isMigrating || isLoading;

  // About Me stays hidden until the user has a garden, so it doesn't confuse
  // new users.
  const tabs = [
    { label: 'Gardens', href: '/', active: true },
    ...(gardens.length > 0 ? [{ label: 'About Me', href: '/about', active: false }] : []),
  ];

  const menuItems = [
    { icon: <FiPlus size={16} />, label: 'New Garden', onClick: () => setShowModal(true), variant: 'success' },
    { icon: <FiEye size={16} />, label: 'Edit Privacy', onClick: startPrivacyMode, visible: isAuthenticated },
    { icon: <FiMove size={16} />, label: 'Rearrange', onClick: startRearrangeMode },
    { divider: true },
    { icon: <FiShare2 size={16} />, label: 'Share Profile', onClick: handleShare, variant: 'share' },
  ];

  return (
    <>
      <NavBar
        title="My Gardens"
        showHome={true}
        tabs={tabs}
        showSearch={!privacyMode && !rearrangeMode}
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search gardens..."
        menuItems={!privacyMode && !rearrangeMode ? menuItems : undefined}
        extraActions={privacyMode ? (
          <div className={styles.privacyActions}>
            <Button variant="secondary" size="small" onClick={cancelPrivacyMode}>Cancel</Button>
            <Button size="small" onClick={savePrivacyMode}>Save</Button>
          </div>
        ) : rearrangeMode ? (
          <div className={styles.privacyActions}>
            <Button variant="secondary" size="small" onClick={cancelRearrangeMode}>Cancel</Button>
            <Button size="small" onClick={saveRearrangeMode}>Save</Button>
          </div>
        ) : undefined}
      />

      <div className={styles.container}>
        {privacyMode && (
          <div className={styles.privacyBanner}>
            Select which gardens are visible on your shared profile. Checked gardens will be shown to others.
          </div>
        )}

        {rearrangeMode && (
          <div className={styles.privacyBanner}>
            Drag gardens to set the order within each section. This order is shown on your shared profile too.
          </div>
        )}

        {showLoading ? (
          <p className={styles.loading}>
            {isMigrating ? 'Migrating your gardens...' : 'Loading...'}
          </p>
        ) : (
          <div className={styles.sections}>
            {/* Created Gardens */}
            <ItemGridSection title="Created">
              {(rearrangeMode ? rearrangedCreated : filteredCreated).length > 0 ? (
                <ItemGrid
                  items={rearrangeMode ? rearrangedCreated : filteredCreated}
                  linkPrefix="/garden"
                  getItemId={(g) => g.id}
                  getItemImage={(g) => g.image || DEFAULT_GARDEN_IMAGE}
                  fallbackImage={DEFAULT_GARDEN_IMAGE}
                  getItemName={(g) => g.name}
                  getItemBadge={!privacyMode && !rearrangeMode ? (g) => plantCounts[g.id] != null ? plantCounts[g.id] : null : undefined}
                  selectionMode={privacyMode}
                  selectedIds={createdSelectedIds}
                  onToggleSelection={(id) => togglePrivacySelection(id, 'created')}
                  rearrangeMode={rearrangeMode}
                  onReorder={(ids) => handleSectionReorder('created', ids)}
                  initialDragId={rearrangeMode && pendingDrag?.section === 'created' ? pendingDrag.id : undefined}
                  onLongPress={!privacyMode ? (id) => startRearrangeMode({ section: 'created', id }) : undefined}
                  onItemVisible={preloadOwnGarden}
                />
              ) : (
                <p className={styles.sectionEmpty}>
                  {searchQuery
                    ? 'No gardens match your search.'
                    : <>You haven&apos;t created a garden yet. Click the menu <FiMenu size={16} style={{ verticalAlign: 'text-bottom', display: 'inline-block', margin: '0 2px' }} /> to create your own!</>
                  }
                </p>
              )}
            </ItemGridSection>

            {/* Featured sections (handpicked, read-only, shown to everyone).
                Titles and garden IDs live in lib/featuredGardens.js */}
            {filteredFeaturedSections.map((section) => (
              <ItemGridSection key={section.title} title={section.title}>
                <ItemGrid
                  items={section.gardens}
                  columns={section.columns ?? FEATURED_COLUMNS}
                  linkPrefix="/share"
                  getItemId={(g) => g.id}
                  getItemImage={(g) => g.image || DEFAULT_GARDEN_IMAGE}
                  fallbackImage={DEFAULT_GARDEN_IMAGE}
                  getItemName={(g) => g.name}
                  getItemBadge={!privacyMode && !rearrangeMode ? (g) => sharedPlantCounts[g.id] ?? null : undefined}
                  onItemVisible={preloadSharedGarden}
                />
              </ItemGridSection>
            ))}

            {/* Saved Gardens */}
            <ItemGridSection title="Saved">
              {(rearrangeMode ? rearrangedSaved : filteredSaved).length > 0 ? (
                <ItemGrid
                  items={rearrangeMode ? rearrangedSaved : filteredSaved}
                  linkPrefix="/share"
                  getItemId={(g) => g.id}
                  getItemImage={(g) => g.image || DEFAULT_GARDEN_IMAGE}
                  fallbackImage={DEFAULT_GARDEN_IMAGE}
                  getItemName={(g) => g.name}
                  getItemBadge={!privacyMode && !rearrangeMode ? (g) => sharedPlantCounts[g.id] ?? null : undefined}
                  selectionMode={privacyMode}
                  selectedIds={savedSelectedIds}
                  onToggleSelection={(id) => togglePrivacySelection(id, 'saved')}
                  rearrangeMode={rearrangeMode}
                  onReorder={(ids) => handleSectionReorder('saved', ids)}
                  initialDragId={rearrangeMode && pendingDrag?.section === 'saved' ? pendingDrag.id : undefined}
                  onLongPress={!privacyMode ? (id) => startRearrangeMode({ section: 'saved', id }) : undefined}
                  onItemVisible={preloadSharedGarden}
                />
              ) : (
                <p className={styles.sectionEmpty}>
                  {searchQuery ? 'No saved gardens match your search.' : 'No saved gardens.'}
                </p>
              )}
            </ItemGridSection>

            {/* Recently Viewed */}
            <ItemGridSection title="Recently Viewed">
              {(rearrangeMode ? rearrangedRecent : filteredRecent).length > 0 ? (
                <ItemGrid
                  items={rearrangeMode ? rearrangedRecent : filteredRecent}
                  linkPrefix="/share"
                  getItemId={(g) => g.id}
                  getItemImage={(g) => g.image || DEFAULT_GARDEN_IMAGE}
                  fallbackImage={DEFAULT_GARDEN_IMAGE}
                  getItemName={(g) => g.name}
                  getItemBadge={!privacyMode && !rearrangeMode ? (g) => sharedPlantCounts[g.id] ?? null : undefined}
                  selectionMode={privacyMode}
                  selectedIds={recentSelectedIds}
                  onToggleSelection={(id) => togglePrivacySelection(id, 'recent')}
                  rearrangeMode={rearrangeMode}
                  onReorder={(ids) => handleSectionReorder('recent', ids)}
                  initialDragId={rearrangeMode && pendingDrag?.section === 'recent' ? pendingDrag.id : undefined}
                  onLongPress={!privacyMode ? (id) => startRearrangeMode({ section: 'recent', id }) : undefined}
                  onItemVisible={preloadSharedGarden}
                />
              ) : (
                <p className={styles.sectionEmpty}>
                  {searchQuery ? 'No recently viewed gardens match your search.' : 'No recently viewed gardens.'}
                </p>
              )}
            </ItemGridSection>
          </div>
        )}
      </div>

      {/* Add / Copy Garden Modal */}
      <Modal
        isOpen={showModal}
        onClose={handleCloseModal}
        title={copySource ? 'Copy Garden' : 'Add New Garden'}
        size="medium"
      >
        <ErrorMessage message={error} />
        <FormInput
          value={newGardenName}
          onChange={setNewGardenName}
          placeholder="Garden name"
        />
        <ImageUpload
          image={newGardenImage}
          onImageChange={setNewGardenImage}
          onError={setError}
          placeholder="Select Image"
          size="large"
        />
        <div className={styles.modalButtons}>
          <Button variant="secondary" onClick={handleCloseModal}>Cancel</Button>
          <Button onClick={handleAddGarden} disabled={isCopying}>
            {isCopying ? 'Copying...' : 'Save'}
          </Button>
        </div>
      </Modal>

      {/* Share Modal */}
      <Modal isOpen={showShareModal} onClose={() => setShowShareModal(false)} title="Share Profile" size="small">
        <p className={styles.shareText}>Anyone with this link can view your shared gardens:</p>
        <div className={styles.shareLink}>
          <code>{`${typeof window !== 'undefined' ? window.location.origin : ''}/share/user/${user?.id}`}</code>
        </div>
        <div className={styles.modalButtons}>
          <Button variant="secondary" onClick={() => setShowShareModal(false)}>Close</Button>
          <Button onClick={copyShareLink}>{copied ? 'Copied!' : 'Copy Link'}</Button>
        </div>
      </Modal>

      {/* Sign In Modal */}
      <Modal isOpen={showSignInModal} onClose={() => setShowSignInModal(false)} title="Sign in to Share" size="small">
        <p className={styles.shareText}>Sign in with Google to share your profile with others.</p>
        <div className={styles.signInButtons}>
          <Button variant="secondary" onClick={() => setShowSignInModal(false)}>Close</Button>
          <GoogleSignInButton variant="primary" shareIntent={{ type: 'profile' }} />
        </div>
      </Modal>
    </>
  );
}