import sharp from 'sharp';

export async function compactPhoto(bytes) {
  const source = sharp(bytes, { limitInputPixels: 80_000_000 });
  const meta = await source.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages || 1) > 1) throw new Error('请选择单帧 JPG、PNG 或 WebP 图片');
  const output = await source.rotate().flatten({ background: '#ffffff' })
    .resize({ width: 2600, height: 2600, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  return output;
}
