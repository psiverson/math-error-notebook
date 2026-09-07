import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore, checkLocalRequest } from './local-store.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'math-errors-test-'));
const bytes = readFileSync('1.jpg');
const store = new LocalStore(root);
let restarted;
test('同源校验使用浏览器Host，兼容框架内部localhost归一化，同时拒绝外站来源', () => {
  const request = new Request('http://localhost:3210/api/workbench', { headers: { Host: '127.0.0.1:3210', Origin: 'http://127.0.0.1:3210' } });
  assert.doesNotThrow(() => checkLocalRequest(request));
  assert.throws(() => checkLocalRequest(new Request(request, { headers: { Host: '127.0.0.1:3210', Origin: 'https://example.com' } })), /来源/);
  assert.throws(() => checkLocalRequest(new Request(request, { headers: { Host: 'example.com:3210' } })), /本机/);
});
test('删除误上传项不改变源文件，删除后不能用于分析，同一文件可以重新上传', () => {
  const original = path.join(root, 'source.jpg');
  writeFileSync(original, bytes);
  const uploaded = store.addImage('1.jpg', readFileSync(original));
  const uploadedPath = store.imagePath(uploaded.id);
  assert.ok(existsSync(uploadedPath));
  store.deleteImage(uploaded.id);
  assert.ok(!existsSync(uploadedPath));
  assert.deepEqual(readFileSync(original), bytes);
  assert.throws(() => store.addJob({ imageIds: [uploaded.id], model: 'm', effort: 'high', note: '' }), /不存在/);
  const again = store.addImage('1.jpg', bytes);
  assert.notEqual(again.id, uploaded.id);
});
test('拒绝空图片列表、伪造图片与路径越界', () => {
  assert.throws(() => store.addJob({ imageIds: [], model: 'm', effort: 'high', note: '' }), /1至5/);
  assert.throws(() => store.addImage('bad.jpg', Buffer.from('not an image')), /有效/);
  assert.throws(() => store.deleteImage('../source.jpg'), /编号无效/);
  assert.throws(() => store.getImage('C:/Windows/win.ini'), /编号无效/);
});
test('用于历史分析的图保留；重启后结果与原图关联仍在，未完任务标中断', () => {
  const uploaded = store.addImage('4.jpg', bytes);
  const job = store.addJob({ imageIds: [uploaded.id], model: 'm', effort: 'high', note: '' });
  assert.throws(() => store.deleteImage(uploaded.id), /已用于分析/);
  job.result = { analysis: { title: '验证结果' } }; job.status = 'completed'; store.save();
  const pending = store.addJob({ imageIds: [uploaded.id], model: 'm', effort: 'low', note: '' });
  restarted = new LocalStore(root);
  assert.equal(restarted.state.jobs.find(j => j.id === job.id).result.analysis.title, '验证结果');
  assert.equal(restarted.state.jobs.find(j => j.id === pending.id).status, 'failed');
  assert.deepEqual(readFileSync(restarted.imagePath(uploaded.id)), bytes);
  const label = restarted.labels().find(x => x.name === '分类讨论遗漏');
  restarted.confirmJob(job.id, 'circle', ['equation'], [label.id]);
  const overview = restarted.overview();
  assert.equal(overview.stats.total, 1);
  assert.deepEqual(overview.stats.knowledge.map(x => [x.name,x.count]), [['圆',1]]);
  assert.deepEqual(overview.stats.errors.map(x => [x.name,x.count]), [['分类讨论遗漏',1]]);
  const customA = restarted.addLabel('自定义甲', '验证合并来源');
  const customB = restarted.addLabel('自定义乙', '验证合并目标');
  restarted.confirmJob(job.id, 'circle', [], [customA.id, customB.id]);
  restarted.mergeLabel(customA.id, customB.id);
  assert.deepEqual(restarted.overview().stats.errors.map(x => [x.name,x.count]), [['自定义乙',1]]);
  assert.equal(restarted.updateLabel(customB.id, { enabled: false }).enabled, false);
  restarted.unconfirmJob(job.id);
  assert.equal(restarted.overview().stats.total, 0);
});
test('合并内置标签后重启不复活来源标签，目标名称和停用状态保留', () => {
  const source = restarted.labels().find(x => x.name === '运算错误');
  const target = restarted.labels().find(x => x.name === '概念理解错误');
  restarted.mergeLabel(source.id, target.id);
  restarted.updateLabel(target.id, { name: '概念与运算核验', enabled: false });
  restarted.close();
  restarted = new LocalStore(root);
  assert.equal(restarted.labels().some(x => x.id === source.id), false);
  assert.equal(restarted.labels().find(x => x.id === target.id).name, '概念与运算核验');
  assert.equal(restarted.labels().find(x => x.id === target.id).enabled, false);
});
test('同组图片反序重分析替换收录，重复确认不增计，不同组独立，重启保留', () => {
  const a = restarted.addImage('a.jpg', bytes), b = restarted.addImage('b.jpg', bytes);
  const make = imageIds => {
    const job = restarted.addJob({ imageIds, model: 'test', effort: 'high', note: '' });
    job.status = 'completed'; job.result = { analysis: { title: '回归样例' } }; restarted.save(); return job;
  };
  const first = make([a.id,b.id]), second = make([b.id,a.id]), different = make([a.id]);
  const tags = restarted.labels().filter(x => x.enabled).slice(0,2).map(x => x.id);
  restarted.confirmJob(first.id, 'circle', ['equation'], [tags[0]]);
  assert.throws(() => restarted.confirmJob(second.id, 'invalid', [], tags), /主知识/);
  assert.ok(restarted.record(first.id));
  restarted.confirmJob(second.id, 'trigonometry', ['radical'], [...tags,tags[0]]);
  restarted.confirmJob(second.id, 'trigonometry', ['radical'], tags);
  assert.equal(restarted.record(first.id), null);
  assert.equal(restarted.overview().stats.total, 1);
  assert.deepEqual(restarted.overview().stats.knowledge.map(x => [x.id,x.count]), [['trigonometry',1]]);
  assert.deepEqual(restarted.overview().stats.errors.map(x => x.count), [1,1]);
  assert.equal(restarted.db.prepare('SELECT COUNT(*) n FROM problem_related_categories WHERE job_id=?').get(first.id).n, 0);
  restarted.confirmJob(different.id, 'circle', [], [tags[0]]);
  restarted.close(); restarted = new LocalStore(root);
  assert.equal(restarted.overview().stats.total, 2);
  assert.equal(restarted.record(first.id), null);
  assert.ok(restarted.state.jobs.find(x => x.id === first.id).result);
  assert.deepEqual(readFileSync(restarted.imagePath(a.id)), bytes);
  assert.equal(restarted.db.pragma('foreign_key_check').length, 0);
});
test.after(() => {
  // Delete only known files inside the fixed test root; no recursive shell deletion.
  restarted?.close();
  store.close();
  for (const f of readdirSync(store.imagesRoot)) unlinkSync(path.join(store.imagesRoot, f));
  rmdirSync(store.imagesRoot);
  for (const f of readdirSync(root)) unlinkSync(path.join(root, f));
  rmdirSync(root);
});
