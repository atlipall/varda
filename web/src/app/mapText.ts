import type * as maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { applyTextScale, DEFAULT_MAP_TEXT, MAP_TEXT_SIZES, scaleLayerText, type MapTextSize } from '../style/textScale';
import { readChoice, writeChoice } from '../ui/settings';

/** The size of the map's text (Settings → Map text), kept on this device (not synced). */
const KEY = 'mapText';
const IDS = MAP_TEXT_SIZES.map((s) => s.id);

export const readMapText = (): MapTextSize => readChoice<MapTextSize>(KEY, IDS, DEFAULT_MAP_TEXT);
export const writeMapText = (size: MapTextSize): void => writeChoice(KEY, size);

/** In the Android app on a head unit's screen (`car-size`, startup.ts) every size is this much
 *  larger, like the controls: the map is read at arm's length there, and below Larger its names
 *  were too small in the car. */
const CAR_TEXT = 1.5;

const isCarSize = () => typeof document !== 'undefined' && document.body.classList.contains('car-size');

/** How much larger than written the map's text is drawn now. */
export function mapTextScale(size: MapTextSize = readMapText(), carSize = isCarSize()): number {
  return MAP_TEXT_SIZES.find((s) => s.id === size)!.scale * (carSize ? CAR_TEXT : 1);
}

/** One of the app's own symbol layers (route, pins, tracks, overlays), with its text at the size
 *  chosen, and kept able to change with it. */
export const withMapText = <L extends LayerSpecification>(layer: L): L => scaleLayerText(layer, mapTextScale());

/** A map's style built with its text at `builtAt`, at the size chosen now. */
export function styleAtMapText(style: StyleSpecification, builtAt: number): StyleSpecification {
  const scale = mapTextScale();
  return scale === builtAt ? style : { ...style, layers: style.layers.map((l) => scaleLayerText(l, scale)) };
}

/** The scale waiting for each map's style to load (one handler a map, however many taps). */
const waiting = new WeakMap<maplibregl.Map, number>();

/** Draws the map's text (every layer made by `buildStyle` or `withMapText`) at `size`, in place.
 *  Should the map be loading another style just then (it has no layers until it has), once that
 *  one has loaded. */
export function showMapText(map: maplibregl.Map, size: MapTextSize = readMapText()): void {
  const scale = mapTextScale(size);
  if (applyTextScale(map, scale)) return;
  if (!waiting.has(map)) {
    map.once('style.load', () => {
      const latest = waiting.get(map)!;
      waiting.delete(map);
      applyTextScale(map, latest);
    });
  }
  waiting.set(map, scale);
}

/** Settings' "Map text" row: one button a size in `group` (a radiogroup), the chosen one ticked;
 *  a tap keeps the choice on this device and redraws the map's text. */
export function mapTextChoice(group: HTMLElement, map: maplibregl.Map): void {
  let chosen = readMapText();
  const buttons = MAP_TEXT_SIZES.map((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.size = s.id;
    b.textContent = s.label;
    b.onclick = () => pick(s.id);
    return b;
  });
  const show = () => {
    for (const b of buttons) {
      const on = b.dataset.size === chosen;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  const pick = (size: MapTextSize) => {
    if (size === chosen) return;
    chosen = size;
    writeMapText(size);
    show();
    showMapText(map, size);
  };
  // Arrow keys move the choice, as in any group of radio buttons.
  group.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = Math.min(IDS.length - 1, Math.max(0, IDS.indexOf(chosen) + step));
    pick(IDS[i]);
    buttons[i].focus();
  });
  group.replaceChildren(...buttons);
  show();
}
