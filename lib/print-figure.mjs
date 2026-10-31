import sharp from 'sharp';

// Keep editable drawings in storage; flatten only their printable representation.
export async function printFigureData(data) {
  const prefix = 'data:image/svg+xml;base64,';
  if (!data.startsWith(prefix)) return data;
  const png = await sharp(Buffer.from(data.slice(prefix.length), 'base64'), { density: 216 })
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}
