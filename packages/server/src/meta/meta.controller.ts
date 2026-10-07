import { Controller, Get } from '@nestjs/common';

import { isRemediationEnabled } from '../remediation/remediation-enabled.js';

export interface ClusterMeta {
  clusterName?: string;
  flavour?: string;
  nodes?: number;
  /** Whether the remediation executor is installed (chart `remediation.enabled`). */
  remediation: { enabled: boolean };
}

/** Cluster identity for the control-room header. Values come from the chart (`cluster.*`); a
 *  field that was not configured is omitted rather than guessed. */
export function readClusterMeta(env: NodeJS.ProcessEnv = process.env): ClusterMeta {
  const meta: ClusterMeta = { remediation: { enabled: isRemediationEnabled(env) } };
  const name = env.ORBITAL_CLUSTER_NAME?.trim();
  const flavour = env.ORBITAL_CLUSTER_FLAVOUR?.trim();
  const nodes = Number(env.ORBITAL_CLUSTER_NODES);
  if (name) meta.clusterName = name;
  if (flavour) meta.flavour = flavour;
  if (env.ORBITAL_CLUSTER_NODES?.trim() && Number.isInteger(nodes) && nodes > 0) meta.nodes = nodes;
  return meta;
}

@Controller('api/meta')
export class MetaController {
  @Get()
  get(): ClusterMeta {
    return readClusterMeta();
  }
}
