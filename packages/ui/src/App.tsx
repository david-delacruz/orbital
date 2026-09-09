import { useState } from 'react';
import { OrbitalView } from './screens/OrbitalView.js';
import { VerdictDetail } from './screens/VerdictDetail.js';

export function App() {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  if (selectedId) return <VerdictDetail id={selectedId} onBack={() => setSelectedId(undefined)} />;
  return <OrbitalView onSelectVerdict={setSelectedId} />;
}
