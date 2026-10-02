import test from 'node:test';
import assert from 'node:assert/strict';
import {knowledgeTags,matchesKnowledge} from '../lib/knowledge-tags.mjs';
test('knowledge tags use at most three catalog names and retain related knowledge',()=>{
 assert.deepEqual(knowledgeTags('相似',['三角形全等','平行线','圆']),['相似','三角形全等','平行线']);
 assert.deepEqual(knowledgeTags('相似',['相似','三角形全等','平行四边形']),['相似','三角形全等','平行四边形']);
 assert.deepEqual(knowledgeTags('圆',[]),['圆']);
});

test('custom names with punctuation, Latin letters and more than twelve characters stay visible',()=>{
 assert.deepEqual(knowledgeTags('矩形、菱形与正方形',['几何综合（坐标与辅助线）','ABC 对应关系','']),['矩形、菱形与正方形','几何综合（坐标与辅助线）','ABC 对应关系']);
 assert.deepEqual(knowledgeTags('   ',['含\n控制字符','a'.repeat(61),' 相似 ','相似']),['相似']);
});

test('filters match related categories and multiple choices as a union',()=>{
 const r={primaryCategory:'circle',relatedCategories:['radical']};
 assert.equal(matchesKnowledge(r,[]),true);
 assert.equal(matchesKnowledge(r,['radical']),true);
 assert.equal(matchesKnowledge(r,['linear-function','circle']),true);
 assert.equal(matchesKnowledge(r,['linear-function']),false);
 assert.equal(matchesKnowledge({primaryCategory:'similarity',relatedCategories:[]},['triangle-group']),true);
 assert.equal(matchesKnowledge({primaryCategory:'right-triangle',relatedCategories:[]},['triangle-group']),true);
 assert.equal(matchesKnowledge({primaryCategory:'circle',relatedCategories:['isosceles-triangle']},['triangle-group']),true);
});
