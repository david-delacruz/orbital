import { describe, expect, test, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { NamespaceSummary } from './NamespaceSummary.js';
import { ALL_NAMESPACES } from '../namespace-summary.js';

const rows = [
  { namespace: 'team-b', open: 2, highestSeverity: 'HIGH' as const },
  { namespace: 'team-a', open: 0, highestSeverity: null },
];

describe('NamespaceSummary', () => {
  test('a Namespace select offers all namespaces plus each row and reports the choice', () => {
    const onSelect = vi.fn();
    render(<NamespaceSummary rows={rows} selected={ALL_NAMESPACES} onSelect={onSelect} />);
    const select = screen.getByLabelText('Namespace');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All namespaces', 'team-b', 'team-a']);
    fireEvent.change(select, { target: { value: 'team-a' } });
    expect(onSelect).toHaveBeenCalledWith('team-a');
  });

  test('lists open counts and the worst severity per namespace; clicking a row selects it', () => {
    const onSelect = vi.fn();
    render(<NamespaceSummary rows={rows} selected={ALL_NAMESPACES} onSelect={onSelect} />);
    const list = screen.getByRole('list', { name: 'Open findings by namespace' });
    const items = within(list).getAllByRole('button');
    expect(items[0]!.textContent).toContain('team-b');
    expect(items[0]!.textContent).toContain('2 open');
    expect(items[0]!.textContent).toContain('HIGH');
    expect(items[1]!.textContent).toContain('0 open');
    fireEvent.click(items[0]!);
    expect(onSelect).toHaveBeenCalledWith('team-b');
  });

  test('a truncated scope says how many of the watched namespaces are listed', () => {
    render(<NamespaceSummary rows={rows} selected={ALL_NAMESPACES} onSelect={() => {}} truncatedTotal={700} />);
    expect(screen.getByRole('status').textContent).toBe('Showing 2 of 700 watched namespaces. The rest are still watched; narrow the watch scope to list them.');
  });

  test('no note when the scope is complete', () => {
    render(<NamespaceSummary rows={rows} selected={ALL_NAMESPACES} onSelect={() => {}} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('the selected row is marked pressed', () => {
    render(<NamespaceSummary rows={rows} selected="team-a" onSelect={() => {}} />);
    const buttons = within(screen.getByRole('list', { name: 'Open findings by namespace' })).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  });
});
