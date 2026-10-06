import { useState } from 'react';
import { OrbitalView } from './screens/OrbitalView.js';
import { ResourcesView } from './screens/ResourcesView.js';
import { VerdictDetail } from './screens/VerdictDetail.js';
import type { View } from './components/SideNav.js';

const RESOURCES_HASH = '#/resources';

export function App() {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [view, setView] = useState<View>(() => (window.location.hash === RESOURCES_HASH ? 'resources' : 'overview'));

  const navigate = (next: View) => {
    setSelectedId(undefined);
    setView(next);
    // A hash keeps the view linkable and reload-safe without adding a router dependency.
    window.history.replaceState(null, '', next === 'resources' ? RESOURCES_HASH : window.location.pathname);
  };

  if (selectedId) return <VerdictDetail id={selectedId} onBack={() => setSelectedId(undefined)} />;
  if (view === 'resources') return <ResourcesView onSelectVerdict={setSelectedId} onNavigate={navigate} />;
  return <OrbitalView onSelectVerdict={setSelectedId} onNavigate={navigate} />;
}
