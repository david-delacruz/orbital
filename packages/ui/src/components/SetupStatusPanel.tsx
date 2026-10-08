import { isKnownSetupState, type SetupState, type SetupStatus } from '../setup-status.js';
import './setup-status.css';

type Tone = 'ok' | 'amber' | 'orange';

/** Green when all is well, amber when waiting or degraded, orange when something needs fixing. */
const TONE: Record<SetupState, Tone> = {
  nothing_found: 'ok',
  healthy: 'ok',
  waiting_for_first_scan: 'amber',
  daily_cap_reached: 'amber',
  partially_degraded: 'amber',
  stale: 'amber',
  model_rate_limited: 'amber',
  kube_api_unreachable: 'orange',
  rbac_denied: 'orange',
  model_not_configured: 'orange',
  model_rejected: 'orange',
  model_out_of_credit: 'orange',
  model_unreachable: 'orange',
  investigations_failing: 'orange',
};

const CALM_STATES = new Set<SetupState>(['nothing_found', 'healthy', 'waiting_for_first_scan']);

const ICON_STROKE: Record<Tone, string> = { ok: '#5ee3a1', amber: '#e8c96a', orange: '#ff8a5b' };

function timeOf(iso: string | null): string {
  return iso ? iso.slice(11, 19) : '—';
}

/** What Orbital is doing right now, in the right rail where the verdict list is empty. Every
 *  string from the server is a fixed sentence and is rendered as a React text node only. An
 *  unrecognised state is not trusted: it renders a generic message and none of the server text. */
export function SetupStatusPanel({ status }: { status: SetupStatus | null }) {
  if (status === null) {
    return (
      <div className="setup-status setup-status--amber rise" data-setup-state="unknown" role="status">
        <div className="ov-empty-state__headline">Checking Orbital status…</div>
      </div>
    );
  }
  if (!isKnownSetupState(status.state)) {
    return (
      <div className="setup-status setup-status--amber rise" data-setup-state="unavailable" role="status">
        <div className="ov-empty-state__headline">Status unavailable</div>
      </div>
    );
  }

  const tone = TONE[status.state];
  const others = status.issues.filter((i) => i.state !== status.state);
  return (
    <div
      className={`setup-status setup-status--${tone} rise`}
      data-setup-state={status.state}
      role={CALM_STATES.has(status.state) ? 'status' : 'alert'}
    >
      <svg className="setup-status__icon drift" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke={ICON_STROKE[tone]} strokeWidth="1.3" aria-hidden="true">
        <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
        {tone === 'ok' ? <path d="M9 12l2 2 4-4" /> : <path d="M12 8v5M12 16.5v.5" />}
      </svg>
      <div className="ov-empty-state__headline">{status.headline}</div>
      {status.detail && <div className="setup-status__detail">{status.detail}</div>}
      {others.length > 0 && (
        <ul className="setup-status__issues">
          {others.map((i) => <li key={i.state}>{i.headline}</li>)}
        </ul>
      )}
      <ul className="setup-status__orbits" aria-label="Orbit status">
        {status.orbits.map((o) => (
          <li key={o.orbit} className="setup-status__orbit">
            <span className="setup-status__orbit-name">{o.orbit}</span>
            <span className="setup-status__orbit-status">{o.status}</span>
            <span>{o.lastTickAt ? `${o.attempted - o.failed}/${o.attempted}` : ''}</span>
            <span>{timeOf(o.lastTickAt)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
