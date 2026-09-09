import { startLocalTriageStub } from './local-triage-stub.js';
import { startByoVerdictStub } from './byo-verdict-stub.js';
import { LOCAL_TRIAGE_STUB_RESPONSES, BYO_VERDICT_STUB_RESPONSES } from '../fixtures/stub-responses.js';

const kind = process.env.STUB_KIND;
const port = Number(process.env.PORT ?? 80);

async function main(): Promise<void> {
  if (kind === 'local') {
    await startLocalTriageStub(LOCAL_TRIAGE_STUB_RESPONSES, { port });
  } else if (kind === 'byo') {
    await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES, { port });
  } else {
    throw new Error(`STUB_KIND must be "local" or "byo", got: ${kind}`);
  }
  console.log(`[stub-server] ${kind} stub listening on :${port}`);
}

main().catch((err) => {
  console.error('[stub-server] fatal:', err);
  process.exit(1);
});
