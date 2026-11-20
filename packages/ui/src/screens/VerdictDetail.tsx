import { useEffect, useRef, useState } from 'react';
// orbitsInvolved is a real value import; pull it from the browser-safe '@orbital/core/verdict'
// subpath instead of the package root -- the root barrel transitively re-exports
// prometheus-sink.ts (node:http) and audit-log (fs), which Vite cannot load client-side.
import { orbitsInvolved, type Verdict } from '@orbital/core/verdict';
// ApprovalLifecycleEvent is a type-only import -- erased entirely at build time, so importing
// it from the package root (unlike a real value import) never risks pulling a Node builtin
// into the browser bundle (see build-browser-safety.spec.ts).
import type { ApprovalLifecycleEvent } from '@orbital/core';
import { fetchVerdictById, fetchMeta, applyVerdict, respondToApplyApproval, type ClusterSummary } from '../api-client.js';
import { isRemoteVerdict } from '../cluster-filter.js';
import { formatRelativeTime } from '../format-relative-time.js';
import { VerifyBlock } from '../components/VerifyBlock.js';
import { FeedbackBlock } from '../components/FeedbackBlock.js';
import './verdict-detail.css';

// Local, UI-only phase for the Apply/Approve/Reject flow. 'idle'/'confirming' are client-only
// states before `applyVerdict()` resolves; the rest mirror `ApprovalLifecycleEvent.type`
// ('outcome' is split into 'outcome:success'/'outcome:failure' since that's what's actually
// displayed).
type ApplyPhase =
  | 'idle'
  | 'confirming'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'timed_out'
  | 'executed'
  | 'outcome:success'
  | 'outcome:failure';

const APPLY_STATUS_LABEL: Record<Exclude<ApplyPhase, 'idle' | 'confirming' | 'pending'>, string> = {
  approved: 'Approved',
  rejected: 'Rejected',
  timed_out: 'Timed out',
  executed: 'Executing…',
  'outcome:success': 'Applied successfully',
  'outcome:failure': 'Apply failed',
};

type LoadStatus = 'loading' | 'ready' | 'error';

// Evidence.rawEventRef (packages/core/src/verdict/evidence.ts) is an unconstrained z.string() --
// rendering it as an unvalidated <a href> is an XSS/open-redirect risk. Only schemes explicitly
// known to be safe navigation targets are allowed; anything else renders as plain text.
const SAFE_EVENT_REF_SCHEME = /^(https?|k8s):/;

function isSafeEventRef(ref: string): boolean {
  return SAFE_EVENT_REF_SCHEME.test(ref);
}

/** Design copy renders a short "HH:MM" clock time (e.g. "issued 14:06 · 6 min ago"). Uses UTC
 *  getters so the derived time is deterministic regardless of the viewer's/test runner's local
 *  timezone -- issuedAt is always stored as a UTC ISO instant. */
function formatClockTime(isoString: string): string {
  const d = new Date(isoString);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function copyToClipboard(text: string): void {
  navigator.clipboard
    ?.writeText(text)
    .catch((err: unknown) => console.error('failed to copy to clipboard', err));
}

export function VerdictDetail({ id, onBack, clusters = [] }: { id: string; onBack: () => void; clusters?: ClusterSummary[] }) {
  const [verdict, setVerdict] = useState<Verdict | undefined>();
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');

  // Apply/Approve/Reject flow state (Phase 7). confirmationCode is held only in this
  // component-state closure -- deliberately not persisted to localStorage/sessionStorage/a URL
  // param, so a reload losing it is an accepted, explicitly-stated limitation (the pending
  // approval still resolves via Slack/webhook if configured, or times out fail-closed).
  const [applyPhase, setApplyPhase] = useState<ApplyPhase>('idle');
  const [approvalId, setApprovalId] = useState<string | undefined>();
  const [confirmationCode, setConfirmationCode] = useState<string | undefined>();
  const [respondInFlight, setRespondInFlight] = useState(false);
  // REM-FIX cycle 6, Fix 1: mirrors respondInFlight's double-submit guard for the modal's
  // Continue button, which previously had no equivalent guard.
  const [applyInFlight, setApplyInFlight] = useState(false);
  // REM-FIX cycle 6, Fix 2: set on a falsy/undefined result from any of the 3
  // applyVerdict()/respondToApplyApproval() call sites (network/HTTP failure) so a transient
  // inline message can be shown near the Apply section.
  const [applyNetworkError, setApplyNetworkError] = useState(false);
  // REM-FIX cycle 6, Fix 3: distinguishes a 403 invalid_confirmation_code response (a genuine
  // dead end -- no SSE update is ever coming) from a 409 already_resolved_or_unknown response
  // (an SSE update is imminent), so only the former gets a "Start over" recovery path.
  const [applyResponseError, setApplyResponseError] = useState<string | undefined>();
  // REM-FIX cycle 8, Fix 4: the real errorMessage carried by an 'outcome' SSE event with
  // outcome: 'failure' (populated end-to-end from executeDeleteResource()'s result) -- rendered
  // alongside the generic "Apply failed" label instead of being discarded.
  const [applyErrorMessage, setApplyErrorMessage] = useState<string | undefined>();

  // REM-FIX cycle 8 (root-cause reconciliation): approvalId and applyPhase are the two pieces
  // of state every async continuation below (applyVerdict()'s and respondToApplyApproval()'s
  // own .then, running well after the click that started them) must re-check against the
  // LATEST value, not a stale closure snapshot from when the promise was created -- the same
  // problem the initial-fetch effect's `cancelled` flag solves for that effect's own async
  // continuation. Kept in sync on every render (unconditionally, before any early return) so a
  // continuation reading `*Ref.current` always sees whatever the SSE handler (or a Cancel/Start
  // Over click) most recently did, however that most recent write got there.
  const approvalIdRef = useRef(approvalId);
  approvalIdRef.current = approvalId;
  const applyPhaseRef = useRef(applyPhase);
  applyPhaseRef.current = applyPhase;

  // Remediation is opt-in (docs/decisions/0010 D2): Apply is shown only when the server says the
  // executor is installed. Unknown (meta unreachable or omitted) means disabled, failing closed.
  const [remediationEnabled, setRemediationEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchMeta()
      .then((m) => {
        if (!cancelled) setRemediationEnabled(m.remediation?.enabled === true);
      })
      .catch(() => {
        if (!cancelled) setRemediationEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // REM-FIX HIGH (recheck of 44fcdb5's own SSE-subscription fix): the initial fetch and the
    // SSE subscription both start in this same effect with no ordering guarantee between them.
    // If a 'verdict' SSE event for this id arrives BEFORE fetchVerdictById() resolves, the SSE
    // handler already sets the fresher state -- the fetch's own `.then`/`.catch` must then skip
    // applying its (now-stale) result instead of unconditionally overwriting it.
    let sseDeliveredUpdate = false;
    setLoadStatus('loading');
    setVerdict(undefined);
    setApplyPhase('idle');
    setApprovalId(undefined);
    setConfirmationCode(undefined);
    setRespondInFlight(false);
    setApplyInFlight(false);
    setApplyNetworkError(false);
    setApplyResponseError(undefined);
    setApplyErrorMessage(undefined);

    fetchVerdictById(id)
      .then((v) => {
        if (cancelled || sseDeliveredUpdate) return;
        if (!v) {
          setLoadStatus('error');
          return;
        }
        setVerdict(v);
        setLoadStatus('ready');
      })
      .catch((err) => {
        console.error('failed to load verdict', err);
        if (!cancelled && !sseDeliveredUpdate) setLoadStatus('error');
      });

    // REM-FIX HIGH (post-close holistic recheck, finding 3): subscribe to the same live-update
    // channel OrbitalView already uses -- a user who opens a verdict and leaves it open must
    // see status transitions / new evidence without needing to navigate back and re-open it.
    const source = new EventSource('/events');
    source.addEventListener('verdict', (e) => {
      const updated: Verdict = JSON.parse((e as MessageEvent).data);
      if (updated.id !== id) return; // only the currently-displayed verdict is relevant here
      sseDeliveredUpdate = true;
      setVerdict(updated);
      setLoadStatus('ready');
    });

    // Phase 7: relay approval-lifecycle transitions (requested/approved/rejected/timed_out/
    // executed/outcome) to the Apply section, from EITHER surface (UI or Slack/webhook) --
    // whichever resolves the approval first is reflected here.
    source.addEventListener('remediation-status', (e) => {
      const event: ApprovalLifecycleEvent = JSON.parse((e as MessageEvent).data);
      if (event.verdictId !== id) return;
      if (event.type === 'requested') {
        // REM-FIX cycle 8, Fix 2 (HIGH): ApprovalLifecycleEvent.approvalId is present on every
        // event, including 'requested' (packages/core/src/hitl/approval-log.ts) -- this is the
        // approval-identity source of truth. A fresh 'requested' always wins here (a genuinely
        // new approval, e.g. after Start Over, must supersede whatever was tracked before).
        setApprovalId(event.approvalId);
        setApplyPhase('pending');
        // REM-FIX cycle 9, Fix 1 (HIGH): mirrors the non-'requested' branch below -- a stale
        // applyNetworkError/applyResponseError from an earlier failed Continue click (whose
        // request actually reached the server, proven by this very event arriving) must not
        // coexist with the legitimate pending-approval UI this event establishes.
        setApplyNetworkError(false);
        setApplyResponseError(undefined);
        return;
      }
      // REM-FIX cycle 8, Fix 3 (HIGH): a verdict can have more than one approval over its
      // lifetime (Start Over after a 403 starts a new one) -- a stale terminal event for an
      // abandoned, earlier approval must not silently overwrite the display for a new,
      // currently-live approval on the same verdict. Only 'requested' (handled above) is exempt
      // from this check, since it establishes which approval IS current.
      if (event.approvalId !== approvalIdRef.current) return;
      // REM-FIX cycle 7, Fix 1 (HIGH): a stale applyNetworkError/applyResponseError from an
      // earlier failed Approve/Reject click (applyPhase stayed 'pending') must not coexist with
      // a terminal state delivered here -- e.g. the click actually reached the server despite the
      // response being lost, or the same approval resolved via Slack/webhook in the meantime.
      setApplyNetworkError(false);
      setApplyResponseError(undefined);
      if (event.type === 'outcome') {
        setApplyPhase(event.outcome === 'success' ? 'outcome:success' : 'outcome:failure');
        // REM-FIX cycle 8, Fix 4 (HIGH): render the real errorMessage instead of discarding it.
        setApplyErrorMessage(event.outcome === 'failure' ? event.errorMessage : undefined);
      } else {
        setApplyPhase(event.type);
      }
    });

    return () => {
      cancelled = true;
      source.close();
    };
  }, [id]);

  if (loadStatus === 'error') {
    return (
      <div className="verdict-detail verdict-detail--error">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#ff8a5b" strokeWidth="1.4" aria-hidden="true">
          <path d="M6 3h9l5 5v13H6z" />
          <path d="M14 3v6h6" />
          <path d="M9 13l6 6M15 13l-6 6" />
        </svg>
        <div className="verdict-detail__error-title">Cannot load verdict {id}</div>
        <p role="alert" className="verdict-detail__error-message">
          Unable to load verdict {id} — please try again.
        </p>
        <button className="verdict-detail__back" onClick={onBack}>
          ← Back
        </button>
      </div>
    );
  }

  if (loadStatus === 'loading' || !verdict) {
    return (
      <div className="verdict-detail verdict-detail--loading" aria-label={`Loading ${id}`}>
        <div className="verdict-detail__skel skel" style={{ width: 160, height: 11 }} />
        <div style={{ display: 'flex', gap: 10 }}>
          <div className="verdict-detail__skel skel" style={{ width: 56, height: 16, borderRadius: 999 }} />
          <div className="verdict-detail__skel skel" style={{ width: 110, height: 16, borderRadius: 999 }} />
        </div>
        <div className="verdict-detail__skel skel" style={{ width: 620, height: 24 }} />
        <div className="verdict-detail__skel skel" style={{ width: 860, height: 12 }} />
      </div>
    );
  }

  // REM-FIX cycle 6, Fixes 2 & 3: shared handler for Approve/Reject so both call sites log +
  // surface the same network-failure feedback and 403-vs-409 handling.
  // REM-FIX cycle 8, Fix 2 (HIGH): confirmationCode may still be missing here even though this
  // is reachable -- the Approve/Reject buttons are now disabled whenever it's absent (see JSX),
  // so a real click can't invoke this branch; the guard stays as a logged safety net instead of
  // a silent no-op, matching the "don't silently no-op" instruction.
  async function handleApplyResponse(outcome: 'approve' | 'reject') {
    if (!approvalId || !confirmationCode) {
      console.error(
        'attempted to respond to apply approval before approvalId/confirmationCode were available',
        verdict!.id, approvalId, confirmationCode,
      );
      return;
    }
    setRespondInFlight(true);
    setApplyNetworkError(false);
    setApplyResponseError(undefined);
    const result = await respondToApplyApproval(verdict!.id, approvalId, outcome, confirmationCode);
    // REM-FIX cycle 8 (root-cause item 4): if the SSE stream already moved the phase to a
    // terminal state while this request was in flight (the same approval resolved via
    // Slack/webhook, or this very click reached the server despite the response being lost),
    // this response is stale -- don't paint a network/response error over the fresher,
    // SSE-delivered state.
    if (applyPhaseRef.current !== 'pending') {
      setRespondInFlight(false);
      return;
    }
    if (result === undefined) {
      console.error('failed to respond to apply approval', verdict!.id, approvalId, outcome);
      setApplyNetworkError(true);
      setRespondInFlight(false);
      return;
    }
    if ('error' in result && result.error === 'invalid_confirmation_code') {
      setApplyResponseError(result.error);
    }
  }

  // REM-FIX cycle 6, Fix 3: resets the Apply flow's local state back to 'idle' so the user can
  // click "Apply" again fresh, without navigating away and back.
  function handleStartOver() {
    setApplyPhase('idle');
    setApprovalId(undefined);
    setConfirmationCode(undefined);
    setRespondInFlight(false);
    setApplyInFlight(false);
    setApplyNetworkError(false);
    setApplyResponseError(undefined);
    setApplyErrorMessage(undefined);
  }

  // REM-FIX cycle 8, Fix 1 + root-cause item 2 + MEDIUM 2: reconciles applyVerdict()'s own
  // response against whatever the SSE stream (or a Cancel click) has done to applyPhase/
  // approvalId while the request was in flight, instead of unconditionally trusting this
  // response as the only source of truth.
  async function handleContinueApply() {
    setApplyInFlight(true);
    setApplyNetworkError(false);
    const result = await applyVerdict(verdict!.id);
    setApplyInFlight(false);

    if (result === undefined || 'error' in result) {
      console.error('failed to apply verdict', verdict!.id, result);
      // REM-FIX cycle 8, Fix 1 (HIGH): only reset to 'idle' if no approval has been established
      // in the meantime -- if SSE's 'requested' event already arrived (applyPhase advanced past
      // 'confirming'), the request DID succeed server-side; only this HTTP response was lost, so
      // leave that state alone instead of reverting to a bare "Apply" button. Symmetrically, if
      // the user already cancelled (phase reset to 'idle'), there's nothing left to reset.
      if (applyPhaseRef.current === 'confirming' && approvalIdRef.current === undefined) {
        setApplyNetworkError(true);
        setApplyPhase('idle');
      }
      return;
    }

    // MEDIUM 2: the user backed out of this attempt (Cancel, or navigating away and back)
    // while the request was in flight -- don't resurrect the pending flow for an attempt
    // that's no longer being tracked.
    if (applyPhaseRef.current === 'idle') return;

    // This response is authoritative for confirmationCode (SSE never carries it) and, the
    // first time only, for approvalId -- keep whichever was set first (SSE's 'requested' event
    // may have already set it to this exact value; setting it again is idempotent).
    setConfirmationCode(result.confirmationCode);
    setApprovalId((current) => current ?? result.approvalId);
    // Only advance the phase to 'pending' if SSE hasn't already moved it further (e.g. a
    // 'requested' event already did, or -- rarer -- a terminal event arrived first).
    if (applyPhaseRef.current === 'confirming') {
      setApplyPhase('pending');
    }
  }

  const orbits = orbitsInvolved(verdict);
  const findingsCount = verdict.timeline.filter((t) => t.evidenceRef).length;
  const evidenceBySource = new Map(verdict.evidence.map((e) => [e.id, e.source]));
  const confidencePct = Math.round(verdict.confidence * 100);

  return (
    <div className="verdict-detail">
      <div className="verdict-detail__header">
        <nav className="verdict-detail__breadcrumb" aria-label="breadcrumb">
          <button className="verdict-detail__breadcrumb-link" onClick={onBack}>
            Verdicts
          </button>
          <span>/</span>
          <span className="verdict-detail__breadcrumb-current">{verdict.id}</span>
        </nav>
        <div className="verdict-detail__header-top">
          <div className="verdict-detail__header-main">
            <div className="verdict-detail__meta">
              <span
                className="verdict-detail__severity-dot blink"
                data-severity={verdict.severity.toLowerCase()}
                aria-hidden="true"
              />
              <span className="verdict-detail__severity-badge mono" data-severity={verdict.severity.toLowerCase()}>
                {verdict.severity}
              </span>
              <span className="verdict-detail__confidence">confidence {verdict.confidence}</span>
              <span className="verdict-detail__status-badge mono" data-status={verdict.status.toLowerCase()}>
                {verdict.status}
              </span>
              {orbits.map((orbit) => (
                <span key={orbit} className="verdict-detail__orbit-badge mono">
                  {orbit} orbit
                </span>
              ))}
              <span className="verdict-detail__issued mono">
                issued {formatClockTime(verdict.issuedAt)} · {formatRelativeTime(verdict.issuedAt)} ·{' '}
                {findingsCount} finding{findingsCount === 1 ? '' : 's'} correlated
              </span>
            </div>
            <h1 className="verdict-detail__title">{verdict.title}</h1>
            <p className="verdict-detail__narrative">{verdict.whatHappened}</p>
          </div>
          <div className="verdict-detail__actions">
            <button className="verdict-detail__action-btn verdict-detail__action-btn--primary">Mark reviewed</button>
            <button className="verdict-detail__action-btn">Export report</button>
            <button className="verdict-detail__action-btn">Share</button>
          </div>
        </div>
      </div>

      <div className="verdict-detail__body">
        <div className="verdict-detail__main">
          {/* Timeline */}
          <section aria-label="timeline" className="verdict-detail__section">
            <div className="verdict-detail__section-header">
              <span className="verdict-detail__section-label">TIMELINE</span>
              <span className="verdict-detail__section-hint">hover a step · click to open its raw event</span>
            </div>
            <div className="verdict-detail__timeline">
              {verdict.timeline.map((t, i) => {
                const isGap = !t.evidenceRef;
                const evidenceSource = t.evidenceRef ? evidenceBySource.get(t.evidenceRef) : undefined;
                return (
                  <div
                    key={i}
                    className={isGap ? 'verdict-detail__timeline-row verdict-detail__timeline-row--gap' : 'verdict-detail__timeline-row'}
                  >
                    <span className="verdict-detail__timeline-dot" />
                    <span className="verdict-detail__timeline-time mono">{t.time}</span>
                    <div className="verdict-detail__timeline-body">
                      <div className="verdict-detail__timeline-summary-line">
                        <span className="verdict-detail__timeline-orbit-tag">{t.orbit}</span>
                        <span className="verdict-detail__timeline-summary">{t.summary}</span>
                      </div>
                      {t.detail && <div className="verdict-detail__timeline-detail">{t.detail}</div>}
                      {t.evidenceRef && (
                        <a className="verdict-detail__timeline-evidence-link" href={`#evidence-${t.evidenceRef}`}>
                          evidence {t.evidenceRef}
                          {evidenceSource ? ` · ${evidenceSource}` : ''}
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <VerifyBlock verdict={verdict} />

          <FeedbackBlock verdictId={verdict.id} />

          {/* Evidence */}
          <section aria-label="evidence" className="verdict-detail__section">
            <div className="verdict-detail__section-header">
              <span className="verdict-detail__section-label">EVIDENCE</span>
              <span className="verdict-detail__section-hint">
                {verdict.evidence.length} raw event{verdict.evidence.length === 1 ? '' : 's'} · every claim above links to one
              </span>
            </div>
            <div className="verdict-detail__evidence-grid">
              {verdict.evidence.map((e) => (
                <div key={e.id} id={`evidence-${e.id}`} className="verdict-detail__evidence-card">
                  <div className="verdict-detail__evidence-card-header">
                    <span className="verdict-detail__evidence-id mono">{e.id}</span>
                    <span className="verdict-detail__evidence-source">{e.source}</span>
                    <span className="verdict-detail__evidence-time mono">{e.timestamp}</span>
                  </div>
                  <div className="verdict-detail__evidence-raw">
                    {Object.keys(e.rawFields).length === 0 ? (
                      'No additional raw fields available.'
                    ) : (
                      Object.entries(e.rawFields).map(([k, v]) => (
                        <div key={k} className="verdict-detail__evidence-raw-row">
                          <span className="verdict-detail__evidence-raw-key">{k}:</span>
                          <span>{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                        </div>
                      ))
                    )}
                  </div>
                  {isSafeEventRef(e.rawEventRef) ? (
                    <a className="verdict-detail__evidence-link" href={e.rawEventRef}>
                      Open raw event
                    </a>
                  ) : (
                    <span className="verdict-detail__evidence-link-inert">{e.rawEventRef}</span>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Checked and ruled out */}
          <section aria-label="checked" className="verdict-detail__section">
            <div className="verdict-detail__section-header">
              <span className="verdict-detail__section-label">CHECKED AND RULED OUT</span>
              <span className="verdict-detail__section-hint">
                {verdict.checked.length} benign explanation{verdict.checked.length === 1 ? '' : 's'} tested
              </span>
            </div>
            <div className="verdict-detail__checked-grid">
              {verdict.checked.map((c, i) => (
                <div key={i} className="verdict-detail__checked-item">
                  <span className="verdict-detail__checked-icon" data-reassuring={String(c.reassuring)} aria-hidden="true">
                    {c.reassuring ? '✓' : '⚠'}
                  </span>
                  <span className="verdict-detail__checked-text">
                    <span className="verdict-detail__checked-claim">{c.claim}</span> {c.reason}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Recommendation + blast radius */}
          <section aria-label="recommendation" className="verdict-detail__recommendation">
            <div className="verdict-detail__recommendation-columns">
              <div className="verdict-detail__recommendation-main">
                <div className="verdict-detail__section-header">
                  <span className="verdict-detail__section-label">RECOMMENDATION</span>
                  <span
                    className="verdict-detail__reversibility-badge mono"
                    data-reversibility={verdict.recommendation.reversibility}
                  >
                    {verdict.recommendation.reversibility}
                  </span>
                </div>
                <p className="verdict-detail__recommendation-action">{verdict.recommendation.action}</p>
                {verdict.recommendation.reversibilityNote && (
                  <p className="verdict-detail__reversibility-note">{verdict.recommendation.reversibilityNote}</p>
                )}
                <p className="verdict-detail__readonly-note">
                  {isRemoteVerdict(verdict)
                    ? 'Remediation is only available for the cluster Orbital runs in. The suggested manifests below, if any, are text for you to review and apply on that cluster yourself.'
                    : !remediationEnabled
                    ? verdict.recommendation.suggestedManifests.length > 0
                      ? 'Orbital is installed read-only and does not change your cluster. The suggested manifests below are text for you to review and apply yourself.'
                      : 'Orbital is installed read-only and does not change your cluster. This verdict has no suggested manifests.'
                    : verdict.remediationAction
                      ? 'Orbital can apply this recommendation directly, once you approve it below.'
                      : 'Orbital is read-only and does not act on its own. Nothing below is applied until you apply it.'}
                </p>
              </div>
              <div className="verdict-detail__blast-radius">
                <span className="verdict-detail__section-label">BLAST RADIUS</span>
                <p className="verdict-detail__blast-radius-text">{verdict.recommendation.blastRadius}</p>
              </div>
            </div>

            {verdict.remediationAction && remediationEnabled && !isRemoteVerdict(verdict) && (
              <section aria-label="apply" className="verdict-detail__apply">
                <div className="verdict-detail__section-header">
                  <span className="verdict-detail__section-label">APPLY</span>
                </div>
                <p className="verdict-detail__apply-summary">
                  Delete {verdict.remediationAction.resourceKind} {verdict.remediationAction.name}
                  {verdict.remediationAction.namespace ? ` in ${verdict.remediationAction.namespace}` : ''}
                </p>

                {applyPhase === 'idle' && (
                  <button
                    className="verdict-detail__action-btn verdict-detail__action-btn--primary"
                    onClick={() => setApplyPhase('confirming')}
                  >
                    Apply
                  </button>
                )}

                {applyPhase === 'pending' && (
                  <>
                    <p className="verdict-detail__apply-status mono">
                      Awaiting approval — resolve it here, or via Slack/webhook if configured.
                    </p>
                    <div className="verdict-detail__apply-actions">
                      <button
                        className="verdict-detail__action-btn verdict-detail__action-btn--primary"
                        disabled={respondInFlight || !confirmationCode}
                        onClick={() => handleApplyResponse('approve')}
                      >
                        Approve
                      </button>
                      <button
                        className="verdict-detail__action-btn verdict-detail__action-btn--reject"
                        disabled={respondInFlight || !confirmationCode}
                        onClick={() => handleApplyResponse('reject')}
                      >
                        Reject
                      </button>
                    </div>
                    {/* REM-FIX cycle 8, Fix 2 (HIGH): an SSE 'requested' event alone (arriving
                        before applyVerdict()'s own response) sets approvalId but never
                        confirmationCode -- only the original /apply response ever carries it, by
                        design (a security safeguard, never broadcast over SSE). Disable rather
                        than silently no-op while it's still in transit. */}
                    {!confirmationCode && (
                      <p className="verdict-detail__apply-status mono" data-apply-status="confirming">
                        Still confirming…
                      </p>
                    )}
                    {applyResponseError === 'invalid_confirmation_code' && (
                      <div className="verdict-detail__apply-recovery">
                        <p className="verdict-detail__apply-error-message" role="alert">
                          That confirmation code is no longer valid.
                        </p>
                        <button className="verdict-detail__action-btn" onClick={handleStartOver}>
                          Start over
                        </button>
                      </div>
                    )}
                  </>
                )}

                {applyPhase !== 'idle' && applyPhase !== 'confirming' && applyPhase !== 'pending' && (
                  <p className="verdict-detail__apply-status mono" data-apply-status={applyPhase}>
                    {APPLY_STATUS_LABEL[applyPhase]}
                    {/* REM-FIX cycle 8, Fix 4 (HIGH): render the real errorMessage instead of
                        discarding it -- populated end-to-end by executeDeleteResource()'s
                        result. */}
                    {applyPhase === 'outcome:failure' && applyErrorMessage ? `: ${applyErrorMessage}` : ''}
                  </p>
                )}

                {applyNetworkError && (
                  <p className="verdict-detail__apply-error-message" role="alert">
                    Couldn't reach the server — try again.
                  </p>
                )}
              </section>
            )}

            {verdict.recommendation.suggestedManifests.length > 0 && (
              <div className="verdict-detail__manifests">
                <div className="verdict-detail__manifests-header">
                  <span className="verdict-detail__section-label">SUGGESTED MANIFESTS</span>
                  <span className="verdict-detail__section-hint">
                    {verdict.recommendation.suggestedManifests.length} file
                    {verdict.recommendation.suggestedManifests.length === 1 ? '' : 's'} · attached to the report · not
                    applied
                  </span>
                </div>
                <div className="verdict-detail__manifest-grid">
                  {verdict.recommendation.suggestedManifests.map((m, i) => {
                    const hasContent = m.content.trim().length > 0;
                    return (
                      <div key={m.name} className="verdict-detail__manifest-card">
                        <div className="verdict-detail__manifest-card-header">
                          <span className="verdict-detail__manifest-index mono">{String(i + 1).padStart(2, '0')}</span>
                          <span className="verdict-detail__manifest-name mono">{m.name}</span>
                          {m.type && (
                            <span className="verdict-detail__manifest-type mono" data-type={m.type}>
                              {m.type}
                            </span>
                          )}
                        </div>
                        {hasContent ? (
                          <pre className="verdict-detail__manifest-content">{m.content}</pre>
                        ) : (
                          <div className="verdict-detail__manifest-fallback">
                            Manifest content attached to the report.
                          </div>
                        )}
                        <div className="verdict-detail__manifest-footer">
                          <button
                            className="verdict-detail__manifest-copy-btn"
                            aria-label={`Copy ${m.name} to clipboard`}
                            onClick={() => copyToClipboard(m.content)}
                          >
                            Copy
                          </button>
                          {m.undoHint && <span className="verdict-detail__manifest-undo-hint mono">{m.undoHint}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="verdict-detail__rail">
          {/* Affected asset */}
          <section aria-label="affected-asset" className="verdict-detail__rail-section">
            <span className="verdict-detail__section-label">AFFECTED ASSET</span>
            <div className="verdict-detail__kv-grid">
              {verdict.cluster && (
                <>
                  <span className="verdict-detail__kv-key">cluster</span>
                  <span className="verdict-detail__kv-value">{clusters.find((c) => c.id === verdict.cluster)?.displayName ?? verdict.cluster}</span>
                </>
              )}
              {verdict.affectedAsset.pod && (
                <>
                  <span className="verdict-detail__kv-key">pod</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.pod}</span>
                </>
              )}
              {verdict.affectedAsset.namespace && (
                <>
                  <span className="verdict-detail__kv-key">namespace</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.namespace}</span>
                </>
              )}
              {verdict.affectedAsset.node && (
                <>
                  <span className="verdict-detail__kv-key">node</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.node}</span>
                </>
              )}
              {verdict.affectedAsset.image && (
                <>
                  <span className="verdict-detail__kv-key">image</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.image}</span>
                </>
              )}
              {verdict.affectedAsset.serviceAccount && (
                <>
                  <span className="verdict-detail__kv-key">service acct</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.serviceAccount}</span>
                </>
              )}
              {verdict.affectedAsset.owner && (
                <>
                  <span className="verdict-detail__kv-key">owner</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.owner}</span>
                </>
              )}
              {verdict.affectedAsset.replicas && (
                <>
                  <span className="verdict-detail__kv-key">replicas</span>
                  <span className="verdict-detail__kv-value">{verdict.affectedAsset.replicas}</span>
                </>
              )}
            </div>
          </section>

          {/* Investigation trace */}
          <section aria-label="investigation-trace" className="verdict-detail__rail-section">
            <div className="verdict-detail__trace-header">
              <span className="verdict-detail__section-label">INVESTIGATION TRACE</span>
              <span className="verdict-detail__trace-meta">
                {verdict.investigationTrace.durationSeconds}s · €{verdict.investigationTrace.costEur}
              </span>
            </div>
            <ol className="verdict-detail__trace-steps">
              {verdict.investigationTrace.steps.map((s, i) => (
                <li key={i} className="verdict-detail__trace-step">
                  <span className="verdict-detail__trace-tier mono" data-tier={s.tier}>
                    {s.tier}
                  </span>
                  <span className="verdict-detail__trace-step-text">
                    {s.actor && <span className="verdict-detail__trace-actor">{s.actor} </span>}
                    {s.description}
                    {s.durationSeconds !== undefined && (
                      <>
                        {' '}
                        <span className="verdict-detail__trace-duration mono">{s.durationSeconds}s</span>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          {/* Confidence rationale */}
          <section aria-label="confidence-rationale" className="verdict-detail__rail-section">
            <span className="verdict-detail__section-label">WHY CONFIDENCE {verdict.confidence}</span>
            <p className="verdict-detail__confidence-rationale">{verdict.confidenceRationale}</p>
            {verdict.confidenceFactors && verdict.confidenceFactors.length > 0 && (
              <div className="verdict-detail__confidence-factors">
                {verdict.confidenceFactors.map((f, i) => (
                  <div key={i} className="verdict-detail__confidence-factor">
                    <span className="verdict-detail__confidence-factor-delta mono">
                      {f.delta > 0 ? '+' : ''}
                      {f.delta}
                    </span>
                    <span className="verdict-detail__confidence-factor-reason">{f.reason}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="verdict-detail__confidence-bar-track">
              <div className="verdict-detail__confidence-bar-fill" style={{ width: `${confidencePct}%` }} />
            </div>
          </section>

          {/* Related verdicts */}
          <section aria-label="related" className="verdict-detail__rail-section">
            <span className="verdict-detail__section-label">RELATED</span>
            <div className="verdict-detail__related-list">
              {verdict.relatedVerdicts.map((r) => (
                <div key={r.id} className="verdict-detail__related-item">
                  <span
                    className="verdict-detail__related-severity-dot"
                    data-severity={(r.severity ?? 'unknown').toLowerCase()}
                    aria-hidden="true"
                  />
                  <div className="verdict-detail__related-body">
                    <div className="verdict-detail__related-title">{r.title}</div>
                    <div className="verdict-detail__related-meta mono">
                      <span>
                        {r.id} · {r.orbit}
                        {r.severity ? ` · ${r.severity}` : ''} · {formatRelativeTime(r.issuedAt)}
                      </span>{' — '}
                      <span>{r.relation}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {applyPhase === 'confirming' && verdict.remediationAction && remediationEnabled && !isRemoteVerdict(verdict) && (
        <div className="verdict-detail__modal-backdrop" role="presentation">
          <div className="verdict-detail__modal" role="dialog" aria-label="confirm apply">
            <p className="verdict-detail__modal-text">
              This will delete {verdict.remediationAction.resourceKind} {verdict.remediationAction.name}. This
              cannot be undone from here. Continue?
            </p>
            <div className="verdict-detail__modal-actions">
              {/* REM-FIX cycle 8, MEDIUM 2: mirrors Continue's own disabled={applyInFlight}
                  guard -- previously Cancel had none, so it stayed clickable while a request was
                  still in flight. handleContinueApply()'s own success/failure paths additionally
                  re-check applyPhaseRef before mutating state, so a Cancel (or a navigate-away)
                  that manages to land during the request is never resurrected by a late
                  response either. */}
              <button className="verdict-detail__action-btn" disabled={applyInFlight} onClick={() => setApplyPhase('idle')}>
                Cancel
              </button>
              <button
                className="verdict-detail__action-btn verdict-detail__action-btn--primary"
                disabled={applyInFlight}
                onClick={handleContinueApply}
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
