import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { gradeHomework } from './grading.mjs';
import { normalizeExam, mergeExamParts, EXAM_RANGES, normalizeExamOutline, planExamRanges } from '../lib/exam-grading.mjs';
import { HomeworkStore } from '../lib/homework-store.mjs';
import { examRows, examDurationFor, totalMinutes, checkinRowsCsv, filterCheckinRows } from '../lib/homework-checkin.mjs';

const base = (extra = {}) => ({
  questionLabel: '1', questionStem: '抛物线的顶点坐标', submissionStatus: 'answered',
  studentAnswer: 'A', teacherAnswer: 'A', studentMethod: '', teacherMethod: '',
  answerComparison: 'correct', methodComparison: 'same', methodValidity: 'valid',
  answerReason: '', methodReason: '', correction: '', uncertainReadings: [], studentRegions: [],
  questionNumber: 1, questionType: 'choice', studentPageIndex: 0, ...extra,
});

const choice = (number, extra = {}) => base({ questionLabel: String(number), questionNumber: number, questionType: number <= 6 ? 'choice' : 'fill', ...extra });

const choicePart = () => ({
  title: '松江一模', pairMatches: true, pairNote: '',
  sourceQuestionLabels: Array.from({ length: 18 }, (_, index) => String(index + 1)), uncertainReadings: [],
  questions: Array.from({ length: 18 }, (_, index) => index === 1
    ? choice(2, { studentAnswer: 'C', teacherAnswer: 'B', answerComparison: 'incorrect' })
    : choice(index + 1)),
});

const writtenPart = () => ({
  title: '松江一模', pairMatches: true, pairNote: '',
  sourceQuestionLabels: ['19(1)', '20(1)', '21(1)', '22(1)', '23(1)', '23(2)', '24(1)', '24(2)①', '24(2)②', '25(1)', '25(2)', '25(3)'], uncertainReadings: [],
  questions: [
    base({ questionLabel: '19(1)', questionNumber: 19, questionType: 'written', studentAnswer: '30', teacherAnswer: '30',
      studentMethod: '周长公式', teacherMethod: '周长公式', answerReason: '周长计算一致', methodReason: '步骤一致' }),
    base({ questionLabel: '24(2)①', questionNumber: 24, questionType: 'written', studentAnswer: '3', teacherAnswer: '5',
      studentMethod: '设P坐标', teacherMethod: '切线性质', answerComparison: 'incorrect', methodComparison: 'different', methodValidity: 'invalid',
      answerReason: '联立直线与抛物线后未排除增根', methodReason: '代入后未验证抛物线方程', correction: '需代回检验' }),
    ...['20(1)', '21(1)', '22(1)', '23(1)', '23(2)', '24(1)', '24(2)②', '25(1)', '25(2)', '25(3)'].map(label => base({
      questionLabel: label, questionNumber: Number(label.match(/\d+/)[0]), questionType: 'written',
      studentAnswer: '2', teacherAnswer: '2', studentMethod: '常规解法', teacherMethod: '常规解法', answerReason: '结果一致', methodReason: '步骤一致',
    })),
  ],
});

const partForRange = (from, to) => {
  if (from === 1) return choicePart();
  const all = writtenPart();
  return { ...all, questions: all.questions.filter(question => question.questionNumber >= from && question.questionNumber <= to) };
};

test('选择填空只判对错，不生成错因；解答题保留具体错因', () => {
  const part = normalizeExam(choicePart(), 1, { from: 1, to: 18 });
  assert.equal(part.questions.length, 18);
  assert.equal(part.questions[0].answerReason, '');
  assert.equal(part.questions[0].methodReason, '');
  assert.equal(part.questions[0].status, 'correct_same');
  assert.equal(part.questions[1].status, 'incorrect_same');
  assert.equal(part.questions[1].answerReason, '');
  const written = normalizeExam(writtenPart(), 1, { from: 19, to: 25 });
  const wrong = written.questions.find(question => question.questionLabel === '24(2)①');
  assert.equal(wrong.answerReason, '联立直线与抛物线后未排除增根');
  assert.equal(wrong.status, 'incorrect_different');
  assert.equal(wrong.processWarning, true);
});

test('题号越界、题型错误和缺少小问都会被拒绝', () => {
  const short = { ...choicePart(), questions: choicePart().questions.slice(0, 17) };
  assert.throws(() => normalizeExam(short, 1, { from: 1, to: 18 }), /遗漏第18题/);
  assert.throws(() => normalizeExam({ ...choicePart(), questions: [base({ questionLabel: '19(1)', questionNumber: 19, questionType: 'written' })] }, 1, { from: 1, to: 18 }), /范围外/);
  assert.throws(() => normalizeExam({ ...choicePart(), questions: [base({ questionType: 'fill' })] }, 1, { from: 1, to: 18 }), /题型对应错误/);
  assert.throws(() => normalizeExam({ ...choicePart(), questions: [base({ studentPageIndex: 3 })] }, 1, { from: 1, to: 18 }), /页码越界/);
  assert.throws(() => normalizeExam({ ...choicePart(), questions: [...choicePart().questions, base({ questionLabel: '1' })] }, 1, { from: 1, to: 18 }), /重复/);
});

test('整卷分段调用模型并合并，题号覆盖1至25', async () => {
  const prompts = [];
  const adapter = async ({ prompt }) => {
    prompts.push(prompt);
    const [from, to] = EXAM_RANGES[prompts.length - 1];
    return { data: partForRange(from, to) };
  };
  const result = await gradeHomework({
    studentImage: 'student.png', studentImages: ['student.png'], teacherImages: ['answer.png'], paperImages: ['paper.png'],
    answerSource: 'images', provider: 'magpie', model: 'model', effort: 'high', exam: { studentImageIds: ['a'], paperImageIds: ['b'], choiceMinutes: 30, writtenMinutes: 40 },
  }, { magpie: adapter });
  assert.equal(prompts.length, EXAM_RANGES.length);
  assert.ok(prompts[0].includes('第1至18题'));
  assert.ok(prompts[1].includes('第19至20题'));
  assert.ok(prompts[2].includes('第21至22题'));
  assert.ok(prompts[5].includes('第25至25题'));
  assert.equal(result.grading.questions.length, 30);
  assert.equal(result.grading.questions[0].questionNumber, 1);
  assert.equal(result.grading.questions.find(question => question.questionLabel === '24(2)①').questionNumber, 24);
  assert.equal(result.grading.summary.correct, 28);
  assert.equal(result.grading.summary.incorrect, 2);
});

test('整卷逐题用时默认留空，人工填写后进入统计与导出', () => {
  const job = { id: 'j1', exam: { studentImageIds: ['a'], paperImageIds: [], choiceMinutes: 30, writtenMinutes: 45 },
    checkin: { date: '2026-11-07', durationMinutes: 75, source: '2026年松江区初三数学一模' },
    result: { grading: { title: '整卷', questions: [
      { questionLabel: '17', questionNumber: 17, status: 'correct_same', statusLabel: '正确' },
      { questionLabel: '18', questionNumber: 18, status: 'correct_same', statusLabel: '正确' },
      { questionLabel: '19(1)', questionNumber: 19, status: 'incorrect_same', statusLabel: '错误', answerReason: '算错' },
      { questionLabel: '25', questionNumber: 25, status: 'correct_same', statusLabel: '正确' },
    ], summary: { total: 4, correct: 3, incorrect: 1, needsReview: 0, differentMethod: 0, unanswered: 0 } } } };
  assert.equal(examDurationFor(job, 17), null);
  assert.equal(examDurationFor(job, 18), null);
  assert.equal(examDurationFor(job, 19), null);
  assert.equal(examDurationFor(job, 25), null);
  const rows = examRows([job]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].duration, null);
  assert.equal(rows[3].duration, null);
  assert.equal(totalMinutes(rows), 75);
  const csv = checkinRowsCsv(rows);
  assert.ok(csv.includes('"2026/11/7","2026年松江区初三数学一模 第19题",""'));
  job.exam.questionMinutes = { 19: 10, 25: 5 };
  job.checkin.durationMinutes = 15;
  assert.equal(examDurationFor(job, 19), 10);
  assert.equal(examDurationFor(job, 25), 5);
  assert.equal(totalMinutes(examRows([job])), 15);
  assert.ok(checkinRowsCsv(examRows([job])).includes('"2026/11/7","2026年松江区初三数学一模 第25题","5"'));
});

test('整卷按大题分行后，关键词只命中该行小问', () => {
  const job = { id: 'j2', exam: { studentImageIds: ['a'], paperImageIds: [], choiceMinutes: 30, writtenMinutes: 45 },
    checkin: { date: '2026-11-07', durationMinutes: 75, source: '2026年松江区初三数学一模' },
    result: { grading: { title: '整卷', questions: [
      { questionLabel: '19', questionNumber: 19, status: 'correct_same', statusLabel: '正确', questionStem: '求抛物线解析式' },
      { questionLabel: '24(2)①', questionNumber: 24, status: 'incorrect_same', statusLabel: '错误', answerReason: '所写P(5,-7/2)违反P位于第一象限的条件' },
    ], summary: { total: 2, correct: 1, incorrect: 1, needsReview: 0, differentMethod: 0, unanswered: 0 } } } };
  const rows = examRows([job]);
  assert.deepEqual(filterCheckinRows(rows, { search: '第一象限' }).map(row => row.number), [24]);
  assert.deepEqual(filterCheckinRows(rows, { search: '抛物线' }).map(row => row.number), [19]);
  assert.deepEqual(filterCheckinRows(rows, { search: '松江区' }).map(row => row.number), [19, 24]);
  assert.equal(filterCheckinRows(rows, { search: '第一象限', outcome: '正确' }).length, 0);
});

test('整卷任务入库保存三组图片与两组用时', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'exam-store-'));
  const database = new Database(':memory:');
  t.after(() => {
    database.close();
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('exam-store-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  const store = new HomeworkStore(database, root);
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const student = store.addImage('student', 'card-1.png', bytes);
  const answer = store.addImage('teacher', 'answer-1.png', bytes);
  const paper = store.addImage('paper', 'paper-1.png', bytes);
  const job = store.addJob({ studentImageId: student.id, teacherImageIds: [answer.id], answerSource: 'images',
    provider: 'magpie', model: 'model', effort: 'high',
    checkin: { date: '2026-11-07', durationMinutes: 75, source: '2026年松江区初三数学一模' },
    exam: { studentImageIds: [student.id], paperImageIds: [paper.id], choiceMinutes: 30, writtenMinutes: 45 } });
  const stored = store.getJob(job.id);
  assert.deepEqual(stored.exam.choiceMinutes, 30);
  assert.deepEqual(stored.exam.writtenMinutes, 45);
  assert.equal(store.examImages(job.id).studentImages.length, 1);
  assert.equal(store.examImages(job.id).paperImages.length, 1);
  const blank = store.addJob({ studentImageId: student.id, teacherImageIds: [answer.id], answerSource: 'images', provider: 'magpie', model: 'm', effort: 'high',
    checkin: { date: '2026-11-07', durationMinutes: 0, source: 'x' },
    exam: { studentImageIds: [student.id], paperImageIds: [], choiceMinutes: null, writtenMinutes: null } });
  assert.equal(blank.checkin.durationMinutes, 0);
  assert.throws(() => store.updateExamDuration(blank.id, 19, 10), /尚未批改完成/);
  store.updateJob(blank.id, 'completed', '批改完成', { grading: { questions: [{ questionNumber: 19 }] } });
  const edited = store.updateExamDuration(blank.id, 19, 10);
  assert.equal(edited.exam.questionMinutes[19], 10);
  assert.equal(edited.checkin.durationMinutes, 10);
  assert.equal(store.updateExamDuration(blank.id, 19, null).checkin.durationMinutes, 0);
  assert.throws(() => store.updateExamDuration(blank.id, 19, 1441), /时长无效/);
});

test('整卷范围覆盖选填与解答，解答分段以免超出输出上限', () => {
  assert.deepEqual(EXAM_RANGES, [[1, 18], [19, 20], [21, 22], [23, 23], [24, 24], [25, 25]]);
  const covered = EXAM_RANGES.filter(([from]) => from >= 19).flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, index) => from + index));
  assert.deepEqual(covered, [19, 20, 21, 22, 23, 24, 25]);
});

test('通用整卷支持物理等其他学科：自动探测题数、允许同一大题多小问混合题型并分段合并', async () => {
  const outline = normalizeExamOutline({
    title: '2026年杨浦区初三物理一模',
    subject: '初中物理',
    questions: [
      ...Array.from({ length: 12 }, (_, i) => ({ questionNumber: i + 1, kind: 'mixed' })),
      ...Array.from({ length: 5 }, (_, i) => ({ questionNumber: 13 + i, kind: 'subjective' })),
    ],
  });
  assert.equal(outline.questions.length, 17);
  const planned = planExamRanges(outline);
  assert.deepEqual(planned.map(r => [r.from, r.to]), [[1, 4], [5, 8], [9, 12], [13, 14], [15, 16], [17, 17]]);

  // Verify mixed subquestions under Q1 (fill + choice) and Q5 (written drawing + choice) pass general normalization.
  const physicsPart = {
    title: '杨浦初三物理一模',
    pairMatches: true,
    pairNote: '',
    sourceQuestionLabels: ['1(1)', '1(2)a', '1(2)b', '5(1)', '5(2)'],
    uncertainReadings: [],
    questions: [
      base({ questionLabel: '1(1)', questionNumber: 1, questionType: 'fill', studentAnswer: '动', teacherAnswer: '动' }),
      base({ questionLabel: '1(2)a', questionNumber: 1, questionType: 'choice', studentAnswer: 'C', teacherAnswer: 'C' }),
      base({ questionLabel: '1(2)b', questionNumber: 1, questionType: 'choice', studentAnswer: 'B', teacherAnswer: 'A', answerComparison: 'incorrect' }),
      base({
        questionLabel: '5(1)', questionNumber: 5, questionType: 'written',
        studentAnswer: '支持力方向竖直向上，未标F=750N', teacherAnswer: '作用点在重心，竖直向上，标F=750N',
        studentMethod: '受力示意图', teacherMethod: '受力示意图',
        answerComparison: 'incorrect', methodComparison: 'same', methodValidity: 'invalid',
        answerReason: '漏标支持力大小F=750N', methodReason: '作图缺少力的大小标注', correction: '在箭头旁标注F=750N',
      }),
      base({ questionLabel: '5(2)', questionNumber: 5, questionType: 'choice', studentAnswer: 'B', teacherAnswer: 'B' }),
    ],
  };
  const normalized = normalizeExam(physicsPart, 2, { template: 'general', numbers: [1, 5] });
  assert.equal(normalized.questions.length, 5);
  assert.equal(normalized.questions.find(q => q.questionLabel === '5(1)').answerReason, '漏标支持力大小F=750N');
  assert.equal(normalized.questions.find(q => q.questionLabel === '1(2)b').answerReason, '');
  // Duplicate subquestion label in general mode is rejected; missing expected number is rejected.
  assert.throws(() => normalizeExam({ ...physicsPart, questions: [...physicsPart.questions, physicsPart.questions[0]] }, 2, { template: 'general', numbers: [1, 5] }), /重复小问/);
  assert.throws(() => normalizeExam(physicsPart, 2, { template: 'general', numbers: [1, 2, 5] }), /遗漏第2题/);

  // End-to-end gradeHomework with template='general' runs outline detection first, then grades each planned range.
  let callIndex = 0;
  const result = await gradeHomework({
    studentImage: 's.png', studentImages: ['s.png'], teacherImages: ['t.png'], paperImages: ['p.png'],
    answerSource: 'images', provider: 'gemini', model: 'gemini-4-neon', effort: 'high',
    exam: { studentImageIds: ['s'], paperImageIds: ['p'], choiceMinutes: 25, writtenMinutes: 35, template: 'general' },
  }, {
    gemini: async ({ schema }) => {
      callIndex++;
      if (callIndex === 1) {
        assert.ok(schema.properties.subject);
        return {
          data: {
            title: '2026杨浦物理一模',
            subject: '初中物理',
            questions: [
              { questionNumber: 1, kind: 'mixed' },
              { questionNumber: 5, kind: 'mixed' },
              { questionNumber: 17, kind: 'subjective' },
            ],
          },
          model: 'gemini-4-neon-high',
        };
      }
      if (callIndex === 2) return { data: physicsPart, model: 'gemini-4-neon-high' };
      return {
        data: {
          title: '2026杨浦物理一模', pairMatches: true, pairNote: '',
          sourceQuestionLabels: ['17(1)', '17(2)'], uncertainReadings: [],
          questions: [
            base({ questionLabel: '17(1)', questionNumber: 17, questionType: 'fill', studentAnswer: '1.5', teacherAnswer: '1.5' }),
            base({ questionLabel: '17(2)', questionNumber: 17, questionType: 'written', studentAnswer: '串联接入电压表', teacherAnswer: '并联接在小灯泡两端',
              studentMethod: '电路连线', teacherMethod: '电路连线', answerComparison: 'incorrect', methodComparison: 'different', methodValidity: 'invalid',
              answerReason: '电压表串联进干路', methodReason: '电压表应与小灯泡并联', correction: '改接为与小灯泡并联' }),
          ],
        },
        model: 'gemini-4-neon-high',
      };
    },
  });
  assert.equal(callIndex, 3);
  assert.equal(result.grading.questions.length, 7);
  assert.equal(result.grading.questions.at(-1).questionNumber, 17);
  assert.equal(result.grading.summary.incorrect, 3);
});
