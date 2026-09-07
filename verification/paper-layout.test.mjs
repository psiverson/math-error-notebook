import test from 'node:test';
import assert from 'node:assert/strict';
import { paginateQuestions } from '../lib/paper-layout.mjs';
test('paper pagination keeps order, packs three blanks, and isolates full-page questions', () => {
  const input = ['blank','blank','blank','blank','long','long','blank','blank'].map((layout,i) => ({layout,text:String(i)}));
  const pages = paginateQuestions(input);
  assert.deepEqual(pages.map(p => p.length), [3,1,1,1,2]);
  assert.deepEqual(pages.flat(), input);
  assert.deepEqual(paginateQuestions([]), []);
});
