import { useEffect, useRef, useState } from 'react';
import { fetchScanStatus, requestScan } from '../api-client.js';
import './scan-button.css';

const POLL_MS = 3000;

type Phase = 'idle' | 'starting' | 'running' | 'done' | 'failed';

/** Starts an on-demand scan and follows it to the end. A scan re-runs the investigations of the
 *  given orbits now (all orbits when none are given), skipping the "input unchanged" shortcut, so
 *  it costs model money: the title says so and the server refuses it once the daily cap is hit.
 *
 *  Scope is an orbit, not a single object: an investigation reads its slice of the whole
 *  namespace. New findings arrive through the live feed, so this only reports progress. */
export function ScanButton({
  orbits,
  cluster,
  label,
  onDone,
}: {
  orbits?: string[];
  /** Scan this remote cluster instead of the local one (the server validates the id). */
  cluster?: string;
  label: string;
  onDone?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string | undefined>();
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearInterval(timer.current);
    };
  }, []);

  const follow = () => {
    timer.current = setInterval(async () => {
      const status = await fetchScanStatus();
      if (!mounted.current || !status || status.running) return;
      if (timer.current) clearInterval(timer.current);
      const failed = status.investigationsFailed ?? 0;
      // A run records failed investigations as results rather than throwing, so "finished" alone
      // would read as success over a dead model.
      setPhase(failed > 0 || status.error ? 'failed' : 'done');
      setMessage(
        status.error
          ? `Scan finished with an error: ${status.error}`
          : failed > 0
            ? `Scan finished, but ${failed} investigation${failed === 1 ? '' : 's'} could not run. See the banner for the cause.`
            : 'Scan complete',
      );
      onDone?.();
    }, POLL_MS);
  };

  const start = async () => {
    setMessage(undefined);
    setPhase('starting');
    const result = await (cluster ? requestScan(orbits, cluster) : requestScan(orbits));
    if (!mounted.current) return;
    if (!result.ok) {
      setPhase('idle');
      setMessage(result.message);
      return;
    }
    setPhase('running');
    follow();
  };

  const busy = phase === 'starting' || phase === 'running';
  const isError = (phase === 'idle' || phase === 'failed') && message !== undefined;

  return (
    <span className="scan-button">
      <button
        type="button"
        className="ov-btn scan-button__btn"
        disabled={busy}
        title="Re-runs the investigations now. Uses the model (a few cents per orbit) and counts toward the daily spend cap."
        onClick={() => void start()}
      >
        {busy ? 'Scanning…' : label}
      </button>
      {message ? (
        <span
          role={isError ? 'alert' : 'status'}
          className={'scan-button__msg' + (isError ? ' scan-button__msg--error' : '')}
        >
          {message}
        </span>
      ) : null}
    </span>
  );
}
