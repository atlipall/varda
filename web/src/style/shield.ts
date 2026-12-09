import type { RgbaImage } from '../img/typ';

/** The road-number shield's image: a white box with a dark border and rounded corners, as a Garmin
 *  draws a road number (one box for every shield code). Drawn at twice the screen's pixels and
 *  stretched round the number (`icon-text-fit`) between its corners. */
export function roadShield(): RgbaImage {
  const size = 24;
  const radius = 4;
  const border = 2;
  const [fill, edge] = [[255, 255, 255], [51, 51, 51]];
  const data = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Distance from the pixel's centre to the rounded box's outline (negative inside).
      const qx = Math.abs(x + 0.5 - half) - (half - radius);
      const qy = Math.abs(y + 0.5 - half) - (half - radius);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const alpha = Math.min(1, Math.max(0, 0.5 - d));
      const inner = Math.min(1, Math.max(0, -d - border + 0.5)); // 1 well inside the border
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(edge[c] + (fill[c] - edge[c]) * inner);
      data[i + 3] = Math.round(alpha * 255);
    }
  }
  const [a, b] = [radius + 1, size - radius - 1];
  return {
    width: size, height: size, data,
    options: { pixelRatio: 2, stretchX: [[a, b]], stretchY: [[a, b]], content: [border + 1, border + 1, size - border - 1, size - border - 1] },
  };
}
