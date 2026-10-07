/** A numeric env var: unset or blank is `undefined` (never 0, which several caps read as "unlimited"); a value
 *  that is not a number is a startup error. */
export function envNumber(env: Record<string, string | undefined>, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) throw new Error(`invalid numeric env var: ${name}="${raw}"`);
  return parsed;
}
