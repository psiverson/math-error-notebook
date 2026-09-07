// Keep library order; a full-page question always starts a new sheet.
export function paginateQuestions(questions) {
  const pages = [];
  for (const question of questions) {
    const last = pages.at(-1);
    if (question.layout === 'blank' && last?.every(q => q.layout === 'blank') && last.length < 3) last.push(question);
    else pages.push([question]);
  }
  return pages;
}
