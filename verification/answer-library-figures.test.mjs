import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { answerFigures, examKey, findAnswerProblem, stemDiagramRegions } from '../lib/answer-library-figures.mjs';

const PAGE = '11111111-2222-3333-4444-555555555555';
const OTHER_PAGE = '99999999-2222-3333-4444-555555555555';

/** A printed page with two figures side by side and a line of text under them. */
async function page(file) {
  const glyphs = Array.from({ length: 18 }, (_, index) => `<rect x="${120 + index * 22}" y="322" width="14" height="12" fill="#111"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000">
    <rect width="800" height="1000" fill="white"/>
    <path d="M110,260 L250,260 L180,140 Z" fill="none" stroke="black" stroke-width="2"/>
    <path d="M520,260 L660,260 L590,160 Z" fill="none" stroke="black" stroke-width="2"/>
    ${glyphs}
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

const regions = [
  { id: 'r1', pageId: PAGE, kind: 'stem', subquestionId: '', x: 0.1, y: 0.02, w: 0.8, h: 0.05 },
  { id: 'r2', pageId: PAGE, kind: 'diagram', subquestionId: '', x: 0.1, y: 0.1, w: 0.85, h: 0.3 },
  { id: 'r3', pageId: PAGE, kind: 'solution', subquestionId: '', x: 0.1, y: 0.5, w: 0.8, h: 0.05 },
  { id: 'r4', pageId: OTHER_PAGE, kind: 'diagram', subquestionId: '', x: 0.1, y: 0.2, w: 0.4, h: 0.2 },
];

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'answer-figures-'));
  const store = new LocalStore(root);
  const answerStore = new AnswerLibraryStore(store.db, root);
  t.after(() => { store.db.close(); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(path.join(root, 'answer-library', 'pages'), { recursive: true });
  return { root, store, answerStore };
}

function addProblem(answerStore, content, reviewStatus = 'verified') {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const documentId = crypto.randomUUID();
  answerStore.db.prepare('INSERT INTO answer_documents (id,name,digest,created_at,updated_at,status,message) VALUES(?,?,?,?,?,?,?)')
    .run(documentId, '试卷', 'digest-' + documentId, now, now, 'ready', '');
  answerStore.db.prepare('INSERT INTO answer_problems VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, documentId, 0, 1, reviewStatus, JSON.stringify(content), 'sig-' + id, now, now);
  return answerStore.listProblems().find(problem => problem.id === id);
}

test('the paper, district and question number identify an exam item', () => {
  assert.deepEqual(examKey('2023年上海长宁区初三中考一模第25题'), { year: '2023', district: '长宁', number: '25' });
  assert.deepEqual(examKey('上海崇明一模第24题：二次函数与相似'), { year: '', district: '崇明', number: '24' });
});

test('only the printed figures beside the stem count, not the ones in the solution', () => {
  const found = stemDiagramRegions(regions);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'r2');
});

test('two printed figures in one box are taken apart and the text under them is dropped', async t => {
  const { root, answerStore } = fixture(t);
  await page(path.join(root, 'answer-library', 'pages', `${PAGE}.png`));
  const problem = addProblem(answerStore, { title: '2023年上海长宁区初三中考一模第25题', source: '2023年上海长宁区初三中考一模', commonStem: '如图1，点P是线段BC上的一个动点。', subquestions: [], regions });
  const both = await answerFigures(root, problem, '如图1和如图2');
  assert.equal(both.length, 2);
  assert.ok(both[0].x < both[1].x);
  const one = await answerFigures(root, problem, '如图1');
  assert.equal(one.length, 1);
  assert.ok(one[0].w > 0.1 && one[0].h > 0.05);
});

test('the teacher entry is found by the question itself when the year is missing', async t => {
  const { root, store, answerStore } = fixture(t);
  await page(path.join(root, 'answer-library', 'pages', `${PAGE}.png`));
  const content = {
    title: '2023年上海长宁区初三中考一模第25题',
    source: '2023年上海长宁区初三中考一模',
    commonStem: '已知抛物线 y=ax^2+bx+c(a>0) 与 x 轴交于点 A(1,0) 和 B(4,0)，与 y 轴交于点 C，O 为坐标原点，且 OB=OC。',
    subquestions: [{ id: 's1', label: '(1)', prompt: '求抛物线的解析式。' }],
    regions,
  };
  addProblem(answerStore, content);
  const image = store.addImage('original.png', await sharp({ create: { width: 10, height: 10, channels: 3, background: 'white' } }).png().toBuffer());
  const job = store.addJob({ imageIds: [image.id], model: 'test', effort: 'low', note: '' });
  const analysis = { title: '2023年长宁一模第25题：二次函数与相似综合题', recognizedQuestion: content.commonStem, subquestions: [], expectedSubquestionLabels: [], knowledgePoints: [], warnings: [], source: '', grade: '', questionNumber: '', commonStem: '', sharedSolution: '', diagramNotes: '' };
  store.db.prepare("UPDATE jobs SET status='completed', result_json=? WHERE id=?").run(JSON.stringify({ analysis }), job.id);
  store.state = store.readState();
  const match = findAnswerProblem(answerStore, store.effectiveJob(job.id));
  assert.equal(match.title, '2023年上海长宁区初三中考一模第25题');
});

test('a question about another topic is not taken from the same paper', async t => {
  const { root, store, answerStore } = fixture(t);
  await page(path.join(root, 'answer-library', 'pages', `${PAGE}.png`));
  const content = {
    title: '2023年上海长宁区初三中考一模第25题',
    source: '2023年上海长宁区初三中考一模',
    commonStem: '已知抛物线 y=ax^2+bx+c(a>0) 与 x 轴交于点 A(1,0) 和 B(4,0)，与 y 轴交于点 C，O 为坐标原点，且 OB=OC。',
    subquestions: [],
    regions,
  };
  addProblem(answerStore, content);
  const image = store.addImage('original.png', await sharp({ create: { width: 10, height: 10, channels: 3, background: 'white' } }).png().toBuffer());
  const job = store.addJob({ imageIds: [image.id], model: 'test', effort: 'low', note: '' });
  const analysis = { title: '2023年长宁一模第25题', recognizedQuestion: '在三角形ABC中，AB=AC=10，BC=16，点P、D分别在射线CB、射线AC上，且满足角APD等于角ABC。', subquestions: [], expectedSubquestionLabels: [], knowledgePoints: [], warnings: [], source: '', grade: '', questionNumber: '', commonStem: '', sharedSolution: '', diagramNotes: '' };
  store.db.prepare("UPDATE jobs SET status='completed', result_json=? WHERE id=?").run(JSON.stringify({ analysis }), job.id);
  store.state = store.readState();
  assert.equal(findAnswerProblem(answerStore, store.effectiveJob(job.id)), null);
});
