import { describe, it, expect, vi } from 'vitest'
import type { KubeClients } from '@/factorio/k8s'
import { ensureServer, deleteServer, getStatuses } from '@/factorio/ops'
import type { ServerSpec } from '@/factorio/manifests'

const spec: ServerSpec = { id: 3, name: 'S', desiredState: 'running', port: 34197 }

const makeClients = () =>
  ({
    objects: { patch: vi.fn().mockResolvedValue({}), delete: vi.fn().mockResolvedValue({}) },
    apps: { listNamespacedDeployment: vi.fn() },
    core: { listNamespacedPod: vi.fn() },
  }) as unknown as KubeClients

describe('ensureServer', () => {
  it('server-side applies all four resources', async () => {
    const clients = makeClients()
    await ensureServer(spec, clients)
    const patch = clients.objects.patch as ReturnType<typeof vi.fn>
    expect(patch).toHaveBeenCalledTimes(4)
    const kinds = patch.mock.calls.map((c) => c[0].kind)
    expect(kinds).toEqual(['PersistentVolumeClaim', 'ConfigMap', 'Deployment', 'Service'])
  })
})

describe('deleteServer', () => {
  it('deletes all four resources including the PVC', async () => {
    const clients = makeClients()
    await deleteServer(3, clients)
    const del = clients.objects.delete as ReturnType<typeof vi.fn>
    expect(del).toHaveBeenCalledTimes(4)
    const names = del.mock.calls.map((c) => c[0].metadata.name).sort()
    expect(names).toEqual(['fs-3', 'fs-3', 'fs-3-data', 'fs-3-settings'])
  })

  it('ignores 404s so delete is idempotent', async () => {
    const clients = makeClients()
    const gone = Object.assign(new Error('not found'), { code: 404 })
    ;(clients.objects.delete as ReturnType<typeof vi.fn>).mockRejectedValue(gone)
    await expect(deleteServer(3, clients)).resolves.toBeUndefined()
  })

  it('rethrows non-404 errors', async () => {
    const clients = makeClients()
    const denied = Object.assign(new Error('forbidden'), { code: 403 })
    ;(clients.objects.delete as ReturnType<typeof vi.fn>).mockRejectedValue(denied)
    await expect(deleteServer(3, clients)).rejects.toThrow('forbidden')
  })
})

describe('getStatuses', () => {
  const deployment = (name: string, replicas: number, ready: number) => ({
    metadata: { name },
    spec: { replicas },
    status: { readyReplicas: ready },
  })

  it('maps deployments to statuses', async () => {
    const clients = makeClients()
    ;(clients.apps.listNamespacedDeployment as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [deployment('fs-1', 1, 1), deployment('fs-2', 0, 0), deployment('fs-3', 1, 0), deployment('other', 1, 1)],
    })
    ;(clients.core.listNamespacedPod as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [
        {
          metadata: { labels: { app: 'fs-3' } },
          status: { containerStatuses: [{ state: { waiting: { reason: 'CrashLoopBackOff' } } }] },
        },
      ],
    })
    const statuses = await getStatuses(clients)
    expect(statuses).toEqual({ 'fs-1': 'running', 'fs-2': 'stopped', 'fs-3': 'error' })
  })

  it('reports starting while pods are coming up without errors', async () => {
    const clients = makeClients()
    ;(clients.apps.listNamespacedDeployment as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [deployment('fs-9', 1, 0)],
    })
    ;(clients.core.listNamespacedPod as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [] })
    expect(await getStatuses(clients)).toEqual({ 'fs-9': 'starting' })
  })
})
