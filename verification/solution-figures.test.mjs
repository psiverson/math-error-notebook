import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore } from './local-store.mjs';
import { cleanSolutionFigures, solutionFigurePreview, solutionFigureStore } from '../lib/solution-figures.mjs';
import { generateSolutionFigures } from './solution-figures.mjs';

const elements = [
  { type:'line', x:40, y:40, x2:240, y2:40, rx:0, ry:0, text:'', d:'' },
  { type:'text', x:40, y:30, x2:0, y2:0, rx:0, ry:0, text:'A', d:'' },
];
const figure = { id:'6ba7b810-9dad-41d1-80b4-00c04fd430c8', title:'情况一', caption:'只保留这一分支', elements };

function completedJob(store) {
  const image = store.addImage('question.jpg', Buffer.from([255, 216, 255, 0]));
  const job = store.addJob({ imageIds:[image.id], model:'fixture', effort:'low', note:'' });
  job.status = 'completed';
  job.result = {
    model:'fixture', requestedModel:'fixture', effort:'low', analyzedAt:'2026-11-01T00:00:00.000Z',
    analysis:{ title:'多解几何题', recognizedQuestion:'题干', correctApproach:'分情况讨论' },
  };
  store.save();
  return job;
}

test('过程图独立持久化、重启可读并随分析删除', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'solution-figure-test-'));
  let store = new LocalStore(root);
  try {
    const job = completedJob(store);
    const saved = solutionFigureStore(store).save(job.id, [figure]);
    assert.equal(saved[0].title, '情况一');
    assert.match(solutionFigurePreview(saved[0]), /^data:image\/svg\+xml;base64,/);
    store.close();
    store = new LocalStore(root);
    assert.equal(solutionFigureStore(store).get(job.id)[0].caption, '只保留这一分支');
    store.deleteJob(job.id);
    assert.deepEqual(solutionFigureStore(store).get(job.id), []);
  } finally {
    if (store.db.open) store.close();
    rmSync(root, { recursive:true, force:true });
  }
});

test('过程图只保存受支持元素并限制标题、数量与空图', () => {
  assert.throws(() => cleanSolutionFigures([{ ...figure, title:'' }]), /标题/);
  assert.throws(() => cleanSolutionFigures([{ ...figure, elements:[] }]), /没有可绘制内容/);
  assert.throws(() => cleanSolutionFigures(Array(7).fill(figure)), /不得超过 6 张/);
  assert.throws(() => cleanSolutionFigures([{ ...figure, elements:[{ ...elements[0], type:'image' }] }]), /不支持的图形/);
  const preview = solutionFigurePreview(cleanSolutionFigures([{
    ...figure,
    elements:[{ ...elements[1], text:'<script>alert(1)</script>' }],
  }])[0]);
  assert.ok(!Buffer.from(preview.split(',')[1], 'base64').toString().includes('<script>'));
});

test('过程图生成要求分图展示多解并返回受校验结果', async () => {
  let received;
  const generated = await generateSolutionFigures({
    images:[], model:'fixture', effort:'low', provider:'qwen',
    question:'求 FG。', solution:'情况一得 3；情况二得 5。',
  }, {
    remote:async request => {
      received = request;
      return { data:{ diagrams:[{ title:'情况一', caption:'DF=FG', elements }] } };
    },
  });
  assert.match(received.prompt, /多解题按解答中的独立情况分图/);
  assert.match(received.prompt, /函数题画出坐标系/);
  assert.match(received.prompt, /同向取正、反向取负/);
  assert.equal(received.schema.required.includes('diagrams'), true);
  assert.equal(generated.length, 1);
  assert.match(generated[0].id, /^[0-9a-f-]{36}$/);
});
