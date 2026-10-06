import { useState } from 'react';
import type { Verdict } from '@orbital/core';
import { buildVerification } from '../verification-steps.js';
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

/** "How to verify this": the exact read-only commands that show whether the verdict is true, what
 *  the agent looked at, and a warning where the agent's own evidence cannot back the claim. */
export function VerifyBlock({ verdict }: { verdict: Verdict }) {
  const { checks, warnings, suggested, agentPath } = buildVerification(verdict);
  const shownSuggested = suggested.filter((s) => !checks.some((c) => c.commands.includes(s)));

  return (
    <section className="verify-block" aria-label="how to verify">
      <div className="verify-block__header">
        <span className="verify-block__label">HOW TO VERIFY</span>
        <span className="verify-block__hint">read-only commands, run against the cluster</span>
      </div>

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
        Agent path: {agentPath.steps.length ? agentPath.steps.join(' → ') : 'not recorded'} · {agentPath.durationSeconds}s
        {agentPath.toolCallsRecorded ? '' : ' · individual tool calls were not recorded'}
      </p>
    </section>
  );
}
