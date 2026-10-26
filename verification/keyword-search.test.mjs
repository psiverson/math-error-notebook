import test from 'node:test';
import assert from 'node:assert/strict';
import {createKeywordMatcher} from '../lib/keyword-search.mjs';
const fields=['2023年上海市静安区初三一模','25','等腰三角形，相似证明'];
test('跨字段、不限顺序、全角及连续来源关键词',()=>{
 for(const q of ['2023 静安 25','25 静安 2023','２０２３，静安，第２５题','2023静安25','2023年静安区25题','相似 等腰'])assert.ok(createKeywordMatcher(q)(fields),q);
});
test('所有词均须匹配，数值不能局部命中',()=>{
 for(const q of ['2024 静安','2023 虹口','5','202','相似 圆'])assert.equal(createKeywordMatcher(q)(fields),false,q);
});
test('空搜索、标点和大小写',()=>{
 assert.ok(createKeywordMatcher('  ')(fields));assert.ok(createKeywordMatcher('，')(fields));assert.ok(createKeywordMatcher('abc')(['ABC']));
});
