import { startLocalTriageStub } from './local-triage-stub.js';
import { startByoVerdictStub } from './byo-verdict-stub.js';
import {
  LOCAL_TRIAGE_STUB_RESPONSES,
  NETWORK_TRIAGE_STUB_RESPONSES,
  IDENTITY_TRIAGE_STUB_RESPONSES,
  POSTURE_TRIAGE_STUB_RESPONSES,
  BYO_VERDICT_STUB_RESPONSES,
} from '../fixtures/stub-responses.js';
import { resolvePort } from './resolve-port.js';
import { resolveStubKind } from './stub-kind.js';
import { startModelWireStub } from '@orbital/orchestrator';

const CANNED_VERDICT_TEXT =
  '{"incidentDetected":false,"subject":{"namespace":"none"},"summary":"stub","supportingEvidenceIds":[],"confidence":0}';

const kind = resolveStubKind(process.env.STUB_KIND);
const port = resolvePort(process.env);

async function main(): Promise<void> {
  if (kind === 'local') {
    // Merge all four orbits' split stub-response maps (see stub-responses.ts's own doc comment) —
    // startLocalTriageStub's parameter type is already the generic Record<string, TriageFinding>,
    // so no signature change is needed here.
    await startLocalTriageStub(
      {
        ...LOCAL_TRIAGE_STUB_RESPONSES,
        ...NETWORK_TRIAGE_STUB_RESPONSES,
        ...IDENTITY_TRIAGE_STUB_RESPONSES,
        ...POSTURE_TRIAGE_STUB_RESPONSES,
      },
      { port },
    );
  } else if (kind === 'byo') {
    await startByoVerdictStub(BYO_VERDICT_STUB_RESPONSES, { port });
  } else {
    // Anthropic Messages + OpenAI wire format; the orchestrator logs requests (never keys) when STUB_LOG=1.
    process.env.STUB_LOG = '1';
    await startModelWireStub({
      port, host: '0.0.0.0',
      expectedKeySha256: process.env.EXPECTED_KEY_SHA256,
      text: process.env.STUB_TEXT ?? CANNED_VERDICT_TEXT,
      delayMs: Number(process.env.STUB_DELAY_MS ?? 0),
    });
  }
  console.log(`[stub-server] ${kind} stub listening on :${port}`);
}

main().catch((err) => {
  console.error('[stub-server] fatal:', err);
  process.exit(1);
});
