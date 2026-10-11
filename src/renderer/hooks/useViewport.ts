import { useLayoutEffect, useState } from 'react';

/** Electron zoom and window resizing both change the renderer's usable CSS-pixel viewport. */
export function useViewport() {
  const [viewport, setViewport] = useState(() => ({ width: innerWidth, height: innerHeight }));
  useLayoutEffect(() => {
    const resize = () => setViewport({ width: innerWidth, height: innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return viewport;
}
