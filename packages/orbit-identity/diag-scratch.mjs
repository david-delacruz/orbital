import { KubeConfig, CoreV1Api, RbacAuthorizationV1Api } from '@kubernetes/client-node';

const kc = new KubeConfig();
kc.loadFromDefault();
kc.setCurrentContext('kind-orbital');
const core = kc.makeApiClient(CoreV1Api);
const rbac = kc.makeApiClient(RbacAuthorizationV1Api);

const namespace = 'orbital-evals';

async function listPods() {
  const list = await core.listNamespacedPod({ namespace });
  return { pods: (list.items ?? []).map((item) => ({
    name: item.metadata?.name,
    labels: item.metadata?.labels ?? {},
    serviceAccountName: item.spec?.serviceAccountName,
  })) };
}
async function listRoleBindings() {
  const list = await rbac.listNamespacedRoleBinding({ namespace });
  return { roleBindings: (list.items ?? []).map((item) => ({
    name: item.metadata?.name,
    namespace: item.metadata?.namespace,
    labels: item.metadata?.labels ?? {},
    roleRef: item.roleRef,
    subjects: item.subjects,
  })) };
}
async function listClusterRoleBindings() {
  const list = await rbac.listClusterRoleBinding({});
  return { clusterRoleBindings: (list.items ?? []).map((item) => ({
    name: item.metadata?.name,
    labels: item.metadata?.labels ?? {},
    roleRef: item.roleRef,
    subjects: item.subjects,
  })) };
}
async function listRoles() {
  const list = await rbac.listNamespacedRole({ namespace });
  return { roles: (list.items ?? []).map((item) => ({
    name: item.metadata?.name,
    namespace: item.metadata?.namespace,
    labels: item.metadata?.labels ?? {},
    rules: (item.rules ?? []).map((r) => ({ apiGroups: r.apiGroups ?? [], resources: r.resources ?? [], verbs: r.verbs })),
  })) };
}
async function listClusterRoles() {
  const list = await rbac.listClusterRole({});
  return { clusterRoles: (list.items ?? []).map((item) => ({
    name: item.metadata?.name,
    labels: item.metadata?.labels ?? {},
    rules: (item.rules ?? []).map((r) => ({ apiGroups: r.apiGroups ?? [], resources: r.resources ?? [], verbs: r.verbs })),
  })) };
}

const pods = await listPods();
const roleBindings = await listRoleBindings();
const clusterRoleBindings = await listClusterRoleBindings();
const roles = await listRoles();
const clusterRoles = await listClusterRoles();

const clusterData = { pods, roleBindings, clusterRoleBindings, roles, clusterRoles };
const content = JSON.stringify(clusterData, null, 2);
console.log('PAYLOAD SIZE BYTES:', Buffer.byteLength(content));
console.log('clusterRoles count:', clusterRoles.clusterRoles.length);
console.log('roles count:', roles.roles.length);
console.log('pods count:', pods.pods.length);
console.log('roleBindings count:', roleBindings.roleBindings.length);
console.log('clusterRoleBindings count:', clusterRoleBindings.clusterRoleBindings.length);

const resp = await fetch('http://localhost:18100/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ messages: [
    { role: 'system', content: 'preamble' },
    { role: 'user', content },
  ] }),
});
const json = await resp.json();
console.log('STUB RESPONSE:', JSON.stringify(json, null, 2));
