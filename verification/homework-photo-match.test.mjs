import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {matchHomeworkAnswers} from './homework-answer-match.mjs';
import {normalizeHomeworkText,homeworkMatchCandidates,retrieveHomeworkCandidates,verifyHomeworkPhotoDecisions} from '../lib/homework-answer-match.mjs';

const options={studentImage:'hongkou.png',provider:'minimax',model:'fixture-model',effort:'standard',note:''};
function bank(){return {id:randomUUID(),documentId:randomUUID(),version:3,reviewStatus:'verified',title:'2023虹口25题',source:'一模专项练习60——（2023虹口25题）',questionNumber:'25',commonStem:'如图，在\\(\\triangle ABC\\)中，\\(AB=AC=10\\)，\\(\\sin B=\\frac{3}{5}\\)，点D、E分别在边AB、BC上，满足\\(\\angle CDE=\\angle B\\)。点F是DE延长线上一点，且\\(\\angle ECF=\\angle ACD\\)。',subquestions:[{label:'(1)',prompt:'当点D是AB的中点时，求\\(\\tan\\angle BCD\\)的值。',answer:'secret-answer',solution:'secret-solution'},{label:'(2)',prompt:'如果AD=3，求\\(\\frac{CF}{DE}\\)的值。',answer:'secret-answer',solution:'secret-solution'},{label:'(3)',prompt:'如果\\(\\triangle BDE\\)是等腰三角形，求CF的长。',answer:'secret-answer',solution:'secret-solution'}],expectedSubquestionLabels:['(1)','(2)','(3)'],warnings:[],regions:[],sharedSolution:''};}
function query(item){return {source:'2023年上海虹口区初三中考一模第25题',sourceCertain:true,questionNumber:'1',questionNumberCertain:true,commonStem:normalizeHomeworkText(item.commonStem),subquestions:item.subquestions.map(({label,prompt})=>({label,prompt:normalizeHomeworkText(prompt)})),expectedSubquestionLabels:item.expectedSubquestionLabels,complete:true,uncertainties:[]};}
const observation=question=>({observedProblemCount:1,countCertain:true,problems:[question],uncertainties:[]});
const photo=(question,candidates)=>({question,recognitionConfirmed:true,decisions:candidates.map(c=>({problemId:c.problemId,version:c.version,verdict:'match',sourceRelation:'same',allConditionsMatch:true,allSubquestionsMatch:true,photoComplete:true,evidence:'原始照片印刷题面逐项确认一致',uncertainties:[]}))});

test('虹口题数字和线段分数可统一排版，保留分子分母及复合式分组',()=>{
 for(const [tex,plain] of [['\\frac{3}{5}','3/5'],['\\dfrac{CF}{DE}','CF/DE'],['\\frac{x+1}{y-2}','(x+1)/(y-2)'],['\\frac{1}{\\frac{2}{3}}','1/(2/3)']])assert.equal(normalizeHomeworkText(tex),normalizeHomeworkText(plain));
 for(const [left,right] of [['\\frac{3}{5}','5/3'],['\\frac{x+1}{y-2}','x+1/y-2'],['\\frac{x}{y+1}','x/y+1']])assert.notEqual(normalizeHomeworkText(left),normalizeHomeworkText(right));
});

test('虹口同题只有分数与数学符号排版不同，一次照片读取直接命中版本3',async()=>{
 const item=bank();let calls=0;
 const result=await matchHomeworkAnswers({...options,candidates:[item]},{minimax:async()=>{assert.equal(++calls,1);return {data:observation(query(item))};}});
 assert.equal(result.mode,'library');assert.equal(result.matches[0].version,3);assert.equal(result.matches[0].problemId,item.id);
});

test('初次OCR漏掉连接BF仍召回候选，经独立原图重读恢复后匹配',async()=>{
 const item=bank();item.commonStem+='连接BF。';const complete=query(item),initial={...complete,commonStem:complete.commonStem.replace('连接BF',''),complete:false,uncertainties:['末行可能漏读']};
 const candidates=homeworkMatchCandidates([item]);assert.equal(retrieveHomeworkCandidates(initial,candidates).candidates.length,1);let calls=0;
 const result=await matchHomeworkAnswers({...options,candidates:[item]},{minimax:async input=>{
  assert.deepEqual(input.images,[path.resolve('hongkou.png')]);assert.ok(!input.prompt.includes('secret-answer'));assert.ok(!input.prompt.includes('secret-solution'));
  if(++calls===1)return {data:observation(initial)};
  assert.ok(input.schema.properties.question);return {data:photo(complete,candidates)};
 }});
 assert.equal(calls,2);assert.equal(result.mode,'library');assert.match(result.matches[0].evidence,/连接BF/);assert.match(result.queries[0],/原图复核/);
});

test('原图数字与库题不同仍可成为候选，但即使模型误说match也不得套答案',()=>{
 const item=bank(),candidates=homeworkMatchCandidates([item]);const changed={...query(item),commonStem:query(item).commonStem.replace('10','11')};
 assert.equal(retrieveHomeworkCandidates(changed,candidates).candidates.length,1);
 assert.deepEqual(verifyHomeworkPhotoDecisions(photo(changed,candidates),changed,candidates).matches,[]);
});

test('初次OCR读错数字可由原图重读纠正，不继续拿错误转录否决',()=>{
 const item=bank(),candidates=homeworkMatchCandidates([item]),complete=query(item),initial={...complete,commonStem:complete.commonStem.replace('10','11')};
 assert.equal(verifyHomeworkPhotoDecisions(photo(complete,candidates),initial,candidates).matches[0].problemId,item.id);
});

test('原图实际裁切或仍有疑点时不使用候选补全',()=>{
 const item=bank(),candidates=homeworkMatchCandidates([item]),initial=query(item);
 for(const question of [{...initial,complete:false,uncertainties:['照片裁切']},{...initial,uncertainties:['数值无法辨认']}])assert.deepEqual(verifyHomeworkPhotoDecisions(photo(question,candidates),initial,candidates).matches,[]);
});

test('不能借照片中的另一道题完成当前题匹配，且伪造版本拒绝',()=>{
 const item=bank(),candidates=homeworkMatchCandidates([item]),complete=query(item),unrelated={...complete,commonStem:'解方程x+1=3',subquestions:[{label:'(1)',prompt:'求x。'}],expectedSubquestionLabels:['(1)']};
 assert.deepEqual(verifyHomeworkPhotoDecisions(photo(complete,candidates),unrelated,candidates).matches,[]);
 const forged=photo(complete,candidates);forged.decisions[0].version=99;assert.throws(()=>verifyHomeworkPhotoDecisions(forged,complete,candidates));
});

test('来源题号只是排序线索，正文不同的同题号仍由原图核实拒绝',()=>{
 const item=bank(),complete=query(item),candidates=homeworkMatchCandidates([item]);
 const conflicting={...complete,source:'2024嘉定二模',questionNumber:'24'};
 assert.equal(verifyHomeworkPhotoDecisions(photo(conflicting,candidates),conflicting,candidates).matches.length,1);
});

test('原图核实时取消，迟到结果不能继续生成匹配',async()=>{
 const item=bank(),complete=query(item),initial={...complete,commonStem:complete.commonStem+'条件如上'},controller=new AbortController();let release,entered;
 const started=new Promise(resolve=>entered=resolve);let calls=0;
 const pending=matchHomeworkAnswers({...options,candidates:[item],signal:controller.signal},{minimax:async()=>{if(++calls===1)return {data:observation(initial)};entered();return new Promise(resolve=>release=resolve);}});
 await started;controller.abort();await assert.rejects(pending,/已停止/);release({data:photo(complete,homeworkMatchCandidates([item]))});await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);
});
