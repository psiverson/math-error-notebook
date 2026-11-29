import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyze } from './analysis.mjs';
import { segmentQuestions } from './segment.mjs';
import { redrawFigure } from './redraw.mjs';
import { generateSolutionFigures } from './solution-figures.mjs';
import { gradeHomework } from './grading.mjs';
import { extractTeacherAnswers } from './answer-library-extraction.mjs';
import { matchHomeworkAnswers } from './homework-answer-match.mjs';
import { LocalStore } from './local-store.mjs';
import { HomeworkStore } from '../lib/homework-store.mjs';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { createBatch } from '../lib/batch-import.mjs';
import { figureChannelFor } from '../lib/automatic-figures.mjs';

const model = 'gemini-4-neon';
const effort = 'high';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function fixture(schema) {
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, fixture(child)]));
  if (schema.type === 'array') return [];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 0;
  return schema.enum?.[0] || '合成题干';
}

test('gemini provider works across analyze, segment, grade, extract, match, redraw, solution figures, and stores', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gemini-wf-'));
  const img = path.join(dir, 'q.png');
  writeFileSync(img, png);

  try {
    const calls = [];
    const fakeGemini = async opts => {
      calls.push(opts.model);
      return { data: fixture(opts.schema), model: opts.model, usage: { input_tokens: 10, output_tokens: 5 } };
    };

    const analyzed = await analyze({ images: [img], model, effort, provider: 'gemini' }, { gemini: fakeGemini });
    assert.equal(analyzed.provider, 'gemini');
    assert.equal(analyzed.model, model);

    const segmented = await segmentQuestions({
      images: [{ id: 'img-1', path: img }],
      provider: 'gemini',
      model,
      effort,
    }, {
      gemini: async () => ({
        data: { candidates: [{ title: '第1题', confidence: 'high', note: '', parts: [{ imageIndex: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.5 }] }], note: '' },
      }),
    });
    assert.equal(segmented.length, 1);

    const redrawn = await redrawFigure(img, model, effort, '如图，求证。', 'gemini', false, {
      gemini: async () => ({ data: { notes: '', elements: [{ type: 'line', x: 50, y: 50, x2: 200, y2: 200, rx: 0, ry: 0, text: '', d: '' }] } }),
    });
    assert.equal(redrawn.elements.length, 1);

    const solutionFigs = await generateSolutionFigures({
      images: [img],
      model,
      effort,
      question: '如图，求证。',
      solution: '连接 AC。',
      provider: 'gemini',
    }, {
      remote: async () => ({ data: { diagrams: [] } }),
    });
    assert.deepEqual(solutionFigs, []);

    const graded = await gradeHomework({
      studentImages: [img],
      teacherImages: [img],
      provider: 'gemini',
      model,
      effort,
    }, {
      gemini: async () => ({
        data: {
          title: '几何题',
          pairMatches: true,
          pairNote: '',
          sourceQuestionLabels: ['(1)'],
          uncertainReadings: [],
          questions: [{
            questionLabel: '(1)',
            questionStem: '求值',
            submissionStatus: 'answered',
            studentAnswer: '2',
            teacherAnswer: '2',
            studentMethod: '代数法',
            teacherMethod: '代数法',
            answerComparison: 'correct',
            methodComparison: 'same',
            methodValidity: 'valid',
            answerReason: '一致',
            methodReason: '正确',
            correction: '',
            uncertainReadings: [],
            studentRegions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          }],
        },
        model,
      }),
    });
    assert.equal(graded.provider, 'gemini');
    assert.equal(graded.model, model);

    const extracted = await extractTeacherAnswers({
      pages: [{ id: 'p1', path: img, pageNumber: 1 }],
      provider: 'gemini',
      model,
      effort,
    }, {
      gemini: async () => ({
        data: {
          problems: [{
            title: '第24题',
            source: '一模',
            questionNumber: '24',
            grade: '九年级',
            commonStem: '已知条件',
            sharedSolution: '',
            diagramNotes: '',
            subquestions: [{ label: '(1)', prompt: '求 x', answer: '1', solution: '解得 x=1' }],
            expectedSubquestionLabels: ['(1)'],
            knowledgePoints: ['函数'],
            warnings: [],
            regions: [],
          }],
          warnings: [],
        },
      }),
    });
    assert.equal(extracted.length, 1);

    const matched = await matchHomeworkAnswers({
      studentImages: [img],
      provider: 'gemini',
      model,
      effort,
      candidates: [{
        id: randomUUID(),
        documentId: randomUUID(),
        version: 1,
        reviewStatus: 'verified',
        createdAt: '2026-10-05T00:00:00.000Z',
        updatedAt: '2026-10-05T00:00:00.000Z',
        duplicateIds: [],
        title: '第24题',
        source: '一模',
        questionNumber: '24',
        grade: '九年级',
        commonStem: '点A的坐标为(2,-3)，直线经过原点和点A。',
        sharedSolution: '',
        diagramNotes: '',
        subquestions: [{ id: randomUUID(), label: '(1)', prompt: '求直线解析式。', answer: 'y=-3x/2', solution: '代入点A。' }],
        expectedSubquestionLabels: ['(1)'],
        knowledgePoints: ['一次函数'],
        warnings: [],
        regions: [],
      }],
    }, {
      gemini: async () => ({
        data: {
          observedProblemCount: 1,
          countCertain: true,
          problems: [{
            source: '一模',
            sourceCertain: true,
            questionNumber: '24',
            questionNumberCertain: true,
            commonStem: '点A的坐标为(2,-3)，直线经过原点和点A。',
            expectedSubquestionLabels: ['(1)'],
            subquestions: [{ label: '(1)', prompt: '求直线解析式。' }],
            complete: true,
            uncertainties: [],
          }],
          uncertainties: [],
        },
      }),
    });
    assert.equal(matched.mode, 'library');

    // Verify all SQLite stores accept provider='gemini'
    const store = new LocalStore(path.join(dir, 'data'));
    const uploaded = store.addImage('q.png', png);
    const job = store.addJob({ imageIds: [uploaded.id], model, effort, note: '', provider: 'gemini' });
    assert.equal(job.provider, 'gemini');
    const batch = createBatch(store, { sourceImageIds: [uploaded.id], provider: 'gemini', model, effort });
    assert.equal(batch.provider, 'gemini');

    const hwStore = new HomeworkStore(store.db, path.join(dir, 'data', 'hw'));
    const sImg = hwStore.addImage('student', 's.png', png);
    const tImg = hwStore.addImage('teacher', 't.png', png);
    const hwJob = await hwStore.addJob({ studentImageIds: [sImg.id], teacherImageIds: [tImg.id], provider: 'gemini', model, effort, note: '' });
    assert.equal(hwJob.provider, 'gemini');

    const ansStore = new AnswerLibraryStore(store.db, path.join(dir, 'data', 'ans'));
    const doc = ansStore.addDocument({
      name: 'a.png',
      originals: [{ name: 'a.png', mime: 'image/png', bytes: png }],
      pages: [{ mime: 'image/png', width: 100, height: 200, bytes: png }],
    }).document;
    ansStore.createRecognition(doc.id, { provider: 'gemini', model, effort, note: '', executionMode: 'single' });
    assert.equal(store.db.prepare('SELECT provider FROM answer_documents WHERE id=?').get(doc.id).provider, 'gemini');

    assert.deepEqual(figureChannelFor({ provider: 'gemini', model, effort }), { provider: 'gemini', model, effort });
    store.close();
    assert.ok(calls.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
