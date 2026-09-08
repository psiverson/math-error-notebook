import test from 'node:test';
import assert from 'node:assert/strict';
import {knowledgeTags,matchesKnowledge} from '../lib/knowledge-tags.mjs';
test('knowledge tags use at most three plain categories and retain related knowledge',()=>{
 assert.deepEqual(knowledgeTags('相似',['三角形全等','平行线','圆']),['相似','三角形全等','平行线']);
 assert.deepEqual(knowledgeTags('相似',['相似','三角形全等','x=3']),['相似','三角形全等']);
 assert.deepEqual(knowledgeTags('圆',[]),['圆']);
});

test('filters match related categories and multiple choices as a union',()=>{
 const r={primaryCategory:'circle',relatedCategories:['radical']};
 assert.equal(matchesKnowledge(r,[]),true);
 assert.equal(matchesKnowledge(r,['radical']),true);
 assert.equal(matchesKnowledge(r,['linear-function','circle']),true);
 assert.equal(matchesKnowledge(r,['linear-function']),false);
 assert.equal(matchesKnowledge({primaryCategory:'similarity',relatedCategories:[]},['triangle-group']),true);
});
