import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SetupStatusPanel } from './SetupStatusPanel.js';
import { SETUP_STATES, type SetupStatus } from '../setup-status.js';
import { HEADLINE, setupFixture } from '../setup-status.fixtures.js';

describe('SetupStatusPanel', () => {
  test.each(SETUP_STATES)('%s renders its state, headline and detail', (state) => {
    const { container } = render(<SetupStatusPanel status={setupFixture(state)} />);
    const root = container.querySelector(`[data-setup-state="${state}"]`);
    expect(root).not.toBeNull();
    const calm = state === 'nothing_found' || state === 'healthy' || state === 'waiting_for_first_scan';
    expect(root!.getAttribute('role')).toBe(calm ? 'status' : 'alert');
    expect(root!.textContent).toContain(HEADLINE[state]);
    expect(screen.getByText(`detail for ${state}`)).toBeDefined();
  });

  test('lists the four orbits with their status and a mono time', () => {
    const { container } = render(<SetupStatusPanel status={setupFixture('partially_degraded')} />);
    const rows = [...container.querySelectorAll('.setup-status__orbit')].map((r) => r.textContent);
    expect(rows).toEqual([
      'Workloadsok4/409:12:03',
      'Networkpartial1/209:12:33',
      'Identityfailing0/209:13:03',
      'Posturepending—',
    ]);
  });

  test('null status shows a checking placeholder', () => {
    const { container } = render(<SetupStatusPanel status={null} />);
    expect(container.querySelector('[data-setup-state="unknown"]')).not.toBeNull();
    expect(screen.getByText('Checking Orbital status…')).toBeDefined();
  });

  test('an unknown state string renders a generic message and none of the server strings (defence in depth)', () => {
    const odd = { ...setupFixture('healthy'), state: 'weird_new_state', headline: 'SERVER HEADLINE', detail: 'SERVER DETAIL user "x"' } as unknown as SetupStatus;
    const { container } = render(<SetupStatusPanel status={odd} />);
    expect(screen.getByText('Status unavailable')).toBeDefined();
    expect(container.textContent).not.toContain('SERVER');
  });

  test('nothing_found renders the detail verbatim, including what was read', () => {
    const status = setupFixture('nothing_found', {
      detail: 'Nothing found after 8 checks by 3 orbits in namespace apps: read 0 pods, 1 network policies. Last checked at 2026-10-08T09:13:03.000Z.',
    });
    render(<SetupStatusPanel status={status} />);
    expect(screen.getByText(/read 0 pods, 1 network policies/)).toBeDefined();
  });

  test('server text is rendered as text, never as markup', () => {
    const status = setupFixture('rbac_denied', { detail: '<img src=x onerror=alert(1)> done' });
    const { container } = render(<SetupStatusPanel status={status} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)> done');
  });

  test('additional active issues are listed under the primary one', () => {
    const status = setupFixture('kube_api_unreachable', {
      issues: [
        { state: 'kube_api_unreachable', headline: HEADLINE.kube_api_unreachable, detail: 'd1' },
        { state: 'model_not_configured', headline: HEADLINE.model_not_configured, detail: 'd2' },
      ],
    });
    const { container } = render(<SetupStatusPanel status={status} />);
    expect([...container.querySelectorAll('.setup-status__issues li')].map((li) => li.textContent)).toEqual(['Model not configured']);
  });
});
