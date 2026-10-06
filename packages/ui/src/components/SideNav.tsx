import type { ReactNode } from 'react';

export type View = 'overview' | 'resources';

interface Item {
  view?: View;
  label: string;
  icon: ReactNode;
}

const stroke = '1.6';

const ITEMS: Item[] = [
  {
    view: 'overview',
    label: 'Overview',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}>
        <circle cx="12" cy="12" r="2.5" />
        <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
      </svg>
    ),
  },
  {
    view: 'resources',
    label: 'Resources',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}>
        <path d="M4 5h16v14H4z" />
        <path d="M8 10h8M8 14h5" />
      </svg>
    ),
  },
  {
    label: 'Metrics',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}>
        <path d="M4 19V9M10 19V5M16 19v-8M22 19H2" />
      </svg>
    ),
  },
  {
    label: 'Reports',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}>
        <path d="M6 3h9l5 5v13H6z" />
        <path d="M14 3v6h6" />
      </svg>
    ),
  },
];

/** Left rail. Only views that exist are clickable; the rest are visibly marked as not available
 *  yet instead of looking like broken buttons. */
export function SideNav({ active, onNavigate }: { active: View; onNavigate?: (view: View) => void }) {
  return (
    <nav className="ov-sidenav" aria-label="Main">
      {ITEMS.map((item) => {
        const isActive = item.view === active;
        const available = Boolean(item.view && onNavigate);
        return (
          <button
            key={item.label}
            type="button"
            className={'ov-sidenav__icon' + (isActive ? ' ov-sidenav__icon--active' : '')}
            aria-label={item.label}
            aria-current={isActive ? 'page' : undefined}
            aria-disabled={available ? undefined : true}
            title={available ? item.label : `${item.label} (coming soon)`}
            onClick={available ? () => onNavigate!(item.view!) : undefined}
          >
            {item.icon}
          </button>
        );
      })}
    </nav>
  );
}

/** Same destinations as a text tab row, shown only on narrow screens where the rail is hidden. */
export function NavTabs({ active, onNavigate }: { active: View; onNavigate?: (view: View) => void }) {
  if (!onNavigate) return null;
  const tabs: Array<{ view: View; label: string }> = [
    { view: 'overview', label: 'Overview' },
    { view: 'resources', label: 'Resources' },
  ];
  return (
    <div className="ov-navtabs" role="group" aria-label="Views">
      {tabs.map((t) => (
        <button
          key={t.view}
          type="button"
          className={active === t.view ? 'ov-chip ov-chip--active' : 'ov-chip'}
          aria-pressed={active === t.view}
          onClick={() => onNavigate(t.view)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
