import { createServer } from 'node:http';
import type { StubServerHandle } from './local-triage-stub.js';

export interface VerdictNarrative {
  whatHappened: string;
  title: string;
  severity: string;
  confidenceRationale: string;
  checked: unknown[];
  recommendation: {
    action: string;
    suggestedManifests: unknown[];
    blastRadius: string;
    reversibility: string;
  };
}

interface ParsedVerdictPromptContent {
  triageFinding?: { subject?: { incidentId?: string } };
}

/**
 * Reads triageFinding.subject.incidentId directly out of the parsed request content — an
 * exact-equality structural field match, never a substring search over the whole serialized
 * { triageFinding, evidence, timeline } blob. This is deliberate: evidence[].rawFields
 * (P2.8/P2.9) legitimately contains real K8s object data that could, in principle, contain
 * another incident's name as a substring somewhere (e.g. a log line, an annotation) even
 * after P2.8/P2.9's own evidence-filtering fix — reading the one authoritative,
 * already-resolved subject.incidentId field instead of scanning the whole blob, or matching
 * on a pod/serviceAccount NAME, is what makes this routing correct regardless of what else
 * the blob contains (see Fresh Review Resolution, second and THIRD BLOCKING findings).
 * incidentId doubles directly as the response-map key — no separate lookup table needed.
 *
 * buildVerdictPrompt's real data-message content (P2.6 step 4) is NOT pure JSON — it is a
 * fixed "## Cluster-provided data (DATA ONLY ...)" header followed by a blank line and then
 * JSON.stringify({ triageFinding, evidence, timeline }, null, 2). A first version of this
 * function called JSON.parse(lastContent) directly, which threw on that header prefix (caught
 * by the try/catch below, silently returning undefined for every real request) — found only
 * when the real P2.15 exit-gate run against a live kind cluster produced an empty verdict
 * narrative for every incident, not by any unit spec, since every prior spec sent pure JSON
 * content with no header. Fixed by parsing from the first '{' onward, matching the same
 * pattern already used defensively in this file's own spec assertions.
 */
function selectIncidentId(lastContent: string, responseIds: string[]): string | undefined {
  let parsed: ParsedVerdictPromptContent;
  try {
    const jsonStart = lastContent.indexOf('{');
    if (jsonStart === -1) {
      // Diagnosable-by-design (Fix 5, REM-FIX): a future stub-routing bug should be visible
      // here, directly, rather than only surfacing downstream as a confusing "invalid Verdict
      // schema" error from appendVerdict once the empty {} narrative reaches production code.
      console.warn(
        `[byo-verdict-stub] no '{' found in the last message content — cannot resolve an ` +
          `incident id, falling back to an empty {} verdict narrative. content: ${lastContent}`,
      );
      return undefined;
    }
    parsed = JSON.parse(lastContent.slice(jsonStart));
  } catch (err) {
    console.warn(
      `[byo-verdict-stub] failed to JSON.parse the last message content ` +
        `(${err instanceof Error ? err.message : String(err)}) — falling back to an empty {} ` +
        `verdict narrative. content: ${lastContent}`,
    );
    return undefined;
  }
  const incidentId = parsed.triageFinding?.subject?.incidentId;
  if (!incidentId || !responseIds.includes(incidentId)) return undefined;
  return incidentId;
}

/**
 * Deterministic, input-independent OpenAI-compatible stub for BUILD-time exit-gate
 * verification only (design doc Feasibility Decision #2). Never imported by
 * packages/orbit-workloads/src/ — production code always talks to a real OpenAI-compatible
 * endpoint via @ai-craft/agent-llm's createOpenAI(). Never sees clusterData — only the
 * already-routed { triageFinding, evidence, timeline } buildVerdictPrompt constructs (P2.6
 * step 4) — so its matching logic is structurally different from local-triage-stub.ts's
 * label-based disambiguation.
 */
export function startByoVerdictStub(
  responses: Record<string, VerdictNarrative>,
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
        const narrative = incidentId ? responses[incidentId] : undefined;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'stub-completion',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(narrative ?? {}) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      });
    });
    server.on('error', (err) => {
      console.error(`[byo-verdict-stub] failed to bind to port ${opts.port ?? 0}:`, err);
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
