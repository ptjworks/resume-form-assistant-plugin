import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/sync-model-capabilities.mjs', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'model-capabilities-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'catalog.json');
  const output = join(dir, 'snapshot.json');
  function run(data, ...flags) {
    writeFileSync(input, JSON.stringify(data));
    return spawnSync(process.execPath, [script, '--input', input, '--output', output, ...flags],
      { encoding: 'utf8' });
  }
  return { run, output, read: () => readFileSync(output, 'utf8') };
}

test('normalizes, deduplicates and sorts scoped provider IDs with stable LF output', (t) => {
  const { run, read } = fixture(t);
  const data = {
    openrouter: { models: {
      alias: { id: ' Proxy/Vendor/Zed  ', temperature: false, streaming: false },
      other: { id: 'abc', temperature: false, responses_only: true },
    } },
    'moonshotai-cn': { models: { ZED: { temperature: false } } },
    ignored: { models: { bad: { temperature: false, streaming: false } } },
  };
  assert.equal(run(data).status, 0);
  const first = read();
  assert.deepEqual(JSON.parse(first), {
    noTemperature: ['abc', 'zed'],
    noStream: ['gpt-5.5-pro', 'zed'],
    responsesOnly: ['abc', 'gpt-5.2-pro', 'gpt-5.4-pro', 'gpt-5.5-pro'],
  });
  assert.ok(first.endsWith('\n') && !first.includes('\r'));
  data.openrouter.models.alias.last_updated = '2099-01-01';
  data.openrouter.models = Object.fromEntries(Object.entries(data.openrouter.models).reverse());
  assert.equal(run(data).status, 0);
  assert.equal(read(), first);
});

test('invalid model entries and IDs produce a provider-specific validation error', (t) => {
  const { run } = fixture(t);
  for (const model of [null, [], 'invalid', { id: 123 }, { id: 'vendor/ ' }]) {
    const result = run({ openai: { models: { bad: model } } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Error: Invalid model in openai/);
    assert.doesNotMatch(result.stderr, /TypeError/);
  }
});

test('only OpenAI reasoning models need the default-effort override', (t) => {
  const { run, read } = fixture(t);
  const restricted = ['gpt-5.5', 'gpt-5.6-luna', 'gpt-6.1-terra', 'gpt-5.4-pro', 'gpt-5.3-codex'];
  const allowed = ['gpt-5.1', 'gpt-5.2', 'gpt-5.3-chat-latest', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano'];
  const reasoning = { reasoning: true, temperature: true };
  const models = Object.fromEntries([...allowed, ...allowed.map(id => id + '-2026-04-23'), ...restricted]
    .map(id => [id, reasoning]));
  const result = run({
    openai: { models: { ...models, 'gpt-6.3-astra': { temperature: false } } },
    openrouter: { models: { 'openai/gpt-5.4': { temperature: false } } },
    deepseek: { models: { 'deepseek-v4-flash': reasoning } },
    zhipuai: { models: { 'glm-5.3-flash': reasoning } },
    alibaba: { models: { 'qwen-3': reasoning } },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(read()).noTemperature, [...restricted, 'gpt-6.3-astra'].sort());
});

test('--check rejects stale or malformed snapshots without rewriting, and empty input fails closed', (t) => {
  const { run, output, read } = fixture(t);
  const data = { google: { models: { gemini: { temperature: false } } } };
  assert.equal(run(data).status, 0);
  assert.equal(run(data, '--check').status, 0);
  const original = read();
  data.google.models.gemini.temperature = true;
  assert.equal(run(data, '--check').status, 1);
  assert.equal(run({}).status, 1);
  assert.equal(read(), original);
  writeFileSync(output, '{broken');
  assert.equal(run(data, '--check').status, 1);
  assert.equal(read(), '{broken');
});
