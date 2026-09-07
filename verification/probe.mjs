import { mkdir, writeFile } from 'node:fs/promises';
import { CodexClient } from './codex-client.mjs';
const client = new CodexClient();
try {
  await client.initialize();
  const account = await client.request('account/read', { refreshToken: false });
  const models = await client.models();
  const result = {
    checkedAt: new Date().toISOString(),
    connected: true,
    authenticated: !!account.account,
    authType: account.account?.type,
    models: models.map(m => ({ model: m.model, name: m.displayName, defaultEffort: m.defaultReasoningEffort, efforts: m.supportedReasoningEfforts, inputModalities: m.inputModalities, isDefault: m.isDefault })),
  };
  await mkdir('verification/results', { recursive: true });
  await writeFile('verification/results/connection.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally { client.close(); }
