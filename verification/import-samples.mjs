import { readFileSync } from 'node:fs';
import { LocalStore } from './local-store.mjs';
const store = new LocalStore('data');
for (const [sample,model] of [['1','gpt-6-astra'],['4','gpt-5.6-sol']]) {
  const source = `verification/results/sample-${sample}-${model}-high.json`;
  const result = JSON.parse(readFileSync(source, 'utf8'));
  if (store.state.jobs.some(j => j.result?.turnId === result.turnId)) continue;
  const image = store.addImage(`${sample}.jpg`, readFileSync(`${sample}.jpg`));
  const job = store.addJob({ imageIds: [image.id], model, effort: 'high', note: sample === '1' ? '仅分析上半页第9题三角比计算题，忽略下方第10题。' : '分析图片中的整道几何大题。' });
  job.result = result; job.status = 'completed'; job.createdAt = result.analyzedAt; job.message = '真实样例分析，结果已保存';
  store.save();
  console.log(`Imported sample ${sample}`);
}
