import Database from 'better-sqlite3';
import path from 'node:path';
import { analyze } from './analysis.mjs';
import { segmentQuestions } from './segment.mjs';
import { extractTeacherAnswers } from './answer-library-extraction.mjs';
import { MAGPIE_DEFAULT_EFFORT, MAGPIE_DEFAULT_MODEL } from './magpie.mjs';

const [kind, id, rawLimit] = process.argv.slice(2);
const databasePath = process.env.MAGPIE_LIVE_DB;
const model = process.env.MAGPIE_MODEL || MAGPIE_DEFAULT_MODEL;
const effort = process.env.MAGPIE_EFFORT || MAGPIE_DEFAULT_EFFORT;

if (!databasePath) throw new Error('请用 MAGPIE_LIVE_DB 指向只读验证数据库');
if (!['geometry', 'segment', 'answers'].includes(kind) || !id) {
  throw new Error('用法：node verification/magpie-live-check.mjs <geometry|segment|answers> <记录ID> [页数]');
}

const database = new Database(databasePath, { readonly: true, fileMustExist: true });
const dataRoot = path.dirname(databasePath);
const imagePath = imageId => path.join(dataRoot, 'images', imageId);
const pagePath = pageId => path.join(dataRoot, 'answer-library', 'pages', `${pageId}.png`);
const safeProgress = message => process.stderr.write(`${message}\n`);

try {
  if (kind === 'geometry') {
    const job = database.prepare('SELECT id,image_ids FROM jobs WHERE id=?').get(id);
    if (!job) throw new Error('没有找到指定分析记录');
    const images = JSON.parse(job.image_ids).map(imagePath);
    const existingCategories = database.prepare('SELECT name,definition FROM knowledge_categories ORDER BY sort_order,name').all();
    const existingLabels = database.prepare('SELECT name,definition FROM error_labels WHERE enabled=1 ORDER BY sort_order,name').all();
    const result = await analyze({
      images,
      note: '只分析图中完整的一道大题，逐项核验小问、学生原笔迹与订正；不猜测模糊内容。',
      existingLabels,
      existingCategories,
      model,
      effort,
      provider: 'magpie',
      onProgress: safeProgress,
    });
    process.stdout.write(`${JSON.stringify({
      kind,
      recordId: id,
      provider: result.provider,
      requestedModel: result.requestedModel,
      model: result.model,
      effort: result.effort,
      title: result.analysis.title,
      questionNumber: result.analysis.questionNumber || '',
      subquestionLabels: result.analysis.sourceSubquestionLabels,
      errorCount: result.analysis.errors.length,
      uncertainReadingCount: result.analysis.uncertainReadings.length,
      usage: result.usage,
    }, null, 2)}\n`);
  } else if (kind === 'segment') {
    const batch = database.prepare('SELECT id,source_image_ids FROM import_batches WHERE id=?').get(id);
    if (!batch) throw new Error('没有找到指定批量记录');
    const sourceIds = JSON.parse(batch.source_image_ids);
    const images = sourceIds.map(imageId => ({ id: imageId, path: imagePath(imageId) }));
    const candidates = await segmentQuestions({
      images,
      provider: 'magpie',
      model,
      effort,
      note: '五页连续试卷，请按完整大题跨页切分，保留全部小问与必要图形。',
      onProgress: safeProgress,
    });
    process.stdout.write(`${JSON.stringify({
      kind,
      batchId: id,
      imageCount: images.length,
      candidateCount: candidates.length,
      candidates: candidates.map(candidate => ({
        title: candidate.title,
        confidence: candidate.confidence,
        partCount: candidate.parts.length,
        imageIndexes: candidate.parts.map(part => sourceIds.indexOf(part.imageId)),
      })),
    }, null, 2)}\n`);
  } else {
    const limit = rawLimit === undefined ? 1 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('验证页数必须是 1 至 20');
    const document = database.prepare('SELECT id,name FROM answer_documents WHERE id=?').get(id);
    if (!document) throw new Error('没有找到指定教师答案材料');
    const pageRows = database.prepare('SELECT id,page_number FROM answer_pages WHERE document_id=? ORDER BY page_number LIMIT ?').all(id, limit);
    if (!pageRows.length) throw new Error('教师答案材料没有页面');
    const pages = pageRows.map(page => ({ id: page.id, pageNumber: page.page_number, path: pagePath(page.id) }));
    const existingCategories = database.prepare('SELECT name,definition FROM knowledge_categories ORDER BY sort_order,name').all();
    const problems = await extractTeacherAnswers({
      pages,
      provider: 'magpie',
      model,
      effort,
      note: '这是教师版答案原稿。只提取实际可见内容，不自行补写、补证明或把学生版内容混入。',
      existingCategories,
      onProgress: safeProgress,
    });
    process.stdout.write(`${JSON.stringify({
      kind,
      documentId: id,
      pageCount: pages.length,
      problemCount: problems.length,
      problems: problems.map(problem => ({
        title: problem.title,
        source: problem.source,
        questionNumber: problem.questionNumber,
        subquestionCount: problem.subquestions.length,
        expectedSubquestionLabels: problem.expectedSubquestionLabels,
        warningCount: problem.warnings.length,
        regionCount: problem.regions.length,
      })),
    }, null, 2)}\n`);
  }
} finally {
  database.close();
}
