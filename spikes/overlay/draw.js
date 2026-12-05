// A drawing script shaped like what the model writes: circle a region, point at it, underline a label.
// Runs in QuickJS inside the overlay; stroke(points, width, rgb) and dot(x, y, r, rgb) draw on the ink layer.
const ink = 0xf97316;
function wobble(cx, cy, rx, ry, turns, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2 * turns + 0.4;
    const j = 1 + 0.035 * Math.sin(i * 0.37) + 0.02 * Math.sin(i * 1.7);
    pts.push([cx + Math.cos(t) * rx * j, cy + Math.sin(t) * ry * j]);
  }
  return pts;
}
function smooth(pts, passes) {
  for (let k = 0; k < passes; k++) {
    for (let i = 1; i < pts.length - 1; i++) {
      pts[i] = [(pts[i - 1][0] + pts[i][0] * 2 + pts[i + 1][0]) / 4, (pts[i - 1][1] + pts[i][1] * 2 + pts[i + 1][1]) / 4];
    }
  }
  return pts;
}
function line(x0, y0, x1, y1, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) { const t = i / n; pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + Math.sin(t * 9) * 1.5]); }
  return pts;
}
stroke(smooth(wobble(300, 260, 170, 90, 1.08, 240), 3), 5, ink);
const shaft = line(700, 520, 500, 330, 60);
stroke(shaft, 5, ink);
stroke([[500, 330], [530, 336]], 5, ink);
stroke([[500, 330], [508, 360]], 5, ink);
stroke(smooth(line(140, 400, 460, 404, 80), 2), 4, ink);
for (let i = 0; i < 3; i++) dot(620 + i * 22, 140, 5, 0x3b82f6);
