import type { LayerSpecification } from 'maplibre-gl';
import { NOTO, swapFont, type MapFont } from './mapFont';

/** The sizes the map's text can be drawn at (Settings → Map text), as scales of the style's own. */
export const MAP_TEXT_SIZES = [
  { id: 'small', label: 'Small', scale: 0.85 },
  { id: 'normal', label: 'Normal', scale: 1 },
  { id: 'large', label: 'Large', scale: 1.25 },
  { id: 'larger', label: 'Larger', scale: 1.5 },
] as const;
export type MapTextSize = (typeof MAP_TEXT_SIZES)[number]['id'];
export const DEFAULT_MAP_TEXT: MapTextSize = 'normal';

/** How the map's text is drawn: `scale` times larger than written, in `font`. */
export interface TextLook {
  scale: number;
  font: MapFont;
}
/** The text as written. */
export const WRITTEN_LOOK: TextLook = { scale: 1, font: NOTO };

/** A layer's text size, halo width and font as written, before scaling: kept in the layer's
 *  metadata, so the text can be scaled again later (and a layer carried over to another map keeps
 *  them). */
interface TextBase {
  size?: unknown;
  halo?: unknown;
  font?: unknown;
}
const BASE_KEY = 'textBase';

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * `value` (a text size or halo width: a number or an expression) times `scale`. A zoom curve
 * (`interpolate` or `step` on the zoom) has its outputs scaled, since MapLibre takes the zoom only
 * at an expression's top level; any other expression is multiplied.
 */
export function scaleValue(value: unknown, scale: number): unknown {
  if (scale === 1) return value;
  if (typeof value === 'number') return round(value * scale);
  if (!Array.isArray(value)) return value;
  const isZoom = (x: unknown) => Array.isArray(x) && x[0] === 'zoom';
  if (value[0] === 'interpolate' && isZoom(value[2])) {
    // ['interpolate', how, ['zoom'], z1, v1, z2, v2, …]
    return value.map((x, i) => (i >= 4 && i % 2 === 0 ? scaleValue(x, scale) : x));
  }
  if (value[0] === 'step' && isZoom(value[1])) {
    // ['step', ['zoom'], v0, z1, v1, …]
    return value.map((x, i) => (i >= 2 && i % 2 === 0 ? scaleValue(x, scale) : x));
  }
  return ['*', scale, value];
}

/** The text size, font and halo width of a layer whose text was written as `base`, drawn with
 *  `look` (a heavier font has a narrower halo). */
function scaledText(base: TextBase, { scale, font }: TextLook): { layout: Record<string, unknown>; paint: Record<string, unknown> } {
  return {
    layout: {
      ...(base.size === undefined ? {} : { 'text-size': scaleValue(base.size, scale) }),
      ...(base.font === undefined ? {} : { 'text-font': swapFont(base.font, font) }),
    },
    paint: base.halo === undefined ? {} : { 'text-halo-width': scaleValue(base.halo, scale * font.halo) },
  };
}

/** Symbol layer `layer` with its text drawn with `look` (its text size, font and halo width; the
 *  wrap width and offsets are in ems and follow by themselves). Other layers are returned as they
 *  are. */
export function scaleLayerText<L extends LayerSpecification>(layer: L, look: TextLook): L {
  if (layer.type !== 'symbol') return layer;
  const meta = (layer.metadata ?? {}) as Record<string, unknown>;
  const base = (meta[BASE_KEY] as TextBase | undefined) ?? {
    size: layer.layout?.['text-size'],
    halo: layer.paint?.['text-halo-width'],
    font: layer.layout?.['text-font'],
  };
  const { layout, paint } = scaledText(base, look);
  return { ...layer, metadata: { ...meta, [BASE_KEY]: base }, layout: { ...layer.layout, ...layout }, paint: { ...layer.paint, ...paint } };
}

/** What `applyTextScale` needs of a map. */
export interface TextScaleTarget {
  getLayersOrder(): string[];
  getLayer(id: string): { metadata?: unknown } | undefined;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
}

/** Draws every layer on `map` that was scaled by `scaleLayerText` with `look` instead, in place (no
 *  new style; a new font only loads its glyphs). False when the map has no layers yet (a style
 *  still loading), so nothing was changed. */
export function applyTextScale(map: TextScaleTarget, look: TextLook): boolean {
  const ids = map.getLayersOrder();
  for (const id of ids) {
    const base = (map.getLayer(id)?.metadata as Record<string, unknown> | undefined)?.[BASE_KEY] as TextBase | undefined;
    if (!base) continue;
    const { layout, paint } = scaledText(base, look);
    for (const [name, value] of Object.entries(layout)) map.setLayoutProperty(id, name, value);
    for (const [name, value] of Object.entries(paint)) map.setPaintProperty(id, name, value);
  }
  return ids.length > 0;
}
