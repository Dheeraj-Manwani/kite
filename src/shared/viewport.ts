import type { ScreenBounds } from './types';
type Viewport = Pick<ScreenBounds, 'width' | 'height'>;

/** Intersect a local display with the window; a removed/outside display falls back to the visible window. */
export function visibleDisplay(display: ScreenBounds, viewport: Viewport): ScreenBounds {
  const x = Math.max(0, display.x), y = Math.max(0, display.y);
  const right = Math.min(viewport.width, display.x + display.width), bottom = Math.min(viewport.height, display.y + display.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : { x: 0, y: 0, ...viewport };
}

/** Keep all four edges reachable after the viewport shrinks, while preserving the user's position where possible. */
export function fitFrame(frame: ScreenBounds, viewport: Viewport, margin = 8): ScreenBounds {
  const width = Math.min(frame.width, Math.max(1, viewport.width - margin * 2));
  const height = Math.min(frame.height, Math.max(1, viewport.height - margin * 2));
  const left = Math.min(margin, Math.max(0, viewport.width - width)), top = Math.min(margin, Math.max(0, viewport.height - height));
  return { width, height, x: Math.max(left, Math.min(frame.x, viewport.width - width - left)), y: Math.max(top, Math.min(frame.y, viewport.height - height - top)) };
}
