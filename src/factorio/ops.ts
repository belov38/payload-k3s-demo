import { PatchStrategy } from '@kubernetes/client-node'
import { getKubeClients, type KubeClients } from './k8s'
import { buildAll, resourceNames, FACTORIO_NAMESPACE, type ServerSpec } from './manifests'

const FIELD_MANAGER = 'payload-admin'

export type ServerStatus = 'running' | 'starting' | 'stopped' | 'error' | 'missing'

// Idempotent: also the drift-repair path (pressing Start re-applies everything).
export async function ensureServer(spec: ServerSpec, clients: KubeClients = getKubeClients()): Promise<void> {
  for (const manifest of buildAll(spec)) {
    await clients.objects.patch(manifest, undefined, undefined, FIELD_MANAGER, true, PatchStrategy.ServerSideApply)
  }
}

export async function deleteServer(id: number | string, clients: KubeClients = getKubeClients()): Promise<void> {
  const names = resourceNames(id)
  const targets = [
    { apiVersion: 'apps/v1', kind: 'Deployment', name: names.deployment },
    { apiVersion: 'v1', kind: 'Service', name: names.service },
    { apiVersion: 'v1', kind: 'ConfigMap', name: names.configMap },
    { apiVersion: 'v1', kind: 'PersistentVolumeClaim', name: names.pvc },
  ]
  for (const t of targets) {
    try {
      await clients.objects.delete({
        apiVersion: t.apiVersion,
        kind: t.kind,
        metadata: { name: t.name, namespace: FACTORIO_NAMESPACE },
      })
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e
    }
  }
}

const ERROR_REASONS = ['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'CreateContainerConfigError']

export async function getStatuses(clients: KubeClients = getKubeClients()): Promise<Record<string, ServerStatus>> {
  const [deployments, pods] = await Promise.all([
    clients.apps.listNamespacedDeployment({ namespace: FACTORIO_NAMESPACE }),
    clients.core.listNamespacedPod({ namespace: FACTORIO_NAMESPACE }),
  ])
  const out: Record<string, ServerStatus> = {}
  for (const d of deployments.items) {
    const name = d.metadata?.name
    if (!name || !name.startsWith('fs-')) continue
    if ((d.spec?.replicas ?? 0) === 0) {
      out[name] = 'stopped'
      continue
    }
    if ((d.status?.readyReplicas ?? 0) >= 1) {
      out[name] = 'running'
      continue
    }
    const podError = pods.items.some(
      (p) =>
        p.metadata?.labels?.app === name &&
        p.status?.containerStatuses?.some((c) => ERROR_REASONS.includes(c.state?.waiting?.reason ?? '')),
    )
    out[name] = podError ? 'error' : 'starting'
  }
  return out
}
