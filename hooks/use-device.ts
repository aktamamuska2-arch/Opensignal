import * as React from 'react';

export type DeviceKind = 'mobile' | 'tablet' | 'desktop';

const MOBILE_MAX = 767;
const TABLET_MAX = 1023;

function getWidth(): number {
  if (typeof window === 'undefined') return 1280;
  return window.innerWidth;
}

function computeKind(width: number): DeviceKind {
  if (width <= MOBILE_MAX) return 'mobile';
  if (width <= TABLET_MAX) return 'tablet';
  return 'desktop';
}

function subscribe(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mobileMql = window.matchMedia(`(max-width: ${MOBILE_MAX}px)`);
  const tabletMql = window.matchMedia(`(max-width: ${TABLET_MAX}px)`);
  mobileMql.addEventListener('change', callback);
  tabletMql.addEventListener('change', callback);
  window.addEventListener('orientationchange', callback);
  return () => {
    mobileMql.removeEventListener('change', callback);
    tabletMql.removeEventListener('change', callback);
    window.removeEventListener('orientationchange', callback);
  };
}

function getServerSnapshot(): DeviceKind {
  // Desktop-first during SSR; the client corrects it immediately after hydration.
  return 'desktop';
}

export function useDeviceKind(): {
  kind: DeviceKind;
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  isTouch: boolean;
  label: 'HP' | 'Tablet' | 'PC';
} {
  const kind = React.useSyncExternalStore(subscribe, () => computeKind(getWidth()), getServerSnapshot);
  const [isTouch, setIsTouch] = React.useState(false);

  React.useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)');
    const update = () => setIsTouch(query.matches || navigator.maxTouchPoints > 0);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);

  return {
    kind,
    isMobile: kind === 'mobile',
    isTablet: kind === 'tablet',
    isDesktop: kind === 'desktop',
    isTouch,
    label: kind === 'mobile' ? 'HP' : kind === 'tablet' ? 'Tablet' : 'PC',
  };
}
