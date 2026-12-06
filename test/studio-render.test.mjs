import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { renderStudioFrame, STUDIO_SCENES } from '../services/provider/studio-render.mjs';

function decodedPng(bytes) {
  const png = Buffer.from(bytes);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  let offset = 8,
    width,
    height;
  const compressed = [];
  const chunks = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.deepEqual([...data.subarray(8)], [8, 2, 0, 0, 0]);
    }
    if (type === 'IDAT') compressed.push(data);
    chunks.push(type);
    offset += length + 12;
  }
  assert.equal(offset, png.length);
  assert.deepEqual(chunks, ['IHDR', 'IDAT', 'IEND']);
  const filtered = inflateSync(Buffer.concat(compressed));
  assert.equal(filtered.length, (width * 3 + 1) * height);
  const pixels = Buffer.alloc(width * 3 * height);
  for (let y = 0; y < height; y++) {
    const line = y * (width * 3 + 1);
    assert.equal(filtered[line], 1);
    for (let x = 0; x < width * 3; x++) {
      const target = y * width * 3 + x;
      pixels[target] = filtered[line + 1 + x] + (x >= 3 ? pixels[target - 3] : 0);
    }
  }
  return { width, height, pixels };
}

function visiblyChangedPixels(a, b) {
  let count = 0;
  for (let i = 0; i < a.length; i += 3) {
    const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (delta > 30) count++;
  }
  return count;
}

test('the three preview assets contain the actual procedural renders', async () => {
  for (const scene of STUDIO_SCENES) {
    const options = { scene, seed: 0, width: 640, height: 400 };
    const actual = decodedPng(await renderStudioFrame(options));
    const preview = decodedPng(
      await readFile(new URL('../apps/web/studio-' + scene + '.png', import.meta.url)),
    );
    assert.equal(actual.width, options.width);
    assert.equal(actual.height, options.height);
    assert.deepEqual(actual.pixels, preview.pixels);
  }
});

test('varying the seed moves visible geometry while repeated frames keep the same pixels', async () => {
  for (const scene of STUDIO_SCENES) {
    const options = { scene, seed: 0, width: 144, height: 90 };
    const first = decodedPng(await renderStudioFrame(options));
    const again = decodedPng(await renderStudioFrame(options));
    assert.deepEqual(first.pixels, again.pixels);
    const varied = decodedPng(await renderStudioFrame({ ...options, seed: 8 }));
    assert.ok(visiblyChangedPixels(first.pixels, varied.pixels) > options.width * options.height * 0.04, scene);
  }
});

test('both axes show distinct sides through full revolutions with a stationary backdrop', async () => {
  for (const scene of STUDIO_SCENES) {
    const width = 144, height = 90;
    const frame = async view => decodedPng(await renderStudioFrame({ scene, seed: 3, width, height, view })).pixels;
    const front = await frame();
    assert.deepEqual(await frame({ yaw: 360, pitch: -720 }), front);
    for (const [yaw, pitch] of [[90, 0], [180, 0], [0, 90], [0, 270]]) {
      const turned = await frame({ yaw, pitch });
      assert.ok(visiblyChangedPixels(front, turned) > width * height * 0.1, scene);
      assert.deepEqual(turned.subarray(0, width * 3), front.subarray(0, width * 3));
      assert.deepEqual(turned.subarray(-width * 3), front.subarray(-width * 3));
    }
    assert.deepEqual(await frame({ yaw: -30, pitch: -45 }), await frame({ yaw: 330, pitch: 315 }));
  }
});

test('render dimensions and seed are bounded before buffer allocation', async () => {
  for (const options of [
    { scene: 'other' },
    { seed: -1 },
    { seed: 65536 },
    { seed: '2' },
    { seed: 1.5 },
    { view: null },
    { view: { yaw: Infinity, pitch: 0 } },
    { view: { yaw: 0 } },
    { width: 0 },
    { width: 641 },
    { height: 401 },
    { height: 40.5 },
  ])
    await assert.rejects(renderStudioFrame(options), RangeError);
});
