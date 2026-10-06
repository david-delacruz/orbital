import type { Verdict } from '@orbital/core';
import { groupVerdicts, type VerdictGroup } from './verdict-groups.js';

/** Which open issues concern which cluster resource, read from the evidence refs the agents
 *  recorded (`k8s://<namespace>/<kind>/<name>`). Refs come from model output, so they are only
 *  ever used as map keys and never rendered as HTML or commands. */

const REF = /^k8s:\/\/[^/]+\/([^/]+)\/([^/]+)$/;
const OPEN = new Set(['Open', 'Investigating']);

export interface ResourceIssues {
  /** `pods/finance-web-…` -> issues that cite exactly that resource, worst first. */
  byResource: Map<string, VerdictGroup[]>;
  /** `services` -> issues that cite the kind namespace-wide (`…/services/namespace-wide`). */
  byKindWide: Map<string, VerdictGroup[]>;
}

export function resourceKey(kind: string, name: string): string {
  return `${kind}/${name}`;
}

export function indexResourceIssues(verdicts: Verdict[]): ResourceIssues {
  const byResource = new Map<string, VerdictGroup[]>();
  const byKindWide = new Map<string, VerdictGroup[]>();
  const add = (map: Map<string, VerdictGroup[]>, key: string, group: VerdictGroup) => {
    const list = map.get(key) ?? [];
    if (!list.includes(group)) list.push(group);
    map.set(key, list);
  };
  for (const group of groupVerdicts(verdicts.filter((v) => OPEN.has(v.status)))) {
    for (const member of group.members) {
      for (const e of member.evidence) {
        const m = REF.exec(e.rawEventRef);
        if (!m) continue;
        const [, kind, name] = m;
        if (name === 'namespace-wide') add(byKindWide, kind, group);
        else add(byResource, resourceKey(kind, name), group);
      }
    }
  }
  return { byResource, byKindWide };
}
