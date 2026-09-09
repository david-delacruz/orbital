interface PodSummary {
  name?: string;
  labels?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Filters the full list_pods response array — which, since all 4 eval incidents share one
 * `orbital-evals` namespace, contains every planted pod, not just this investigation's own
 * subject — down to the single pod object this investigation's own triage finding actually
 * resolved as its subject. This is what evidence[].rawFields embeds (never the full array):
 * a verdict's evidence should cite the specific pod/object it is about, not every pod in the
 * namespace — dumping the whole namespace's pod list would also let a real BYO model's
 * verdict prompt accidentally reference an unrelated pod, distracting or confusing the
 * narrative it authors. This is the fix for the second, independent fresh-review-pass
 * BLOCKING finding: the unfiltered pods list previously leaked into
 * byo-verdict-stub.ts's routing input via buildVerdictPrompt's full-object serialization —
 * see this plan's Fresh Review Resolution.
 *
 * Matches by the real orbital.dev/incident-id pod label (subject.incidentId), one uniform
 * mechanism replacing both of this function's old exact-equality branches (pod name,
 * serviceAccount name) — a THIRD, independent fresh review pass found the old pod-NAME branch
 * (`p.name === subject.pod`) could never resolve crash-loop-new-image, the one
 * Deployment-backed incident: Kubernetes assigns its real pod a generated name a static
 * stub-fixture literal can never predict in advance, while the real orbital.dev/incident-id
 * label is inherited onto that same pod verbatim from the Deployment's pod template
 * regardless of the pod's own generated name (see Fresh Review Resolution, THIRD BLOCKING
 * finding, for the hand-traced proof across all 4 incidents). Returns {} — never the full
 * array — when no pod carries the matching label, or when subject.incidentId is unset.
 *
 * ACCEPTED PRODUCTION-SCOPE TRADE-OFF (Assumption Ledger item 9): subject.incidentId is
 * populated only by this phase's eval-only stub servers, never by a real model — in a real
 * (non-eval) deployment this function will always return {}, and evidence[].rawFields will
 * always be {} until a follow-up phase adds a production-real pod-correlation signal. This is
 * a deliberate, documented v1 limitation, not a silently-introduced one.
 */
export function findSubjectPod(
  pods: PodSummary[],
  subject: { incidentId?: string },
): PodSummary {
  if (subject.incidentId) {
    const matches = pods.filter((p) => p.labels?.['orbital.dev/incident-id'] === subject.incidentId);
    if (matches.length > 1) {
      // Fail-safe, not fail-closed: first-match-wins is kept (a real cluster where two
      // workloads accidentally share an incident-id label value should still produce a
      // verdict), but the ambiguity must be visible to an operator rather than silently
      // attaching evidence to whichever pod happened to sort first.
      console.warn(
        `[findSubjectPod] ${matches.length} pods share the orbital.dev/incident-id label ` +
          `"${subject.incidentId}" — using the first match ("${matches[0]?.name}"); ` +
          'evidence may be attached to the wrong pod.',
      );
    }
    if (matches[0]) return matches[0];
  }
  return {};
}
