import type { CursorGeometry } from '../../shared/types';
import { clamp } from '../kite/physics/vector';
import { config } from '../kite/config';
import { voiceRuntime, type Reaction } from './runtime';

const still = () => ({ x: 0, y: 0, tilt: 0, stretch: 1, tailY: 0, flutter: 0 });
/**
 * One reaction `t` s after it began. The overlay and the onboarding stage share these, so a gesture means the same everywhere.
 * The big moves are not here: *success* is the loop-de-loop and *costume* the colour ripple, both played by the kite loop
 * (design.md §K5.4, K-09). Nothing spins the kite in place or flashes it any more.
 */
export function reactionShape(kind: Reaction, t: number) {
  const result = still();
  const envelope = Math.max(0, 1 - t / 1.2);
  switch (kind) {
    case 'proposing': result.tilt = 8 + Math.sin(t * 20) * 2 * envelope; break;
    case 'approved': result.y = -8 * Math.sin(Math.min(1, t / .4) * Math.PI); result.stretch = 1 + .16 * Math.sin(Math.min(1, t / .4) * Math.PI); break;
    case 'success': break;
    case 'denied': result.y = 3 * envelope; result.tilt = -8 * Math.sin(t * 10) * envelope; break;
    case 'alarm': break;
    case 'perk':
      result.stretch = t < 0.08 ? 0.88 : 1 + Math.sin(Math.min(1, (t - 0.08) / 0.25) * Math.PI) * 0.1; break;
    case 'puzzled': result.tilt = 9 * Math.sin(Math.min(1, t / 1.2) * Math.PI); result.y = 2 * envelope; result.tailY = 1; break;
    case 'aha': result.y = -3 * Math.sin(Math.min(1, t / 0.45) * Math.PI); break;
    case 'tangled': result.tilt = Math.sin(t * 24) * 6 * envelope; result.tailY = 2 * envelope; break;
    case 'costume': break;
    case 'phew': result.tilt = Math.sin(t * 15) * 8 * envelope; break;
    case 'flinch': result.y = -2 * Math.sin(Math.min(1, t / 0.25) * Math.PI); break;
    // Letting go of the shortcut: a small nod, "got it" (design.md §K5.2, beat 4).
    case 'nod': result.tilt = 6 * Math.sin(Math.min(1, t / 0.35) * Math.PI); result.y = 1.5 * Math.sin(Math.min(1, t / 0.35) * Math.PI); break;
    // Flutter hello (design.md §K5.4): one visible ripple of the trailing edge, a little lift, and a flick of the tail.
    case 'flutter': {
      const flick = Math.sin(Math.min(1, t / .5) * Math.PI);
      result.flutter = 1.6 * Math.sin(t * 26) * Math.max(0, 1 - t / .9); result.y = -2 * flick; result.tailY = -2.5 * flick; break;
    }
  }
  return result;
}

export function reactionMotion(now: number, reduced: boolean) {
  const reaction = voiceRuntime.reaction;
  const result = still();
  // Expire suppressed reactions too; quiet modes must not keep stale activity alive forever.
  if (reaction && now - reaction.at > 1200) voiceRuntime.reaction = null;
  if (reduced) return result;
  if (now < voiceRuntime.alarmUntil) {
    // The reminder tug (design.md §K5.4): short pulls toward the bubble, like a kite pulling on its string, easing off at the end.
    const side = voiceRuntime.bubble?.dataset.side === 'left' ? -1 : 1, left = (voiceRuntime.alarmUntil - now) / 1000;
    const pull = Math.max(0, Math.sin(now / 1000 * Math.PI * 2 * 1.3)) ** 2 * Math.min(1, left / .8);
    result.x = side * 5 * pull; result.tilt = side * 12 * pull; result.tailY = -1.5 * pull; return result;
  }
  if (voiceRuntime.toolPose === 'proposing') {
    // A steady pose while a decision waits, with no urgency animation.
    result.tilt = (voiceRuntime.bubble?.dataset.side === 'left' ? -1 : 1) * 8;
    return result;
  }
  if (voiceRuntime.toolPose === 'executing' && reaction?.kind !== 'approved') { result.tilt = Math.sin(now / 45) * 4; result.stretch = 1 + Math.sin(now / 90) * .03; return result; }
  if (!reaction) return result;
  const t = (now - reaction.at) / 1000;
  if (t > 1.2) { voiceRuntime.reaction = null; return result; }
  const shaped = reactionShape(reaction.kind, t);
  const amount = reaction.intensity ?? 1;
  shaped.x *= amount; shaped.y *= amount; shaped.tilt *= amount; shaped.tailY *= amount; shaped.flutter *= amount;
  shaped.stretch = 1 + (shaped.stretch - 1) * amount;
  return shaped;
}
let lastReport = 0;
let reportedElement: HTMLElement | null = null;
/** An answer belongs to its opening display, even when the pointer crosses to another display. */
let placed: { element: HTMLElement; key: string; x: number; y: number; left: number; top: number; right: number; bottom: number; originX: number; originY: number; viewportWidth: number; viewportHeight: number; display: CursorGeometry['display'] } | null = null;
/** Called from the existing kite rAF; no second loop or per-frame React state. */
/** A notice uses the same placement rules when no answer is showing. */
export function positionBubble(x: number, y: number, geometry: CursorGeometry, now: number) {
  const bubble = voiceRuntime.bubble ?? voiceRuntime.notice;
  if (!bubble) { reportedElement = null; placed = null; return; }
  const key = bubble.dataset.anchor ?? '';
  const previous = placed && placed.element === bubble && placed.key === key && placed.originX === geometry.origin.x && placed.originY === geometry.origin.y ? placed : null;
  if (!previous || previous.viewportWidth !== innerWidth || previous.viewportHeight !== innerHeight) {
    // Zoom/viewport changes can shrink the available space. Keep the original display and position when possible.
    const display = previous?.display ?? geometry.display;
    const left = clamp(display.x - geometry.origin.x, 0, Math.max(0, innerWidth - 104));
    const top = clamp(display.y - geometry.origin.y, 0, Math.max(0, innerHeight - 84));
    const right = Math.min(innerWidth, left + display.width);
    const bottom = Math.min(innerHeight, top + display.height);
    bubble.style.maxWidth = Math.max(80, right - left - 24) + 'px';
    bubble.style.maxHeight = Math.max(60, Math.min(560, bottom - top - 24)) + 'px';
    bubble.style.setProperty('--panel-min-width', Math.min(340, Math.max(80, right - left - 24)) + 'px');
    const width = bubble.offsetWidth, height = bubble.offsetHeight;
    // The gap clears the kite's wings at every size setting: 24 px at Standard (design.md K-14).
    const gap = 11 + 13 * config.scale;
    const fitsRight = x + gap + width <= right - 12;
    const bubbleX = clamp(previous?.x ?? (fitsRight ? x + gap : x - gap - width), left + 12, Math.max(left + 12, right - width - 12));
    const bubbleY = clamp(previous?.y ?? (y + height < bottom - 12 ? y - 12 : y - height + 12), top + 12, Math.max(top + 12, bottom - height - 12));
    bubble.dataset.side = fitsRight ? 'right' : 'left';
    bubble.style.translate = `${bubbleX}px ${bubbleY}px`;
    placed = { element: bubble, key, x: bubbleX, y: bubbleY, left, top, right, bottom, originX: geometry.origin.x, originY: geometry.origin.y, viewportWidth: innerWidth, viewportHeight: innerHeight, display };
    // The tail sits level with the kite, kept clear of the rounded corners (UX-13).
    const tail = String(Math.round(clamp(y - bubbleY, 16, Math.max(16, height - 16))));
    if (bubble.dataset.tail !== tail) { bubble.dataset.tail = tail; bubble.style.setProperty('--tail-y', tail + 'px'); }
  }
  // Streaming, expanding and resizing may grow the panel. Only bring an overflowing edge back on screen.
  // Never derive its position from the moving kite once it has opened.
  const width = bubble.offsetWidth, height = bubble.offsetHeight;
  placed.x = clamp(placed.x, placed.left + 12, Math.max(placed.left + 12, placed.right - width - 12));
  placed.y = clamp(placed.y, placed.top + 12, Math.max(placed.top + 12, placed.bottom - height - 12));
  bubble.style.translate = `${placed.x}px ${placed.y}px`;
  if (now - lastReport > 50 || reportedElement !== bubble) {
    const rect = bubble.getBoundingClientRect();
    window.kite.setBubbleBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    lastReport = now; reportedElement = bubble;
  }
}
export function sampleVoice(dt: number) { voiceRuntime.tickAudio?.(dt); }
