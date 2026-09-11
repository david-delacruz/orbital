/** Generic polling helper: repeatedly calls `fn` until it returns a defined result or `timeoutMs`
 *  elapses. `fn` may be synchronous OR asynchronous -- the return value is always `await`-ed
 *  before the `undefined` check, so a `Promise` returned by an async predicate is resolved first
 *  rather than being compared (as an object) against `undefined`, which would always be false. */
export async function waitFor<T>(
  fn: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 5000,
  intervalMs = 100,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const result = await fn();
    if (result !== undefined) return result;
    if (Date.now() - start >= timeoutMs) throw new Error('waitFor: timed out waiting for condition');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
