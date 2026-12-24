'use client';
import { useState } from 'react';
import styles from './LazyImage.module.css';

// Shared by every LazyImage for the rest of the session, so a tile that is
// shown again (going back to a garden, say) appears at once from the browser
// cache instead of replaying the skeleton and fade, and doesn't retry a URL
// that already failed (failed responses aren't cached, so each retry is a
// round trip before the fallback).
const loadedUrls = new Set();
const failedUrls = new Set();

/**
 * An <img> that defers loading until it scrolls into view and shows a
 * shimmering skeleton in the meantime.
 *
 * Renders as a fragment so it drops into existing markup without changing
 * layout: the skeleton is absolutely inset, so the parent just needs to be a
 * positioned box that the image already fills (as the grid tiles are).
 *
 * @param {boolean} eager - skip lazy loading. Use for above-the-fold tiles so
 *   they aren't demoted to low priority and delay the largest paint.
 * @param {string} skeletonClassName - extra class for the skeleton, e.g. to
 *   match a border radius the container itself doesn't have.
 * @param {string} fallbackSrc - tried once if `src`/`srcSet` fail. Grids point
 *   those at Supabase's transformation endpoint and this at the untransformed
 *   original, so tiles still render if transformations are ever turned off.
 */
export default function LazyImage({
  src,
  srcSet,
  alt = '',
  className,
  skeletonClassName,
  fallbackSrc,
  eager = false,
  onError,
  ...rest
}) {
  // Which incoming src failed here (state, so the tile re-renders), or failed
  // anywhere earlier this session. Keyed by src, so a new src supersedes a
  // stale fallback without needing an effect to reset it.
  const [failedSrc, setFailedSrc] = useState(null);
  const isFallback = !!fallbackSrc && (failedSrc === src || failedUrls.has(src));
  const activeSrc = isFallback ? fallbackSrc : src;
  // srcSet wins over src whenever it's present, so it has to go when we fall
  // back — otherwise the browser would just re-pick a failing candidate.
  const activeSrcSet = isFallback ? undefined : srcSet;

  // Tracking which url finished loading (rather than a boolean) means the
  // skeleton comes back for free when a tile is reused for a different image,
  // as happens when the grid re-renders after a sort or filter change.
  // `fade` is false when the image was already loaded before this tile
  // showed it: then it's simply there, with no skeleton or fade.
  const [loaded, setLoaded] = useState({ src: null, fade: false });
  const loadedHere = loaded.src === activeSrc;
  const loadedBefore = !loadedHere && loadedUrls.has(activeSrc);
  const isLoaded = loadedHere || loadedBefore;
  const fadeIn = loadedHere && loaded.fade;
  const markLoaded = () => {
    if (loaded.src === activeSrc) return;
    const fade = !loadedUrls.has(activeSrc);
    loadedUrls.add(activeSrc);
    setLoaded({ src: activeSrc, fade });
  };

  const handleError = (e) => {
    if (fallbackSrc && !isFallback && fallbackSrc !== src) {
      failedUrls.add(src);
      setFailedSrc(src);
      return;
    }
    markLoaded();
    onError?.(e);
  };

  return (
    <>
      <img
        src={activeSrc}
        srcSet={activeSrcSet}
        alt={alt}
        className={`${className || ''} ${!isLoaded ? styles.loading : fadeIn ? styles.loaded : ''}`.trim()}
        // An image already loaded this session comes from the browser cache,
        // so there's nothing to save by deferring it.
        loading={eager || loadedBefore ? 'eager' : 'lazy'}
        decoding="async"
        // An image served from the browser cache can finish before React
        // attaches onLoad, which would strand the skeleton on screen.
        ref={(node) => { if (node?.complete && node.naturalWidth > 0) markLoaded(); }}
        onLoad={markLoaded}
        // Once there's nothing left to try, clear the skeleton so a broken
        // image can never shimmer forever.
        onError={handleError}
        {...rest}
      />
      {!isLoaded && (
        <span
          className={`${styles.skeleton} ${skeletonClassName || ''}`.trim()}
          aria-hidden="true"
        />
      )}
    </>
  );
}
