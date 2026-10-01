import test from 'node:test';
import assert from 'node:assert/strict';
import { effortNames, modelDisplayName, selectModelSettings } from '../lib/model-selection.mjs';

const sol = { model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low','medium','high','xhigh','max','ultra'].map(reasoningEffort => ({reasoningEffort, description:''})) };
const luna = { model: 'gpt-6-luna', displayName: 'GPT-6-Luna', defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low','medium','high','xhigh','max'].map(reasoningEffort => ({reasoningEffort, description:''})) };

test('GPT-6.1 Sol Ultra remains selected after reconnecting to the advertised catalog', () => {
  assert.equal(modelDisplayName(sol), 'GPT-6.1 Sol');
  assert.equal(effortNames.ultra, 'Ultra · 最深入');
  assert.deepEqual(selectModelSettings([sol,luna], {model:sol.model,effort:'ultra'}), {model:'gpt-6.1-sol',effort:'ultra'});
});

test('unsupported efforts fall back to the advertised default without adding Ultra to Luna', () => {
  assert.deepEqual(selectModelSettings([sol,luna], {model:luna.model,effort:'ultra'}), {model:luna.model,effort:'medium'});
  assert.deepEqual(selectModelSettings([sol,luna], {model:sol.model,effort:'minimal'}), {model:sol.model,effort:'low'});
  assert.equal(luna.supportedReasoningEfforts.some(option => option.reasoningEffort === 'ultra'), false);
});

test('missing or obsolete saved models preserve the existing high analysis default', () => {
  for (const saved of [null, 'invalid', {model:'old-model',effort:'ultra'}]) {
    assert.deepEqual(selectModelSettings([sol,luna], saved), {model:sol.model,effort:'high'});
  }
  assert.deepEqual(selectModelSettings([], {model:sol.model,effort:'ultra'}), {model:'',effort:''});
});
