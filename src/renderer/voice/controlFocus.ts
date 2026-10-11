let requested: HTMLElement | null = null;
/** Remember a clicked control while Windows is making the overlay focusable. */
export function requestControlFocus(control: HTMLElement) {
  requested = control; control.focus(); window.kite.focusOverlay();
}
export function requestedControl() {
  if (requested && (!requested.isConnected || !requested.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) requested = null;
  return requested;
}
export function focusRequestedControl() {
  const control = requestedControl(); if (!control) return false;
  control.focus();
  if (document.activeElement === control) requested = null;
  return true;
}
