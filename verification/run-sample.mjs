import { writeFile, mkdir } from 'node:fs/promises';
import { analyze } from './analysis.mjs';
const [sample = '1', model = 'gpt-6-astra', effort = 'high'] = process.argv.slice(2);
if (!['1','2','3','4','5'].includes(sample)) throw new Error('Invalid sample');
const result = await analyze({ images: [`${sample}.jpg`], model, effort,
  note: sample === '1' || sample === '5' ? '仅分析上半页第9题三角比计算题，忽略下方第10题。' : '分析图片中的整道几何大题。',
  onProgress: console.log,
});
await mkdir('verification/results', { recursive: true });
const destination = `verification/results/sample-${sample}-${model}-${effort}.json`;
await writeFile(destination, JSON.stringify(result, null, 2));
console.log(destination);
console.log(JSON.stringify(result.analysis, null, 2));
