import { describe, expect, test } from 'vitest';
import { ImgContainer } from '../src/img/container';
import { formatLabel, inMemory, LabelCache, LabelTable, roadLabel, shieldCode } from '../src/img/lbl';
import { decodeSubdivision, type Chunk, type RawObject } from '../src/img/rgn';
import { parseTre, subdivisionBounds } from '../src/img/tre';
import { bytesOf, concat } from './helpers/builders';
import { nodeSource } from './helpers/nodeSource';
import { GarminMap } from '../src/map/garminMap';
import { DETAILED, hasRealData } from './helpers/paths';

const cp1252 = new TextDecoder('windows-1252');

function makeLbl(strings: Uint8Array[], encoding = 9, poi = new Uint8Array(0)): Uint8Array {
  const hlen = 0xac;
  const h = new Uint8Array(hlen);
  const dv = new DataView(h.buffer);
  dv.setUint16(0, hlen, true);
  h.set(bytesOf('GARMIN LBL'), 2);
  const data = concat(new Uint8Array([0]), ...strings.map((s) => concat(s, new Uint8Array([0]))));
  dv.setUint32(0x15, hlen, true);
  dv.setUint32(0x19, data.length, true);
  h[0x1e] = encoding;
  dv.setUint32(0x57, hlen + data.length, true);
  dv.setUint32(0x5b, poi.length, true);
  dv.setUint16(0xaa, 1252, true);
  return concat(h, data, poi);
}

describe('formatLabel', () => {
  test('icelandic codepage', () => expect(formatLabel(new Uint8Array([0x47, 0xf6, 0x6e, 0x67, 0x75, 0x73, 0x6b, 0x61, 0x72, 0xf0]), cp1252)).toBe('Gönguskarð'));
  test('elevation suffix in feet becomes metres', () => expect(formatLabel(concat(bytesOf('HEKLA'), new Uint8Array([0x1f]), bytesOf('4892')), cp1252)).toBe('HEKLA 1491 m'));
  test('elevation followed by another separator', () =>
    expect(formatLabel(concat(bytesOf('A'), new Uint8Array([0x1f]), bytesOf('4892'), new Uint8Array([0x1b]), bytesOf('XYZ')), cp1252)).toBe('A 1491 m XYZ'));
  test('control bytes are dropped', () => expect(formatLabel(new Uint8Array([0x01, 0x41, 0x1b, 0x42]), cp1252)).toBe('A B'));
  test('a road number\'s shield code (~[0x06]431) is not part of the text', () => {
    const raw = concat(new Uint8Array([0x06]), bytesOf('431'));
    expect(formatLabel(raw, cp1252)).toBe('431');
    expect(shieldCode(raw)).toBe(6);
    expect(shieldCode(concat(new Uint8Array([0x03]), bytesOf('1')))).toBe(3);
    expect(shieldCode(bytesOf('431'))).toBe(0);
    expect(shieldCode(new Uint8Array([0x06]))).toBe(0); // a code with no number
  });
});

describe('roadLabel', () => {
  const plain = (...texts: string[]) => texts.map((text) => ({ text, shield: 0 }));
  test('GPSmap.is: the number has a shield code, the name is another label', () => {
    expect(roadLabel([{ text: '431', shield: 6 }, { text: 'HAFRAVATNSVEGUR', shield: 0 }])).toEqual({ name: 'HAFRAVATNSVEGUR', ref: '431' });
    expect(roadLabel([{ text: 'ELLIÐAVATNSVEGUR', shield: 0 }, { text: '410', shield: 6 }])).toEqual({ name: 'ELLIÐAVATNSVEGUR', ref: '410' });
    expect(roadLabel([{ text: 'F839', shield: 6 }, { text: 'LEIRDALSHEIÐARVEGUR', shield: 0 }])).toEqual({ name: 'LEIRDALSHEIÐARVEGUR', ref: 'F839' });
    expect(roadLabel([{ text: '626', shield: 6 }])).toEqual({ name: null, ref: '626' });
    expect(roadLabel(plain('SKAGABRAUT', 'GARÐSKAGAVEGUR'))).toEqual({ name: 'SKAGABRAUT', ref: null });
    expect(roadLabel([])).toEqual({ name: null, ref: null });
  });
  test('Freizeitkarte: the number is a plain label that looks like one', () => {
    expect(roadLabel(plain('Fjallabaksleið nyrðri', 'F208'))).toEqual({ name: 'Fjallabaksleið nyrðri', ref: 'F208' });
    expect(roadLabel(plain('Växjövägen', 'G 600', '600'))).toEqual({ name: 'Växjövägen', ref: 'G 600' });
    expect(roadLabel(plain('120', 'Amundshylte', 'Björkesjömåla'))).toEqual({ name: 'Amundshylte', ref: '120' });
    expect(roadLabel(plain('M 2137'))).toEqual({ name: null, ref: 'M 2137' });
    // A list of numbers: the first, so the shield stays short.
    expect(roadLabel(plain('27;29;120', '27', '29', '120'))).toEqual({ name: null, ref: '27' });
    expect(roadLabel(plain('Ringvejen', '15;E 45'))).toEqual({ name: 'Ringvejen', ref: '15' });
    expect(roadLabel(plain('Storgatan', 'M 1580.01'))).toEqual({ name: 'Storgatan', ref: null });
  });
});

const table = (lbl: Uint8Array, net: Uint8Array | null) => LabelTable.open(inMemory(lbl), net && inMemory(net));

describe('LabelTable', () => {
  test('lookup by offset and POI', async () => {
    const t = await table(makeLbl([bytesOf('Vatn'), bytesOf('Hraun')], 9, new Uint8Array([6, 0, 0])), null);
    expect(await t.text(1, 'lbl')).toBe('Vatn');
    expect(await t.text(6, 'lbl')).toBe('Hraun');
    expect(await t.text(0, 'lbl')).toBeNull();
    expect(await t.text(0, 'poi')).toBe('Hraun');
    expect(await t.text(5000, 'lbl')).toBeNull(); // past the end
  });

  test('NET label', async () => {
    const net = new Uint8Array(0x20 + 3);
    net.set(bytesOf('GARMIN NET'), 2);
    new DataView(net.buffer).setUint32(0x15, 0x20, true);
    net.set([1, 0, 0x80], 0x20);
    expect(await (await table(makeLbl([bytesOf('Hringvegur')]), net)).text(0, 'net')).toBe('Hringvegur');
  });

  test('all of a road\'s labels: its name and its number (Freizeitkarte gives the number second)', async () => {
    const net = new Uint8Array(0x20 + 9);
    net.set(bytesOf('GARMIN NET'), 2);
    new DataView(net.buffer).setUint32(0x15, 0x20, true);
    // Road 0: labels at offsets 1 and 15 (the last flagged with bit 23); road 6: one label.
    net.set([1, 0, 0, 15, 0, 0x80, 15, 0, 0x80], 0x20);
    const t = await table(makeLbl([bytesOf('Landmannaleid'), bytesOf('F208')]), net);
    expect(await t.roadTexts(0)).toEqual(['Landmannaleid', 'F208']);
    expect(await t.text(0, 'net')).toBe('Landmannaleid');
    expect(await t.roadTexts(6)).toEqual(['F208']);
    expect(await (await table(makeLbl([bytesOf('X')]), null)).roadTexts(0)).toEqual([]);
  });

  test('a label across a block boundary, and objects resolved in one batch', async () => {
    const t = await table(makeLbl([bytesOf('Vatn'), new Uint8Array(5000).fill(0xc1)]), null);
    const objs: RawObject[] = [1, 6, 0].map((label) => ({ kind: 'point', type: 0, label, labelSrc: 'lbl', xy: new Int32Array(2), text: undefined }));
    await t.resolve(objs);
    expect(objs.map((o) => o.text)).toEqual(['Vatn', 'Á'.repeat(5000), null]);
  });

  test('the shared cache is bounded', async () => {
    const cache = new LabelCache(2);
    const t = await LabelTable.open(inMemory(makeLbl([bytesOf('A'), bytesOf('B'), bytesOf('C')])), null, cache);
    for (const [off, text] of [[1, 'A'], [3, 'B'], [5, 'C']] as const) expect(await t.text(off, 'lbl')).toBe(text);
    expect(cache.get(1)).toBeUndefined(); // the oldest was dropped
    expect(cache.get(5)).toBe('C');
  });

  test('a road\'s name and number, looked up once', async () => {
    const net = new Uint8Array(0x20 + 6);
    net.set(bytesOf('GARMIN NET'), 2);
    new DataView(net.buffer).setUint32(0x15, 0x20, true);
    // Road 0: "~[0x06]431" at offset 1, the name at offset 6 (the last label, bit 23).
    net.set([1, 0, 0, 6, 0, 0x80], 0x20);
    const cache = new LabelCache();
    const t = await LabelTable.open(inMemory(makeLbl([concat(new Uint8Array([6]), bytesOf('431')), bytesOf('HAFRAVATNSVEGUR')])), inMemory(net), cache);
    const road = (): RawObject => ({ kind: 'line', type: 2, label: 0, labelSrc: 'net', xy: new Int32Array(4), text: undefined });
    const [a, b] = [road(), road()];
    await t.resolve([a], { roadLabels: true });
    expect(a.text).toBe('431'); // what search and directions read, as before
    expect(cache.get(2 * 0x400000)).toBe('431'); // read with the road's labels, cached as `lookup` does
    expect(a.road).toEqual({ name: 'HAFRAVATNSVEGUR', ref: '431' });
    await t.resolve([b], { roadLabels: true });
    expect(b.road).toBe(a.road); // from the cache
    const unasked = road();
    await t.resolve([unasked]);
    expect(unasked.road).toBeUndefined();
  });

  test('unsupported encoding', () => expect(table(makeLbl([bytesOf('X')], 6), null)).rejects.toThrow(/encoding 6/));
});

describe.skipIf(!hasRealData)('labels on real data', () => {
  test('names from tile 14057403', async () => {
    const src = await nodeSource(DETAILED);
    const img = await ImgContainer.open(src);
    const rgn = await img.read('14057403.RGN');
    const t = parseTre(await img.read('14057403.TRE'), rgn.subarray(0, 0x7d));
    const labels = await LabelTable.open(inMemory(await img.read('14057403.LBL')), inMemory(await img.read('14057403.NET')));
    const c: Chunk = { bytes: rgn, base: 0 };
    const names = new Set<string>();
    for (const sd of t.subdivisions.slice(938, 1400)) {
      const objs = decodeSubdivision({ main: c, ext: [c, c, c] }, sd, { sections: 0, badSections: 0 });
      await labels.resolve(objs);
      for (const o of objs) if (o.text) names.add(o.text);
    }
    expect(names.has('Gönguskarð')).toBe(true);
    expect(names.has('Drífandi')).toBe(true);
    await src.close();
  }, 120_000);

  test('a numbered road: its number from the label with the shield code, its name from the other', async () => {
    const src = await nodeSource(DETAILED);
    const map = await GarminMap.open(src);
    const bits = Math.max(...map.bands.keys());
    const roads = new Map<string, { text: string | null | undefined; road: unknown }>();
    // Hafravatnsvegur, east of Reykjavík: "~[0x06]431" and "HAFRAVATNSVEGUR"; the Ring Road's code is 0x03.
    const at = [-21.68 * 2 ** 24 / 360, 64.12 * 2 ** 24 / 360];
    for (const tile of map.tiles) {
      for (const sd of tile.byLevel.get(bits) ?? []) {
        const [w, s, e, n] = subdivisionBounds(sd);
        if (at[0] < w - 2000 || at[0] > e + 2000 || at[1] < s - 2000 || at[1] > n + 2000) continue;
        const objs = await map.decode(tile, sd, { labels: false });
        await map.withLabels(tile, objs, { roadLabels: true });
        for (const o of objs) if (o.road?.ref) roads.set(`${o.road.name}|${o.road.ref}`, { text: o.text, road: o.road });
      }
    }
    expect(roads.get('HAFRAVATNSVEGUR|431')).toEqual({ text: '431', road: { name: 'HAFRAVATNSVEGUR', ref: '431' } });
    expect(roads.get('VESTURLANDSVEGUR|1')?.road).toEqual({ name: 'VESTURLANDSVEGUR', ref: '1' });
    await src.close();
  }, 60_000);
});
