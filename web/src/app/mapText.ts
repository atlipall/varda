import type * as maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { DEFAULT_MAP_FONT, MAP_FONTS, mapFont, type MapFontId } from '../style/mapFont';
import { applyTextScale, DEFAULT_MAP_TEXT, MAP_TEXT_SIZES, scaleLayerText, type MapTextSize, type TextLook } from '../style/textScale';
import { readChoice, writeChoice } from '../ui/settings';

/** The size of the map's text (Settings → Map text), kept on this device (not synced). */
const KEY = 'mapText';
const IDS = MAP_TEXT_SIZES.map((s) => s.id);

export const readMapText = (): MapTextSize => readChoice<MapTextSize>(KEY, IDS, DEFAULT_MAP_TEXT);
export const writeMapText = (size: MapTextSize): void => writeChoice(KEY, size);

/** The font of the map's text (Settings → Map font), kept on this device (not synced). */
const FONT_KEY = 'mapFont';
const FONT_IDS = MAP_FONTS.map((f) => f.id);

export const readMapFont = (): MapFontId => readChoice<MapFontId>(FONT_KEY, FONT_IDS, DEFAULT_MAP_FONT);
export const writeMapFont = (id: MapFontId): void => writeChoice(FONT_KEY, id);

/** In the Android app on a head unit's screen (`car-size`, startup.ts) every size is this much
 *  larger, like the controls: the map is read at arm's length there, and below Larger its names
 *  were too small in the car. */
const CAR_TEXT = 1.5;

const isCarSize = () => typeof document !== 'undefined' && document.body.classList.contains('car-size');

/** How much larger than written the map's text is drawn now. */
export function mapTextScale(size: MapTextSize = readMapText(), carSize = isCarSize()): number {
  return MAP_TEXT_SIZES.find((s) => s.id === size)!.scale * (carSize ? CAR_TEXT : 1);
}

/** How the map's text is drawn now: the size and font chosen. */
export const currentTextLook = (): TextLook => ({ scale: mapTextScale(), font: mapFont(readMapFont()) });

/** One of the app's own symbol layers (route, pins, tracks, overlays), with its text at the size
 *  and in the font chosen, and kept able to change with them. */
export const withMapText = <L extends LayerSpecification>(layer: L): L => scaleLayerText(layer, currentTextLook());

/** A map's style built with its text drawn as `built`, drawn as chosen now. */
export function styleAtMapText(style: StyleSpecification, built: TextLook): StyleSpecification {
  const look = currentTextLook();
  return look.scale === built.scale && look.font === built.font ? style : { ...style, layers: style.layers.map((l) => scaleLayerText(l, look)) };
}

/** The look waiting for each map's style to load (one handler a map, however many taps). */
const waiting = new WeakMap<maplibregl.Map, TextLook>();

/** Draws the map's text (every layer made by `buildStyle` or `withMapText`) as chosen now, in
 *  place. Should the map be loading another style just then (it has no layers until it has), once
 *  that one has loaded. */
export function showMapText(map: maplibregl.Map): void {
  const look = currentTextLook();
  if (applyTextScale(map, look)) return;
  if (!waiting.has(map)) {
    map.once('style.load', () => {
      const latest = waiting.get(map)!;
      waiting.delete(map);
      applyTextScale(map, latest);
    });
  }
  waiting.set(map, look);
}

/** Settings' "Map text" row: one button a size in `group` (a radiogroup), the chosen one ticked;
 *  a tap keeps the choice on this device and redraws the map's text. */
export function mapTextChoice(group: HTMLElement, map: maplibregl.Map): void {
  radioRow(group, MAP_TEXT_SIZES, 'size', readMapText(), (size) => {
    writeMapText(size);
    showMapText(map);
  });
}

/** Settings' "Map font" row, like Map text's: one button a font. */
export function mapFontChoice(group: HTMLElement, map: maplibregl.Map): void {
  radioRow(group, MAP_FONTS, 'font', readMapFont(), (id) => {
    writeMapFont(id);
    showMapText(map);
  });
}

/** A segmented choice in `group` (a radiogroup): one button an option (`data-<key>` its id), the
 *  chosen one ticked; `pick` is told of a new choice. */
function radioRow<T extends string>(group: HTMLElement, options: readonly { id: T; label: string }[], key: string, initial: T, pick: (id: T) => void): void {
  let chosen = initial;
  const ids = options.map((o) => o.id);
  const buttons = options.map((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset[key] = o.id;
    b.textContent = o.label;
    b.onclick = () => choose(o.id);
    return b;
  });
  const show = () => {
    for (const [i, b] of buttons.entries()) {
      const on = ids[i] === chosen;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  const choose = (id: T) => {
    if (id === chosen) return;
    chosen = id;
    show();
    pick(id);
  };
  // Arrow keys move the choice, as in any group of radio buttons.
  group.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = Math.min(ids.length - 1, Math.max(0, ids.indexOf(chosen) + step));
    choose(ids[i]);
    buttons[i].focus();
  });
  group.replaceChildren(...buttons);
  show();
}
