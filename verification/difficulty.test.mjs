import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore } from './local-store.mjs';
import { difficultyForQuestionNumber, inferDifficulty, questionNumberFrom } from '../lib/difficulty.mjs';
test('次数不作为题号且开头编号优先于正文引用',()=>{
 assert.equal(questionNumberFrom('第1次旋转'),null);
 assert.equal(questionNumberFrom('25. 如图，求第1次旋转后的面积'),25);
 assert.equal(questionNumberFrom('25. 参考第1题的方法'),25);
 assert.equal(inferDifficulty({recognizedQuestion:'25. 求第1次旋转后的面积'}),'advanced');
});

test('题号规则把 1-17 设为基础、18 和 25 设为较高、其余设为中等',()=>{
  assert.equal(difficultyForQuestionNumber(1),'basic');
  assert.equal(difficultyForQuestionNumber(17),'basic');
  assert.equal(difficultyForQuestionNumber(18),'advanced');
  assert.equal(difficultyForQuestionNumber(24),'medium');
  assert.equal(difficultyForQuestionNumber(25),'advanced');
  assert.equal(difficultyForQuestionNumber(26),'medium');
  assert.equal(difficultyForQuestionNumber(null),'medium');
});

test('可从标题、题干和独立题号字段识别题目编号',()=>{
  assert.equal(questionNumberFrom('2025年静安一模第25题'),25);
  assert.equal(questionNumberFrom('2023年虹口一模25题分析'),25);
  assert.equal(questionNumberFrom('', '23. 如图，求抛物线解析式'),23);
  assert.equal(inferDifficulty({questionNumber:'17'}),'basic');
  assert.equal(inferDifficulty({title:'第18题：旋转与勾股定理'}),'advanced');
});

test('确认题目时自动写入难度，手动修改后重启仍保留',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'difficulty-test-'));
  let store=new LocalStore(root);
  try{
    const image=store.addImage('question.jpg',readFileSync('1.jpg'));
    const job=store.addJob({imageIds:[image.id],model:'test',effort:'high',note:''});
    job.status='completed';
    job.result={analysis:{title:'2025年虹口一模第25题',recognizedQuestion:'如图，求值。'}};
    store.save();
    store.confirmJob(job.id,'circle',[],[]);
    assert.equal(store.record(job.id).difficulty,'advanced');
    store.updateDifficulty(job.id,'basic');
    store.close();
    store=new LocalStore(root);
    assert.equal(store.record(job.id).difficulty,'basic');
    assert.throws(()=>store.updateDifficulty(job.id,'unknown'),/难度/);
  }finally{
    store.close();
    for(const file of readdirSync(store.imagesRoot)) unlinkSync(path.join(store.imagesRoot,file));
    rmSync(root,{recursive:true,force:true});
  }
});
