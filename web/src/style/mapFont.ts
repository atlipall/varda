/**
 * The fonts the map's names can be drawn in (Settings → Map font). Every style is written in Noto
 * Sans (`FONT_REGULAR`, and Noto Sans Italic for areas and water); the font chosen takes the place
 * of those two when the text is drawn (`scaleLayerText`), its upright face for the one and its
 * italic for the other.
 *
 * Roboto Medium and Open Sans Semibold are heavier than Noto Sans Regular, so they need less of a
 * white outline to stand out on hillshading and colour: theirs is two thirds as wide (0.8 px where
 * Noto Sans has 1.2). Glyphs (`fonts/<name>/<range>.pbf`): Noto Sans from the app's start; Roboto
 * from orangemug/font-glyphs, Open Sans from openmaptiles/fonts (all under the SIL Open Font
 * License). A font added here goes in public/sw.js's FONTS too (for the unbuilt app offline).
 */
export interface MapFont {
  id: MapFontId;
  label: string;
  /** Takes the place of Noto Sans Regular. */
  regular: string;
  /** Takes the place of Noto Sans Italic. */
  italic: string;
  /** The halo's width, as a share of the one written in the style. */
  halo: number;
}

export const WRITTEN_REGULAR = 'Noto Sans Regular';
export const WRITTEN_ITALIC = 'Noto Sans Italic';

export const MAP_FONTS = [
  { id: 'noto', label: 'Noto Sans', regular: WRITTEN_REGULAR, italic: WRITTEN_ITALIC, halo: 1 },
  { id: 'roboto', label: 'Roboto', regular: 'Roboto Medium', italic: 'Roboto Medium Italic', halo: 2 / 3 },
  { id: 'open-sans', label: 'Open Sans', regular: 'Open Sans Semibold', italic: 'Open Sans Semibold Italic', halo: 2 / 3 },
] as const;
export type MapFontId = 'noto' | 'roboto' | 'open-sans';
export const DEFAULT_MAP_FONT: MapFontId = 'noto';

export const mapFont = (id: MapFontId): MapFont => MAP_FONTS.find((f) => f.id === id) ?? MAP_FONTS[0];
/** The font the styles are written in. */
export const NOTO = mapFont(DEFAULT_MAP_FONT);

/** A layer's `text-font` as written, with Noto Sans swapped for `font`. Other values are kept. */
export function swapFont(written: unknown, font: MapFont): unknown {
  if (!Array.isArray(written)) return written;
  const swap: Record<string, string> = { [WRITTEN_REGULAR]: font.regular, [WRITTEN_ITALIC]: font.italic };
  return written.map((n) => swap[n] ?? n);
}
