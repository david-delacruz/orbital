import type { Verdict } from '@orbital/core';

/** Everything a human needs to confirm a verdict by hand, derived only from what the verdict
 *  already carries: each evidence item's `rawEventRef` becomes read-only kubectl commands, empty
 *  evidence snapshots are flagged, and the agent's own suggested checks are kept when read-only.
 *
 *  SECURITY: `rawEventRef`, `source` and the recommendation text are model output built from
 *  cluster text (labels, logs, events), i.e. attacker-influenced. These strings end up in a
 *  command a human copies into a terminal, so nothing is interpolated unless it is a plain
 *  Kubernetes name, the kind comes from a fixed table, and suggested commands must match a strict
 *  read-only allowlist. */

const K8S_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const REF = /^k8s:\/\/([^/]+)\/([^/]+)\/([^/]+)$/;

/** Evidence kinds we know how to reproduce. The value is the kubectl resource noun. Anything else
 *  (secrets, in particular) is intentionally absent. */
const KINDS: Record<string, { singular: string; plural: string }> = {
  pods: { singular: 'pod', plural: 'pods' },
  deployments: { singular: 'deployment', plural: 'deployments' },
  services: { singular: 'service', plural: 'services' },
  rolebindings: { singular: 'rolebinding', plural: 'rolebindings' },
  roles: { singular: 'role', plural: 'roles' },
  networkpolicies: { singular: 'networkpolicy', plural: 'networkpolicies' },
  events: { singular: 'event', plural: 'events' },
};

export interface VerificationCheck {
  evidenceId: string;
  source: string;
  /** What the agent looked at: the evidence ref as recorded. */
  ref: string;
  commands: string[];
}

export interface VerificationWarning {
  evidenceId: string;
  message: string;
}

export interface AgentPath {
  steps: string[];
  durationSeconds: number;
  /** Today the trace only names the tiers; the individual tool calls are not stored. */
  toolCallsRecorded: boolean;
}

export interface Verification {
  checks: VerificationCheck[];
  warnings: VerificationWarning[];
  suggested: string[];
  agentPath: AgentPath;
}

function commandsFor(ns: string, kind: string, name: string, source: string): string[] | undefined {
  const entry = KINDS[kind];
  if (!entry || !K8S_NAME.test(ns)) return undefined;
  if (name === 'namespace-wide') {
    return [kind === 'events' ? `kubectl -n ${ns} get events --sort-by=.lastTimestamp` : `kubectl -n ${ns} get ${entry.plural}${kind === 'networkpolicies' ? '' : ' -o wide'}`];
  }
  if (!K8S_NAME.test(name)) return undefined;
  if (kind === 'pods') {
    const cmds = [`kubectl -n ${ns} describe pod ${name}`];
    if (/\blogs?\b/i.test(source)) cmds.push(`kubectl -n ${ns} logs ${name} --all-containers --tail=200`);
    return cmds;
  }
  return [`kubectl -n ${ns} get ${entry.singular} ${name} -o yaml`];
}

function isEmptySnapshot(fields: Record<string, unknown>): boolean {
  const values = Object.values(fields);
  if (values.length === 0) return true;
  return values.every((v) => v == null || v === '' || (Array.isArray(v) && v.length === 0));
}

/** Only verbs that cannot change the cluster, with a conservative character set (no pipes,
 *  redirects, substitutions, quotes or chaining). */
const READ_ONLY_VERB = /^kubectl\s+(get|describe|logs|top|events)\b/;
const SAFE_CHARS = /^[A-Za-z0-9 _.,:=/@%+-]+$/;

function suggestedCommands(action: string): string[] {
  const found = [...action.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  return found.filter((c) => READ_ONLY_VERB.test(c) && SAFE_CHARS.test(c));
}

const TOOL_CALL_HINT = /\b(get|list|read|kubectl|tool)\b/i;

export function buildVerification(verdict: Verdict): Verification {
  const checks: VerificationCheck[] = [];
  const warnings: VerificationWarning[] = [];
  for (const e of verdict.evidence) {
    const m = REF.exec(e.rawEventRef);
    if (m) {
      const commands = commandsFor(m[1], m[2], m[3], e.source);
      if (commands) checks.push({ evidenceId: e.id, source: e.source, ref: e.rawEventRef, commands });
    }
    if (isEmptySnapshot(e.rawFields)) {
      warnings.push({
        evidenceId: e.id,
        message:
          'The snapshot the agent saved for this evidence is empty, so this claim cannot be compared with what the agent saw. Run the commands and judge from the live state.',
      });
    }
  }
  const steps = verdict.investigationTrace.steps;
  return {
    checks,
    warnings,
    suggested: suggestedCommands(verdict.recommendation.action),
    agentPath: {
      steps: steps.map((s) => `${s.tier}: ${s.description}`),
      durationSeconds: verdict.investigationTrace.durationSeconds,
      toolCallsRecorded: steps.some((s) => TOOL_CALL_HINT.test(s.description)),
    },
  };
}
