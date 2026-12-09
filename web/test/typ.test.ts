import { describe, expect, test } from 'vitest';
import { ImgContainer } from '../src/img/container';
import { parseTyp } from '../src/img/typ';
import { bytesOf, concat } from './helpers/builders';
import { nodeSource } from './helpers/nodeSource';
import { DETAILED, hasRealData } from './helpers/paths';

type El = [number, number[]];

function makeTyp(points: El[] = [], lines: El[] = [], polygons: El[] = [], order: Array<[number, number]> = []): Uint8Array {
  const hdr = new Uint8Array(0x5b);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, 0x5b, true);
  hdr.set(bytesOf('GARMIN TYP'), 2);
  dv.setUint16(0x15, 1252, true);
  const body: number[] = [];
  const sections: Array<[number, number, Array<[number, number]>]> = [];
  for (const elements of [points, lines, polygons]) {
    const dataStart = body.length;
    const index: Array<[number, number]> = [];
    for (const [t16, data] of elements) {
      index.push([t16, body.length - dataStart]);
      body.push(...data);
    }
    sections.push([0x5b + dataStart, body.length - dataStart, index]);
  }
  const arrays: Array<[number, number, number]> = [];
  for (const [, , index] of sections) {
    const start = body.length;
    for (const [t16, off] of index) body.push(t16 & 0xff, t16 >> 8, off & 0xff, off >> 8);
    arrays.push([0x5b + start, 4, 4 * index.length]);
  }
  const orderStart = body.length;
  for (const [typ, mask] of order) body.push(typ, mask & 0xff, (mask >> 8) & 0xff, (mask >> 16) & 0xff, (mask >>> 24) & 0xff);
  arrays.push([0x5b + orderStart, 5, 5 * order.length]);
  sections.forEach(([off, len], i) => {
    dv.setUint32(0x17 + 8 * i, off, true);
    dv.setUint32(0x1b + 8 * i, len, true);
  });
  arrays.forEach(([off, mod, size], i) => {
    dv.setUint32(0x33 + 10 * i, off, true);
    dv.setUint16(0x37 + 10 * i, mod, true);
    dv.setUint32(0x39 + 10 * i, size, true);
  });
  return concat(hdr, new Uint8Array(body));
}

const px = (img: { width: number; data: Uint8Array }, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

describe('parseTyp', () => {
  test('polygon solid colour and draw order', () => {
    const typ = parseTyp(makeTyp([], [], [[0x50 << 5, [0x06, 0x30, 0x20, 0x10]]], [[0x50, 0], [0, 0], [0x3c, 0]]));
    expect(typ.polygons.get(0x50)).toEqual({ color: '#102030', pattern: null });
    expect([...typ.drawLevel]).toEqual([[0x50, 1], [0x3c, 2]]);
  });

  test('polygon pattern', () => {
    const typ = parseTyp(makeTyp([], [], [[0x4e << 5, [0x08, 0, 0, 255, 255, 255, 255, ...new Array(128).fill(0xff)]]]));
    const s = typ.polygons.get(0x4e)!;
    expect(s.color).toBe('#ff0000');
    expect([s.pattern!.width, s.pattern!.height]).toEqual([32, 32]);
    expect(px(s.pattern!, 5, 5)).toEqual([255, 0, 0, 255]);
  });

  test('line with border', () => {
    const line = parseTyp(makeTyp([], [[0x16 << 5, [0x00, 0x00, 0, 0, 255, 0, 0, 0, 3, 5]]])).lines.get(0x16);
    expect(line).toEqual({ color: '#ff0000', width: 3, borderColor: '#000000', borderWidth: 5, dash: null });
  });

  test('bitmap line becomes dash', () => {
    const line = parseTyp(makeTyp([], [[0x0a << 5, [(1 << 3) | 0x06, 0x00, 0, 0, 255, 0xff, 0x00, 0xff, 0x00]]])).lines.get(0x0a)!;
    expect([line.color, line.width, line.dash]).toEqual(['#ff0000', 1, [8, 8, 8, 8]]);
  });

  test('a bitmap line whose rows differ keeps its picture: ticks across a thin line', () => {
    // A power line (GPSmap.is 0x28): a tick at columns 8-9 above and below a continuous middle row.
    const tick = [0x00, 0x03, 0x00, 0x00];
    const line = parseTyp(makeTyp([], [[0x28 << 5, [(3 << 3) | 0x06, 0x00, 0x55, 0x55, 0x55, ...tick, 0xff, 0xff, 0xff, 0xff, ...tick]]])).lines.get(0x28)!;
    expect([line.color, line.width, line.dash]).toEqual(['#555555', 3, null]);
    const p = line.pattern!;
    expect([p.width, p.height]).toEqual([32, 3]);
    expect(px(p, 8, 0)).toEqual([0x55, 0x55, 0x55, 255]); // the tick
    expect(px(p, 9, 2)).toEqual([0x55, 0x55, 0x55, 255]);
    expect(px(p, 0, 1)).toEqual([0x55, 0x55, 0x55, 255]); // the line
    expect(px(p, 0, 0)[3]).toBe(0); // clear beside it
    expect(px(p, 10, 2)[3]).toBe(0);
  });

  test("a line picture's clear pixels take the day background when the colour scheme has one", () => {
    const line = parseTyp(makeTyp([], [[0x12 << 5, [(2 << 3) | 0x00, 0x00, 0, 0, 255, 0, 255, 0, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x0f, 0x0f, 0x0f]]])).lines.get(0x12)!;
    expect(px(line.pattern!, 0, 1)).toEqual([255, 0, 0, 255]);
    expect(px(line.pattern!, 4, 1)).toEqual([0, 255, 0, 255]);
  });

  test('a bitmap line whose rows are alike stays a dash, also with a clear row at its edge', () => {
    const dashed = [0xff, 0x00, 0xff, 0x00];
    const same = parseTyp(makeTyp([], [[0x0a << 5, [(2 << 3) | 0x06, 0x00, 0, 0, 255, ...dashed, ...dashed]]])).lines.get(0x0a)!;
    expect([same.width, same.dash, same.pattern]).toEqual([2, [4, 4, 4, 4], undefined]);
    // Freizeitkarte's 2-row dashes: the second row clear.
    const edge = parseTyp(makeTyp([], [[0x0a << 5, [(2 << 3) | 0x06, 0x00, 0, 0, 255, ...dashed, 0, 0, 0, 0]]])).lines.get(0x0a)!;
    expect([edge.width, edge.dash, edge.pattern]).toEqual([2, [4, 4, 4, 4], undefined]);
    // Two rails with a gap between them are a picture, not a solid bar.
    const rails = parseTyp(makeTyp([], [[0x0a << 5, [(3 << 3) | 0x06, 0x00, 0, 0, 255, ...dashed, 0, 0, 0, 0, ...dashed]]])).lines.get(0x0a)!;
    expect([rails.dash, rails.pattern?.height]).toEqual([null, 3]);
  });

  test('a bitmap line with no pixels set and no background is a label without a line', () => {
    // GPSmap.is styles 0x2a/0x2b (names along hillsides and valleys) like this.
    const line = parseTyp(makeTyp([], [[0x2a << 5, [(1 << 3) | 0x06, 0x04, 255, 255, 255, 0, 0, 0, 0]]])).lines.get(0x2a)!;
    expect(line.hidden).toBe(true);
  });

  test('a bitmap line with no pixels set but a background colour is a solid line in it', () => {
    const line = parseTyp(makeTyp([], [[0x0a << 5, [(1 << 3) | 0x00, 0x00, 0, 0, 255, 0, 255, 0, 0, 0, 0, 0]]])).lines.get(0x0a)!;
    expect([line.color, line.dash, line.hidden]).toEqual(['#00ff00', null, undefined]);
  });

  test('point bitmap with subtype', () => {
    const img = parseTyp(makeTyp([[(0x2f << 5) | 6, [0x01, 4, 1, 1, 0x00, 0x00, 0xff, 0x00, 0b1010]]])).points.get(0x2f06)!.image;
    expect([img.width, img.height]).toEqual([4, 1]);
    expect(px(img, 0, 0)).toEqual([0, 255, 0, 255]);
    expect(px(img, 1, 0)[3]).toBe(0);
  });
});

describe.skipIf(!hasRealData)('parseTyp on real data', () => {
  test('Detailed TYP', async () => {
    const src = await nodeSource(DETAILED);
    const img = await ImgContainer.open(src);
    const typ = parseTyp(await img.read(img.firstOfType('TYP')!));
    expect([typ.polygons.size, typ.lines.size, typ.points.size]).toEqual([36, 29, 14]);
    expect(typ.drawLevel.size).toBeGreaterThan(0);
    await src.close();
  });

  test('the power line (0x28) is a thin line with ticks across it, not a 5 px bar', async () => {
    const src = await nodeSource(DETAILED);
    const img = await ImgContainer.open(src);
    const power = parseTyp(await img.read(img.firstOfType('TYP')!)).lines.get(0x28)!;
    await src.close();
    const p = power.pattern!;
    expect([power.color, power.width, power.dash, p.width, p.height]).toEqual(['#555555', 5, null, 32, 5]);
    const rows = Array.from({ length: 5 }, (_, y) => Array.from({ length: 32 }, (_, x) => (px(p, x, y)[3] ? '#' : '.')).join(''));
    expect(rows).toEqual([
      '...............##...............',
      '................#...............',
      '################################',
      '................#...............',
      '...............##...............',
    ]);
  });
});
