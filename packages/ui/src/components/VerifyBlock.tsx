import { useState } from 'react';
import type { Verdict } from '@orbital/core';
import { buildVerification } from '../verification-steps.js';
import { fetchLiveCheck, type LiveCheckResult, type LiveCheck } from '../api-client.js';
import { formatRelativeTime } from '../format-relative-time.js';
import { ScanButton } from './ScanButton.js';
import './verify-block.css';

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="verify-cmd">
      <code className="verify-cmd__text">{command}</code>
      <button
        type="button"
        className="verify-cmd__copy mono"
        aria-label={`Copy command: ${command}`}
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            },
            () => undefined,
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

const STATE_LABEL: Record<LiveCheck['state'], string> = {
  found: 'still there',
  'not-found': 'gone',
  unsupported: 'cannot be re-checked',
  error: 'could not be read',
};

function LiveResults({ result }: { result: LiveCheckResult }) {
  const differing = result.results.filter((r) => r.drift.length > 0 || r.state === 'not-found').length;
  return (
    <div className="verify-live" role="status">
      <p className="verify-live__summary mono">
        Re-checked {formatRelativeTime(result.checkedAt)} · {result.results.length} item{result.results.length === 1 ? '' : 's'} read live ·{' '}
        {differing === 0 ? 'nothing changed since the agent looked' : `${differing} differ from what the agent saw`}
      </p>
      {result.results.map((r) => (
        <div key={r.evidenceId} className="verify-live__row">
          <div className="verify-block__check-head mono">
            <span className="verify-block__ev-id">{r.evidenceId}</span>
            <span className="verify-live__state" data-state={r.state}>
              {STATE_LABEL[r.state]}
            </span>
          </div>
          {r.facts.length > 0 ? <p className="verify-live__facts mono">{r.facts.join(' · ')}</p> : null}
          {r.drift.map((d) => (
            <p key={d} className="verify-live__drift">
              {d}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}

/** "How to verify this": the exact read-only commands that show whether the verdict is true, what
 *  the agent looked at, and a warning where the agent's own evidence cannot back the claim. */
/** Orbits a scan can target. A verdict whose first timeline entry is the Orchestrator is a failure
 *  record, not something an orbit found, so it has nothing to re-scan. */
const SCANNABLE_ORBITS = new Set(['workloads', 'network', 'identity', 'posture']);

export function VerifyBlock({ verdict }: { verdict: Verdict }) {
  const { checks, warnings, suggested, agentPath } = buildVerification(verdict);
  const shownSuggested = suggested.filter((s) => !checks.some((c) => c.commands.includes(s)));
  const [live, setLive] = useState<{ status: 'idle' | 'running' | 'failed'; result?: LiveCheckResult }>({ status: 'idle' });

  const orbit = verdict.timeline[0]?.orbit;
  const scannable = orbit !== undefined && SCANNABLE_ORBITS.has(orbit.toLowerCase());

  const recheck = async () => {
    setLive((prev) => ({ ...prev, status: 'running' }));
    const result = await fetchLiveCheck(verdict.id);
    setLive(result ? { status: 'idle', result } : { status: 'failed' });
  };

  return (
    <section className="verify-block" aria-label="how to verify">
      <div className="verify-block__header">
        <span className="verify-block__label">HOW TO VERIFY</span>
        <button
          type="button"
          className="verify-block__recheck mono"
          disabled={live.status === 'running'}
          onClick={() => void recheck()}
        >
          {live.status === 'running' ? 'Checking…' : live.result ? 'Re-check again' : 'Re-check now'}
        </button>
      </div>
      <p className="verify-block__hint">
        Run these yourself, or re-check now: Orbital re-reads each item live (read-only, no model involved) and shows
        what changed since the agent looked.
      </p>

      {scannable ? (
        <p className="verify-block__hint">
          To have Orbital look again with the model, for example after a fix: <ScanButton orbits={[orbit.toLowerCase()]} label={`Re-scan ${orbit}`} />
        </p>
      ) : null}

      {live.status === 'failed' ? (
        <p role="alert" className="verify-block__warning">
          The live re-check could not run (the server could not reach the cluster). The commands below still work.
        </p>
      ) : null}
      {live.result ? <LiveResults result={live.result} /> : null}

      {warnings.map((w) => (
        <p key={w.evidenceId} role="note" className="verify-block__warning">
          <strong>Evidence {w.evidenceId} is empty.</strong> {w.message}
        </p>
      ))}

      {checks.length === 0 && shownSuggested.length === 0 ? (
        <p className="verify-block__empty">
          No reproducible reference was recorded for this verdict. Use the affected resource named above.
        </p>
      ) : null}

      {checks.map((c) => (
        <div key={c.evidenceId} className="verify-block__check">
          <div className="verify-block__check-head mono">
            <span className="verify-block__ev-id">{c.evidenceId}</span>
            <span className="verify-block__source">{c.source}</span>
          </div>
          {c.commands.map((cmd) => (
            <CommandLine key={cmd} command={cmd} />
          ))}
        </div>
      ))}

      {shownSuggested.length > 0 ? (
        <div className="verify-block__check">
          <div className="verify-block__check-head mono">
            <span className="verify-block__source">Checks suggested by the agent</span>
          </div>
          {shownSuggested.map((cmd) => (
            <CommandLine key={cmd} command={cmd} />
          ))}
        </div>
      ) : null}

      <p className="verify-block__path mono">
        Agent path: {agentPath.steps.length ? agentPath.steps.join(' → ') : 'not recorded'}
        {agentPath.durationSeconds > 0 ? ` · ${agentPath.durationSeconds}s` : ''}
        {agentPath.toolCallsRecorded ? '' : ' · individual tool calls were not recorded'}
      </p>
    </section>
  );
}
