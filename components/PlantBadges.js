'use client';
import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { getPlantBadges, getBadgeTooltip } from '@/lib/plantBadges';
import styles from './PlantBadges.module.css';

const BADGE_TITLES = {
  bee: 'Supports Bees',
  gegear: "Dr. Gegear's List",
};

export default function PlantBadges({ commonName, scientificName, size }) {
  const badges = getPlantBadges(commonName, scientificName);
  const [activeTip, setActiveTip] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const containerRef = useRef(null);
  const tipRef = useRef(null);

  const showTip = useCallback((e, key) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setAnchor({
      x: rect.left + rect.width / 2,
      bottom: window.innerHeight - rect.top + 10,
    });
    setActiveTip(key);
  }, []);

  const hideTip = useCallback(() => setActiveTip(null), []);

  const handleClick = useCallback((e, key) => {
    e.preventDefault();
    e.stopPropagation();
    if (activeTip === key) {
      setActiveTip(null);
    } else {
      showTip(e, key);
    }
  }, [activeTip, showTip]);

  // Center the tooltip on its badge, but keep it inside the screen edges. The
  // arrow stays pointed at the badge.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!activeTip || !anchor || !tip) return;
    const margin = 8;
    const maxLeft = document.documentElement.clientWidth - tip.offsetWidth - margin;
    const left = Math.max(margin, Math.min(anchor.x - tip.offsetWidth / 2, maxLeft));
    tip.style.left = `${left}px`;
    tip.style.setProperty('--arrow-left', `${anchor.x - left}px`);
  }, [activeTip, anchor]);

  // Touch has no "mouse leave", so close on a tap elsewhere or on scroll.
  useEffect(() => {
    if (!activeTip) return;
    const onPointerDown = (e) => {
      if (!containerRef.current?.contains(e.target)) hideTip();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', hideTip, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', hideTip, true);
    };
  }, [activeTip, hideTip]);

  if (!badges.length) return null;

  return (
    <div ref={containerRef} className={`${styles.container} ${size === 'large' ? styles.containerLarge : ''}`}>
      {badges.map((b) => (
        <div
          key={b.key}
          className={styles.badge}
          // Mouse only: a tap also fires enter events, and opening on those
          // would make the click that follows close the tooltip again.
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') showTip(e, b.key); }}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') hideTip(); }}
          onClick={(e) => handleClick(e, b.key)}
        >
          <img src={b.icon} alt={getBadgeTooltip(b.key, commonName, scientificName).join(', ')} className={`${styles.icon} ${size === 'large' ? styles.iconLarge : ''}`} />
          {activeTip === b.key && typeof document !== 'undefined' &&
            createPortal(
              <div ref={tipRef} className={styles.tooltip} style={{ bottom: anchor?.bottom }}>
                <div className={styles.tooltipHeader}>
                  <img src={b.icon} alt="" className={styles.tooltipHeaderIcon} />
                  {BADGE_TITLES[b.key] || b.key}
                </div>
                <div className={styles.tooltipBody}>
                  {getBadgeTooltip(b.key, commonName, scientificName).map((line, i) => (
                    <span key={i} className={styles.tooltipItem}>
                      <span className={styles.tooltipDot} />
                      {line}
                    </span>
                  ))}
                </div>
              </div>,
              document.body
            )
          }
        </div>
      ))}
    </div>
  );
}
