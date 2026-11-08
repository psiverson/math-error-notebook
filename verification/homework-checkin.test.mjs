import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateCheckin, checkinSummary, latestAttempts, matchesHomework, filterCheckins, checkinsCsv, questionExplanation } from '../lib/homework-checkin.mjs';
import { HomeworkStore } from '../lib/homework-store.mjs';
import { reviewHomeworkResult } from '../lib/homework-review.mjs';

test('打卡校验真实日期、分钟数和来源，旧记录保持为空', () => {
  assert.equal(validateCheckin(undefined), null);
  const valid = { date: '2026-11-07', durationMinutes: 35, source: ' 2025年长宁一模 第25题 ' };
  assert.equal(validateCheckin(valid).source, valid.source.trim());
  for (const changed of [{ date: '2026-02-30' }, { durationMinutes: 0 }, { durationMinutes: 1.5 }, { durationMinutes: '30' }, { source: ' ' }]) {
    assert.throws(() => validateCheckin({ ...valid, ...changed }));
  }
});

const attempt = (id, date, image, status = 'completed') => ({
  id, createdAt: `2026-11-07T10:00:0${id}Z`, studentImageId: image, status,
  checkin: { date, source: '2025年长宁一模 第25题', durationMinutes: 30 },
  result: { grading: { title: '几何题', questions: [
    { questionLabel: '(1)', questionStem: '抛物线与直线交点', status: 'correct_same', answerReason: '代入交点满足两个方程' },
    { questionLabel: '(2)', status: 'incorrect_same', methodReason: '位似中心在两点之间，位似比漏写负号' },
    { questionLabel: '(3)', status: 'unanswered' },
  ] } },
});

test('一周按周一边界统计，重复批改不重复计数，失败不算打卡', () => {
  const jobs = [attempt('1', '2026-11-02', 'same'), attempt('2', '2026-11-02', 'same'), attempt('3', '2026-11-02', 'other'), attempt('4', '2026-11-04', 'four'), attempt('5', '2026-11-01', 'previous'), attempt('6', '2026-11-08', 'failed', 'failed')];
  assert.equal(latestAttempts(jobs).length, 4);
  assert.deepEqual(checkinSummary(jobs, '2026-11-07'), { days: 2, minutes: 90, correct: 3, incorrect: 3, review: 0, unanswered: 3 });
  assert.equal(checkinSummary(jobs, '2026-11-09').days, 0);
});

test('搜索题干、具体错因、来源和旧记录，支持多个关键词', () => {
  const job = attempt('1', '2026-11-07', 'one');
  assert.ok(matchesHomework(job, '位似 负号'));
  assert.ok(matchesHomework(job, '抛物线'));
  assert.ok(matchesHomework(job, '长宁'));
  assert.ok(!matchesHomework(job, '概率'));
  assert.ok(matchesHomework({ note: '旧记录来源', result: null }, '旧记录'));
});

test('表格按日期、关键词和小问情况组合筛选，保留同题的全部小问', () => {
  const jobs = [attempt('1', '2026-11-06', 'one'), attempt('2', '2026-11-07', 'two')];
  const filtered = filterCheckins(jobs, { from: '2026-11-07', to: '2026-11-07', outcome: '错误', search: '负号' });
  assert.deepEqual(filtered.map(job => job.id), ['2']);
  assert.equal(filtered[0].result.grading.questions.length, 3);
  assert.equal(filterCheckins(jobs, { outcome: '待核对' }).length, 0);
  assert.equal(filterCheckins(jobs, { from: '2026-11-08', to: '2026-11-01' }).length, 0);
  assert.deepEqual(filterCheckins(jobs).map(job => job.id), ['2', '1']);
});

test('CSV与表格同列，小问缺项留空，保留具体错因并安全转义', () => {
  const first = attempt('1', '2026-11-07', 'one');
  const second = attempt('2', '2026-11-07', 'two');
  second.result.grading.questions = second.result.grading.questions.slice(0, 1);
  second.checkin.source = '=公式,"测试"';
  const csv = checkinsCsv([first, second]);
  assert.ok(csv.startsWith('\uFEFF"打卡日期","题号","答题时长（分钟）","答题情况 1","答题情况 2","答题情况 3"'));
  assert.ok(csv.includes('"2026/11/7"'));
  assert.ok(csv.includes('(2)❌\n错因简述：位似中心在两点之间，位似比漏写负号'));
  assert.ok(csv.includes(`"'=公式,""测试"""`));
  assert.ok(csv.endsWith('"(1)✓","",""'));
  assert.equal(questionExplanation(first.result.grading.questions[0]), '');
});

test('旧作业库无损迁移，新打卡保存并可重新读取', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'homework-checkin-'));
  const database = new Database(':memory:');
  t.after(() => {
    database.close();
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('homework-checkin-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  database.exec('CREATE TABLE homework_jobs (id TEXT PRIMARY KEY, student_image_id TEXT, teacher_image_ids TEXT, provider TEXT, model TEXT, effort TEXT, note TEXT, status TEXT, message TEXT, created_at TEXT, result_json TEXT)');
  database.prepare('INSERT INTO homework_jobs VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('old', 'image', '[]', 'codex', 'model', 'high', '旧作业', 'completed', '完成', '2026-11-01', null);
  const store = new HomeworkStore(database, root);
  assert.equal(store.listJobs()[0].checkin, null);
  assert.equal(store.listJobs()[0].note, '旧作业');
  const image = store.addImage('student', 'test.png', Buffer.from([137,80,78,71,13,10,26,10,0]));
  const checkin = { date: '2026-11-07', durationMinutes: 40, source: '2025年长宁一模 第25题' };
  const job = store.addJob({ studentImageId: image.id, answerSource: 'auto', provider: 'magpie', model: 'model', effort: 'high', checkin });
  assert.deepEqual(store.getJob(job.id).checkin, checkin);
  assert.equal(database.prepare('SELECT count(*) AS total FROM homework_jobs').get().total, 2);
  assert.throws(() => store.reviewQuestion(job.id, { questionLabel: '(2)', outcome: '正确', reason: '' }), /已完成/);
  store.updateJob(job.id, 'completed', '完成', attempt('1', checkin.date, image.id).result);
  const corrected = store.reviewQuestion(job.id, { questionLabel: '(2)', outcome: '正确', reason: '人工核对，原稿有负号' });
  assert.equal(corrected.result.grading.summary.correct, 2);
  assert.equal(store.getJob(job.id).result.grading.questions[1].answerReason, '人工核对，原稿有负号');
  assert.equal(corrected.result.originalGrading.questions[1].status, 'incorrect_same');
});

test('人工修正同步统计、筛选和导出，保留原始结果且拒绝空错因', () => {
  const job = attempt('1', '2026-11-07', 'one');
  assert.throws(() => reviewHomeworkResult(job.result, { questionLabel: '(1)', outcome: '错误', reason: ' ' }), /具体错因/);
  assert.throws(() => reviewHomeworkResult(job.result, { questionLabel: '(9)', outcome: '正确', reason: '' }), /不存在/);
  const fixed = reviewHomeworkResult(job.result, { questionLabel: '(2)', outcome: '正确', reason: '符号识别有误' });
  assert.equal(fixed.grading.summary.correct, 2);
  assert.equal(fixed.grading.summary.incorrect, 0);
  assert.equal(job.result.grading.questions[1].status, 'incorrect_same');
  assert.equal(filterCheckins([{ ...job, result: fixed }], { outcome: '错误' }).length, 0);
  assert.ok(checkinsCsv([{ ...job, result: fixed }]).includes('(2)✓'));
  const again = reviewHomeworkResult(fixed, { questionLabel: '(1)', outcome: '错误', reason: '移项时常数项没有变号' });
  assert.equal(again.originalGrading.questions[0].status, 'correct_same');
  assert.equal(again.originalGrading.questions[1].status, 'incorrect_same');
  assert.equal(again.reviews.length, 2);
  assert.ok(checkinsCsv([{ ...job, result: again }]).includes('移项时常数项没有变号'));
  const skipped = reviewHomeworkResult(again, { questionLabel: '(2)', outcome: '无需答题', reason: '' });
  assert.equal(skipped.grading.questions[1].status, 'not_required');
  assert.equal(skipped.grading.summary.unanswered, 1);
  assert.equal(skipped.grading.summary.notRequired, 1);
  assert.equal(filterCheckins([{ ...job, result: skipped }], { outcome: '无需答题' }).length, 1);
  assert.ok(checkinsCsv([{ ...job, result: skipped }]).includes('(2)无需答题'));
});
