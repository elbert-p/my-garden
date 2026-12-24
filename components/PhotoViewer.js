'use client';
import { useEffect, useRef } from 'react';
import { IoClose } from 'react-icons/io5';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import { getImageCredit } from '@/lib/autofillImages';
import styles from './PhotoViewer.module.css';

// A swipe must travel this far sideways, and mostly sideways, to change photo.
const SWIPE_MIN_DISTANCE = 50;
const SWIPE_MIN_RATIO = 1.5;

// Full-screen photo viewer. `images` is the ordered list to cycle through and
// `index` the one showing; the arrows, the ←/→ keys and swiping wrap around at
// the ends. Escape is left to the page, which closes its other modals with it.
export default function PhotoViewer({ images, index, onIndexChange, onClose }) {
  const touchStart = useRef(null);
  const count = images.length;
  const src = images[index];
  const canCycle = count > 1;
  const prevIndex = (index - 1 + count) % count;
  const nextIndex = (index + 1) % count;
  const prevSrc = canCycle ? images[prevIndex] : null;
  const nextSrc = canCycle ? images[nextIndex] : null;

  useEffect(() => {
    if (!canCycle) return;
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') onIndexChange(prevIndex);
      else if (e.key === 'ArrowRight') onIndexChange(nextIndex);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [canCycle, prevIndex, nextIndex, onIndexChange]);

  // Fetch the neighbours ahead of time so stepping doesn't wait on a download.
  useEffect(() => {
    [prevSrc, nextSrc].forEach(url => { if (url) new Image().src = url; });
  }, [prevSrc, nextSrc]);

  const onTouchStart = (e) => {
    // One finger only, and not while pinch-zoomed in: there a sideways drag
    // pans the zoomed photo instead.
    const zoomed = (window.visualViewport?.scale ?? 1) > 1;
    touchStart.current = e.touches.length === 1 && !zoomed
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
      : null;
  };

  const onTouchEnd = (e) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || !canCycle) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * SWIPE_MIN_RATIO) return;
    onIndexChange(dx < 0 ? nextIndex : prevIndex);
  };

  if (!src) return null;
  const credit = getImageCredit(src);

  return (
    <div
      className={`${styles.overlay} ${canCycle ? styles.overlayWithNav : ''}`}
      onClick={onClose}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div className={styles.content} onClick={e => e.stopPropagation()}>
        <img src={src} alt="" className={styles.image} />
        {credit && <div className={styles.credit}>Photo: {credit}</div>}
        <button type="button" className={styles.closeButton} onClick={onClose} aria-label="Close photo">
          <IoClose size={24} />
        </button>
        {canCycle && (
          <>
            <button type="button" className={`${styles.navButton} ${styles.prevButton}`} onClick={() => onIndexChange(prevIndex)} aria-label="Previous photo">
              <FiChevronLeft size={26} />
            </button>
            <button type="button" className={`${styles.navButton} ${styles.nextButton}`} onClick={() => onIndexChange(nextIndex)} aria-label="Next photo">
              <FiChevronRight size={26} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
