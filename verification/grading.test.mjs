import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { gradingSchema, gradingPrompt, normalizeGrading, isUnanswered, summarizeGradingQuestions } from '../lib/homework-grading.mjs';
import { validateOutput } from './qwen.mjs';
import { gradeHomework } from './grading.mjs';
import { HomeworkStore, createHomeworkQueue } from '../lib/homework-store.mjs';

const question = (answerComparison = 'correct', methodComparison = 'same', extra = {}) => ({
  questionStem: '已知相似三角形，求边长。',
  questionLabel: '(1)', submissionStatus: 'answered', studentAnswer: '7', teacherAnswer: '7', studentMethod: '相似三角形', teacherMethod: '相似三角形', answerComparison, methodComparison, methodValidity: 'valid', answerReason: '答案一致', methodReason: '关键步骤一致', correction: '', uncertainReadings: [], studentRegions: [{ x: .1, y: .4, w: .5, h: .2 }], ...extra,
});
const raw = q => ({ title: '练习', pairMatches: true, pairNote: '', sourceQuestionLabels: ['(1)'], uncertainReadings: [], questions: [q] });
const blank = extra => question('not_compared', 'not_compared', { submissionStatus: 'unanswered', studentAnswer: '', teacherAnswer: '', studentMethod: '', teacherMethod: '', methodValidity: 'not_compared', answerReason: '', methodReason: '', studentRegions: [], ...extra });
test('四种判定分别标注，等价答案由模型数学判断后保持正确', () => {
  for (const [answer, method, expected] of [['correct', 'same', 'correct_same'], ['correct', 'different', 'correct_different'], ['incorrect', 'same', 'incorrect_same'], ['incorrect', 'different', 'incorrect_different']]) assert.equal(normalizeGrading(raw(question(answer, method))).questions[0].status, expected);
  const result = normalizeGrading(raw(question('correct', 'different', { studentAnswer: '1/2', teacherAnswer: '0.5' })));
  assert.equal(result.summary.correct, 1); assert.equal(result.summary.differentMethod, 1);
});
test('模糊、不匹配和方法无法比较时保留待核对，不冒充正确', () => {
  assert.equal(normalizeGrading(raw(question('uncertain'))).questions[0].status, 'needs_review');
  assert.equal(normalizeGrading(raw(question('correct', 'uncertain'))).questions[0].status, 'needs_review');
  assert.equal(normalizeGrading(raw(question('correct', 'same', { uncertainReadings: ['看不清符号'] }))).summary.needsReview, 1);
  assert.equal(normalizeGrading({ ...raw(question()), pairMatches: false }).questions[0].status, 'needs_review');
});
test('答案正确但过程错误需要过程提醒；漏问、重复题号、非法标注拒绝保存', () => {
  const q = normalizeGrading(raw(question('correct', 'same', { methodValidity: 'invalid' }))).questions[0];
  assert.equal(q.status, 'correct_same'); assert.equal(q.processWarning, true);
  assert.throws(() => normalizeGrading({ ...raw(question()), sourceQuestionLabels: ['(1)', '(2)'] }), /遗漏/);
  assert.throws(() => normalizeGrading({ ...raw(question()), questions: [question(), question()] }), /重复/);
  assert.throws(() => normalizeGrading(raw(question('correct', 'same', { studentRegions: [{ x: .8, y: .1, w: .3, h: .2 }] }))), /范围/);
});

test('新输出要求作答状态；空白、有效部分步骤和模糊区域在提示中分开处理', () => {
  const schema = gradingSchema.properties.questions.items;
  assert.ok(schema.required.includes('submissionStatus'));
  assert.deepEqual(schema.properties.submissionStatus.enum, ['answered', 'unanswered', 'uncertain']);
  for (const field of ['answerComparison', 'methodComparison', 'methodValidity']) assert.ok(schema.properties[field].enum.includes('not_compared'));
  const legacy = question(); delete legacy.submissionStatus;
  assert.throws(() => validateOutput(raw(legacy), gradingSchema), /格式/);
  const prompt = gradingPrompt('核对第2页');
  for (const rule of ['未作答的也不能遗漏', '只有题号/题头', '已全部划掉的草稿', '只有老师批注', '部分步骤', '模糊、遮挡、裁切', '不读取或整理该小问教师答案', '不补造孩子答案']) assert.ok(prompt.includes(rule), rule);
});

test('混合作答中空白清除模型误生成内容，并从错误、方法差异和待核对统计中排除', () => {
  const input = { ...raw(question()), sourceQuestionLabels: ['(1)', '(2)', '(3)', '(4)'], questions: [
    question('correct', 'same', { methodValidity: 'invalid' }),
    question('incorrect', 'different', { questionLabel: '(2)' }),
    question('incorrect', 'different', { questionLabel: '(3)', submissionStatus: 'unanswered', methodValidity: 'invalid', answerReason: '模型错误地批改了空白', methodReason: '猜测的方法', correction: '凭空给出完整解答', uncertainReadings: ['实际没有作答'], studentRegions: [{ x: .8, y: .8, w: .8, h: .8 }] }),
    question('uncertain', 'uncertain', { questionLabel: '(4)', submissionStatus: 'uncertain', studentAnswer: '', methodValidity: 'uncertain', uncertainReadings: ['作答区域被遮挡'] }),
  ] };
  const original = structuredClone(input);
  const result = normalizeGrading(input), skipped = result.questions[2];
  assert.deepEqual(result.summary, { total: 4, compared: 3, unanswered: 1, correct: 1, incorrect: 1, differentMethod: 1, needsReview: 1 });
  assert.equal(skipped.status, 'unanswered'); assert.equal(skipped.statusLabel, '未作答'); assert.equal(skipped.processWarning, false);
  for (const field of ['studentAnswer', 'teacherAnswer', 'studentMethod', 'teacherMethod', 'answerReason', 'methodReason', 'correction']) assert.equal(skipped[field], '');
  for (const field of ['answerComparison', 'methodComparison', 'methodValidity']) assert.equal(skipped[field], 'not_compared');
  assert.deepEqual(skipped.uncertainReadings, []); assert.deepEqual(skipped.studentRegions, []);
  assert.deepEqual(input, original, '规范化不能修改原始模型对象');
  assert.deepEqual(summarizeGradingQuestions(result.questions), result.summary);
});

test('全空白仍保留所有小问，配对失败也不把未作答算成待核对', () => {
  const result = normalizeGrading({ ...raw(blank()), pairMatches: false, pairNote: '图片配对需要核对', sourceQuestionLabels: ['(1)', '(2)'], questions: [blank(), blank({ questionLabel: '(2)' })] });
  assert.deepEqual(result.summary, { total: 2, compared: 0, unanswered: 2, correct: 0, incorrect: 0, differentMethod: 0, needsReview: 0 });
  assert.ok(result.questions.every(isUnanswered));
  assert.throws(() => normalizeGrading({ ...raw(blank()), sourceQuestionLabels: ['(1)', '(2)'] }), /遗漏了小问 \(2\)/);
});

test('有意义的部分步骤仍参与批改，模糊作答不能用未比较绕过核对', () => {
  const partial = normalizeGrading(raw(question('uncertain', 'same', { studentAnswer: '', studentMethod: '设 x > 0，代入 x² = 9，但尚未写根' })));
  assert.equal(partial.questions[0].submissionStatus, 'answered'); assert.equal(partial.questions[0].status, 'needs_review');
  assert.equal(partial.summary.compared, 1); assert.equal(partial.summary.unanswered, 0);
  const obscured = normalizeGrading(raw(question('not_compared', 'not_compared', { submissionStatus: 'uncertain', methodValidity: 'not_compared', studentAnswer: '', studentMethod: '', uncertainReadings: ['该区域已裁切'] })));
  assert.equal(obscured.questions[0].status, 'needs_review'); assert.equal(obscured.questions[0].answerComparison, 'uncertain');
  assert.equal(obscured.summary.compared, 1); assert.equal(obscured.summary.needsReview, 1); assert.equal(obscured.summary.unanswered, 0);
  assert.equal(normalizeGrading(raw(question('correct', 'same', { submissionStatus: 'uncertain' }))).questions[0].status, 'needs_review');
  for (const field of ['answerComparison', 'methodComparison', 'methodValidity']) assert.throws(() => normalizeGrading(raw(question('correct', 'same', { [field]: 'not_compared' }))), /已作答.*不能跳过比较/);
});

test('旧输出不猜空白，旧未作答状态可直接使用统一摘要', () => {
  const legacy = question('incorrect', 'different', { studentAnswer: '', studentMethod: '' }); delete legacy.submissionStatus;
  const result = normalizeGrading(raw(legacy));
  assert.equal(result.questions[0].submissionStatus, 'answered'); assert.equal(result.questions[0].status, 'incorrect_different');
  assert.equal(result.summary.unanswered, 0); assert.equal(result.summary.incorrect, 1);
  assert.equal(Object.hasOwn(legacy, 'submissionStatus'), false);
  assert.deepEqual(summarizeGradingQuestions([{ status: 'unanswered', methodComparison: 'different' }, { submissionStatus: 'unanswered', status: 'incorrect_different', methodComparison: 'different' }, { status: 'correct_same', methodComparison: 'same' }]), { total: 3, compared: 1, unanswered: 2, correct: 1, incorrect: 0, differentMethod: 0, needsReview: 0 });
});

test('两个批改通道使用同一作答状态schema，未作答规范化不会运行真实客户端或网络', () => {
  const gradingUrl = new URL('./grading.mjs', import.meta.url).href;
  const qwenUrl = new URL('./qwen.mjs', import.meta.url).href;
  const codexUrl = new URL('./codex-client.mjs', import.meta.url).href;
  const modelResult = { ...raw(question()), sourceQuestionLabels: ['(1)', '(2)'], questions: [question(), blank({ questionLabel: '(2)' })] };
  const script = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    import { EventEmitter } from 'node:events';
    import path from 'node:path';
    const { validateOutput } = await import(${JSON.stringify(qwenUrl)});
    const result = ${JSON.stringify(modelResult)};
    const expectedImages = ['student.png', 'teacher-first.png', 'teacher-second.png'];
    let qwenCalls = 0, codexCalls = 0, closed = 0;
    const checkContract = (schema, prompt) => {
      assert.ok(schema.properties.questions.items.required.includes('submissionStatus'));
      assert.ok(schema.properties.questions.items.properties.answerComparison.enum.includes('not_compared'));
      assert.ok(prompt.includes('对 unanswered 立即停止该小问的批改'));
      validateOutput(result, schema);
    };
    mock.module(${JSON.stringify(qwenUrl)}, { namedExports: {
      validateOutput,
      qwenJson: async options => { qwenCalls++; assert.deepEqual(options.images, expectedImages); checkContract(options.schema, options.prompt); return { data: structuredClone(result) }; },
    } });
    class FakeClient extends EventEmitter {
      async initialize() {}
      async models() { return [{ model: 'mock-codex', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]; }
      async request(method, params) {
        if (method === 'thread/start') { assert.equal(params.ephemeral, true); return { thread: { id: 'mock-thread' }, model: 'mock-codex' }; }
        assert.equal(method, 'turn/start'); codexCalls++;
        assert.deepEqual(params.input.slice(1).map(item => item.path), expectedImages.map(file => path.resolve(file)));
        checkContract(params.outputSchema, params.input[0].text);
        queueMicrotask(() => { this.emit('notification', { method: 'item/completed', params: { threadId: 'mock-thread', item: { type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(result) } } }); this.emit('notification', { method: 'turn/completed', params: { threadId: 'mock-thread', turn: { status: 'completed' } } }); });
        return {};
      }
      close() { closed++; }
    }
    mock.module(${JSON.stringify(codexUrl)}, { namedExports: { CodexClient: FakeClient } });
    const { gradeHomework } = await import(${JSON.stringify(gradingUrl)});
    for (const provider of ['qwen', 'codex']) {
      const graded = await gradeHomework({ studentImage: expectedImages[0], teacherImages: expectedImages.slice(1), provider, model: provider === 'codex' ? 'mock-codex' : 'mock-qwen', effort: provider === 'codex' ? 'high' : 'thinking' });
      assert.equal(graded.grading.summary.compared, 1); assert.equal(graded.grading.summary.unanswered, 1); assert.equal(graded.grading.summary.needsReview, 0);
      assert.equal(graded.grading.questions[1].teacherAnswer, ''); assert.equal(graded.grading.questions[1].status, 'unanswered');
    }
    assert.equal(qwenCalls, 1); assert.equal(codexCalls, 1); assert.equal(closed, 1);
  `;
  execFileSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '--eval', script], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), timeout: 10000, windowsHide: true, stdio: 'pipe' });
});
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'grading-test-')), db = new Database(path.join(root, 'notebook.sqlite'));
  const store = new HomeworkStore(db, root);
  const bytes = Buffer.from([137,80,78,71,13,10,26,10,0]);
  const student = store.addImage('student', '孩子.png', bytes), teacher = store.addImage('teacher', '老师.png', bytes);
  t.after(() => { db.close(); assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep)); assert.ok(path.basename(root).startsWith('grading-test-')); rmSync(root, { recursive: true, force: true }); });
  return { root, db, store, params: { studentImageId: student.id, teacherImageIds: [teacher.id], provider: 'codex', model: 'test', effort: 'high' } };
}
test('图片角色与路径限制、持久化及重启中断状态', t => {
  const { store, params, db, root } = fixture(t);
  assert.throws(() => store.imagePath('../teacher'), /编号/);
  assert.throws(() => store.addJob({ ...params, studentImageId: params.teacherImageIds[0] }), /角色/);
  assert.throws(() => store.addJob({ ...params, teacherImageIds: [params.studentImageId] }), /角色/);
  const job = store.addJob(params); store.updateJob(job.id, 'completed', '完成', { grading: normalizeGrading(raw(question())) });
  const second = store.addJob(params);
  const reopened = new HomeworkStore(db, root);
  assert.equal(reopened.listJobs().find(x => x.id === job.id).result.grading.summary.correct, 1);
  assert.equal(reopened.listJobs().find(x => x.id === second.id).status, 'failed');
});
test('队列保留左右图片顺序，失败后继续下一份并保存结果', async t => {
  const { store, params } = fixture(t); const first = store.addJob(params), second = store.addJob(params); let calls = 0;
  const queue = createHomeworkQueue(store, async input => {
    assert.equal(input.studentImage, store.imagePath(params.studentImageId)); assert.deepEqual(input.teacherImages, [store.imagePath(params.teacherImageIds[0])]);
    if (++calls === 1) throw new Error('模拟模型失败');
    return { grading: normalizeGrading(raw(question())) };
  });
  await queue.run(); const jobs = store.listJobs(); assert.equal(calls, 2); assert.equal(jobs.find(x => x.id === first.id).status, 'failed'); assert.equal(jobs.find(x => x.id === second.id).status, 'completed');
});

test('单题批改按顺序发送并保存五张学生图，作答标注关联到正确的照片', async t => {
  const { store, params, db, root } = fixture(t);
  const studentImageIds = [params.studentImageId, ...Array.from({ length: 4 }, (_, index) =>
    store.addImage('student', `作答${index + 2}.png`, store.imageBytes(params.studentImageId)).id)];
  const settings = { ...params, provider: 'qwen', studentImageIds };
  assert.throws(() => store.addJob({ ...settings, studentImageIds: [...studentImageIds, params.teacherImageIds[0]] }), /1至5/);
  assert.throws(() => store.addJob({ ...settings, studentImageIds: [studentImageIds[0], studentImageIds[0]] }), /不重复/);
  assert.throws(() => store.addJob({ ...settings, studentImageIds: [studentImageIds[0], params.teacherImageIds[0]] }), /角色/);
  assert.throws(() => store.addJob({ ...settings, studentImageIds: studentImageIds.slice(1) }), /首图/);

  const independent = store.addJob({ ...settings, teacherImageIds: [] });
  const compared = store.addJob(settings);
  const studentPaths = studentImageIds.map(id => store.imagePath(id));
  const marked = raw(question('correct', 'same', { studentRegions: [
    { x: .1, y: .2, w: .3, h: .2, pageIndex: 1 }, { x: .2, y: .5, w: .4, h: .2, pageIndex: 4 },
  ] }));
  const seen = [];
  const queue = createHomeworkQueue(store, input => gradeHomework(input, { qwen: async options => {
    seen.push(input.id);
    assert.deepEqual(options.images, input.id === independent.id ? studentPaths : [...studentPaths, store.imagePath(params.teacherImageIds[0])]);
    assert.match(options.prompt, /前5张图是同一道大题/);
    assert.match(options.prompt, input.id === independent.id ? /用印刷题干和图形独立求解/ : /第6张起是老师答案/);
    assert.throws(() => validateOutput(raw(question()), options.schema), /studentRegions/);
    const invalid = structuredClone(marked);
    invalid.questions[0].studentRegions[0].pageIndex = 5;
    assert.throws(() => validateOutput(invalid, options.schema), /pageIndex/);
    return { data: marked };
  } }));
  await queue.run();
  assert.deepEqual(seen, [independent.id, compared.id]);
  const reopened = new HomeworkStore(db, root);
  for (const task of [independent, compared]) {
    const saved = reopened.getJob(task.id);
    assert.equal(saved.status, 'completed', saved.message);
    assert.deepEqual(saved.studentImageIds, studentImageIds);
    assert.deepEqual(saved.result.grading.questions[0].studentRegions.map(region => region.pageIndex), [1, 4]);
    assert.equal(saved.result.grading.questions[0].referenceSource, task.id === independent.id ? 'model' : undefined);
  }
});

test('独立读取的源小问编号重复或为空时拒绝批改',()=>{
  for(const sourceQuestionLabels of [['(1)','(1)'],['(1)',' (1) '],['(1)',' ']])
    assert.throws(()=>normalizeGrading({...raw(question()),sourceQuestionLabels}),/原稿小问编号为空或重复/);
  const result=normalizeGrading({...raw(question()),sourceQuestionLabels:['(1)','(2)'],questions:[question(),blank({questionLabel:'(2)'})]});
  assert.equal(result.summary.unanswered,1);
});
