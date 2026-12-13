import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { emptyTyp } from '../src/img/typ';
import { buildStyle } from '../src/style/buildStyle';
import { applyTextScale, scaleLayerText, scaleValue } from '../src/style/textScale';
import { currentTextLook, mapTextScale, readMapFont, readMapText, styleAtMapText, withMapText, writeMapFont, writeMapText } from '../src/app/mapText';
import { mapFont, NOTO, type MapFont } from '../src/style/mapFont';
import { storageName } from '../src/channel';

/** Text drawn `scale` times as large as written, in `font`. */
const at = (scale: number, font: MapFont = NOTO) => ({ scale, font });
const OPTS = { tiles: 'garmin://{z}/{x}/{y}', glyphs: 'http://x/fonts/{fontstack}/{range}.pbf' };
type Sym = { id: string; type: string; layout?: Record<string, unknown>; paint?: Record<string, unknown> };
const symbols = (layers: LayerSpecification[]) => layers.filter((l) => l.type === 'symbol') as unknown as Sym[];

describe('scaling the map text', () => {
  test('numbers are multiplied; zoom curves have their outputs scaled; other expressions are wrapped', () => {
    expect(scaleValue(10, 1.5)).toBe(15);
    expect(scaleValue(11, 0.85)).toBe(9.35);
    expect(scaleValue(10, 1)).toBe(10);
    expect(scaleValue(['interpolate', ['linear'], ['zoom'], 8, 10, 14, 12], 1.5)).toEqual(['interpolate', ['linear'], ['zoom'], 8, 15, 14, 18]);
    expect(scaleValue(['step', ['zoom'], 10, 12, 14], 1.5)).toEqual(['step', ['zoom'], 15, 12, 21]);
    expect(scaleValue(['get', 'size'], 1.25)).toEqual(['*', 1.25, ['get', 'size']]);
  });

  test('buildStyle draws every symbol layer\'s text and halo at the scale given', () => {
    const plain = symbols(buildStyle(emptyTyp(), OPTS).style.layers);
    const large = symbols(buildStyle(emptyTyp(), { ...OPTS, text: at(1.5) }).style.layers);
    expect(plain.length).toBeGreaterThanOrEqual(5);
    expect(large.map((l) => l.id)).toEqual(plain.map((l) => l.id));
    for (const [i, l] of large.entries()) {
      const base = plain[i];
      expect(typeof base.layout?.['text-size'], l.id).toBe('number');
      expect(l.layout?.['text-size'], l.id).toBeCloseTo((base.layout!['text-size'] as number) * 1.5);
      // A road shield's number sits in its box and has no halo.
      const halo = base.paint?.['text-halo-width'] as number | undefined;
      expect(l.paint?.['text-halo-width'], l.id).toEqual(halo === undefined ? undefined : expect.closeTo(halo * 1.5));
      // The wrap width is in ems: it grows with the text by itself.
      expect(l.layout?.['text-max-width']).toEqual(base.layout?.['text-max-width']);
    }
    // The default scale changes nothing.
    expect(plain.find((l) => l.id === 'line-labels')!.layout!['text-size']).toBe(11);
  });

  test('scaling again starts from the size as written, not the one drawn', () => {
    const layer = { id: 'x', type: 'symbol', source: 's', layout: { 'text-size': 12 }, paint: { 'text-halo-width': 1.5 } } as LayerSpecification;
    const once = scaleLayerText(layer, at(1.5));
    const twice = scaleLayerText(once, at(1.25)) as unknown as Sym;
    expect(twice.layout!['text-size']).toBe(15);
    expect(twice.paint!['text-halo-width']).toBe(1.88);
    // Other layers are left alone.
    const line = { id: 'l', type: 'line', source: 's' } as LayerSpecification;
    expect(scaleLayerText(line, at(2))).toBe(line);
  });

  test('applyTextScale changes the symbol layers on a map in place', () => {
    const layers = [
      ...buildStyle(emptyTyp(), OPTS).style.layers,
      // An app layer added without the scale: left alone (it has no size as written to go by).
      { id: 'other', type: 'symbol', source: 's', layout: { 'text-size': 12 } } as LayerSpecification,
    ];
    const layout = vi.fn();
    const paint = vi.fn();
    const map = { getLayersOrder: () => layers.map((l) => l.id), getLayer: (id: string) => layers.find((l) => l.id === id), setLayoutProperty: layout, setPaintProperty: paint };
    expect(applyTextScale(map, at(1.25))).toBe(true);
    expect(layout).toHaveBeenCalledWith('line-labels', 'text-size', 13.75);
    expect(layout).toHaveBeenCalledWith('poi-icons', 'text-size', 12.5);
    expect(paint).toHaveBeenCalledWith('line-labels', 'text-halo-width', 1.5);
    expect([...new Set(layout.mock.calls.map((c) => c[0]))].sort()).toEqual(symbols(layers).map((l) => l.id).filter((id) => id !== 'other').sort());
    // A style still loading has no layers: nothing done, and the caller is told.
    expect(applyTextScale({ ...map, getLayersOrder: () => [] }, at(1.5))).toBe(false);
  });
});

describe('the Map text setting', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  test('Normal by default, and when the stored value is unknown', () => {
    expect(readMapText()).toBe('normal');
    expect(mapTextScale()).toBe(1);
    store.set(storageName('mapText'), 'huge');
    expect(readMapText()).toBe('normal');
  });

  test('kept on this device under the channel\'s name; app layers follow it', () => {
    writeMapText('larger');
    expect(store.get(storageName('mapText'))).toBe('larger');
    expect(readMapText()).toBe('larger');
    expect(mapTextScale()).toBe(1.5);
    expect(mapTextScale('small')).toBe(0.85);
    expect(mapTextScale('large')).toBe(1.25);
    // On a head unit (car-sized controls) every size is half as big again: Normal there is
    // the phone's Larger.
    expect(mapTextScale('normal', true)).toBe(1.5);
    expect(mapTextScale('larger', true)).toBe(2.25);
    expect(mapTextScale('small', true)).toBeCloseTo(1.275);
    const pins = withMapText({ id: 'p', type: 'symbol', source: 's', layout: { 'text-size': 12 } } as LayerSpecification) as unknown as Sym;
    expect(pins.layout!['text-size']).toBe(18);
  });

  test('without storage (private mode): Normal, and choosing does not throw', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } });
    expect(readMapText()).toBe('normal');
    expect(() => writeMapText('large')).not.toThrow();
  });
});

describe('the Map font setting', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  test('Noto Sans by default, and when the stored value is unknown', () => {
    expect(readMapFont()).toBe('noto');
    store.set(storageName('mapFont'), 'comic-sans');
    expect(readMapFont()).toBe('noto');
    expect(currentTextLook().font.regular).toBe('Noto Sans Regular');
  });

  test('buildStyle draws the names in the font given, italics in its italic, with a narrower halo', () => {
    const plain = symbols(buildStyle(emptyTyp(), OPTS).style.layers);
    const roboto = symbols(buildStyle(emptyTyp(), { ...OPTS, text: at(1, mapFont('roboto')) }).style.layers);
    expect(roboto.map((l) => l.id)).toEqual(plain.map((l) => l.id));
    const fonts = new Set<string>();
    for (const [i, l] of roboto.entries()) {
      const base = plain[i];
      const written = base.layout!['text-font'] as string[];
      const drawn = l.layout!['text-font'] as string[];
      drawn.forEach((f) => fonts.add(f));
      expect(drawn, l.id).toEqual(written.map((f) => (f === 'Noto Sans Italic' ? 'Roboto Medium Italic' : 'Roboto Medium')));
      expect(l.layout!['text-size'], l.id).toEqual(base.layout!['text-size']);
      const halo = base.paint?.['text-halo-width'] as number | undefined;
      expect(l.paint?.['text-halo-width'], l.id).toEqual(halo === undefined ? undefined : expect.closeTo((halo * 2) / 3));
    }
    expect([...fonts].sort()).toEqual(['Roboto Medium', 'Roboto Medium Italic']);
    expect(roboto.find((l) => l.id === 'line-labels')!.paint!['text-halo-width']).toBe(0.8);
  });

  test('size and font together; changing the font again starts from the font as written', () => {
    const layer = { id: 'x', type: 'symbol', source: 's', layout: { 'text-size': 12, 'text-font': ['Noto Sans Italic'] }, paint: { 'text-halo-width': 1.5 } } as LayerSpecification;
    const open = scaleLayerText(layer, at(1.5, mapFont('open-sans'))) as unknown as Sym;
    expect(open.layout).toMatchObject({ 'text-size': 18, 'text-font': ['Open Sans Semibold Italic'] });
    expect(open.paint!['text-halo-width']).toBe(1.5);
    const back = scaleLayerText(open as unknown as LayerSpecification, at(1)) as unknown as Sym;
    expect(back.layout).toMatchObject({ 'text-size': 12, 'text-font': ['Noto Sans Italic'] });
    expect(back.paint!['text-halo-width']).toBe(1.5);
  });

  test('applyTextScale swaps the font in place', () => {
    const layers = buildStyle(emptyTyp(), OPTS).style.layers;
    const layout = vi.fn();
    const paint = vi.fn();
    const map = { getLayersOrder: () => layers.map((l) => l.id), getLayer: (id: string) => layers.find((l) => l.id === id), setLayoutProperty: layout, setPaintProperty: paint };
    applyTextScale(map, at(1, mapFont('open-sans')));
    expect(layout).toHaveBeenCalledWith('line-labels', 'text-font', ['Open Sans Semibold']);
    expect(layout).toHaveBeenCalledWith('pg-labels', 'text-font', ['Open Sans Semibold Italic']);
    expect(paint).toHaveBeenCalledWith('line-labels', 'text-halo-width', 0.8);
  });

  test('kept on this device; app layers and a map opened earlier follow it', () => {
    writeMapFont('open-sans');
    expect(store.get(storageName('mapFont'))).toBe('open-sans');
    const pins = withMapText({ id: 'p', type: 'symbol', source: 's', layout: { 'text-font': ['Noto Sans Regular'] } } as LayerSpecification) as unknown as Sym;
    expect(pins.layout!['text-font']).toEqual(['Open Sans Semibold']);
    // A map whose style was built in Noto Sans, shown after the font was changed.
    const style = buildStyle(emptyTyp(), OPTS).style;
    const shown = symbols(styleAtMapText(style, at(1)).layers);
    expect(shown.find((l) => l.id === 'line-labels')!.layout!['text-font']).toEqual(['Open Sans Semibold']);
    // Built in the font chosen: kept as it is.
    expect(styleAtMapText(style, at(1, mapFont('open-sans')))).toBe(style);
  });
});
