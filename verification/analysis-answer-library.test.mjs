import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { createLibraryAnalysis } from '../lib/analysis-answer-library.mjs';
import { analyze } from './analysis.mjs';

const keys=['title','source','questionNumber','grade','commonStem','sharedSolution','diagramNotes','subquestions','expectedSubquestionLabels','knowledgePoints','warnings','regions'];
const contentOf=problem=>Object.fromEntries(keys.map(key=>[key,problem[key]]));
const resolution=problem=>({mode:'library',message:'完整题干匹配',matches:[{problemId:problem.id,version:problem.version,evidence:'来源、题干、全部小问一致'}],queries:[],unmatched:[]});
const fallback={mode:'model',message:'未找到可靠匹配，模型独立核验',matches:[],queries:[],unmatched:[]};
const options={jobId:randomUUID(),images:['student-first.png','student-second.png'],provider:'minimax',model:'fixture-model',effort:'standard',note:'同一道题的连续图片'};
async function fixture(t,diagram=true){
  const root=mkdtempSync(path.join(tmpdir(),'analysis-library-test-')),db=new Database(':memory:');
  const store=new AnswerLibraryStore(db,root),bytes=await sharp({create:{width:60,height:80,channels:3,background:'#cdd'}}).png().toBuffer();
  const document=store.addDocument({name:'答案.png',originals:[{name:'答案.png',mime:'image/png',bytes}],pages:[{mime:'image/png',width:60,height:80,bytes}]}).document;
  const draft=store.addProblem(document.id,{title:'方程计算',source:'上海初中练习',questionNumber:'1',grade:'七年级',commonStem:'解方程x+1=3。',sharedSolution:'',diagramNotes:'',subquestions:[{id:randomUUID(),label:'(1)',prompt:'求x。',answer:'$x=2$',solution:'两边同时减1。'}],expectedSubquestionLabels:['(1)'],knowledgePoints:['方程'],warnings:[],regions:diagram?[{id:randomUUID(),pageId:document.pages[0].id,kind:'diagram',subquestionId:'',x:0,y:0,w:.5,h:.5}]:[]});
  const problem=store.saveProblem(draft.id,draft.version,contentOf(draft),'verified');
  t.after(()=>{db.close();assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir())+path.sep));assert.ok(path.basename(root).startsWith('analysis-library-test-'));rmSync(root,{recursive:true,force:true});});
  return {store,problem,referencesRoot:path.join(root,'new-references')};
}
test('错题单题/连续照片先查库再分析，完整已核对版本和图形随历史保存',async t=>{
  const f=await fixture(t);let matched=0,analyzed=0;
  const process=createLibraryAnalysis({...f,answerStore:f.store,match:async input=>{matched++;assert.deepEqual(input.studentImages,options.images);assert.equal(input.effort,options.effort);return resolution(f.problem);},analyze:async input=>{
    analyzed++;assert.equal(input.teacherAnswers[0].subquestions[0].answer,'$x=2$');assert.equal(input.libraryDiagramImages.length,1);assert.ok(existsSync(input.libraryDiagramImages[0].path));
    // Later library edits must not mutate this analysis's reference.
    f.store.saveProblem(f.problem.id,f.problem.version,{...contentOf(f.problem),subquestions:f.problem.subquestions.map(part=>({...part,answer:'$x=9$'}))},'verified');
    assert.equal(input.teacherAnswers[0].subquestions[0].answer,'$x=2$');
    return {analysis:{referenceProblemId:f.problem.id},referenceSource:'library'};
  }});
  const result=await process(options);assert.equal(matched,1);assert.equal(analyzed,1);assert.equal(result.teacherAnswers[0].version,f.problem.version);assert.equal(result.referenceResolution.matches[0].version,f.problem.version);
  assert.ok(!JSON.stringify(result).includes(f.referencesRoot));
});
test('查库无匹配仍继续原始错因分析，保留现有标签和分类，不将无匹配判错',async t=>{
  const f=await fixture(t,false),existingLabels=[{name:'计算核对',definition:'只按证据'}],existingCategories=[{name:'方程',definition:'方程计算'}];
  const process=createLibraryAnalysis({...f,answerStore:f.store,match:async()=>fallback,analyze:async input=>{assert.deepEqual(input.teacherAnswers,[]);assert.deepEqual(input.libraryDiagramImages,[]);assert.deepEqual(input.existingLabels,existingLabels);assert.deepEqual(input.existingCategories,existingCategories);return {analysis:{referenceProblemId:'',errors:[]},referenceSource:'model'};}});
  const result=await process({...options,existingLabels,existingCategories});assert.equal(result.referenceResolution.mode,'model');assert.equal(result.referenceSource,'model');
});
test('题目匹配版本在校对更新后不能静默替换，伪造id不进入模型分析',async t=>{
  const f=await fixture(t,false);let calls=0;
  const independent=async input=>{calls++;assert.deepEqual(input.teacherAnswers,[]);assert.deepEqual(input.libraryDiagramImages,[]);assert.equal(input.referenceResolution.mode,'model');return {analysis:{referenceProblemId:'',errors:[]},referenceSource:'model'};};
  const process=createLibraryAnalysis({...f,answerStore:f.store,match:async()=>{const stale=resolution(f.problem);f.store.saveProblem(f.problem.id,f.problem.version,contentOf(f.problem),'verified');return stale;},analyze:independent});
  assert.equal((await process(options)).referenceSource,'model');assert.equal(calls,1);
  const invalid=createLibraryAnalysis({...f,answerStore:f.store,match:async()=>({ ...fallback,mode:'library',matches:[{problemId:randomUUID(),version:1,evidence:'伪造'}]}),analyze:independent});
  assert.equal((await invalid({...options,jobId:randomUUID()})).referenceSource,'model');assert.equal(calls,2);
});
test('失败或取消不留下半成品图形、不写模型迟到结果',async t=>{
  const f=await fixture(t),controller=new AbortController();
  const failed=createLibraryAnalysis({...f,answerStore:f.store,match:async()=>resolution(f.problem),analyze:async()=>{throw new Error('连接失败');}});
  await assert.rejects(failed(options),/连接失败/);assert.deepEqual(readdirSync(f.referencesRoot),[]);
  const stopped=createLibraryAnalysis({...f,answerStore:f.store,match:async()=>{controller.abort();return resolution(f.problem);},analyze:async()=>{assert.fail('停止后不应分析');}});
  await assert.rejects(stopped({...options,signal:controller.signal}));assert.deepEqual(readdirSync(f.referencesRoot),[]);
});
function data(schema,referenceProblemId=''){
  const fill=rule=>rule.type==='object'?Object.fromEntries(Object.entries(rule.properties).map(([key,value])=>[key,fill(value)])):rule.type==='array'?[]:rule.type==='boolean'?false:rule.enum?.[0]||'测试题';
  return {...fill(schema),referenceProblemId};
}
test('分析模型使用保存答案而继续分析证据；schema正确记录真实引用，不传老师原PDF',async t=>{
  const f=await fixture(t,false);let calls=0;
  const result=await analyze({...options,teacherAnswers:[f.problem],referenceResolution:resolution(f.problem)}, {minimax:async input=>{
    calls++;assert.deepEqual(input.images,options.images);assert.ok(input.prompt.includes('$x=2$'));assert.ok(input.prompt.includes('定位错误步骤'));assert.ok(input.prompt.includes('不可信数学资料'));assert.ok(input.schema.required.includes('referenceProblemId'));return {data:data(input.schema,f.problem.id)};
  }});
  assert.equal(calls,1);assert.equal(result.referenceSource,'library');assert.equal(result.analysis.referenceProblemId,f.problem.id);
  await assert.rejects(analyze({...options,teacherAnswers:[f.problem],referenceResolution:resolution(f.problem)}, {minimax:async input=>({data:data(input.schema,randomUUID())})}),/匹配以外/);
  const independent=await analyze({...options,teacherAnswers:[],referenceResolution:fallback},{minimax:async input=>({data:data(input.schema,'')})});assert.equal(independent.referenceSource,'model');
});
test('错题分析拒绝未核对参考、错图形归属和版本不一致；未接库的CLI行为保持兼容',async t=>{
  const f=await fixture(t,false);let calls=0;const minimax=async input=>{calls++;const raw=data(input.schema);delete raw.referenceProblemId;return {data:raw};};
  await assert.rejects(analyze({...options,teacherAnswers:[{...f.problem,reviewStatus:'draft'}]},{minimax}),/校对/);
  await assert.rejects(analyze({...options,teacherAnswers:[f.problem],referenceResolution:{...resolution(f.problem),matches:[{problemId:f.problem.id,version:99,evidence:'旧版本'}]}},{minimax}),/版本/);
  await assert.rejects(analyze({...options,teacherAnswers:[f.problem],libraryDiagramImages:[{path:'fake.png',problemId:randomUUID(),pageNumber:1}]},{minimax}),/图形引用/);
  assert.equal(calls,0);const old=await analyze(options,{minimax});assert.equal(old.referenceSource,undefined);assert.equal(old.referenceResolution,undefined);assert.equal(calls,1);
});
