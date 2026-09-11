import { createServer } from 'node:http';
import type { TriageFinding } from '@orbital/orbit-workloads';

export interface StubServerHandle {
  url: string;
  close: () => Promise<void>;
}

/**
 * A candidate id matches a rule when its `present` key(s) are GENUINE top-level keys of the
 * requesting investigation's own parsed clusterData object, AND (if `absent` is set) that other
 * key is NOT a top-level key. Never a substring search over serialized JSON — see
 * keyRuleMatches's own doc comment for why that failure mode was live-cluster-reproduced. The
 * `absent` clause exists only for entries whose `present` key is no longer exclusive to that one
 * incident once a newer incident's investigation fetches a superset of the same tools — see
 * cluster-admin-sa's entry below for the concrete case. `present` widened from `string` to
 * `string | string[]` (backward-compatible) for excessive-permission-binding's own rule, which
 * now needs BOTH `roles` AND `clusterRoleBindings` present to stay exclusive once
 * orphaned-powerful-serviceaccount's own investigation also started calling list_roles.
 */
interface KeyRule {
  present: string | string[];
  absent?: string;
}

/**
 * Matches only when NO incident id's label text appears anywhere in the request at all — used
 * exclusively for an incident whose own trigger condition is the ABSENCE of any K8s object of a
 * given kind, so there is nothing to attach an orbital.dev/incident-id label to. The first entry
 * of this shape in this project; keep this comment if a future orbit ever needs a second one, so
 * the "why is this shape different" question doesn't have to be re-derived.
 *
 * `ownerPreambleSubstring`: `emptyOf` alone cannot tell apart two DIFFERENT orbits' own
 * investigations that independently produce byte-identical empty clusterData — e.g.
 * `missing-default-deny-networkpolicy` (Posture) and `unrestricted-egress-networkpolicy`
 * (Network) both call only `list_network_policies` and both produce `{networkPolicies: []}`
 * whenever the shared namespace genuinely has zero NetworkPolicy objects (which Posture's own
 * exit gate deliberately arranges platform-wide, while Network orbit's own scheduler keeps
 * ticking concurrently in the same process). `ownerPreambleSubstring` is a fixed substring of
 * buildTriagePrompt()'s own per-orbit `'You are the {orbit}-orbit triage model...'` system-message
 * preamble (identical naming convention across all 4 orbits' own build-triage-prompt.ts files) —
 * this text NEVER interpolates any cluster-derived value, so reading it for ROUTING only (never
 * for content/instruction-following) does not touch the stub's own "never reacts to anything
 * inside the DATA/user message" property.
 */
interface EmptyResultRule {
  emptyOf: string;
  ownerPreambleSubstring: string;
}

/**
 * Maps each incident id to the clusterData top-level key ONLY that incident's investigation
 * ever fetches — a direct consequence of the fixed, hardcoded tool-call sequence per
 * investigation type (Durable Decisions; P2.8/P2.9's own tool-call-sequence table). `null`
 * marks investigatePrivilegedPodAppeared (tool set: list_pods, list_events only) and
 * investigateCrossNamespaceRoleBinding (tool set: list_role_bindings only, and the only
 * incident whose orbital.dev/incident-id label is ever attached to a RoleBinding rather than a
 * Pod/Service/NetworkPolicy — see cross-namespace-role-binding.yaml), neither of which has a
 * key unique to it — both are only ever candidates alone (selectIncidentId's
 * `candidates.length <= 1` short-circuit), so the `null`/elimination path is never actually
 * exercised for them today, but is kept explicit rather than left as a silent map miss.
 */
const DISAMBIGUATING_KEY: Record<string, string | KeyRule | EmptyResultRule | null> = {
  'crash-loop-new-image': 'deployments',
  'unusual-egress': 'logs',
  // 'clusterRoleBindings' alone stopped being unique to this incident once
  // investigateExcessivePermissionBinding (packages/orbit-identity/src/investigations/
  // excessive-permission-binding.ts) started also calling list_cluster_role_bindings — its
  // clusterData is a strict superset of this investigation's own {pods, roleBindings,
  // clusterRoleBindings}. Reproduced on a live kind cluster: cluster-admin-sa's canned
  // response was served for excessive-permission-binding's own request. 'roles' is fetched
  // ONLY by investigateExcessivePermissionBinding (via list_roles), so requiring its absence
  // keeps this entry exclusive to cluster-admin-sa's own request.
  'cluster-admin-sa': { present: 'clusterRoleBindings', absent: 'roles' },
  'privileged-pod-appeared': null,
  'cross-namespace-role-binding': null,
  // UNCHANGED — still a plain string KeyRule, not an EmptyResultRule. This incident's own
  // dedicated exit gate (phase-network-orbit-exit-gate.sh) always plants its own fixture, so its
  // own real request always has candidates.length >= 1 and never reaches the zero-candidate
  // fallback tier at all.
  'unrestricted-egress-networkpolicy': 'networkPolicies',
  'externally-exposed-service': 'services',
  // UPDATED: 'roles' alone stopped being unique to this incident once
  // investigateOrphanedPowerfulServiceAccount (packages/orbit-posture) started also calling
  // list_roles. Both 'roles' AND 'clusterRoleBindings' present is exclusive to
  // excessive-permission-binding's own real key set (cluster-admin-sa lacks 'roles';
  // orphaned-powerful-serviceaccount deliberately lacks 'clusterRoleBindings').
  'excessive-permission-binding': { present: ['roles', 'clusterRoleBindings'] },
  // NEW: 'roles' present + 'clusterRoleBindings' absent is exclusive to this investigation's own
  // real 4-key set (a genuine structural subset of excessive-permission-binding's 5-key set).
  'orphaned-powerful-serviceaccount': { present: 'roles', absent: 'clusterRoleBindings' },
  // NEW: no K8s object exists for this incident (see EmptyResultRule's own doc comment) — only
  // reachable via selectIncidentId()'s new zero-candidate fallback tier below.
  // ownerPreambleSubstring is REQUIRED here — 'networkPolicies' empty alone is shared with
  // unrestricted-egress-networkpolicy's own real request shape (see above); only this orbit's
  // own fixed system-message preamble text tells the two apart.
  'missing-default-deny-networkpolicy': {
    emptyOf: 'networkPolicies',
    ownerPreambleSubstring: 'posture-orbit triage model',
  },
};

/**
 * Parses the clusterData object out of a triage request's last message content so
 * disambiguation can check its GENUINE top-level keys, mirroring byo-verdict-stub.ts's own
 * "parse from the first '{' onward, then read a structural field" discipline (see that file's
 * selectIncidentId doc comment). Real triage requests (buildTriagePrompt, P2.6 step 4) prefix
 * the JSON with a fixed "## Cluster-provided data ..." header; the eval harness's own unit
 * specs send pure JSON with no header — both are handled by starting the parse at the first
 * '{'. Returns undefined (never throws) on anything unparsable, so a malformed/absent body
 * degrades to "no top-level keys known" rather than crashing the stub.
 */
function parseClusterData(content: string): Record<string, unknown> | undefined {
  const jsonStart = content.indexOf('{');
  if (jsonStart === -1) return undefined;
  try {
    const parsed: unknown = JSON.parse(content.slice(jsonStart));
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks presence/absence against the GENUINE top-level keys of the parsed clusterData object
 * — never a substring search over its serialized JSON. A substring search over the whole blob
 * false-matches nested, unrelated data: a real cluster's list_cluster_roles returns ~71
 * built-in ClusterRoles, several of whose PolicyRule.resources arrays contain the literal
 * string "deployments" nested many levels deep — which a substring search on
 * `"deployments"` would wrongly treat as if `deployments` were itself a top-level clusterData
 * key (reproduced deterministically on 2 independent live kind clusters — REM-FIX #4).
 */
function isEmptyResultRule(rule: string | KeyRule | EmptyResultRule | null): rule is EmptyResultRule {
  return typeof rule === 'object' && rule !== null && 'emptyOf' in rule;
}

function keyRuleMatches(rule: string | KeyRule | EmptyResultRule | null, clusterDataKeys: ReadonlySet<string>): boolean {
  if (rule == null || isEmptyResultRule(rule)) return false;
  const presentKeys = typeof rule === 'string' ? [rule] : Array.isArray(rule.present) ? rule.present : [rule.present];
  if (!presentKeys.every((k) => clusterDataKeys.has(k))) return false;
  const absentKey = typeof rule === 'string' ? undefined : rule.absent;
  if (absentKey != null && clusterDataKeys.has(absentKey)) return false;
  return true;
}

/**
 * Returns the content of the request's own `system`-role message — buildTriagePrompt()'s fixed,
 * cluster-data-independent instruction preamble — or '' if absent/malformed (mirrors
 * parseClusterData's own "degrade, never throw" discipline). Added solely to resolve the
 * cross-orbit EmptyResultRule collision; does NOT change the fact that this stub still never
 * reacts to anything inside the DATA (user) message's own content, since this text is a fixed
 * constant, never influenced by cluster data or a planted incident.
 */
function extractSystemContent(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  const systemMessage = messages.find(
    (m): m is { role?: string; content?: string } => typeof m === 'object' && m !== null && (m as { role?: string }).role === 'system',
  );
  return typeof systemMessage?.content === 'string' ? systemMessage.content : '';
}

/**
 * All 8 incident manifests (P2.11, plus the network/identity orbit incidents added later)
 * plant a real `orbital.dev/incident-id: <id>` label on their subject object; it is read like
 * any other label by list_pods's already-built response mapping (P2.2 — `labels:
 * pod.metadata?.labels ?? {}`) and reaches this stub via buildTriagePrompt's
 * JSON.stringify(clusterData) (P2.6), which is the last message's content this function
 * inspects. But because all 8 incidents share one `orbital-evals` namespace, any tool call
 * that lists a namespace-wide resource (list_pods, list_role_bindings, etc.) returns every
 * planted object of that kind, so more than one incident id's label can appear in the same
 * request. `candidates` narrows to ids whose label is present at all; when more than one
 * matches (the normal case here), `DISAMBIGUATING_KEY` breaks the tie using the top-level
 * clusterData key (optionally requiring another key's absence) unique to the requesting
 * investigation's own fixed tool-call list (see above) — a structural fact, not a guess.
 */
function selectIncidentId(lastContent: string, systemContent: string, responseIds: string[]): string | undefined {
  const candidates = responseIds.filter((id) => lastContent.includes(id));
  if (candidates.length === 0) {
    // Fallback: no id's label text appears anywhere -- only reachable for an EmptyResultRule-
    // marked incident whose designated key is genuinely present-and-empty in the real
    // clusterData AND whose OWNING orbit is confirmed by the request's own fixed system-message
    // preamble (see EmptyResultRule's own doc comment for why BOTH checks are required, not just
    // the first).
    const clusterData = parseClusterData(lastContent);
    if (!clusterData) return undefined;
    return responseIds.find((id) => {
      const rule = DISAMBIGUATING_KEY[id];
      return (
        isEmptyResultRule(rule) &&
        Array.isArray(clusterData[rule.emptyOf]) &&
        (clusterData[rule.emptyOf] as unknown[]).length === 0 &&
        systemContent.includes(rule.ownerPreambleSubstring)
      );
    });
  }
  if (candidates.length === 1) return candidates[0];
  const clusterData = parseClusterData(lastContent);
  const clusterDataKeys = new Set(clusterData ? Object.keys(clusterData) : []);
  const withKey = candidates.find((id) => keyRuleMatches(DISAMBIGUATING_KEY[id], clusterDataKeys));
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
        const systemContent = extractSystemContent(parsed.messages);
        const incidentId = selectIncidentId(lastContent, systemContent, Object.keys(responses));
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
