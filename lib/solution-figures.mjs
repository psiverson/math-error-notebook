import { randomUUID } from 'node:crypto';
import { drawingSvg } from './figures.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function text(value, name, maximum, { nonempty = false } = {}) {
  if (typeof value !== 'string' || value.length > maximum || (nonempty && !value.trim())) {
    throw new Error(`${name}须为${nonempty ? '非空' : ''}文字，且不得超过 ${maximum} 字`);
  }
  return value.trim();
}

export function cleanSolutionFigures(value, maximum = 6) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`过程图须为列表，且不得超过 ${maximum} 张`);
  const used = new Set();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`过程图第 ${index + 1} 张格式无效`);
    const title = text(entry.title, `过程图第 ${index + 1} 张标题`, 80, { nonempty: true });
    const caption = text(entry.caption ?? '', `过程图第 ${index + 1} 张说明`, 400);
    if (!Array.isArray(entry.elements) || !entry.elements.length) throw new Error(`过程图第 ${index + 1} 张没有可绘制内容`);
    drawingSvg(entry.elements);
    let id = typeof entry.id === 'string' && UUID.test(entry.id) ? entry.id : randomUUID();
    if (used.has(id)) id = randomUUID();
    used.add(id);
    return { id, title, caption, elements: structuredClone(entry.elements) };
  });
}

export function solutionFigurePreview(figure) {
  return `data:image/svg+xml;base64,${Buffer.from(drawingSvg(figure.elements)).toString('base64')}`;
}

export function solutionFigureStore(store) {
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS solution_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, figures_json TEXT NOT NULL)',
  );
  return {
    get(jobId) {
      const row = store.db.prepare('SELECT figures_json FROM solution_figures WHERE job_id=?').get(jobId);
      return row ? cleanSolutionFigures(JSON.parse(row.figures_json)) : [];
    },
    save(jobId, figures) {
      const job = store.state.jobs.find(item => item.id === jobId);
      if (!job?.result) throw new Error('题目不存在或尚未完成分析');
      const clean = cleanSolutionFigures(figures);
      store.db.prepare(
        'INSERT INTO solution_figures(job_id,figures_json) VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET figures_json=excluded.figures_json',
      ).run(jobId, JSON.stringify(clean));
      return clean;
    },
  };
}
