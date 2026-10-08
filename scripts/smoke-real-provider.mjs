// Real-provider smoke test, run by a human via scripts/smoke-real-provider.sh. NEVER run by tests,
// CI or an agent: it spends real money (well under $0.01) and sends one synthetic prompt (no
// cluster data) to a third party.
//
// The key arrives only through ORBITAL_SMOKE_KEY, is removed from the environment right after it is
// read, and is never printed. On error only a fixed-sentence cause (or the error class name) is
// printed, never err.message, because provider messages can echo key fragments.
import { readModelConfig, buildModelClients, registerModelPricing, classifyFailure } from '../packages/orchestrator/dist/index.js';
import { ledgerUsdBreakdown } from '../packages/core/dist/index.js';

const provider = process.argv[2];
if (!provider) {
  console.error('usage: node scripts/smoke-real-provider.mjs <anthropic|openai>');
  process.exit(2);
}

const env = { ORBITAL_MODEL_BYO_PROVIDER: provider, ORBITAL_MODEL_BYO_API_KEY: process.env.ORBITAL_SMOKE_KEY };
if (provider === 'openai') env.ORBITAL_MODEL_BYO_MODEL = process.env.ORBITAL_SMOKE_MODEL ?? '';
delete process.env.ORBITAL_SMOKE_KEY;

let failed = false;
try {
  const cfg = readModelConfig(env);
  registerModelPricing();
  const { verdictClient, triageClient } = buildModelClients(cfg);
  const targets = [
    ['verdict', verdictClient],
    ['triage', triageClient],
  ];
  // Print each distinct model once (triage and verdict are the same model for openai).
  const seen = new Set();
  for (const [, client] of targets) {
    const id = client.model.id;
    if (seen.has(id)) continue;
    seen.add(id);
    try {
      const res = await client.chat({
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        maxTokens: 64,
      });
      const usd = ledgerUsdBreakdown(res.usage, id).estimatedUsdActual;
      console.log(
        `ok: ${provider} ${id} answered (stop=${res.stopReason}, in=${res.usage.inputTokens} ` +
        `out=${res.usage.outputTokens} tokens, est $${usd.toFixed(6)})`,
      );
    } catch (err) {
      failed = true;
      console.log(`FAIL: ${provider} ${id}: ${classifyFailure(err) ?? (err instanceof Error ? err.name : 'error')}`);
    }
  }
} catch (err) {
  failed = true;
  console.log(`FAIL: ${err instanceof Error ? err.name : 'error'}`);
}
process.exit(failed ? 1 : 0);
