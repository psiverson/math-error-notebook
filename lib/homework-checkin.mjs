export function validateCheckin(value, { exam = false } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('打卡信息无效');
  const { date, durationMinutes, source } = value;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error('请选择有效的打卡日期');
  if (!Number.isInteger(durationMinutes) || durationMinutes < (exam ? 0 : 1) || durationMinutes > 1440) throw new Error('答题时长需为1至1440分钟');
  if (typeof source !== 'string' || !source.trim() || source.length > 200) throw new Error('请填写题目来源，最多200字');
  return { date, durationMinutes, source: source.trim() };
}

export function latestAttempts(jobs) {
  const seen = new Set();
  return [...jobs].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).filter(job => {
    if (!job.checkin || job.status !== 'completed' || !job.result) return false;
    const key = `${job.checkin.date}:${job.studentImageId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isExamJob(job) { return Boolean(job.exam); }

export function examQuestionGroups(job) {
  const groups = new Map();
  for (const question of job.result.grading.questions) {
    const number = question.questionNumber || Number(String(question.questionLabel).match(/\d+/)?.[0]) || 0;
    if (!groups.has(number)) groups.set(number, []);
    groups.get(number).push(question);
  }
  return [...groups.entries()].sort((left, right) => left[0] - right[0]).map(([number, questions]) => ({ number, questions }));
}

export function displayLabel(label) {
  return String(label).replace(/^\d+/, '');
}

export function examDurationFor(job, number) {
  if (!job.exam) return null;
  return job.exam.questionMinutes?.[number] ?? null;
}

export function examRows(jobs) {
  const rows = [];
  for (const job of jobs) {
    for (const group of examQuestionGroups(job)) {
      rows.push({ job, key: `${job.id}-${group.number}`, number: group.number, questions: group.questions,
        date: job.checkin.date, source: job.checkin.source, title: `${job.checkin.source} 第${group.number}题`, duration: examDurationFor(job, group.number),
        cells: group.questions.map(question => ({ label: question.questionLabel, outcome: questionOutcome(question), explanation: questionExplanation(question) })) });
    }
  }
  return rows;
}

export function checkinRows(jobs) {
  const rows = [];
  for (const job of jobs) {
    if (isExamJob(job)) { rows.push(...examRows([job])); continue; }
    rows.push({ job, key: job.id, number: null, questions: job.result.grading.questions, date: job.checkin.date, source: job.checkin.source, duration: job.checkin.durationMinutes,
      title: job.checkin.source,
      cells: job.result.grading.questions.map(question => ({ label: question.questionLabel, outcome: questionOutcome(question), explanation: questionExplanation(question) })) });
  }
  return rows;
}

export function filterCheckinRows(rows, { search = '', from = '', to = '', outcome = '' } = {}) {
  return rows.filter(row => (!from || row.date >= from) && (!to || row.date <= to)
    && matchesRow(row, search) && (!outcome || row.cells.some(cell => cell.outcome === outcome)));
}

export function totalMinutes(rows) {
  const counted = new Set();
  let minutes = 0;
  for (const row of rows) {
    if (isExamJob(row.job)) {
      if (counted.has(row.job.id)) continue;
      counted.add(row.job.id);
      minutes += Object.keys(row.job.exam?.questionMinutes || {}).length
        ? rows.filter(item => item.job.id === row.job.id).reduce((total, item) => total + (item.duration || 0), 0)
        : row.job.checkin.durationMinutes;
      continue;
    }
    minutes += row.duration || 0;
  }
  return minutes;
}

export function checkinSummary(jobs, today) {
  const start = new Date(`${today}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  const attempts = latestAttempts(jobs).filter(job => job.checkin.date >= start.toISOString().slice(0, 10) && job.checkin.date < end.toISOString().slice(0, 10));
  const questions = attempts.flatMap(job => job.result.grading.questions);
  return {
    days: new Set(attempts.map(job => job.checkin.date)).size,
    minutes: attempts.reduce((total, job) => total + job.checkin.durationMinutes, 0),
    correct: questions.filter(question => question.status.startsWith('correct_')).length,
    incorrect: questions.filter(question => question.status.startsWith('incorrect_')).length,
    review: questions.filter(question => question.status === 'needs_review').length,
    unanswered: questions.filter(question => question.status === 'unanswered').length,
  };
}

export function matchesHomework(job, search) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const content = [job.checkin?.source, job.checkin?.date, job.note, job.result?.grading.title,
    ...(job.result?.grading.questions || []).flatMap(question => [question.questionLabel, question.questionStem, question.answerReason, question.methodReason, question.correction, question.studentAnswer]),
    ...(job.teacherAnswers || []).flatMap(answer => [answer.commonStem, ...answer.subquestions.map(question => question.prompt)])].join(' ').toLocaleLowerCase();
  return terms.every(term => content.includes(term));
}

// 整卷每道大题各占一行，关键词只应命中该行的小问，不能把整份试卷一起列出。
export function matchesRow(row, search) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  if (!isExamJob(row.job)) return matchesHomework(row.job, search);
  const content = [row.source, row.date, ...row.questions.flatMap(question => [question.questionLabel, question.questionStem, question.studentAnswer, question.teacherAnswer, question.answerReason, question.methodReason, question.correction])].join(' ').toLocaleLowerCase();
  return terms.every(term => content.includes(term));
}

export function questionOutcome(question) {
  if (question.status === 'not_required') return '无需答题';
  if (question.status === 'unanswered' || question.submissionStatus === 'unanswered') return '未作答';
  if (question.status.startsWith('incorrect_')) return '错误';
  if (question.status.startsWith('correct_')) return '正确';
  return '待核对';
}

export function questionExplanation(question) {
  const outcome = questionOutcome(question);
  if (outcome === '错误' || question.processWarning) return [...new Set([question.answerReason, question.methodReason].filter(Boolean))].join('；') || '原记录未填写具体错因';
  if (outcome === '待核对') return [...new Set([...(question.uncertainReadings || []), question.answerReason, question.methodReason].filter(Boolean))].join('；');
  return '';
}

export function outcomeSymbol(question) {
  const outcome = questionOutcome(question);
  return outcome === '正确' ? '✓' : outcome === '错误' ? '❌' : outcome;
}

export function filterCheckins(jobs, { search = '', from = '', to = '', outcome = '' } = {}) {
  return latestAttempts(jobs).filter(job => (!from || job.checkin.date >= from) && (!to || job.checkin.date <= to)
    && matchesHomework(job, search) && (!outcome || job.result.grading.questions.some(question => questionOutcome(question) === outcome)))
    .sort((left, right) => right.checkin.date.localeCompare(left.checkin.date) || right.createdAt.localeCompare(left.createdAt));
}

export function checkinDateLabel(date) {
  return date.split('-').map(Number).join('/');
}

export function checkinsCsv(jobs) {
  const width = Math.max(1, ...jobs.map(job => job.result.grading.questions.length));
  const rows = [
    ['打卡日期', '题号', '答题时长（分钟）', ...Array.from({ length: width }, (_, index) => `答题情况 ${index + 1}`)],
    ...jobs.map(job => [
      checkinDateLabel(job.checkin.date), job.checkin.source, job.checkin.durationMinutes,
      ...Array.from({ length: width }, (_, index) => {
        const question = job.result.grading.questions[index];
        if (!question) return '';
        const explanation = questionExplanation(question);
        const prefix = questionOutcome(question) === '待核对' ? '待核对原因' : '错因简述';
        return `${question.questionLabel}${outcomeSymbol(question)}${explanation ? `\n${prefix}：${explanation}` : ''}`;
      }),
    ]),
  ];
  const cell = value => {
    let text = String(value);
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = "'" + text;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n');
}

export function examRowsCsv(rows) {
  const width = Math.max(1, ...rows.map(row => row.cells.length));
  const table = [['打卡日期', '题号', '答题时长（分钟）', ...Array.from({ length: width }, (_, index) => `答题情况 ${index + 1}`)]];
  for (const row of rows) table.push([checkinDateLabel(row.date), row.title || row.source, row.duration ?? '',
    ...Array.from({ length: width }, (_, index) => {
      const cell = row.cells[index];
      if (!cell) return '';
      const explanation = cell.explanation;
      const prefix = cell.outcome === '待核对' ? '待核对原因' : '错因简述';
      const symbol = cell.outcome === '正确' ? '✓' : cell.outcome === '错误' ? '❌' : cell.outcome;
      return `${cell.label}${symbol}${explanation ? `\n${prefix}：${explanation}` : ''}`;
    })]);
  const cell = value => {
    let text = String(value);
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = "'" + text;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + table.map(row => row.map(cell).join(',')).join('\r\n');
}

export function checkinRowsCsv(rows) {
  const width = Math.max(1, ...rows.map(row => row.cells.length));
  const table = [['打卡日期', '题号', '答题时长（分钟）', ...Array.from({ length: width }, (_, index) => `答题情况 ${index + 1}`)]];
  for (const row of rows) table.push([checkinDateLabel(row.date), row.title || row.source, row.duration ?? '',
    ...Array.from({ length: width }, (_, index) => {
      const cell = row.cells[index];
      if (!cell) return '';
      const prefix = cell.outcome === '待核对' ? '待核对原因' : '错因简述';
      const symbol = cell.outcome === '正确' ? '✓' : cell.outcome === '错误' ? '❌' : cell.outcome;
      return `${cell.label}${symbol}${cell.explanation ? `\n${prefix}：${cell.explanation}` : ''}`;
    })]);
  const cell = value => {
    let text = String(value);
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = "'" + text;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + table.map(row => row.map(cell).join(',')).join('\r\n');
}
