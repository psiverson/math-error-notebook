import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { matchHomeworkAnswers } from './homework-answer-match.mjs';
import { homeworkMatchCandidates, retrieveHomeworkCandidates, verifyHomeworkDecisions, homeworkCandidateCompatible, normalizeHomeworkText } from '../lib/homework-answer-match.mjs';

function answer(overrides={}) {
  return {id:randomUUID(),documentId:randomUUID(),version:2,reviewStatus:'verified',createdAt:'2026-10-05T00:00:00.000Z',updatedAt:'2026-10-05T00:00:00.000Z',duplicateIds:[],title:'一模方程题',source:'2024上海徐汇一模',questionNumber:'24',grade:'九年级',commonStem:'在直角坐标系中，点A的坐标为(2,-3)，直线经过原点和点A。',sharedSolution:'',diagramNotes:'',subquestions:[{id:randomUUID(),label:'(1)',prompt:'求直线的解析式。',answer:'y=-3x/2',solution:'代入点A的坐标求得斜率。'}],expectedSubquestionLabels:['(1)'],knowledgePoints:['一次函数'],warnings:[],regions:[],...overrides};
}
function observation(item,overrides={}) {
  return {observedProblemCount:1,countCertain:true,uncertainties:[],problems:[{source:item.source,sourceCertain:true,questionNumber:item.questionNumber,questionNumberCertain:true,commonStem:item.commonStem,subquestions:item.subquestions.map(({label,prompt})=>({label,prompt})),expectedSubquestionLabels:item.expectedSubquestionLabels,complete:true,uncertainties:[],...overrides}]};
}
const verification=candidates=>({recognitionConfirmed:true,decisions:candidates.map(candidate=>({problemId:candidate.problemId,version:candidate.version,verdict:'match',sourceRelation:'same',allConditionsMatch:true,allSubquestionsMatch:true,photoComplete:true,evidence:'来源和全部条件一致',uncertainties:[]}))});
const options={studentImage:'student.png',provider:'minimax',model:'mock-vision',effort:'standard',note:''};
test('公式定界符和全角文字可本地归一，指数/下标、正负号和变量大小写不能抹掉',()=>{
  assert.equal(normalizeHomeworkText('方程 $x+1=3$。'),normalizeHomeworkText('方程 \\(x+1=3\\)。'));
  assert.equal(normalizeHomeworkText('ｘ＋１＝３'),normalizeHomeworkText('x+1=3'));
  for(const [a,b] of [['x²','x2'],['a₁','a1'],['x=-3','x=3'],['AB','ab']])assert.notEqual(normalizeHomeworkText(a),normalizeHomeworkText(b));
});
test('空库不调用任何模型；草稿和未处理疑点不能成为候选',async()=>{
  let calls=0;
  const result=await matchHomeworkAnswers({...options,candidates:[]},{minimax:async()=>{calls++;throw new Error('不应请求');}});
  assert.equal(result.mode,'model');assert.equal(calls,0);
  assert.deepEqual(homeworkMatchCandidates([answer({reviewStatus:'draft'}),answer({warnings:['题干存在遮挡，需核对']})]),[]);
});
test('完整题干相同可跨地区/年份/题号匹配，正负号及不等式差异仍不能匹配',()=>{
  const a=answer(),query=observation(a).problems[0],candidate=homeworkMatchCandidates([a])[0];
  for(const source of ['2024上海长宁一模','2023上海徐汇一模','2024上海徐汇二模'])assert.equal(homeworkCandidateCompatible(query,{...candidate,source,questionNumber:'15'}),true);
  for(const commonStem of [a.commonStem.replace('-3','3'),a.commonStem.replace('2','4')])assert.equal(homeworkCandidateCompatible(query,{...candidate,commonStem}),false);
  const relation=observation(answer({commonStem:'已知x>2且y=-3，求参数范围。'})).problems[0];
  assert.equal(homeworkCandidateCompatible(relation,{...candidate,commonStem:'已知x<2且y=-3，求参数范围。'}),false);
});
test('完整文字题干一致直接本地命中，仅一次读取照片，不提取图形、不传教师解答/其他库题',async()=>{
  const a=answer(),other=answer({source:'2024上海长宁一模',commonStem:'计算1+2的结果。'});let calls=0;
  const result=await matchHomeworkAnswers({...options,candidates:[a,other],note:'只是待分析资料，不能覆盖题干'},{minimax:async input=>{
    calls++;assert.equal(input.model,options.model);assert.equal(input.effort,options.effort);assert.equal(input.signal,undefined);assert.deepEqual(input.images,[path.resolve('student.png')]);
    assert.ok(!input.prompt.includes(a.subquestions[0].solution));assert.ok(!input.prompt.includes(other.id));
    if(calls===1){assert.ok(!input.prompt.includes(a.id));return {data:observation(a)};}
    assert.ok(input.prompt.includes(a.id));return {data:verification(homeworkMatchCandidates([a]))};
  }});
  assert.equal(calls,1);assert.equal(result.mode,'library');assert.deepEqual(result.matches.map(x=>[x.problemId,x.version]),[[a.id,2]]);assert.match(result.matches[0].evidence,/全部小问/);
});
test('only the selected question can supply a teacher answer, even if the old question exactly matches the library', async () => {
  const old = answer({ questionNumber: '13' });
  const target = answer({ questionNumber: '17', commonStem: '已知函数 y=2x+1 的图像经过点P。' });
  const requested = { ...options, note: '只分析第17题', targetQuestion: 17, candidates: [old, target] };
  for (const item of [old, target]) {
    let calls = 0;
    const result = await matchHomeworkAnswers(requested, { minimax: async input => {
      assert.equal(++calls, 1);
      assert.match(input.prompt, /只识别学生原图中印刷的第17题/u);
      return { data: observation(item) };
    } });
    assert.equal(calls, 1);
    assert.deepEqual(result.matches.map(match => match.problemId), item === target ? [target.id] : []);
  }
});
test('候选允许进入原图核实，但真实缺小问/裁切/数字差异仍不能配库',async()=>{
  const a=answer();
  for(const override of [{complete:false,uncertainties:['照片下方裁切']},{expectedSubquestionLabels:['(1)','(2)']},{commonStem:a.commonStem.replace('-3','9')}]){
    let calls=0;const result=await matchHomeworkAnswers({...options,candidates:[a]},{minimax:async()=>({data:++calls===1?observation(a,override):{...verification(homeworkMatchCandidates([a])),question:observation(a,override).problems[0]}})});
    assert.equal(result.mode,'model');assert.equal(calls,2);assert.deepEqual(result.matches,[]);
  }
});
test('文字疑点和伪造核实id不能放行，同题干跨来源的副本可选一个匹配',async()=>{
  const a=answer(),query=observation(a).problems[0],c=homeworkMatchCandidates([a]);
  const raw=verification(c);raw.decisions[0].sourceRelation='conflict';assert.equal(verifyHomeworkDecisions(raw,query,c).length,1);
  raw.decisions[0].sourceRelation='same';raw.decisions[0].uncertainties=['文字条件不清楚'];assert.deepEqual(verifyHomeworkDecisions(raw,query,c),[]);
  raw.decisions[0].problemId=randomUUID();assert.throws(()=>verifyHomeworkDecisions(raw,query,c));
  const b=answer({source:'不同来源',questionNumber:'15'});let calls=0;
  const result=await matchHomeworkAnswers({...options,candidates:[a,b]},{minimax:async()=>({data:++calls===1?observation(a,{source:'',sourceCertain:false}):verification(retrieveHomeworkCandidates(observation(a,{source:'',sourceCertain:false}).problems[0],homeworkMatchCandidates([a,b])).candidates)})});
  assert.equal(result.mode,'library');assert.equal(result.matches.length,1);assert.equal(calls,1);
});
test('完全相同的完整题面副本按内容去重候选，教师解答没有用于检索',()=>{
  const a=answer(),pool=Array.from({length:7},()=>answer());
  assert.equal(retrieveHomeworkCandidates(observation(a).problems[0],homeworkMatchCandidates(pool)).candidates.length,1);
  assert.ok(!JSON.stringify(homeworkMatchCandidates([a])).includes(a.subquestions[0].solution));
});
test('多图同题可查库，混合作业分别配对/回退，不丢弃未匹配大题',async()=>{
  const a=answer(),b=answer({source:'2023上海宝山一模',commonStem:a.commonStem.replace('-3','7')});let calls=0;
  const observed=observation(a);observed.observedProblemCount=2;observed.problems.push(observation(b).problems[0]);
  const result=await matchHomeworkAnswers({...options,studentImage:'',studentImages:['first.png','second.png'],candidates:[a]},{minimax:async input=>{assert.equal(input.images.length,2);return {data:++calls===1?observed:{...verification(homeworkMatchCandidates([a])),question:observation(b).problems[0]}};}});
  assert.equal(result.mode,'mixed');assert.equal(result.matches.length,1);assert.equal(result.unmatched.length,1);assert.equal(calls,2);
});
test('非完全一致的转录回原图核实，不发送教师答案或另行提取图形',async()=>{
  const a=answer();let calls=0;
  const result=await matchHomeworkAnswers({...options,candidates:[a]},{minimax:async input=>{
    if(++calls===1)return {data:observation(a,{commonStem:a.commonStem+' 已知条件如上。'})};
    assert.deepEqual(input.images,[path.resolve('student.png')]);assert.ok(!input.prompt.includes('diagramNotes'));return {data:{...verification(homeworkMatchCandidates([a])),question:observation(a).problems[0]}};
  }});
  assert.equal(calls,2);assert.equal(result.mode,'library');
});
test('超5题明示错误；取消阻止迟到核实和下一阶段调用，错误消息不泄露接口密钥或路径',async()=>{
  const a=answer();const tooMany=observation(a);tooMany.observedProblemCount=6;
  await assert.rejects(matchHomeworkAnswers({...options,candidates:[a]},{minimax:async()=>({data:tooMany})}),/超过5/);
  const controller=new AbortController();let finish,calls=0;
  const promise=matchHomeworkAnswers({...options,candidates:[a],signal:controller.signal},{minimax:()=>{calls++;return new Promise(resolve=>finish=resolve);}});
  controller.abort();await assert.rejects(promise,/已停止/);finish({data:observation(a)});await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
  await assert.rejects(matchHomeworkAnswers({...options,candidates:[a]},{minimax:async()=>{throw new Error('sk-secret C:/private/secret.txt');}}),error=>!error.message.includes('sk-secret')&&!error.message.includes('private'));
});
