import type { Verdict } from '@orbital/core';

export async function fetchVerdicts(): Promise<Verdict[]> {
  const res = await fetch('/api/verdicts');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchVerdictById(id: string): Promise<Verdict | undefined> {
  const res = await fetch(`/api/verdicts/${id}`);
  if (!res.ok) return undefined;
  return res.json();
}
