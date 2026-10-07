import type { KubeConfig } from '@kubernetes/client-node';
import {
  createKubeClients, createWorkloadsTrustedRegistry,
  createListPodsTool, createListDeploymentsTool, createListEventsTool,
  createReadPodLogsTool, createListRoleBindingsTool, createListClusterRoleBindingsTool,
} from '@orbital/orbit-workloads';
import {
  createKubeClients as createNetworkKubeClients, createNetworkTrustedRegistry,
  createListNetworkPoliciesTool, createListServicesTool,
} from '@orbital/orbit-network';
import {
  createKubeClients as createIdentityKubeClients, createIdentityTrustedRegistry,
  createListPodsTool as createIdentityListPodsTool, createListRoleBindingsTool as createIdentityListRoleBindingsTool,
  createListClusterRoleBindingsTool as createIdentityListClusterRoleBindingsTool,
  createListRolesTool, createListClusterRolesTool,
} from '@orbital/orbit-identity';
import {
  createKubeClients as createPostureKubeClients, createPostureTrustedRegistry,
  createListPodsTool as createPostureListPodsTool, createListRoleBindingsTool as createPostureListRoleBindingsTool,
  createListRolesTool as createPostureListRolesTool, createListClusterRolesTool as createPostureListClusterRolesTool,
  createListNetworkPoliciesTool as createPostureListNetworkPoliciesTool,
} from '@orbital/orbit-posture';
import {
  loadPolicyArtifact, loadNetworkPolicyArtifact, loadIdentityPolicyArtifact, loadPosturePolicyArtifact,
} from './load-config.js';

/** The four orbit tool registries. Each takes an optional pre-built `KubeConfig` (ADR 0013): omitted, the orbit
 *  uses the pod's own ServiceAccount exactly as before; given, every tool of that registry reads through that
 *  config only (one remote cluster). The tool lists and policies are identical for both, so a remote registry
 *  is exactly the same 18 read-only tools, each behind the same TrustedToolRegistry. */
export function buildWorkloadsRegistry(kc?: KubeConfig) {
  const { core, apps, rbac } = createKubeClients(kc ? { kubeConfig: kc } : {});
  const policy = loadPolicyArtifact(process.env.ORBITAL_POLICY_PATH);
  return createWorkloadsTrustedRegistry(
    [
      createListPodsTool(core), createListDeploymentsTool(apps), createListEventsTool(core),
      createReadPodLogsTool(core), createListRoleBindingsTool(rbac), createListClusterRoleBindingsTool(rbac),
    ],
    policy,
  );
}

/** Network orbit: `ORBITAL_NETWORK_POLICY_PATH` falls back to NETWORK_POLICY when unset, mirroring
 *  ORBITAL_POLICY_PATH's fallback-to-WORKLOADS_POLICY behaviour exactly (see loadNetworkPolicyArtifact()). */
export function buildNetworkRegistry(kc?: KubeConfig) {
  const { networking, core } = createNetworkKubeClients(kc ? { kubeConfig: kc } : {});
  const policy = loadNetworkPolicyArtifact(process.env.ORBITAL_NETWORK_POLICY_PATH);
  return createNetworkTrustedRegistry(
    [createListNetworkPoliciesTool(networking), createListServicesTool(core)],
    policy,
  );
}

/** Identity orbit: `ORBITAL_IDENTITY_POLICY_PATH` falls back to IDENTITY_POLICY when unset. */
export function buildIdentityRegistry(kc?: KubeConfig) {
  const { core, rbac } = createIdentityKubeClients(kc ? { kubeConfig: kc } : {});
  const policy = loadIdentityPolicyArtifact(process.env.ORBITAL_IDENTITY_POLICY_PATH);
  return createIdentityTrustedRegistry(
    [
      createIdentityListPodsTool(core), createIdentityListRoleBindingsTool(rbac),
      createIdentityListClusterRoleBindingsTool(rbac), createListRolesTool(rbac), createListClusterRolesTool(rbac),
    ],
    policy,
  );
}

/** Posture orbit: `ORBITAL_POSTURE_POLICY_PATH` falls back to POSTURE_POLICY when unset. */
export function buildPostureRegistry(kc?: KubeConfig) {
  const { core, rbac, networking } = createPostureKubeClients(kc ? { kubeConfig: kc } : {});
  const policy = loadPosturePolicyArtifact(process.env.ORBITAL_POSTURE_POLICY_PATH);
  return createPostureTrustedRegistry(
    [
      createPostureListPodsTool(core), createPostureListRoleBindingsTool(rbac),
      createPostureListRolesTool(rbac), createPostureListClusterRolesTool(rbac),
      createPostureListNetworkPoliciesTool(networking),
    ],
    policy,
  );
}

export function buildOrbitRegistries(kc?: KubeConfig) {
  return {
    workloads: buildWorkloadsRegistry(kc),
    network: buildNetworkRegistry(kc),
    identity: buildIdentityRegistry(kc),
    posture: buildPostureRegistry(kc),
  };
}
