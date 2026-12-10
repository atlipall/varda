import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { emptyTyp } from '../src/img/typ';
import { buildStyle } from '../src/style/buildStyle';
import { applyTextScale, scaleLayerText, scaleValue } from '../src/style/textScale';
import { mapTextScale, readMapText, withMapText, writeMapText } from '../src/app/mapText';
import { storageName } from '../src/channel';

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
    const large = symbols(buildStyle(emptyTyp(), { ...OPTS, textScale: 1.5 }).style.layers);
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
    const once = scaleLayerText(layer, 1.5);
    const twice = scaleLayerText(once, 1.25) as unknown as Sym;
    expect(twice.layout!['text-size']).toBe(15);
    expect(twice.paint!['text-halo-width']).toBe(1.88);
    // Other layers are left alone.
    const line = { id: 'l', type: 'line', source: 's' } as LayerSpecification;
    expect(scaleLayerText(line, 2)).toBe(line);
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
    expect(applyTextScale(map, 1.25)).toBe(true);
    expect(layout).toHaveBeenCalledWith('line-labels', 'text-size', 13.75);
    expect(layout).toHaveBeenCalledWith('poi-icons', 'text-size', 12.5);
    expect(paint).toHaveBeenCalledWith('line-labels', 'text-halo-width', 1.5);
    expect(layout.mock.calls.map((c) => c[0]).sort()).toEqual(symbols(layers).map((l) => l.id).filter((id) => id !== 'other').sort());
    // A style still loading has no layers: nothing done, and the caller is told.
    expect(applyTextScale({ ...map, getLayersOrder: () => [] }, 1.5)).toBe(false);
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
