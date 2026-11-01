import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, createAnalysisSchema } from './analysis.mjs';
import { normalizeReviewAnalysis } from '../lib/analysis-review.mjs';
const fill=s=>s.type==='object'?Object.fromEntries(Object.entries(s.properties).map(([k,v])=>[k,fill(v)])):s.type==='array'?[]:s.type==='boolean'?false:s.enum?.[0]||'测试';
const sample=s=>({...fill(s),approachGuidance:'先证明相似，把等腰条件转到单动点三角形。',knowledgeExtension:'指定底边时只有一组等腰条件，仍需检查动点范围。'});
for(const provider of ['codex','qwen','minimax'])test(`${provider}同一次分析生成点拨、解答、延伸`,async()=>{
  let calls=0,closed=false;
  const check=s=>{assert.ok(s.required.includes('approachGuidance'));assert.ok(s.required.includes('knowledgeExtension'));return sample(s);};
  const remote=async({schema,system})=>{calls++;assert.match(system,/不能省略关键推理/);assert.match(system,/情况①、情况②/);assert.match(system,/同向取正、反向取负/);return {data:check(schema)};};
  const result=await analyze({images:['fixture.png'],provider,model:'fixture',effort:'low'}, {
    qwen:remote,minimax:remote,
    createClient:()=>({initialize:async()=>{},models:async()=>[{model:'fixture',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],request:async(method,input)=>{assert.equal(method,'thread/start');assert.match(input.developerInstructions,/考点延伸/);assert.match(input.developerInstructions,/情况①、情况②/);assert.match(input.developerInstructions,/同向取正、反向取负/);return {thread:{id:'test'},model:'fixture'};},close:()=>{closed=true;}}),
    runTurn:async(client,{outputSchema})=>{calls++;return {text:JSON.stringify(check(outputSchema))};}
  });
  assert.equal(calls,1);assert.equal(result.analysis.approachGuidance,sample(createAnalysisSchema()).approachGuidance);assert.ok(result.analysis.knowledgeExtension);if(provider==='codex')assert.ok(closed);
});
test('历史分析无新字段仍可校对，新字段拒绝对象及超长输入',()=>{
  const data=sample(createAnalysisSchema());delete data.approachGuidance;delete data.knowledgeExtension;
  const normalized=normalizeReviewAnalysis(data);assert.equal(normalized.approachGuidance,'');assert.equal(normalized.knowledgeExtension,'');
  assert.throws(()=>normalizeReviewAnalysis({...data,approachGuidance:{text:'错误'}}),/思路点拨/);
  assert.throws(()=>normalizeReviewAnalysis({...data,knowledgeExtension:'a'.repeat(10001)}),/考点延伸/);
});
