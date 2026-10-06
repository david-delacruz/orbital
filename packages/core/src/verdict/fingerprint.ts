import { createHash } from 'node:crypto';

/** A deterministic identity for "the same underlying issue", stamped on a verdict by the code that
 *  builds it, never by the model. The model re-words every title ("Persistent...", "Recurring...",
 *  "Widespread..."), so text can't be used to tell that a finding is a repeat. The fingerprint is
 *  built only from facts the orbit itself resolved: which orbit, which investigation, which
 *  namespace, and which workload / service account / owner the finding is about.
 *
 *  Not exported from the browser-safe `verdict/index.ts` barrel because it needs node:crypto. */

export interface FingerprintAsset {
  pod?: string;
  serviceAccount?: string;
  owner?: string;
}

/** Deployment-owned pods are `<deployment>-<replicaset hash>-<pod hash>`: strip both so a
 *  replacement pod still points at the same workload. Names without that shape are kept as is. */
const REPLICASET_SUFFIX = /-[a-z0-9]{6,10}-[a-z0-9]{5}$/;

export function subjectKeyOf(asset: FingerprintAsset): string {
  if (asset.pod) return asset.pod.replace(REPLICASET_SUFFIX, '');
  if (asset.serviceAccount) return asset.serviceAccount;
  if (asset.owner) return asset.owner;
  return 'namespace-wide';
}

export interface FingerprintInput {
  orbit: string;
  kind?: string;
  namespace?: string;
  asset: FingerprintAsset;
}

const SEPARATOR = String.fromCharCode(31);

export function computeFingerprint({ orbit, kind, namespace, asset }: FingerprintInput): string {
  const material = [orbit, kind ?? '', namespace ?? '', subjectKeyOf(asset)].join(SEPARATOR);
  return 'fp-' + createHash('sha256').update(material).digest('hex').slice(0, 12);
}
