import { describe, expect, test } from 'vitest';
import type { ImageOptions, RgbaImage } from '../src/img/typ';
import { preloadImages } from '../src/ui/images';

const img = (n: number): RgbaImage => ({ width: 1, height: 1, data: new Uint8Array([n, n, n, 255]) });

class FakeMap {
  readonly added: string[] = [];
  readonly options = new Map<string, ImageOptions | undefined>();
  private readonly present = new Set<string>();

  constructor(preexisting: string[] = []) {
    for (const id of preexisting) this.present.add(id);
  }

  hasImage(id: string): boolean {
    return this.present.has(id);
  }

  addImage(id: string, _image: RgbaImage, options?: ImageOptions): void {
    this.added.push(id);
    this.options.set(id, options);
    this.present.add(id);
  }
}

describe('preloadImages', () => {
  test('adds every image the map does not already have', () => {
    const map = new FakeMap();
    const images = new Map([['pt-1', img(1)], ['pg-2', img(2)], ['pt-3', img(3)]]);
    preloadImages(map, images);
    expect(map.added.sort()).toEqual(['pg-2', 'pt-1', 'pt-3']);
    for (const id of images.keys()) expect(map.hasImage(id)).toBe(true);
  });

  test('skips images already registered on the map', () => {
    const map = new FakeMap(['pt-1']);
    const images = new Map([['pt-1', img(1)], ['pt-2', img(2)]]);
    preloadImages(map, images);
    expect(map.added).toEqual(['pt-2']);
  });

  test('an image is added with its options (the road shield stretches round its number)', () => {
    const map = new FakeMap();
    const options = { pixelRatio: 2, stretchX: [[5, 19]] as Array<[number, number]>, content: [3, 3, 21, 21] as [number, number, number, number] };
    preloadImages(map, new Map([['pt-1', img(1)], ['shield', { ...img(2), options }]]));
    expect(map.options.get('shield')).toEqual(options);
    expect(map.options.get('pt-1')).toBeUndefined();
  });

  test('empty images map adds nothing', () => {
    const map = new FakeMap();
    preloadImages(map, new Map());
    expect(map.added).toEqual([]);
  });
});
