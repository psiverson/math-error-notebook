import path from 'node:path';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { imageMime } from '../verification/local-store.mjs';

export const ANSWER_MAX_PAGES = 20;
export const ANSWER_MAX_UPLOAD = 100 * 1024 * 1024;
const nativeRequire = createRequire(path.resolve('package.json'));

export function answerFileMime(bytes) {
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return imageMime(bytes);
}

export async function renderPdf(bytes, onProgress = () => {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const packageRoot = path.dirname(nativeRequire.resolve('pdfjs-dist/package.json'));
  const resource = name => path.join(packageRoot, name).replaceAll('\\', '/') + '/';
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false,
    useWorkerFetch: false, cMapUrl: resource('cmaps'), cMapPacked: true,
    standardFontDataUrl: resource('standard_fonts'), wasmUrl: resource('wasm'),
  });
  let document;
  try {
    document = await loading.promise;
    if (!document.numPages || document.numPages > ANSWER_MAX_PAGES) throw new Error(`每份答案 PDF 最多 ${ANSWER_MAX_PAGES} 页，请分成较小文件`);
    const pages = [];
    for (let number = 1; number <= document.numPages; number++) {
      onProgress(`正在本机转换 PDF 第 ${number} / ${document.numPages} 页`);
      const page = await document.getPage(number);
      const original = page.getViewport({ scale: 1 });
      if (![original.width, original.height].every(value => Number.isFinite(value) && value > 0) || Math.max(original.width, original.height) / Math.min(original.width, original.height) > 12) throw new Error(`第 ${number} 页尺寸异常，请检查 PDF`);
      const scale = Math.min(3, 2600 / Math.max(original.width, original.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      try {
        await page.render({ canvasContext: canvas.context, viewport, background: 'rgb(255,255,255)' }).promise;
        const output = canvas.canvas.toBuffer('image/png');
        pages.push({ bytes: output, width: canvas.canvas.width, height: canvas.canvas.height, mime: 'image/png' });
      } finally {
        document.canvasFactory.destroy(canvas);
        page.cleanup();
      }
    }
    return pages;
  } catch (error) {
    if (error?.name === 'PasswordException') throw new Error('该 PDF 需要密码，请先解密后导入');
    if (error?.name === 'InvalidPDFException' || error?.name === 'UnknownErrorException') throw new Error('PDF 无法读取，请检查文件是否损坏');
    throw error;
  } finally {
    await loading.destroy();
  }
}

/** Local conversion only. No uploaded bytes are sent to a model here. */
export async function prepareAnswerDocument(files, { onProgress = () => {} } = {}) {
  if (!Array.isArray(files) || !files.length || files.length > ANSWER_MAX_PAGES) throw new Error(`请选择1至${ANSWER_MAX_PAGES}份答案材料`);
  let total = 0;
  const originals = files.map(file => {
    const bytes = Buffer.from(file.bytes || []);
    total += bytes.length;
    if (!bytes.length || total > ANSWER_MAX_UPLOAD) throw new Error('每次导入总大小不得超过100MB');
    const mime = answerFileMime(bytes);
    if (bytes.length > (mime === 'application/pdf' ? 50 : 20) * 1024 * 1024) throw new Error(mime === 'application/pdf' ? '每份 PDF 需不超过50MB' : '每张图片需不超过20MB');
    return { name: String(file.name || '老师答案').replace(/^.*[\\/]/, '').slice(0, 160), mime, bytes };
  });
  if (originals.length > 1 && originals.some(file => file.mime === 'application/pdf')) throw new Error('每份 PDF 独立导入；只有连续答案照片可以合并为一份材料');
  const pages = [];
  for (const [index, file] of originals.entries()) {
    if (file.mime === 'application/pdf') pages.push(...await renderPdf(file.bytes, onProgress));
    else {
      onProgress(`正在本机整理第 ${index + 1} / ${originals.length} 张图片`);
      try {
        const { data, info } = await sharp(file.bytes, { limitInputPixels: 80_000_000 }).rotate().resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).png().toBuffer({ resolveWithObject: true });
        pages.push({ bytes: data, width: info.width, height: info.height, mime: 'image/png' });
      } catch { throw new Error(`图片“${file.name}”无法解码，请检查文件是否完整`); }
    }
  }
  return { name: originals.length === 1 ? originals[0].name : `${originals[0].name} 等${originals.length}张连续答案`, originals, pages };
}
