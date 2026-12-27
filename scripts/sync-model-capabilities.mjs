import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const providers = [
  'openai', 'anthropic', 'moonshotai', 'moonshotai-cn', 'deepseek', 'alibaba',
  'alibaba-cn', 'zhipuai', 'volcengine', 'google', 'openrouter', 'opencode', 'opencode-go',
];
const defaultNone = /^gpt-5\.(?:1|2|3-chat-latest|4(?:-mini|-nano)?)(?:-\d{4}-\d{2}-\d{2})?$/;

function snapshot(data) {
  const noTemperature = new Set();
  const noStream = new Set(['gpt-5.5-pro']);
  const responsesOnly = new Set(['gpt-5.2-pro', 'gpt-5.4-pro', 'gpt-5.5-pro']);
  const officialDefaultNone = new Set();
  let count = 0;
  for (const provider of providers) {
    if (!Object.hasOwn(data, provider)) continue;
    const models = data[provider]?.models;
    if (!models || typeof models !== 'object' || Array.isArray(models)) {
      throw new Error('Invalid models map for ' + provider);
    }
    for (const [key, model] of Object.entries(models)) {
      if (!model || typeof model !== 'object' || Array.isArray(model)) {
        throw new Error('Invalid model in ' + provider);
      }
      const rawId = model.id ?? key;
      if (typeof rawId !== 'string') throw new Error('Invalid model in ' + provider);
      const id = rawId.split('/').at(-1).trim().toLowerCase();
      if (!id) throw new Error('Invalid model in ' + provider);
      count++;
      // OpenAI's temperature flag includes support conditional on reasoning_effort=none.
      // We leave effort at its default. Some relays also mark default-none models false.
      if (provider === 'openai' && defaultNone.test(id) && model.temperature === true) {
        officialDefaultNone.add(id);
      }
      if (model.temperature === false ||
          (provider === 'openai' && model.reasoning === true && !defaultNone.test(id))) {
        noTemperature.add(id);
      }
      if (model.streaming === false || model.stream === false) noStream.add(id);
      if (model.responses_only === true) responsesOnly.add(id);
    }
  }
  if (!count) throw new Error('No supported models in catalog');
  for (const id of officialDefaultNone) noTemperature.delete(id);
  return {
    noTemperature: [...noTemperature].sort(),
    noStream: [...noStream].sort(),
    responsesOnly: [...responsesOnly].sort(),
  };
}

const { values: { input, output, check } } = parseArgs({
  options: { input: { type: 'string' }, output: { type: 'string' }, check: { type: 'boolean' } },
});
const target = output ?? new URL('../desktop/src-tauri/src/model_capabilities.json', import.meta.url);
async function fetchCatalog() {
  const response = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('models.dev HTTP ' + response.status);
  return response.json();
}

const result = snapshot(input ? JSON.parse(await readFile(input, 'utf8')) : await fetchCatalog());
const json = JSON.stringify(result, null, 2) + '\n';
if (check) {
  if (await readFile(target, 'utf8') !== json) {
    throw new Error('Snapshot differs. Run node scripts/sync-model-capabilities.mjs');
  }
} else {
  await writeFile(target, json);
}
console.log(Object.entries(result).map(([name, ids]) => name + '=' + ids.length).join(' '));
