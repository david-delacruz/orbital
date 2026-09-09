// Stub — replaced by the real verdict-detail screen in P4.7
// (docs/plans/2026-09-09-produce-plan-phase-4-only-plan-plan.md P4.7).
export function VerdictDetail({ id, onBack }: { id: string; onBack: () => void }) {
  return (
    <div className="verdict-detail verdict-detail--stub">
      <button onClick={onBack}>Back</button>
      <p>Verdict {id} — detail screen not yet implemented (P4.7).</p>
    </div>
  );
}
