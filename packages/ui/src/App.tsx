import { useEffect, useState } from 'react';
import { OrbitalView } from './screens/OrbitalView.js';
import { ResourcesView } from './screens/ResourcesView.js';
import { VerdictDetail } from './screens/VerdictDetail.js';
import type { View } from './components/SideNav.js';
import { fetchClusters, type ClusterSummary } from './api-client.js';
import { ALL_CLUSTERS, loadClusterSelection, saveClusterSelection } from './cluster-filter.js';

const RESOURCES_HASH = '#/resources';
const CLUSTERS_REFRESH_MS = 60_000;

export function App() {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [view, setView] = useState<View>(() => (window.location.hash === RESOURCES_HASH ? 'resources' : 'overview'));
  const [clusters, setClusters] = useState<ClusterSummary[]>([]);
  const [selection, setSelection] = useState<string>(loadClusterSelection);

  // The cluster list (and each cluster's health) once on load, then every minute. A single-cluster install, or a
  // server that cannot answer, gives a list of at most one: no switcher appears.
  useEffect(() => {
    let cancelled = false;
    const load = () => void fetchClusters().then((list) => { if (!cancelled) setClusters(list); });
    load();
    const timer = setInterval(load, CLUSTERS_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // A stored selection for a cluster that is no longer configured falls back to every cluster.
  const known = clusters.length === 0 || selection === ALL_CLUSTERS || clusters.some((c) => c.id === selection);
  const effectiveSelection = known ? selection : ALL_CLUSTERS;

  const selectCluster = (next: string) => {
    setSelection(next);
    saveClusterSelection(next);
  };

  const navigate = (next: View) => {
    setSelectedId(undefined);
    setView(next);
    // A hash keeps the view linkable and reload-safe without adding a router dependency.
    window.history.replaceState(null, '', next === 'resources' ? RESOURCES_HASH : window.location.pathname);
  };

  if (selectedId) return <VerdictDetail id={selectedId} onBack={() => setSelectedId(undefined)} clusters={clusters} />;
  if (view === 'resources') {
    return <ResourcesView onSelectVerdict={setSelectedId} onNavigate={navigate} clusters={clusters} selection={effectiveSelection} />;
  }
  return (
    <OrbitalView
      onSelectVerdict={setSelectedId}
      onNavigate={navigate}
      clusters={clusters}
      selection={effectiveSelection}
      onSelectCluster={selectCluster}
    />
  );
}
