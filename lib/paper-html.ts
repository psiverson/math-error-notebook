import { math } from './export-html';
import { paginateQuestions } from './paper-layout.mjs';
export type PaperQuestion = { text:string; title?:string; layout:'blank'|'long'; figures?:string[]; knowledge?:string[] };
export function paperHtml(questions:PaperQuestion[], fonts:string) {
  const pages = paginateQuestions(questions) as PaperQuestion[][];
  const escape = (text:string) => text.replace(/[&<>"']/g, char=>`&#${char.charCodeAt(0)};`);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>错题重练-${questions.length}题</title><style>${fonts}
  *{box-sizing:border-box}body{margin:0;background:#edf1ec;color:#111;font:11pt/1.8 "Microsoft YaHei",sans-serif}.toolbar{position:sticky;top:0;background:white;padding:14px 24px;border-bottom:1px solid #ddd;z-index:2}.toolbar button{background:#236449;color:white;padding:10px 18px;border:0;border-radius:6px;cursor:pointer}.toolbar p{margin:6px 0;font-size:12px;color:#526353}.sheet{width:210mm;min-height:297mm;padding:16mm;margin:20px auto;background:white}.paper-header{height:16mm;display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #888;font-size:10pt}.question{min-height:81mm;padding:6mm 0;break-inside:avoid}.question.long{min-height:243mm}.question+.question{border-top:1px dashed #ddd}.stem{white-space:pre-wrap;overflow-wrap:anywhere}.source-title{font-weight:bold;margin:0 0 3mm;overflow-wrap:anywhere;break-after:avoid}.katex{font-size:1.05em}.katex-display{white-space:normal}#overflow{color:#b33525;font-weight:bold}
  .figures{display:flex;flex-wrap:wrap;align-items:flex-start;gap:5mm;margin-top:4mm}.figure-box{width:var(--figure-width);max-width:100%;margin:0;break-inside:avoid}.figure-box img{display:block;width:100%;height:auto;max-height:calc(var(--figure-width) * .75);object-fit:contain;object-position:left top}.figure-controls,.position-control{font:12px/1.6 "Microsoft YaHei",sans-serif;color:#526353;background:#f0f5f1;padding:6px;border-radius:4px}.figure-controls{display:block;margin-top:6px}.figure-controls input{width:100%;accent-color:#236449}.position-control{display:block;margin-top:8px}.position-control select{margin-left:8px}.figure-controls output{font-variant-numeric:tabular-nums}@page{size:A4;margin:16mm}@media print{body{background:white}.toolbar,.figure-controls,.position-control{display:none}.sheet{width:auto;min-height:0;padding:0;margin:0;break-after:page}.sheet:last-child{break-after:auto}.paper-header{break-after:avoid}.question+.question{border-color:transparent}}@media screen and (max-width:820px){.sheet{width:100%;padding:20px}}
  </style></head><body><div class="toolbar"><button id="print" disabled>正在准备公式…</button><p>共 ${questions.length} 题 · 预计 ${pages.length} 页 · A4，缩放 100%，关闭页眉页脚。填空题每页最多 3 题，简答 / 材料题每页 1 题。</p><p>拖动每幅配图下方的滑块调整大小，可选择配图靠左、居中或靠右；调整仅用于本次导出，控件不会打印。请核对打印预览中的作答空间。</p><p id="overflow" role="status"></p></div>
  ${pages.map((page,i) => `<div class="sheet"><div class="paper-header"><strong>错题重练</strong><span>姓名：____________　日期：____________</span><span>${i+1} / ${pages.length}</span></div>${page.map(q => `<section class="question ${q.layout === 'long' ? 'long' : ''}"><div class="source-title">${escape(q.title?.trim() || '来源未注明')}</div><div class="stem">${math(q.text)}</div>${q.knowledge?.length ? `<p class="knowledge">题目关联知识：${q.knowledge.map(text=>text.replace(/[&<>"']/g, char=>`&#${char.charCodeAt(0)};`)).join("、")}</p>` : ""}${q.figures?.length ? '<label class="position-control">配图位置<select class="figure-position"><option value="flex-start">靠左</option><option value="center">居中</option><option value="flex-end">靠右</option></select></label>' : ''}<div class="figures">${(q.figures||[]).map((src,index)=>`<figure class="figure-box" style="--figure-width:${q.layout === 'long' ? 72 : 50}mm"><img src="${src}" alt="题目配图 ${index+1}"/><label class="figure-controls">配图 ${index+1} 大小：<output>${q.layout === 'long' ? 72 : 50}</output> 毫米<input class="figure-size" type="range" min="30" max="150" step="2" value="${q.layout === 'long' ? 72 : 50}" aria-label="配图 ${index+1} 宽度"/></label></figure>`).join('')}</div></section>`).join('')}</div>`).join('')}
  <script>
  const b=document.getElementById('print');
  const controls=()=>Array.from(document.querySelectorAll('.figure-controls,.position-control'));
  function checkOverflow(){
    // Measure the print layout without its on-screen editing controls.
    controls().forEach(c=>c.style.display='none');
    const tooLong=Array.from(document.querySelectorAll('.sheet')).some(s=>{
      const header=s.querySelector('.paper-header').getBoundingClientRect().height;
      const content=Array.from(s.querySelectorAll('.question')).reduce((sum,q)=>sum+q.getBoundingClientRect().height,header);
      return content>265*96/25.4+2;
    });
    controls().forEach(c=>c.style.removeProperty('display'));
    document.getElementById('overflow').textContent=tooLong?'部分题目可能超出一页，请缩小配图或缩短题干，并核对打印预览。':'';
  }
  document.querySelectorAll('.figure-size').forEach(input=>input.addEventListener('input',()=>{
    input.closest('.figure-box').style.setProperty('--figure-width',input.value+'mm');
    input.parentElement.querySelector('output').textContent=input.value;
    checkOverflow();
  }));
  document.querySelectorAll('.figure-position').forEach(select=>select.addEventListener('change',()=>{
    select.closest('.question').querySelector('.figures').style.justifyContent=select.value;
  }));
  b.onclick=()=>window.print();
  window.addEventListener('load',async()=>{
    await document.fonts.ready;
    await Promise.all(Array.from(document.images).map(img=>img.decode().catch(()=>{})));
    b.disabled=false;b.textContent='保存为 PDF / 打印';checkOverflow();
  });
  </script></body></html>`;
}
