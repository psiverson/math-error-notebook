import sharp from 'sharp';

export function validateCrop(crop) {
  if (!crop || ['x','y','w','h'].some(k => !Number.isFinite(crop[k])) || crop.x < 0 || crop.y < 0 || crop.w < 0.005 || crop.h < 0.005 || crop.x + crop.w > 1.000001 || crop.y + crop.h > 1.000001) throw new Error('裁剪范围无效，请在原图内框选');
  return {x:crop.x,y:crop.y,w:crop.w,h:crop.h};
}
export async function cropBytes(file, crop) {
  validateCrop(crop);
  const {data,info} = await sharp(file).rotate().toBuffer({resolveWithObject:true});
  const left = Math.min(info.width-1,Math.round(crop.x*info.width)), top = Math.min(info.height-1,Math.round(crop.y*info.height));
  return sharp(data).extract({left,top,width:Math.min(info.width-left,Math.max(1,Math.round(crop.w*info.width))),height:Math.min(info.height-top,Math.max(1,Math.round(crop.h*info.height)))}).png().toBuffer();
}
const escape = text => text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function drawingSvg(elements) {
  if (!Array.isArray(elements) || !elements.length || elements.length > 200) throw new Error('重绘结果为空或过于复杂');
  const body = elements.map(e => {
    if (!e || ['x','y','x2','y2','rx','ry'].some(k => !Number.isFinite(e[k]) || e[k] < 0 || e[k] > 1000) || typeof e.text !== 'string' || e.text.length > 100 || typeof e.d !== 'string' || e.d.length > 4000) throw new Error('重绘图形参数无效');
    if (e.type === 'line') return `<line x1="${e.x}" y1="${e.y}" x2="${e.x2}" y2="${e.y2}"/>`;
    if (e.type === 'ellipse') return `<ellipse cx="${e.x}" cy="${e.y}" rx="${e.rx}" ry="${e.ry}"/>`;
    if (e.type === 'text') return `<text x="${e.x}" y="${e.y}" font-size="24" fill="black" stroke="none">${escape(e.text)}</text>`;
    if (e.type === 'path' && /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+\-]+$/.test(e.d)) return `<path d="${e.d}"/>`;
    throw new Error('重绘含不支持的图形');
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="white"/><g fill="none" stroke="black" stroke-width="2" font-family="Microsoft YaHei,Arial,sans-serif">${body}</g></svg>`;
}
export function figureStore(store) {
  store.db.exec('CREATE TABLE IF NOT EXISTS paper_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, figures_json TEXT NOT NULL)');
  return {
    get(jobId) { const row=store.db.prepare('SELECT figures_json FROM paper_figures WHERE job_id=?').get(jobId); return row ? JSON.parse(row.figures_json) : []; },
    save(jobId,figures) {
      const job=store.state.jobs.find(j=>j.id===jobId);
      if (!job || !Array.isArray(figures) || figures.length > 8) throw new Error('每题最多保存 8 张配图');
      const clean=figures.map(f=>{
        if (!job.imageIds.includes(f.imageId)) throw new Error('配图必须来自本题原图');
        const crop=validateCrop(f.crop);
        if(f.kind === 'crop') return {kind:'crop',imageId:f.imageId,crop};
        if(f.kind === 'redraw') { drawingSvg(f.elements); return {kind:'redraw',imageId:f.imageId,crop,elements:f.elements}; }
        throw new Error('配图类型无效');
      });
      store.db.prepare('INSERT INTO paper_figures VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET figures_json=excluded.figures_json').run(jobId,JSON.stringify(clean));
      return clean;
    }
  };
}
export async function figureData(store, figure) {
  if (figure.kind === 'redraw') return `data:image/svg+xml;base64,${Buffer.from(drawingSvg(figure.elements)).toString('base64')}`;
  return `data:image/png;base64,${(await cropBytes(store.imagePath(figure.imageId),figure.crop)).toString('base64')}`;
}
