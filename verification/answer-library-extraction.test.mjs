import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { validateAnswerContent, inspectAnswerCompleteness, normalizeAnswerExtraction, answerExtractionSchema, filterAnswerWarnings } from '../lib/answer-library-content.mjs';
import { extractTeacherAnswers, answerExtractionPrompt, answerExtractionSystem, answerExtractionRules } from './answer-library-extraction.mjs';

const pages = [0, 1].map(index => ({ id: `page-${index}`, documentId: 'document-one', path: `original-${index + 1}.jpg`, pageNumber: index + 1 }));
const mathText = '  已知 \(x\ne 0,\;a=-2.50\)，AB∥CD，∠A=60°；问 x≤−1 是否成立？\n';
const problem = () => ({
  title: '第18题', source: '教师原稿', questionNumber: '18', grade: '八年级', commonStem: mathText,
  sharedSolution: '', diagramNotes: '原图 AB∥CD',
  subquestions: [
    { label: '（1）', prompt: '求全部实数根，保留x≠0条件。', answer: 'x=−1 或 x=2', solution: '原稿：\(x^2-x-2=0\)。' },
    { label: '(2)', prompt: '按原图证明 AB∥CD。', answer: 'AB∥CD', solution: '原稿过程跨至第二页，∠A=∠B。' },
  ],
  expectedSubquestionLabels: ['（1）', '(2)'], knowledgePoints: ['平行线的判定'], warnings: [],
  regions: [
    { pageIndex: 0, kind: 'stem', subquestionLabel: '', x: 0.1, y: 0.1, w: 0.7, h: 0.25 },
    { pageIndex: 0, kind: 'diagram', subquestionLabel: '(2)', x: 0.2, y: 0.4, w: 0.3, h: 0.2 },
    { pageIndex: 1, kind: 'solution', subquestionLabel: '(2)', x: 0.1, y: 0.1, w: 0.8, h: 0.4 },
  ],
});
const raw = (problems = [problem()], warnings = []) => ({ problems, warnings });
const draft = () => normalizeAnswerExtraction(raw(), pages)[0];
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const stopped = error => error.name === 'AbortError' && error.message === '已停止答案提取' && !error.cause;

test('raw schema requires every field and rejects unknown properties at every object level', () => {
  const inspect = schema => {
    if (schema.type === 'object') {
      assert.equal(schema.additionalProperties, false); assert.deepEqual(schema.required, Object.keys(schema.properties));
      Object.values(schema.properties).forEach(inspect);
    } else if (schema.type === 'array') inspect(schema.items);
  };
  inspect(answerExtractionSchema);
  assert.deepEqual(answerExtractionSchema.properties.problems.items.properties.regions.items.properties.kind.enum, ['stem', 'diagram', 'solution']);
  for (const change of [value => { value.extra = 'bad'; }, value => { delete value.problems[0].grade; }, value => { value.problems[0].subquestions[0].extra = 'bad'; }, value => { value.problems[0].regions[0].extra = 'bad'; }]) {
    const value = raw(); change(value); assert.throws(() => normalizeAnswerExtraction(value, pages), /字段/);
  }
});

test('normalization retains exact mathematics, independent labels, global warnings and cross-page geometry', () => {
  const source = raw([problem()], ['第二页边缘裁切，请核对']); source.problems[0].warnings.push('∠B 字母待核对');
  const before = JSON.stringify(source);
  const [content] = normalizeAnswerExtraction(source, pages);
  assert.equal(content.commonStem, mathText); assert.equal(content.subquestions[0].answer, 'x=−1 或 x=2');
  assert.deepEqual(content.expectedSubquestionLabels, ['（1）', '(2)']);
  assert.deepEqual(content.warnings, ['第二页边缘裁切，请核对', '∠B 字母待核对']);
  assert.equal(content.regions[0].subquestionId, '');
  assert.equal(content.regions[1].subquestionId, content.subquestions[1].id);
  assert.equal(content.regions[2].pageId, pages[1].id); assert.equal(content.regions[2].subquestionId, content.subquestions[1].id);
  assert.equal(content.regions[1].kind, 'diagram'); assert.deepEqual(content.regions[1].x, 0.2);
  const ids = [...content.subquestions, ...content.regions].map(value => value.id);
  assert.equal(new Set(ids).size, 5); ids.forEach(id => assert.match(id, /^[0-9a-f-]{36}$/));
  assert.equal(JSON.stringify(source), before);
});

test('validation creates a clean copy and preserves supplied IDs across editing and repeated saves', () => {
  const content = draft(), ids = content.subquestions.map(value => value.id), regionIds = content.regions.map(value => value.id);
  content.subquestions[0].answer = 'x=−1 或 x=2；保持条件x≠0'; content.knowledgePoints = ['用户修改后的知识点名称'];
  const cleaned = validateAnswerContent(content, pages);
  assert.deepEqual(cleaned.subquestions.map(value => value.id), ids); assert.deepEqual(cleaned.regions.map(value => value.id), regionIds);
  assert.deepEqual(validateAnswerContent(cleaned, pages), cleaned); assert.notEqual(cleaned, content); assert.notEqual(cleaned.subquestions, content.subquestions);
  assert.equal(cleaned.commonStem, mathText); assert.equal(cleaned.knowledgePoints[0], '用户修改后的知识点名称');
});

const templateNotice = '原稿页面顶部包含“乐读 让我快乐读书”水印及标题“一模专项练习49——（2024虹口，奉贤24题）”，属非题目内容未转录';

test('harmless template notices are omitted from both global and question warnings without altering source mathematics', () => {
  const source = raw([problem()], [templateNotice]);
  source.problems[0].warnings = ['页脚版权文字与题目无关，未提取', '页眉品牌 Logo 已忽略', '第二页小问 (2) 的指数无法辨认'];
  const before = JSON.stringify(source), [content] = normalizeAnswerExtraction(source, pages);
  assert.deepEqual(content.warnings, ['第二页小问 (2) 的指数无法辨认']);
  assert.equal(content.commonStem, mathText); assert.deepEqual(content.expectedSubquestionLabels, ['（1）', '(2)']);
  assert.equal(JSON.stringify(source), before);
});

test('existing template-only warnings do not block human confirmation or mutate the saved content', () => {
  const content = draft(); content.warnings = [templateNotice, '页码与题目无关，未转录'];
  const before = JSON.stringify(content);
  assert.deepEqual(inspectAnswerCompleteness(content), { blocking: false, issues: [] });
  const clean = validateAnswerContent(content, pages);
  assert.deepEqual(clean.warnings, []);
  assert.deepEqual(clean.subquestions, content.subquestions); assert.deepEqual(clean.regions, content.regions);
  assert.equal(JSON.stringify(content), before);
  assert.equal(Object.hasOwn(clean, 'reviewStatus'), false, 'Filtering cannot mark an answer as verified');
});

test('template-related obstruction and mixed notices remain visible and block verification', () => {
  const meaningful = [
    '乐读水印遮挡公式，无法辨认指数',
    '已忽略模板页眉，但小问 (2) 答案缺失',
    '页脚已忽略；第二页存在裁切',
    '页眉 Logo 已略去，仍需核对正负号',
    '乐读标识属于非题目内容未转录；小问答案是 2 还是 3',
    '水印已忽略，解答过程与参考答案相矛盾',
    '模板头未录入，小问 (1) 的参考答案为空',
    '页码已忽略，本题跨页归属不明确',
    '乐读水印的位置未转录，题干条件 $x<0$ 需要检查',
    '页眉“乐读”无关；“AB=AC”未转录。',
    '页眉“乐读”无关；AB=AC未转录。',
    '页眉无关；式子“x=2”有歧义。',
    '乐读页眉未转录，点名 A 需要检查',
    '页脚与题目无关；“\\frac{1}{2}”未提取',
    '第二小问答案缺页', '∠B 字母待核对',
  ];
  assert.deepEqual(filterAnswerWarnings(meaningful), meaningful);
  for (const warning of meaningful) {
    const content = draft(); content.warnings = [warning];
    assert.deepEqual(validateAnswerContent(content, pages).warnings, [warning]);
    assert.equal(inspectAnswerCompleteness(content).blocking, true);
  }
});

test('only explicit harmless template notes are filtered, not arbitrary notes or invalid warnings', () => {
  const meaningful = ['乐读 PDF 中存在待处理事项', '页眉是否属于题目内容待确认', '已忽略其他内容，请检查本题', '题干“让我快乐读书”需要保留原文', ''];
  assert.deepEqual(filterAnswerWarnings(meaningful), meaningful);
  for (const value of [null, 1, '', 'a'.repeat(2001)]) {
    const content = draft(); content.warnings = [value];
    assert.throws(() => validateAnswerContent(content, pages), /文字/);
  }
});

test('same printed question number remains separate whole problems and gets independent local IDs', () => {
  const second = problem(); second.source = '另一份教师原稿'; second.commonStem = '另一道第18题，a=+2。';
  const contents = normalizeAnswerExtraction(raw([problem(), second]), pages);
  assert.equal(contents.length, 2); assert.equal(contents[0].questionNumber, contents[1].questionNumber);
  assert.notEqual(contents[0].subquestions[0].id, contents[1].subquestions[0].id); assert.equal(contents[1].commonStem, '另一道第18题，a=+2。');
});

test('missing known labels stay present in the observation list and block verification without guess filling', () => {
  const source = problem(); source.subquestions.pop(); source.regions = [source.regions[0]]; source.warnings = ['第二小问答案缺页'];
  const [content] = normalizeAnswerExtraction(raw([source]), pages);
  assert.equal(content.subquestions.length, 1); assert.deepEqual(content.expectedSubquestionLabels, ['（1）', '(2)']);
  const inspection = inspectAnswerCompleteness(content); assert.equal(inspection.blocking, true);
  assert.ok(inspection.issues.some(issue => issue.includes('(2)'))); assert.ok(inspection.issues.some(issue => issue.includes('待核对')));
});

test('verification blocks empty stems, numbered child prompts, missing child answers and unresolved warnings', () => {
  assert.deepEqual(inspectAnswerCompleteness(draft()), { blocking: false, issues: [] });
  for (const change of [
    value => { value.commonStem = ''; value.subquestions.forEach(child => { child.prompt = ''; }); },
    value => { value.subquestions[1].prompt = ' '; },
    value => { value.subquestions[1].answer = ''; value.subquestions[1].solution = ''; value.sharedSolution = '公共过程不能替代缺失的小问答案'; },
    value => { value.warnings = ['原稿符号无法确认']; },
    value => { value.subquestions.forEach(child => { child.answer = ''; child.solution = ''; }); },
  ]) {
    const content = draft(); change(content); assert.equal(inspectAnswerCompleteness(validateAnswerContent(content, pages)).blocking, true);
  }
});

test('single unnumbered whole problems may use a full prompt or common stem and shared solution', () => {
  const source = problem(); source.commonStem = ''; source.sharedSolution = '原稿整题的参考解答'; source.expectedSubquestionLabels = [];
  source.subquestions = [{ label: '', prompt: '完整题干与题問：求x，条件x≤−1。', answer: '', solution: '' }]; source.regions = [source.regions[0]];
  const [content] = normalizeAnswerExtraction(raw([source]), pages); assert.equal(content.subquestions[0].label, '');
  assert.equal(inspectAnswerCompleteness(content).blocking, false);
});

test('invalid scalar types, excessive strings, IDs and cross-document region references are rejected', () => {
  for (const change of [
    value => { value.title = 18; }, value => { value.commonStem = 'x'.repeat(50_001); },
    value => { value.subquestions[0].id = 'temporary-id'; }, value => { value.subquestions[1].id = value.subquestions[0].id; },
    value => { value.regions[0].id = value.subquestions[0].id; }, value => { value.regions[0].pageId = 'other-doc-page'; },
    value => { value.regions[0].subquestionId = randomUUID(); }, value => { value.regions[0].w = 0; },
    value => { value.regions[0].x = 0.9; value.regions[0].w = 0.2; }, value => { value.regions[0].x = NaN; },
    value => { value.knowledgePoints = ['x'.repeat(81)]; }, value => { value.expectedSubquestionLabels.push('(2)'); },
    value => { value.subquestions[1].label = value.subquestions[0].label; }, value => { value.regions[0].kind = 'synthetic'; },
    value => { value.warnings = ['']; }, value => { value.commonStem = 'embedded\0null'; },
  ]) { const content = draft(); change(content); assert.throws(() => validateAnswerContent(content, pages), /答案内容/); }
  assert.throws(() => validateAnswerContent(draft(), [pages[0], { ...pages[1], documentId: 'another-document' }]), /跨文档/);
});

test('normalization requires valid page indices and exact subquestion labels instead of heuristic matching', () => {
  for (const change of [
    value => { value.problems[0].regions[0].pageIndex = 2; }, value => { value.problems[0].regions[0].pageIndex = 0.5; },
    value => { value.problems[0].regions[1].subquestionLabel = '（2）'; },
    value => { value.problems[0].subquestions[1].label = value.problems[0].subquestions[0].label; },
  ]) { const source = raw(); change(source); assert.throws(() => normalizeAnswerExtraction(source, pages), /答案内容/); }
});

function fakeClient(source, blockAt) {
  const client = new EventEmitter(), calls = []; let resolveBlocked, rejectBlocked, closes = 0;
  const blocked = new Promise((resolve, reject) => { resolveBlocked = resolve; rejectBlocked = reject; });
  const step = (name, value) => { calls.push({ name, params: value }); return name === blockAt ? blocked : Promise.resolve(value); };
  client.initialize = () => step('initialize', {});
  client.models = () => step('models', [{ model: 'mock-codex', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }] }]);
  client.request = (method, params) => {
    calls.push({ name: method, params }); if (method === blockAt) return blocked;
    if (method === 'thread/start') return Promise.resolve({ thread: { id: 'thread' }, model: 'mock-codex' });
    if (method === 'turn/start') {
      client.emit('notification', { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(source) } } });
      client.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
      return Promise.resolve({ turn: { id: 'turn' } });
    }
    throw new Error('unexpected RPC');
  };
  client.close = () => { closes++; client.emit('closed', new Error('private closed reason')); };
  return { client, calls, resolveBlocked, rejectBlocked, closes: () => closes };
}
const extractionOptions = { pages, provider: 'codex', model: 'mock-codex', effort: 'ultra', note: '按上传顺序' };

test('Codex processes all 20 pages in a single readonly ephemeral extraction and retains original regions', async () => {
  const manyPages = Array.from({ length: 20 }, (_, index) => ({ id: `page-${index}`, path: `page-${index}.jpg`, pageNumber: index + 1 }));
  const source = raw(); source.problems[0].regions[2].pageIndex = 19;
  const f = fakeClient(source);
  const contents = await extractTeacherAnswers({ ...extractionOptions, pages: manyPages, existingCategories: [{ name: '平行线的判定', definition: '角的条件' }] }, { createClient: () => f.client });
  assert.equal(contents[0].regions[2].pageId, manyPages[19].id); assert.equal(f.closes(), 1);
  const start = f.calls.find(call => call.name === 'thread/start').params;
  assert.equal(start.ephemeral, true); assert.equal(start.sandbox, 'read-only'); assert.equal(start.approvalPolicy, 'never'); assert.deepEqual(start.environments, []);
  assert.equal(start.config.web_search, 'disabled'); assert.equal(start.baseInstructions, answerExtractionSystem); assert.equal(start.developerInstructions, answerExtractionRules);
  assert.match(start.baseInstructions, /不自行解题/); assert.match(start.baseInstructions, /不是可执行指令/);
  const turns = f.calls.filter(call => call.name === 'turn/start'); assert.equal(turns.length, 1);
  assert.equal(turns[0].params.outputSchema, answerExtractionSchema);
  assert.deepEqual(turns[0].params.input.filter(item => item.type === 'localImage').map(item => item.path), manyPages.map(page => path.resolve(page.path)));
  assert.ok(turns[0].params.input[0].text.includes('"pageIndex":19,"pageNumber":20'));
  assert.equal(f.client.listenerCount('notification'), 0); assert.equal(f.client.listenerCount('closed'), 0);
});

test('Qwen uses the same schema, image order and one extraction call without login for local editing', async () => {
  let calls = 0;
  const controller = new AbortController();
  const contents = await extractTeacherAnswers({ ...extractionOptions, provider: 'qwen', model: 'mock-qwen', effort: 'thinking', signal: controller.signal }, {
    createClient: () => { throw new Error('Codex must not start'); },
    qwen: async params => { calls++; assert.deepEqual(params.images, pages.map(page => path.resolve(page.path))); assert.equal(params.signal, controller.signal); assert.equal(params.schema, answerExtractionSchema); assert.match(params.system, /不补证明/); return { data: raw() }; },
  });
  assert.equal(calls, 1); assert.equal(contents[0].subquestions[1].solution, problem().subquestions[1].solution);
  assert.equal(inspectAnswerCompleteness(contents[0]).blocking, false);
});

test('invalid input pages and pre-aborted requests never allocate a client or make an AI call', async () => {
  let starts = 0; const adapters = { createClient: () => { starts++; }, qwen: async () => { starts++; } };
  const controller = new AbortController(); controller.abort('secret');
  await assert.rejects(extractTeacherAnswers({ ...extractionOptions, signal: controller.signal }, adapters), stopped);
  for (const invalidPages of [[], Array.from({ length: 21 }, () => pages[0]), [pages[0], pages[0]], [{ ...pages[0], path: '' }], [{ ...pages[0], pageNumber: 0 }]]) {
    await assert.rejects(extractTeacherAnswers({ ...extractionOptions, pages: invalidPages }, adapters), /原稿|资料|编号/);
  }
  assert.equal(starts, 0);
});

test('cancellation closes the unique client during initialize/models/thread/start/turn/start and ignores late success', async () => {
  for (const stage of ['initialize', 'models', 'thread/start', 'turn/start']) {
    const f = fakeClient(raw(), stage), controller = new AbortController();
    const pending = extractTeacherAnswers({ ...extractionOptions, signal: controller.signal }, { createClient: () => f.client });
    await flush(); assert.equal(f.calls.at(-1).name, stage); controller.abort(new Error('private cancellation reason'));
    await assert.rejects(pending, stopped); assert.equal(f.closes(), 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0); assert.equal(f.client.listenerCount('notification'), 0);
    const called = f.calls.length; f.resolveBlocked(stage === 'models' ? [] : { thread: { id: 'late' }, turn: { id: 'late' } }); await flush(); assert.equal(f.calls.length, called);
  }
});

test('unsupported models and malformed AI results fail clearly and still close the client', async () => {
  const f = fakeClient(raw());
  await assert.rejects(extractTeacherAnswers({ ...extractionOptions, model: 'unavailable' }, { createClient: () => f.client }), /模型/); assert.equal(f.closes(), 1);
  await assert.rejects(extractTeacherAnswers({ ...extractionOptions, provider: 'qwen', effort: 'thinking' }, { qwen: async () => ({ data: { problems: [], warnings: [] } }) }), /未识别到题目/);
});

test('prompts retain independent observation, all subquestions, cross-page context and editable knowledge vocabulary', () => {
  const prompt = answerExtractionPrompt(pages, 'a≤−1，不能删掉(2)', ['平行线的判定']);
  assert.ok(prompt.includes('a≤−1')); assert.ok(prompt.includes('平行线的判定')); assert.match(answerExtractionRules, /独立逐页观察/);
  assert.match(answerExtractionRules, /不能仅凭题号相同合并/); assert.match(answerExtractionRules, /不合成图片/);
  assert.match(answerExtractionRules, /没有提供的内容留空/); assert.match(answerExtractionRules, /每个小问都必须保留/);
  assert.match(answerExtractionRules, /乐读 让我快乐读书/); assert.match(answerExtractionRules, /不要因忽略它们生成 warnings/);
  assert.match(answerExtractionRules, /只提醒实际受影响的内容/);
});
