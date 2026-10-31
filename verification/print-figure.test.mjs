import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { printFigureData } from '../lib/print-figure.mjs';

test('print drawings become a single high-resolution PNG without changing raster images', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><path d="M20 380L300 20L580 380Z" fill="none" stroke="black" stroke-width="2"/></svg>';
  const input = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const result = await printFigureData(input);
  assert.ok(result.startsWith('data:image/png;base64,'));
  const metadata = await sharp(Buffer.from(result.split(',')[1], 'base64')).metadata();
  assert.equal(metadata.width, 1800);
  assert.equal(metadata.height, 1200);
  assert.equal(await printFigureData(result), result);
});
