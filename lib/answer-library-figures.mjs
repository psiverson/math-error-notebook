import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const DISTRICTS = ['普陀', '长宁', '崇明', '徐汇', '黄浦', '静安', '虹口', '宝山', '松江', '嘉定', '闵行', '浦东', '杨浦', '奉贤', '金山', '青浦', '松江'];

function textOf(...values) {
  return values.filter(value => typeof value === 'string').join(' ');
}

/** Year, district and question number identify one exam paper item. */
export function examKey(...values) {
  const text = textOf(...values);
  const year = text.match(/(20\d{2})\s*年?/)?.[1] || '';
  const district = DISTRICTS.find(name => text.includes(name)) || '';
  const number = text.match(/第\s*(\d{1,2})\s*题/)?.[1] || text.match(/(\d{1,2})\s*题/)?.[1] || '';
  return { year, district, number };
}

export function sameExam(a, b) {
  return Boolean(a.year && a.district && a.number && a.year === b.year && a.district === b.district && a.number === b.number);
}

/** Printed figures beside the stem, not the ones drawn inside the worked solution. */
export function stemDiagramRegions(regions) {
  const list = Array.isArray(regions) ? regions : [];
  const stem = list.find(region => region.kind === 'stem' && !region.subquestionId);
  if (!stem) return [];
  const page = list.filter(region => region.pageId === stem.pageId);
  const solutionAt = page.findIndex(region => region.kind === 'solution');
  return (solutionAt < 0 ? page : page.slice(0, solutionAt))
    .filter(region => region.kind === 'diagram' && Number.isFinite(region.x) && Number.isFinite(region.y) && Number.isFinite(region.w) && Number.isFinite(region.h) && region.w > 0.01 && region.h > 0.01);
}

/** Two character Chinese fragments tell questions about different topics apart. */
function chineseGrams(text) {
  const flat = String(text).replace(/\\[a-zA-Z]+/g, ' ').replace(/\s+/g, '');
  const grams = new Set();
  for (const run of flat.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let index = 0; index + 2 <= run.length; index++) grams.add(run.slice(index, index + 2));
  }
  return grams;
}

/** Distinctive tokens: a shared coordinate pair proves the two stems are the same question. */
function tokens(text) {
  const flat = String(text).replace(/\s+/g, '');
  return {
    coords: new Set([...flat.matchAll(/[A-Za-z]\(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\)/g)].map(match => match[0])),
    numbers: new Set([...flat.matchAll(/\d+(?:\.\d+)?/g)].map(match => match[0]).filter(value => Number(value) > 1)),
    grams: chineseGrams(text),
  };
}

export function stemSimilarity(left, right) {
  if (!left || !right) return 0;
  const a = tokens(left), b = tokens(right);
  const coords = [...a.coords].filter(value => b.coords.has(value)).length;
  const numbers = [...a.numbers].filter(value => b.numbers.has(value)).length;
  const shared = [...a.grams].filter(value => b.grams.has(value)).length;
  // How much of the shorter wording the other side repeats, so a question about
  // the same topic but different numbers does not score like the same question.
  const coverage = shared / Math.max(1, Math.min(a.grams.size, b.grams.size));
  return coords * 3 + Math.min(numbers, 6) + Math.round(coverage * 20);
}

/** Everything the teacher wrote for this question, stem and sub questions together. */
export function answerText(problem) {
  return textOf(problem?.commonStem, ...(problem?.subquestions || []).map(subquestion => subquestion?.prompt));
}

/** How many numbered figures (图1, 图2, ...) the question prints. */
export function numberedFigures(...texts) {
  const numbers = texts.flatMap(text => [...String(text || '').matchAll(/图\s*(\d{1,2})/g)].map(match => Number(match[1])));
  return numbers.length ? Math.max(...numbers) : 0;
}

/**
 * Find the teacher answer entry that holds this exam question.
 * The paper, the district and the question number must line up; a missing year
 * is tolerated because the stem itself then has to carry the match.
 */
export function findAnswerProblem(answerStore, job) {
  const analysis = job.result?.analysis || {};
  const key = examKey(analysis.title, analysis.source, analysis.questionNumber, analysis.recognizedQuestion);
  if (!key.district || !key.number) return null;
  const candidates = answerStore.listProblems().filter(problem => {
    if (problem.reviewStatus !== 'verified') return false;
    const other = examKey(problem.title, problem.source, problem.questionNumber);
    if (!other.district || !other.number || other.district !== key.district || other.number !== key.number) return false;
    if (key.year && other.year && key.year !== other.year) return false;
    return stemDiagramRegions(problem.regions).length > 0;
  });
  const stem = analysis.recognizedQuestion || analysis.commonStem || '';
  const scored = candidates
    .map(problem => ({ problem, score: stemSimilarity(stem, answerText(problem)) }))
    .filter(entry => entry.score >= (key.year ? 18 : 16))
    .sort((a, b) => b.score - a.score
      || Number(examKey(b.problem.title, b.problem.source).year === key.year) - Number(examKey(a.problem.title, a.problem.source).year === key.year));
  // Two entries of the same paper scoring alike means the question is not identified.
  if (scored[1] && scored[0].score - scored[1].score < 3) return null;
  return scored[0]?.problem || null;
}

export function answerPagePath(root, pageId) {
  return path.join(path.resolve(root, 'answer-library', 'pages'), `${pageId}.png`);
}

/** Pixel rectangle of a page relative region. */
function pixelRect(region, width, height) {
  const left = Math.min(width - 1, Math.max(0, Math.floor(region.x * width)));
  const top = Math.min(height - 1, Math.max(0, Math.floor(region.y * height)));
  const right = Math.min(width, Math.max(left + 1, Math.ceil((region.x + region.w) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.ceil((region.y + region.h) * height)));
  return { left, top, width: right - left, height: bottom - top };
}

/** Rows that carry ink, grouped into runs. */
function rowRuns(mask, width, height) {
  const runs = [];
  let start = -1;
  for (let y = 0; y < height; y++) {
    let has = false;
    for (let x = 0; x < width; x++) if (mask[y * width + x]) { has = true; break; }
    if (has && start < 0) start = y;
    if (!has && start >= 0) { runs.push([start, y - 1]); start = -1; }
  }
  if (start >= 0) runs.push([start, height - 1]);
  return runs;
}

/**
 * Drawings inside one printed region, one block per figure.
 * The paragraph under the figure and side by side figures are separated, so the
 * crop stays a picture instead of a scan of half a page.
 */
export async function figureBlocks(file, region) {
  const bytes = readFileSync(file);
  const { width, height } = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata();
  const rect = pixelRect(region, width, height);
  const { data, info } = await sharp(bytes, { limitInputPixels: 100_000_000 }).extract(rect).greyscale().raw().toBuffer({ resolveWithObject: true });
  const mask = new Uint8Array(info.width * info.height);
  for (let index = 0; index < mask.length; index++) mask[index] = data[index] < 170 ? 1 : 0;
  const bands = rowRuns(mask, info.width, info.height);
  if (!bands.length) return [];
  // The picture is the top band; a clear gap below it opens the text that follows.
  const figure = [bands[0]];
  for (const band of bands.slice(1)) {
    if (band[0] - figure[figure.length - 1][1] > info.height * 0.03) break;
    figure.push(band);
  }
  const top = figure[0][0], bottom = figure[figure.length - 1][1];
  // A drawing fills its own box; a box that is mostly empty means the region
  // was marked on the wrong place and the crop would cut the figure in half.
  if ((bottom - top + 1) / info.height < 0.35) return [];
  const inkColumns = new Uint8Array(info.width);
  for (let x = 0; x < info.width; x++) {
    for (let y = top; y <= bottom; y++) if (mask[y * info.width + x]) { inkColumns[x] = 1; break; }
  }
  const gapLimit = Math.max(12, Math.round(info.width * 0.02));
  const blocks = [];
  let start = -1;
  for (let x = 0; x <= info.width; x++) {
    if (x < info.width && inkColumns[x]) { if (start < 0) start = x; continue; }
    if (start >= 0) {
      const previous = blocks[blocks.length - 1];
      if (previous && start - previous.x2 - 1 <= gapLimit) previous.x2 = x - 1;
      else blocks.push({ x1: start, x2: x - 1 });
      start = -1;
    }
  }
  const scaleX = region.w / info.width, scaleY = region.h / info.height;
  return blocks
    .filter(block => (block.x2 - block.x1 + 1) / info.width >= 0.05)
    .map(block => ({
      x: region.x + block.x1 * scaleX,
      y: region.y + top * scaleY,
      w: Math.max(0.01, (block.x2 - block.x1 + 1) * scaleX),
      h: Math.max(0.01, (bottom - top + 1) * scaleY),
    }));
}

/**
 * Printed figures for a question, cropped from the teacher's own paper.
 * Numbered figures (图1, 图2) are the ones the question asks for; a spare
 * figure carries no number and is dropped unless the question names it.
 */
export async function answerFigures(root, problem, question) {
  const blocks = [];
  for (const region of stemDiagramRegions(problem.regions)) {
    const found = await figureBlocks(answerPagePath(root, region.pageId), region);
    for (const block of found) blocks.push({ pageId: region.pageId, ...block });
  }
  const text = answerText(problem);
  const keep = /备用图/.test(text) || /备用图/.test(question || '')
    ? blocks.length
    : Math.max(1, Math.min(numberedFigures(text, question), blocks.length));
  return blocks.slice(0, keep);
}

export async function cropAnswerRegion(file, region) {
  const bytes = readFileSync(file);
  const { width, height } = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata();
  const rect = pixelRect(region, width, height);
  return sharp(bytes, { limitInputPixels: 100_000_000 }).extract(rect).png().toBuffer();
}
