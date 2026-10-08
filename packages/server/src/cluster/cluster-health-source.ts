import { resolveOrchestratorPort } from '../scan/scan.controller.js';
import type { ClusterHealthSource } from './clusters.service.js';

/** Reads the orchestrator's `GET /internal/clusters` over the pod's loopback (2 s cap). A separate file from
 *  the service because the scan controller depends on the service, and this depends on the scan controller. */
export function createClusterHealthSource(port: number = resolveOrchestratorPort()): ClusterHealthSource {
  return async () => {
    const res = await fetch(`http://127.0.0.1:${port}/internal/clusters`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) throw new Error(`orchestrator answered HTTP ${res.status}`);
    return res.json();
  };
}
