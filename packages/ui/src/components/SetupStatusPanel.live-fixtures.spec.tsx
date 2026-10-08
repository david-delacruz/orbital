import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SetupStatusPanel } from './SetupStatusPanel.js';
import type { SetupStatus } from '../setup-status.js';

/** Renders every /api/status payload captured from a real install on a throwaway kind cluster
 *  (scripts/check-firstrun-kind.sh writes F1.json ... F8.json to ORBITAL_SETUP_FIXTURE_DIR) with the
 *  real panel component. Skipped when the directory is not provided. Test-only: reads from disk. */
const DIR = process.env.ORBITAL_SETUP_FIXTURE_DIR;
const ALL_CLEAR = 'Nothing needs your attention';
// F1-F6 and F8 always; F7 (kube_api_unreachable) only on a CNI that enforces NetworkPolicy.
const REQUIRED = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F8'].map((f) => `${f}.json`);

const files = DIR ? readdirSync(DIR).filter((f) => f.endsWith('.json')).sort() : [];

describe.skipIf(!DIR)('SetupStatusPanel against captured live /api/status payloads', () => {
  test('captured every state the harness always provokes', () => {
    expect(files).toEqual(expect.arrayContaining(REQUIRED));
  });

  test.each(files)('%s renders its state, headline and detail in the real DOM', (file) => {
    const status = JSON.parse(readFileSync(join(DIR as string, file), 'utf8')) as SetupStatus;
    const { container } = render(<SetupStatusPanel status={status} />);

    expect(container.querySelector(`[data-setup-state="${status.state}"]`)).not.toBeNull();
    expect(screen.getByText(status.headline)).toBeDefined();
    if (status.detail) expect(screen.getByText(status.detail)).toBeDefined();

    const allClear = container.textContent?.includes(ALL_CLEAR) ?? false;
    expect(allClear).toBe(file === 'F2.json');
  });
});
