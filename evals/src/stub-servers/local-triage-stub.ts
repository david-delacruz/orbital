import { createServer } from 'node:http';
import type { TriageFinding } from '@orbital/orbit-workloads';

export interface StubServerHandle {
  url: string;
  close: () => Promise<void>;
}

/**
 * Maps each incident id to the clusterData top-level key ONLY that incident's investigation
 * ever fetches — a direct consequence of the fixed, hardcoded tool-call sequence per
 * investigation type (Durable Decisions; P2.8/P2.9's own tool-call-sequence table). `null`
 * marks investigatePrivilegedPodAppeared (tool set: list_pods, list_events only), which has
 * no key unique to it — selected by elimination when no other candidate's key is present.
 */
const DISAMBIGUATING_KEY: Record<string, string | null> = {
  'crash-loop-new-image': 'deployments',
  'unusual-egress': 'logs',
  'cluster-admin-sa': 'clusterRoleBindings',
  'privileged-pod-appeared': null,
};

/**
 * All 4 incident manifests (P2.11) plant a real `orbital.dev/incident-id: <id>` label on
 * their subject object; it is read like any other label by list_pods's already-built
 * response mapping (P2.2 — `labels: pod.metadata?.labels ?? {}`) and reaches this stub via
 * buildTriagePrompt's JSON.stringify(clusterData) (P2.6), which is the last message's
 * content this function inspects. But because all 4 incidents share one `orbital-evals`
 * namespace, list_pods — called by EVERY investigation — returns every planted pod, so every
 * incident id's label can appear in the same request. `candidates` narrows to ids whose
 * label is present at all; when more than one matches (the normal case here), `DISAMBIGUATING_KEY`
 * breaks the tie using the top-level clusterData key unique to the requesting investigation's
 * own fixed tool-call list (see above) — a structural fact, not a guess.
 */
function selectIncidentId(lastContent: string, responseIds: string[]): string | undefined {
  const candidates = responseIds.filter((id) => lastContent.includes(id));
  if (candidates.length <= 1) return candidates[0];
  const withKey = candidates.find((id) => {
    const key = DISAMBIGUATING_KEY[id];
    return key != null && lastContent.includes(`"${key}"`);
  });
  if (withKey) return withKey;
  return candidates.find((id) => DISAMBIGUATING_KEY[id] === null);
}

/**
 * Deterministic, input-independent OpenAI-compatible stub for BUILD-time exit-gate
 * verification only (design doc Feasibility Decision #2). Never imported by
 * packages/orbit-workloads/src/ — production code always talks to a real OpenAI-compatible
 * endpoint via @ai-craft/agent-llm's createOpenAI(). The response is selected via
 * selectIncidentId() above against the LAST message's content — a test-harness convenience,
 * not a security property; the stub deliberately does NOT parse or react to anything else in
 * the prompt (in particular, it never inspects the system/instruction message), which is
 * exactly what makes Documented Non-Property 5 true and honestly scoped. This stub reads the
 * orbital.dev/incident-id label directly (for its own response-selection routing, above); it
 * also threads that same value into the canned TriageFinding's subject.incidentId field,
 * which findSubjectPod() (production investigation code, P2.8/P2.9) DOES read/branch on for
 * evidence correlation — a THIRD, independent fresh review pass corrected the plan's earlier
 * claim that no production code touches this label (see P2.11 task text, Assumption Ledger
 * item 9, and Fresh Review Resolution, THIRD BLOCKING finding, for the accepted,
 * eval-scope-only trade-off this carries).
 */
export function startLocalTriageStub(
  responses: Record<string, TriageFinding>,
  opts: { port?: number } = {},
): Promise<StubServerHandle> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        const lastContent: string = parsed.messages?.at(-1)?.content ?? '';
        const incidentId = selectIncidentId(lastContent, Object.keys(responses));
        const finding = incidentId ? responses[incidentId] : undefined;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'stub-completion',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(finding ?? {}) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      });
    });
    server.on('error', (err) => {
      console.error(`[local-triage-stub] failed to bind to port ${opts.port ?? 0}:`, err);
      process.exit(1);
    });
    server.listen(opts.port ?? 0, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
