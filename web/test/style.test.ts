import { describe, expect, test } from 'vitest';
import { ImgContainer } from '../src/img/container';
import { emptyTyp, parseTyp, type Typ } from '../src/img/typ';
import { buildStyle, ROAD_SHIELD } from '../src/style/buildStyle';
import { ROAD_REF_MIN_ZOOM, ROAD_REFS, styledLineTypes } from '../src/style/sourceLayers';
import { nodeSource } from './helpers/nodeSource';
import { DETAILED, hasRealData } from './helpers/paths';

const OPTS = { tiles: 'garmin://{z}/{x}/{y}', glyphs: 'http://x/fonts/{fontstack}/{range}.pbf' };
const img = (w: number, h: number) => ({ width: w, height: h, data: new Uint8Array(w * h * 4) });

describe('buildStyle', () => {
  test('layer order, sources, glyphs', () => {
    const typ: Typ = {
      ...emptyTyp(),
      polygons: new Map([[0x3c, { color: '#0000ff', pattern: null }], [0x50, { color: '#00ff00', pattern: null }]]),
      lines: new Map([[0x16, { color: '#ff0000', width: 3, borderColor: '#000000', borderWidth: 5, dash: null }]]),
      drawLevel: new Map([[0x50, 1], [0x3c, 2]]),
    };
    const { style } = buildStyle(typ, OPTS);
    const ids = style.layers.map((l) => l.id);
    expect(ids[0]).toBe('background');
    expect(ids.indexOf('pg-80')).toBeLessThan(ids.indexOf('pg-60'));
    expect(ids.indexOf('ln-22-casing')).toBeLessThan(ids.indexOf('ln-32'));
    expect(ids.indexOf('ln-32')).toBeLessThan(ids.indexOf('ln-22'));
    expect(ids).toContain('ln-other');
    expect(ids).not.toContain('hillshade');
    expect(style.sources.garmin).toEqual({ type: 'vector', tiles: [OPTS.tiles], minzoom: 4, maxzoom: 14 });
    expect(style.glyphs).toBe(OPTS.glyphs);
    const pg = style.layers.find((l) => l.id === 'pg-60') as { filter: unknown; paint: Record<string, unknown> };
    // Each area type has a layer of its own in the tiles (labels in another): no filter to test.
    expect(pg).toMatchObject({ 'source-layer': 'p60' });
    expect(pg.filter).toBeUndefined();
    expect(pg.paint['fill-color']).toBe('#0000ff');
  });

  test('patterns and icons become images', () => {
    const typ: Typ = { ...emptyTyp(), polygons: new Map([[0x4e, { color: '#010203', pattern: img(32, 32) }]]), points: new Map([[0x2f06, { image: img(8, 8) }]]) };
    const { style, images } = buildStyle(typ, OPTS);
    expect([...images.keys()].sort()).toEqual(['pg-78', 'pt-12038', ROAD_SHIELD]);
    const pg = style.layers.find((l) => l.id === 'pg-78') as { paint: Record<string, unknown> };
    expect(pg.paint['fill-pattern']).toBe('pg-78');
    const icons = style.layers.find((l) => l.id === 'poi-icons') as { filter: unknown };
    expect(icons.filter).toEqual(['in', ['get', 't'], ['literal', [0x2f06]]]);
  });

  test('a line with a picture is drawn with it, as wide as the picture', () => {
    const typ: Typ = { ...emptyTyp(), lines: new Map([
      [0x28, { color: '#555555', width: 5, borderColor: null, borderWidth: 0, dash: null, pattern: img(32, 5) }],
      [0x1c, { color: '#ff05b5', width: 1, borderColor: null, borderWidth: 0, dash: [4, 4] }],
    ]) };
    const { style, images } = buildStyle(typ, OPTS);
    expect(images.get('ln-40')).toBe(typ.lines.get(0x28)!.pattern);
    expect(images.has('ln-28')).toBe(false);
    const layer = (id: string) => style.layers.find((l) => l.id === id) as { layout: Record<string, unknown>; paint: Record<string, unknown> };
    expect(layer('ln-40').paint).toEqual({ 'line-pattern': 'ln-40', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 14, 5] });
    expect(layer('ln-40').layout).toEqual({ 'line-join': 'round', 'line-cap': 'butt' });
    expect(layer('ln-28').paint).toMatchObject({ 'line-color': '#ff05b5', 'line-dasharray': [4, 4] });
  });

  test('fallbacks: skip 0x4a/0x4b, keep known defaults', () => {
    const ids = buildStyle(emptyTyp(), OPTS).style.layers.map((l) => l.id);
    expect(ids).not.toContain('pg-74');
    expect(ids).not.toContain('pg-75');
    expect(ids).toContain('pg-80');
    expect(ids).toContain('ln-1');
  });

  test('round ends and joins only from the zoom where a line is drawn 3 px wide; a casing follows its line', () => {
    const typ: Typ = {
      ...emptyTyp(),
      lines: new Map([
        [0x10107, { color: '#888888', width: 1, borderColor: null, borderWidth: 0, dash: null }], // never 3 px
        [0x04, { color: '#ffff00', width: 5, borderColor: null, borderWidth: 0, dash: null }], // 2 px at zoom 8, 3 px at zoom 10
        [0x01, { color: '#ff0000', width: 8, borderColor: null, borderWidth: 0, dash: null }], // 3.2 px at zoom 8 already
        [0x16, { color: '#ffffff', width: 2, borderColor: '#000000', borderWidth: 5, dash: null }], // by its casing's width
        [0x1f, { color: '#0000ff', width: 8, borderColor: null, borderWidth: 0, dash: [4, 2] }], // dashed: flat ends
      ]),
    };
    const layout = (id: string) => (buildStyle(typ, OPTS).style.layers.find((l) => l.id === id) as { layout: Record<string, unknown> }).layout;
    const from10 = (flat: string) => ['step', ['zoom'], flat, 10, 'round'];
    expect(layout(`ln-${0x10107}`)).toEqual({ 'line-join': 'miter', 'line-cap': 'butt' });
    expect(layout('ln-4')).toEqual({ 'line-join': from10('miter'), 'line-cap': from10('butt') });
    expect(layout('ln-1')).toEqual({ 'line-join': 'round', 'line-cap': 'round' });
    expect(layout('ln-22')).toEqual(layout('ln-22-casing')); // one layout: MapLibre builds the line once for both
    expect(layout('ln-22')).toEqual({ 'line-join': from10('miter'), 'line-cap': from10('butt') });
    expect(layout('ln-31')).toEqual({ 'line-join': 'round', 'line-cap': 'butt' });
  });

  test('street and river names are placed before points (MapLibre places the last layer first)', () => {
    const ids = buildStyle(emptyTyp(), OPTS).style.layers.map((l) => l.id);
    expect(ids.indexOf('line-labels')).toBeGreaterThan(ids.indexOf('poi-icons'));
    expect(ids.indexOf('line-labels')).toBeGreaterThan(ids.indexOf('poi-dot-labels'));
    expect(ids[ids.length - 1]).toBe('line-labels');
  });

  test('road numbers in a box stretched round them, along the roads, upright, placed after the street names', () => {
    const { style, images } = buildStyle(emptyTyp(), OPTS);
    const ids = style.layers.map((l) => l.id);
    const shields = style.layers.find((l) => l.id === 'road-shields') as unknown as { 'source-layer': string; minzoom: number; layout: Record<string, unknown> };
    expect(shields['source-layer']).toBe(ROAD_REFS);
    expect(shields.minzoom).toBe(ROAD_REF_MIN_ZOOM);
    expect(ROAD_REF_MIN_ZOOM).toBe(7); // where the tiles have the roads' own level
    expect(shields.layout).toMatchObject({
      'symbol-placement': 'line', 'text-field': ['get', 'ref'], 'icon-image': ROAD_SHIELD, 'icon-text-fit': 'both',
      'text-rotation-alignment': 'viewport', 'icon-rotation-alignment': 'viewport',
    });
    // Before the street names (placed first) and after the points (placed after both).
    expect(ids.indexOf('road-shields')).toBe(ids.indexOf('line-labels') - 1);
    expect(ids.indexOf('road-shields')).toBeGreaterThan(ids.indexOf('poi-icons'));
    // The image: white inside, a dark border, transparent corners; it stretches between the corners.
    const img = images.get(ROAD_SHIELD)!;
    const px = (x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
    expect(img.data.length).toBe(img.width * img.height * 4);
    expect(px(img.width / 2, img.height / 2)).toEqual([255, 255, 255, 255]);
    expect(px(img.width / 2, 0)).toEqual([51, 51, 51, 255]);
    expect(px(0, 0)[3]).toBe(0);
    const { stretchX, stretchY, content, pixelRatio } = img.options!;
    expect(pixelRatio).toBe(2);
    for (const [a, b] of [...stretchX!, ...stretchY!]) expect(0 < a && a < b && b < img.width).toBe(true);
    expect(content![0]).toBeGreaterThan(1);
    expect(content![2]).toBeLessThan(img.width - 1);
  });

  test('a hidden line type is not drawn, but its names are', () => {
    const typ: Typ = { ...emptyTyp(), lines: new Map([[0x2a, { color: '#ffffff', width: 1, borderColor: null, borderWidth: 0, dash: null, hidden: true }]]) };
    const { style } = buildStyle(typ, OPTS);
    const ids = style.layers.map((l) => l.id);
    expect(ids).not.toContain('ln-42');
    // Not caught by the catch-all for types without a style either: the tiles keep it in its own layer.
    expect(styledLineTypes(typ).has(0x2a)).toBe(true);
    const labels = style.layers.find((l) => l.id === 'line-labels') as { filter: unknown; 'source-layer': string };
    expect(labels['source-layer']).toBe('line-names');
    expect(labels.filter).toBeUndefined();
  });

  test('line layers: their own source layer, contours sharing one', () => {
    const { style } = buildStyle(emptyTyp(), OPTS);
    const layer = (id: string) => style.layers.find((l) => l.id === id) as { 'source-layer': string; filter?: unknown };
    expect(layer('ln-1')).toMatchObject({ 'source-layer': 'l1' });
    expect(layer('ln-1').filter).toBeUndefined();
    expect(layer('ln-other')).toMatchObject({ 'source-layer': 'l-other' });
    expect(layer('ln-other').filter).toBeUndefined();
    expect(layer('ln-32')).toEqual(expect.objectContaining({ 'source-layer': 'contours', filter: ['==', ['get', 't'], 0x20] }));
    expect(layer('contour-labels')).toEqual(expect.objectContaining({ 'source-layer': 'contours', filter: ['has', 'name'] }));
    expect(layer('pg-labels')).toMatchObject({ 'source-layer': 'area-labels' });
    // Only contours and points are still filtered.
    const filtered = style.layers.filter((l) => 'filter' in l && l.filter !== undefined).map((l) => l.id);
    expect(filtered.every((id) => /^(ln-3[2-7]|contour-labels|poi-)/.test(id))).toBe(true);
    expect(layer('road-shields').filter).toBeUndefined();
  });

  test('hillshade when a dem source is given', () => {
    const { style } = buildStyle(emptyTyp(), { ...OPTS, dem: 'dem://{z}/{x}/{y}', demBounds: [-25, 63, -13, 67] });
    const ids = style.layers.map((l) => l.id);
    const lastFill = Math.max(...ids.map((id, i) => (id.startsWith('pg-') && id !== 'pg-labels' ? i : -1)));
    expect(ids.indexOf('hillshade')).toBe(lastFill + 1);
    expect(ids.indexOf('hillshade')).toBeLessThan(ids.indexOf('ln-other'));
    expect(style.sources.dem).toEqual({
      type: 'raster-dem', tiles: ['dem://{z}/{x}/{y}'], tileSize: 512, minzoom: 4, maxzoom: 10, encoding: 'mapbox', bounds: [-25, 63, -13, 67],
    });
  });
});

describe.skipIf(!hasRealData)('buildStyle on real data', () => {
  test("the Detailed map's power line (0x28) is drawn with its picture; its dashed lines stay dashes", async () => {
    const src = await nodeSource(DETAILED);
    const img = await ImgContainer.open(src);
    const typ = parseTyp(await img.read(img.firstOfType('TYP')!));
    await src.close();
    const { style, images } = buildStyle(typ, OPTS);
    const paint = (id: string) => (style.layers.find((l) => l.id === id) as { paint: Record<string, unknown> }).paint;
    expect(paint(`ln-${0x28}`)['line-pattern']).toBe(`ln-${0x28}`);
    expect(paint(`ln-${0x28}`)['line-color']).toBeUndefined();
    expect([images.get(`ln-${0x28}`)!.width, images.get(`ln-${0x28}`)!.height]).toEqual([32, 5]);
    expect(paint(`ln-${0x1c}`)).toMatchObject({ 'line-color': '#ff05b5', 'line-dasharray': [4, 4, 4, 4, 4, 4, 4, 4] });
  });
});
