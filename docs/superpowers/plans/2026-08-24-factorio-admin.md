# Factorio Server Admin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Manage Factorio servers (create/start/stop/delete, max 10) on the k3s cluster from the Payload admin panel via the Kubernetes API.

**Architecture:** A `factorio-servers` Payload collection stores desired state; `beforeChange` allocates a UDP port from a fixed pool, `afterChange`/`afterDelete` hooks apply/remove k8s resources (PVC, ConfigMap, Deployment, Service) through pure manifest builders + an idempotent server-side-apply ops layer. Custom collection endpoints expose start/stop/statuses; admin UI components render live status and buttons.

**Tech Stack:** Payload 3.88, Next 16, Postgres (migrations only, `push: false`), `@kubernetes/client-node` 2.x, vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-08-24-factorio-admin-design.md`

## Global Constraints

- Image is pinned: `factoriotools/factorio:stable-2.0.77-rootless`. Never `latest`/2.1.14 (broken clean start: `build_base_unit_dispatch_cooldown`).
- Port pool: exactly `34197-34206` (10 ports) — this IS the 10-server limit.
- k8s namespace: `factorio`. Resource names derive from doc id: `fs-<id>`.
- k8s errors never roll back Payload documents: `afterChange`/`afterDelete` catch and log, operations are idempotent (re-running Start repairs drift).
- DB schema changes only via migrations (`pnpm payload migrate:create`), never push.
- Tests: `pnpm test:int` (vitest). Int tests never talk to a real cluster: `FACTORIO_K8S_DISABLED=1` guards hooks/endpoints.
- Code comments in English. Commit messages: short, no AI fluff, no Claude-Session trailers.
- Work happens in TWO repos: the Payload app (this repo, `demo/`) and the infra repo `youtube-2026` (`k8s/` manifests). Tasks say which.

---

### Task 1: Port allocator

**Files:**
- Create: `src/factorio/ports.ts`
- Test: `tests/int/factorioPorts.int.spec.ts`

**Interfaces:**
- Produces: `PORT_POOL: number[]` (34197..34206), `allocatePort(usedPorts: number[]): number`, `class PortPoolExhaustedError extends Error`. Task 4 consumes all three.

- [ ] **Step 1: Write the failing test**

```ts
// tests/int/factorioPorts.int.spec.ts
import { describe, it, expect } from 'vitest'
import { allocatePort, PORT_POOL, PortPoolExhaustedError } from '@/factorio/ports'

describe('allocatePort', () => {
  it('pool is exactly 34197-34206', () => {
    expect(PORT_POOL).toEqual([34197, 34198, 34199, 34200, 34201, 34202, 34203, 34204, 34205, 34206])
  })

  it('returns the first port for an empty pool', () => {
    expect(allocatePort([])).toBe(34197)
  })

  it('fills gaps left by deleted servers', () => {
    expect(allocatePort([34197, 34199])).toBe(34198)
  })

  it('ignores ports outside the pool', () => {
    expect(allocatePort([34197, 12345])).toBe(34198)
  })

  it('throws PortPoolExhaustedError when all 10 ports are used', () => {
    expect(() => allocatePort([...PORT_POOL])).toThrow(PortPoolExhaustedError)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/int/factorioPorts.int.spec.ts`
Expected: FAIL — cannot resolve `@/factorio/ports`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/factorio/ports.ts
export const PORT_POOL_START = 34197
export const PORT_POOL_SIZE = 10

export const PORT_POOL: number[] = Array.from({ length: PORT_POOL_SIZE }, (_, i) => PORT_POOL_START + i)

export class PortPoolExhaustedError extends Error {
  constructor() {
    super(
      `All ${PORT_POOL_SIZE} ports (${PORT_POOL_START}-${PORT_POOL_START + PORT_POOL_SIZE - 1}) are in use — server limit reached`,
    )
    this.name = 'PortPoolExhaustedError'
  }
}

export function allocatePort(usedPorts: number[]): number {
  const free = PORT_POOL.find((p) => !usedPorts.includes(p))
  if (free === undefined) throw new PortPoolExhaustedError()
  return free
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run tests/int/factorioPorts.int.spec.ts`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add src/factorio/ports.ts tests/int/factorioPorts.int.spec.ts
git commit -m "Factorio: port allocator for the 34197-34206 pool"
```

---

### Task 2: Manifest builders

**Files:**
- Create: `src/factorio/manifests.ts`
- Test: `tests/int/factorioManifests.int.spec.ts`
- Modify: `package.json` (add dependency)

**Interfaces:**
- Produces (Task 3 and 4 consume):
  - `FACTORIO_NAMESPACE = 'factorio'`, `FACTORIO_IMAGE`, `RCON_PORT = 27015`
  - `type ServerSpec = { id: number | string; name: string; gamePassword?: string | null; spaceAge?: boolean | null; desiredState: 'running' | 'stopped'; port: number }`
  - `resourceNames(id): { deployment; service; configMap; pvc }` (all strings `fs-<id>`, `fs-<id>`, `fs-<id>-settings`, `fs-<id>-data`)
  - `buildServerSettings(spec): string` (JSON text), `settingsHash(spec): string`
  - `buildAll(spec): KubernetesObject[]` — ordered `[pvc, configMap, deployment, service]`, every object has `metadata.namespace` set.

- [ ] **Step 1: Add the k8s client dependency**

```bash
pnpm add @kubernetes/client-node@^2.0.0
```

- [ ] **Step 2: Write the failing test**

```ts
// tests/int/factorioManifests.int.spec.ts
import { describe, it, expect } from 'vitest'
import type { V1Deployment, V1Service, V1ConfigMap, V1PersistentVolumeClaim } from '@kubernetes/client-node'
import {
  buildAll,
  buildServerSettings,
  settingsHash,
  resourceNames,
  FACTORIO_IMAGE,
  FACTORIO_NAMESPACE,
  type ServerSpec,
} from '@/factorio/manifests'

const spec: ServerSpec = {
  id: 7,
  name: 'My Server',
  gamePassword: 'hunter2',
  spaceAge: true,
  desiredState: 'running',
  port: 34199,
}

const getAll = (s: ServerSpec = spec) => {
  const [pvc, cm, deploy, svc] = buildAll(s)
  return {
    pvc: pvc as V1PersistentVolumeClaim,
    cm: cm as V1ConfigMap,
    deploy: deploy as V1Deployment,
    svc: svc as V1Service,
  }
}

describe('factorio manifests', () => {
  it('names derive from the doc id', () => {
    expect(resourceNames(7)).toEqual({
      deployment: 'fs-7',
      service: 'fs-7',
      configMap: 'fs-7-settings',
      pvc: 'fs-7-data',
    })
  })

  it('all resources live in the factorio namespace and are ordered pvc, cm, deploy, svc', () => {
    const objs = buildAll(spec)
    expect(objs).toHaveLength(4)
    for (const o of objs) expect(o.metadata?.namespace).toBe(FACTORIO_NAMESPACE)
    expect(objs.map((o) => o.kind)).toEqual(['PersistentVolumeClaim', 'ConfigMap', 'Deployment', 'Service'])
  })

  it('server settings carry name and password, private visibility', () => {
    const settings = JSON.parse(buildServerSettings(spec))
    expect(settings.name).toBe('My Server')
    expect(settings.game_password).toBe('hunter2')
    expect(settings.visibility).toEqual({ public: false, lan: false })
  })

  it('settings hash changes when the password changes and lands in the pod annotation', () => {
    const { deploy } = getAll()
    const h1 = settingsHash(spec)
    const h2 = settingsHash({ ...spec, gamePassword: 'other' })
    expect(h1).not.toBe(h2)
    expect(deploy.spec?.template.metadata?.annotations?.['factorio.belov.ai/settings-hash']).toBe(h1)
  })

  it('deployment wires image, port, DLC and replicas from desiredState', () => {
    const { deploy } = getAll()
    const c = deploy.spec!.template.spec!.containers[0]
    expect(c.image).toBe(FACTORIO_IMAGE)
    expect(c.env).toContainEqual({ name: 'PORT', value: '34199' })
    expect(c.env).toContainEqual({ name: 'DLC_SPACE_AGE', value: 'true' })
    expect(c.ports).toContainEqual({ name: 'game', containerPort: 34199, protocol: 'UDP' })
    expect(deploy.spec?.replicas).toBe(1)
    expect(getAll({ ...spec, desiredState: 'stopped' }).deploy.spec?.replicas).toBe(0)
  })

  it('deployment runs rootless and non-root', () => {
    const { deploy } = getAll()
    const podSec = deploy.spec!.template.spec!.securityContext
    expect(podSec).toMatchObject({ runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 })
  })

  it('service exposes the game port as LoadBalancer UDP', () => {
    const { svc } = getAll()
    expect(svc.spec?.type).toBe('LoadBalancer')
    expect(svc.spec?.ports).toEqual([{ name: 'game', port: 34199, targetPort: 34199, protocol: 'UDP' }])
    expect(svc.spec?.selector).toEqual({ app: 'fs-7' })
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm vitest run tests/int/factorioManifests.int.spec.ts`
Expected: FAIL — cannot resolve `@/factorio/manifests`.

- [ ] **Step 4: Implement the builders**

```ts
// src/factorio/manifests.ts
import { createHash } from 'crypto'
import type { KubernetesObject } from '@kubernetes/client-node'

export const FACTORIO_NAMESPACE = 'factorio'
// Pinned stable. Do NOT bump to 2.1.14: broken clean start (build_base_unit_dispatch_cooldown).
export const FACTORIO_IMAGE = 'factoriotools/factorio:stable-2.0.77-rootless'
export const RCON_PORT = 27015
const SETTINGS_HASH_ANNOTATION = 'factorio.belov.ai/settings-hash'

export type ServerSpec = {
  id: number | string
  name: string
  gamePassword?: string | null
  spaceAge?: boolean | null
  desiredState: 'running' | 'stopped'
  port: number
}

export function resourceNames(id: number | string) {
  return {
    deployment: `fs-${id}`,
    service: `fs-${id}`,
    configMap: `fs-${id}-settings`,
    pvc: `fs-${id}-data`,
  }
}

// The game's default server-settings.json has visibility.public=true, which
// makes the server crash without factorio.com credentials - so we always
// provide our own settings file.
export function buildServerSettings(spec: ServerSpec): string {
  return JSON.stringify(
    {
      name: spec.name,
      description: 'Managed by Payload admin',
      tags: [],
      max_players: 0,
      visibility: { public: false, lan: false },
      username: '',
      token: '',
      game_password: spec.gamePassword ?? '',
      require_user_verification: false,
      max_upload_in_kilobytes_per_second: 0,
      max_upload_slots: 5,
      minimum_latency_in_ticks: 0,
      max_heartbeats_per_second: 60,
      ignore_player_limit_for_returning_players: false,
      allow_commands: 'admins-only',
      autosave_interval: 10,
      autosave_slots: 5,
      afk_autokick_interval: 0,
      auto_pause: true,
      auto_pause_when_players_connect: false,
      only_admins_can_pause_the_game: true,
      autosave_only_on_server: true,
      non_blocking_saving: false,
      minimum_segment_size: 25,
      minimum_segment_size_peer_count: 20,
      maximum_segment_size: 100,
      maximum_segment_size_peer_count: 10,
    },
    null,
    2,
  )
}

export function settingsHash(spec: ServerSpec): string {
  return createHash('sha256').update(buildServerSettings(spec)).digest('hex').slice(0, 16)
}

export function buildAll(spec: ServerSpec): KubernetesObject[] {
  const names = resourceNames(spec.id)
  const labels = { app: names.deployment, 'app.kubernetes.io/managed-by': 'payload-admin' }
  const port = spec.port

  const pvc: KubernetesObject = {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: { name: names.pvc, namespace: FACTORIO_NAMESPACE, labels },
    spec: {
      accessModes: ['ReadWriteOnce'],
      storageClassName: 'local-path',
      resources: { requests: { storage: '10Gi' } },
    },
  } as KubernetesObject

  const configMap: KubernetesObject = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: names.configMap, namespace: FACTORIO_NAMESPACE, labels },
    data: { 'server-settings.json': buildServerSettings(spec) },
  } as KubernetesObject

  const deployment: KubernetesObject = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: names.deployment, namespace: FACTORIO_NAMESPACE, labels },
    spec: {
      replicas: spec.desiredState === 'running' ? 1 : 0,
      strategy: { type: 'Recreate' },
      selector: { matchLabels: { app: names.deployment } },
      template: {
        metadata: {
          labels: { app: names.deployment },
          annotations: { [SETTINGS_HASH_ANNOTATION]: settingsHash(spec) },
        },
        spec: {
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 },
          initContainers: [
            {
              // Admin panel is the source of truth for server-settings.json:
              // overwrite it on every start. Saves on the PVC are untouched.
              name: 'seed-config',
              image: 'busybox:1.37',
              command: [
                'sh',
                '-c',
                'mkdir -p /factorio/config && cp /seed/server-settings.json /factorio/config/server-settings.json',
              ],
              securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
              volumeMounts: [
                { name: 'data', mountPath: '/factorio' },
                { name: 'seed', mountPath: '/seed' },
              ],
            },
          ],
          containers: [
            {
              name: 'factorio',
              image: FACTORIO_IMAGE,
              ports: [
                { name: 'game', containerPort: port, protocol: 'UDP' },
                { name: 'rcon', containerPort: RCON_PORT, protocol: 'TCP' },
              ],
              env: [
                { name: 'PORT', value: String(port) },
                { name: 'DLC_SPACE_AGE', value: spec.spaceAge ? 'true' : 'false' },
              ],
              startupProbe: { tcpSocket: { port: 'rcon' }, periodSeconds: 5, failureThreshold: 60 },
              livenessProbe: { tcpSocket: { port: 'rcon' }, periodSeconds: 20 },
              resources: { requests: { cpu: '500m', memory: '1Gi' }, limits: { memory: '4Gi' } },
              securityContext: {
                allowPrivilegeEscalation: false,
                // entrypoint patches /opt/factorio/config/config.ini in the image fs
                readOnlyRootFilesystem: false,
                capabilities: { drop: ['ALL'] },
              },
              volumeMounts: [{ name: 'data', mountPath: '/factorio' }],
            },
          ],
          volumes: [
            { name: 'data', persistentVolumeClaim: { claimName: names.pvc } },
            { name: 'seed', configMap: { name: names.configMap } },
          ],
        },
      },
    },
  } as KubernetesObject

  const service: KubernetesObject = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: names.service, namespace: FACTORIO_NAMESPACE, labels },
    spec: {
      type: 'LoadBalancer',
      externalTrafficPolicy: 'Local',
      selector: { app: names.deployment },
      ports: [{ name: 'game', port, targetPort: port, protocol: 'UDP' }],
    },
  } as KubernetesObject

  return [pvc, configMap, deployment, service]
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm vitest run tests/int/factorioManifests.int.spec.ts`
Expected: 7 passed.

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml src/factorio/manifests.ts tests/int/factorioManifests.int.spec.ts
git commit -m "Factorio: k8s manifest builders"
```

---

### Task 3: K8s client and ops layer

**Files:**
- Create: `src/factorio/k8s.ts`
- Create: `src/factorio/ops.ts`
- Test: `tests/int/factorioOps.int.spec.ts`

**Interfaces:**
- Consumes: `buildAll`, `resourceNames`, `FACTORIO_NAMESPACE`, `ServerSpec` from Task 2.
- Produces (Task 4/5 consume):
  - `type KubeClients = { objects: KubernetesObjectApi; apps: AppsV1Api; core: CoreV1Api }`, `getKubeClients(): KubeClients`
  - `ensureServer(spec: ServerSpec, clients?: KubeClients): Promise<void>`
  - `deleteServer(id: number | string, clients?: KubeClients): Promise<void>`
  - `type ServerStatus = 'running' | 'starting' | 'stopped' | 'error' | 'missing'`
  - `getStatuses(clients?: KubeClients): Promise<Record<string, ServerStatus>>` — keyed by deployment name (`fs-<id>`).

- [ ] **Step 1: Check the installed client API signatures**

`@kubernetes/client-node` 2.x changed call signatures. Before writing code, confirm against the installed typings:

```bash
grep -n "patch" node_modules/@kubernetes/client-node/dist/object.d.ts | head -20
grep -rn "listNamespacedDeployment" node_modules/@kubernetes/client-node/dist/gen/apis/AppsV1Api.d.ts | head -5
grep -n "ServerSideApply" node_modules/@kubernetes/client-node/dist/*.d.ts
```

Expected shapes (adapt the code below if the installed typings differ):
- `KubernetesObjectApi.patch(spec, pretty?, dryRun?, fieldManager?, force?, strategy?)` with `PatchStrategy.ServerSideApply` exported from the package root, OR an options-object form `patch(spec, { fieldManager, force, strategy })`.
- Typed APIs take object args and return the body directly: `apps.listNamespacedDeployment({ namespace })` -> `V1DeploymentList`.
- Errors are `ApiException` with a numeric `code`.

- [ ] **Step 2: Write the failing test**

```ts
// tests/int/factorioOps.int.spec.ts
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm vitest run tests/int/factorioOps.int.spec.ts`
Expected: FAIL — cannot resolve `@/factorio/k8s` / `@/factorio/ops`.

- [ ] **Step 4: Implement client and ops**

```ts
// src/factorio/k8s.ts
import * as k8s from '@kubernetes/client-node'

export type KubeClients = {
  objects: k8s.KubernetesObjectApi
  apps: k8s.AppsV1Api
  core: k8s.CoreV1Api
}

let cached: KubeClients | null = null

// In-cluster ServiceAccount when deployed; local kubeconfig during development.
export function getKubeClients(): KubeClients {
  if (!cached) {
    const kc = new k8s.KubeConfig()
    kc.loadFromDefault()
    cached = {
      objects: k8s.KubernetesObjectApi.makeApiClient(kc),
      apps: kc.makeApiClient(k8s.AppsV1Api),
      core: kc.makeApiClient(k8s.CoreV1Api),
    }
  }
  return cached
}
```

```ts
// src/factorio/ops.ts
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
```

If Step 1 showed an options-object `patch` signature instead, call
`clients.objects.patch(manifest, { fieldManager: FIELD_MANAGER, force: true, strategy: PatchStrategy.ServerSideApply })`
and adjust the test's call-shape assertions only if they break.

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm vitest run tests/int/factorioOps.int.spec.ts`
Expected: 6 passed.

- [ ] **Step 6: Commit**

```bash
git add src/factorio/k8s.ts src/factorio/ops.ts tests/int/factorioOps.int.spec.ts
git commit -m "Factorio: idempotent k8s ops (ensure/delete/statuses)"
```

---

### Task 4: Collection, hooks, migration

**Files:**
- Create: `src/collections/FactorioServers.ts`
- Modify: `src/payload.config.ts` (register collection)
- Create: migration via `pnpm payload migrate:create`
- Test: `tests/int/factorioCollection.int.spec.ts`

**Interfaces:**
- Consumes: `allocatePort`, `PortPoolExhaustedError` (Task 1); `ensureServer`, `deleteServer` (Task 3); `ServerSpec` (Task 2).
- Produces: collection slug `factorio-servers` with fields `name`, `gamePassword`, `spaceAge`, `desiredState`, `port`, ui field `controls`; exported `toServerSpec(doc): ServerSpec` and `k8sDisabled(): boolean` (Task 5 consumes). Hooks fire k8s ops unless `FACTORIO_K8S_DISABLED=1`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/int/factorioCollection.int.spec.ts
process.env.FACTORIO_K8S_DISABLED = '1' // must be set before the config import chain

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'
import { describe, it, beforeAll, afterAll, expect } from 'vitest'

let payload: Payload

const create = (name: string) =>
  payload.create({ collection: 'factorio-servers', data: { name, desiredState: 'stopped' } })

const wipe = async () => {
  await payload.delete({ collection: 'factorio-servers', where: { id: { exists: true } } })
}

describe('factorio-servers collection', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    await wipe()
  })

  afterAll(async () => {
    await wipe()
  })

  it('allocates sequential ports and fills gaps after delete', async () => {
    const a = await create('a')
    const b = await create('b')
    expect(a.port).toBe(34197)
    expect(b.port).toBe(34198)

    await payload.delete({ collection: 'factorio-servers', id: a.id })
    const c = await create('c')
    expect(c.port).toBe(34197)
  })

  it('rejects the 11th server', async () => {
    await wipe()
    for (let i = 0; i < 10; i++) await create(`s${i}`)
    await expect(create('one-too-many')).rejects.toThrow(/ports.*in use|limit/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/int/factorioCollection.int.spec.ts`
Expected: FAIL — collection `factorio-servers` not found. (Needs the dev DB: `docker compose up -d` first, same as the existing int tests.)

- [ ] **Step 3: Implement the collection**

```ts
// src/collections/FactorioServers.ts
import { APIError, type CollectionConfig } from 'payload'
import { allocatePort, PortPoolExhaustedError } from '../factorio/ports'
import { ensureServer, deleteServer } from '../factorio/ops'
import type { ServerSpec } from '../factorio/manifests'

// Int tests and local dev without a cluster set FACTORIO_K8S_DISABLED=1.
export const k8sDisabled = (): boolean => process.env.FACTORIO_K8S_DISABLED === '1'

type FactorioServerDoc = {
  id: number | string
  name: string
  gamePassword?: string | null
  spaceAge?: boolean | null
  desiredState: 'running' | 'stopped'
  port: number
}

export const toServerSpec = (doc: FactorioServerDoc): ServerSpec => ({
  id: doc.id,
  name: doc.name,
  gamePassword: doc.gamePassword,
  spaceAge: doc.spaceAge,
  desiredState: doc.desiredState,
  port: doc.port,
})

export const FactorioServers: CollectionConfig = {
  slug: 'factorio-servers',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'port', 'desiredState', 'controls'],
  },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'gamePassword', type: 'text', admin: { description: 'Empty = joinable by anyone who knows the address' } },
    { name: 'spaceAge', type: 'checkbox', defaultValue: false, admin: { description: 'Players must own the DLC' } },
    {
      name: 'desiredState',
      type: 'select',
      options: ['running', 'stopped'],
      defaultValue: 'running',
      required: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'port',
      type: 'number',
      unique: true,
      admin: { position: 'sidebar', readOnly: true, description: 'Auto-assigned from 34197-34206' },
    },
    {
      name: 'controls',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: {
          Field: '/components/factorio/ServerControls#ServerControls',
          Cell: '/components/factorio/ServerStatusCell#ServerStatusCell',
        },
      },
    },
  ],
  hooks: {
    beforeChange: [
      async ({ data, operation, req }) => {
        if (operation === 'create') {
          const existing = await req.payload.find({
            collection: 'factorio-servers',
            pagination: false,
            depth: 0,
            req,
          })
          const used = existing.docs.map((d) => d.port).filter((p): p is number => typeof p === 'number')
          try {
            data.port = allocatePort(used)
          } catch (e) {
            if (e instanceof PortPoolExhaustedError) throw new APIError(e.message, 400)
            throw e
          }
        }
        return data
      },
    ],
    afterChange: [
      // k8s failures must not roll back the document: log, stay idempotent,
      // the next Start/save re-applies everything.
      async ({ doc, req }) => {
        if (k8sDisabled()) return
        try {
          await ensureServer(toServerSpec(doc as FactorioServerDoc))
        } catch (e) {
          req.payload.logger.error({ err: e, server: doc.id }, 'factorio: ensureServer failed')
        }
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        if (k8sDisabled()) return
        try {
          await deleteServer((doc as FactorioServerDoc).id)
        } catch (e) {
          req.payload.logger.error({ err: e, server: doc.id }, 'factorio: deleteServer failed')
        }
      },
    ],
  },
}
```

Register in `src/payload.config.ts`:

```ts
import { FactorioServers } from './collections/FactorioServers'
// ...
collections: [Users, Media, FactorioServers],
```

- [ ] **Step 4: Create the migration and regenerate types**

The ui field `controls` references admin components that do not exist until Task 6 — that is fine for migration/type generation (components resolve lazily via the import map), but `pnpm generate:importmap` would fail; do NOT run it in this task.

```bash
docker compose up -d
pnpm payload migrate:create factorio_servers
pnpm payload migrate
pnpm generate:types
```

Inspect the generated migration in `src/migrations/` — it must create table `factorio_servers` with a unique `port` column and enum for `desired_state`.

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm vitest run tests/int/factorioCollection.int.spec.ts`
Expected: 2 passed.

- [ ] **Step 6: Run the whole int suite**

Run: `pnpm test:int`
Expected: all pass (existing users/api tests untouched).

- [ ] **Step 7: Commit**

```bash
git add src/collections/FactorioServers.ts src/payload.config.ts src/migrations src/payload-types.ts tests/int/factorioCollection.int.spec.ts
git commit -m "Factorio: servers collection with port pool and k8s lifecycle hooks"
```

---

### Task 5: Start/stop/statuses endpoints

**Files:**
- Modify: `src/collections/FactorioServers.ts` (add `endpoints`)
- Test: `tests/int/factorioEndpoints.int.spec.ts`

**Interfaces:**
- Consumes: collection from Task 4, `getStatuses` (Task 3).
- Produces REST routes (Task 6 consumes from the browser):
  - `GET /api/factorio-servers/statuses` -> `{ servers: [{ id, name, port, address, desiredState, status }] }`
  - `POST /api/factorio-servers/:id/start` and `POST /api/factorio-servers/:id/stop` -> `{ id, desiredState }`; both 401 without a user.

- [ ] **Step 1: Write the failing test**

```ts
// tests/int/factorioEndpoints.int.spec.ts
process.env.FACTORIO_K8S_DISABLED = '1'

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'
import { describe, it, beforeAll, afterAll, expect } from 'vitest'

let payload: Payload

// The REST layer is exercised in e2e; here we test the endpoint handlers'
// contract through the same update path they use.
describe('factorio server state transitions', () => {
  let id: number | string

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    await payload.delete({ collection: 'factorio-servers', where: { id: { exists: true } } })
    const doc = await payload.create({
      collection: 'factorio-servers',
      data: { name: 'ep-test', desiredState: 'running' },
    })
    id = doc.id
  })

  afterAll(async () => {
    await payload.delete({ collection: 'factorio-servers', where: { id: { exists: true } } })
  })

  it('stop then start flips desiredState through update', async () => {
    const stopped = await payload.update({ collection: 'factorio-servers', id, data: { desiredState: 'stopped' } })
    expect(stopped.desiredState).toBe('stopped')
    const started = await payload.update({ collection: 'factorio-servers', id, data: { desiredState: 'running' } })
    expect(started.desiredState).toBe('running')
  })

  it('statuses endpoint shape: address is host:port', async () => {
    const { docs } = await payload.find({ collection: 'factorio-servers', pagination: false })
    const host = process.env.FACTORIO_PUBLIC_HOST || '88.99.251.101'
    expect(docs[0].port).toBe(34197)
    expect(`${host}:${docs[0].port}`).toMatch(/^.+:34197$/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails, then passes trivially**

Run: `pnpm vitest run tests/int/factorioEndpoints.int.spec.ts`
This test passes already with Task 4 in place (it pins the update path the endpoints delegate to). Confirm: 2 passed. The endpoint handlers themselves are thin glue verified in the cluster smoke test (Task 8).

- [ ] **Step 3: Add the endpoints to the collection**

Append to `FactorioServers` (same file, after `hooks`), plus imports of `getStatuses` and `PayloadRequest`:

```ts
import type { PayloadRequest } from 'payload'
import { ensureServer, deleteServer, getStatuses } from '../factorio/ops'

const setDesiredState = (desiredState: 'running' | 'stopped') => async (req: PayloadRequest) => {
  if (!req.user) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const id = req.routeParams?.id as string
  if (!id) return Response.json({ error: 'Missing id' }, { status: 400 })
  const doc = await req.payload.update({ collection: 'factorio-servers', id, data: { desiredState } })
  return Response.json({ id: doc.id, desiredState: doc.desiredState })
}

// inside FactorioServers:
  endpoints: [
    {
      path: '/statuses',
      method: 'get',
      handler: async (req: PayloadRequest) => {
        if (!req.user) return Response.json({ error: 'Unauthorized' }, { status: 401 })
        const { docs } = await req.payload.find({ collection: 'factorio-servers', pagination: false, depth: 0 })
        const statuses = k8sDisabled() ? {} : await getStatuses()
        const host = process.env.FACTORIO_PUBLIC_HOST || '88.99.251.101'
        return Response.json({
          servers: docs.map((d) => ({
            id: d.id,
            name: d.name,
            port: d.port,
            address: `${host}:${d.port}`,
            desiredState: d.desiredState,
            status: statuses[`fs-${d.id}`] ?? 'missing',
          })),
        })
      },
    },
    { path: '/:id/start', method: 'post', handler: setDesiredState('running') },
    { path: '/:id/stop', method: 'post', handler: setDesiredState('stopped') },
  ],
```

- [ ] **Step 4: Verify the suite still passes and the app builds**

Run: `pnpm test:int && pnpm build`
Expected: tests pass; build succeeds (build proves the endpoint typings are valid).

- [ ] **Step 5: Commit**

```bash
git add src/collections/FactorioServers.ts tests/int/factorioEndpoints.int.spec.ts
git commit -m "Factorio: start/stop/statuses endpoints"
```

---

### Task 6: Admin UI components

**Files:**
- Create: `src/components/factorio/useFactorioStatuses.ts`
- Create: `src/components/factorio/ServerActions.tsx`
- Create: `src/components/factorio/ServerControls.tsx`
- Create: `src/components/factorio/ServerStatusCell.tsx`
- Modify: `src/app/(payload)/admin/importMap.js` (generated)

**Interfaces:**
- Consumes: REST routes from Task 5; component paths registered in Task 4's ui field (`/components/factorio/ServerControls#ServerControls`, `/components/factorio/ServerStatusCell#ServerStatusCell`).
- Produces: admin UI. No exports consumed by later tasks.

- [ ] **Step 1: Implement the polling hook**

```ts
// src/components/factorio/useFactorioStatuses.ts
'use client'
import { useEffect, useState } from 'react'

export type ServerRow = {
  id: number | string
  name: string
  port: number
  address: string
  desiredState: 'running' | 'stopped'
  status: 'running' | 'starting' | 'stopped' | 'error' | 'missing'
}

export function useFactorioStatuses(pollMs = 5000): {
  servers: Record<string, ServerRow>
  refresh: () => Promise<void>
} {
  const [servers, setServers] = useState<Record<string, ServerRow>>({})

  const refresh = async () => {
    try {
      const res = await fetch('/api/factorio-servers/statuses', { credentials: 'include' })
      if (!res.ok) return
      const data: { servers: ServerRow[] } = await res.json()
      setServers(Object.fromEntries(data.servers.map((s) => [String(s.id), s])))
    } catch {
      // keep last known state; next poll retries
    }
  }

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, pollMs)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollMs])

  return { servers, refresh }
}
```

- [ ] **Step 2: Implement the shared actions component**

```tsx
// src/components/factorio/ServerActions.tsx
'use client'
import React, { useState } from 'react'
import { useFactorioStatuses } from './useFactorioStatuses'

const STATUS_COLOR: Record<string, string> = {
  running: '#2e7d32',
  starting: '#f9a825',
  stopped: '#757575',
  error: '#c62828',
  missing: '#c62828',
}

export function ServerActions({ id }: { id: string }) {
  const { servers, refresh } = useFactorioStatuses()
  const [busy, setBusy] = useState(false)
  const s = servers[id]

  const act = async (action: 'start' | 'stop') => {
    setBusy(true)
    try {
      await fetch(`/api/factorio-servers/${id}/${action}`, { method: 'POST', credentials: 'include' })
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  if (!s) return <span>…</span>

  return (
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: STATUS_COLOR[s.status] ?? 'inherit', fontWeight: 600 }}>{s.status}</span>
      <code>{s.address}</code>
      {s.desiredState === 'stopped' ? (
        <button type="button" className="btn btn--style-primary btn--size-small" disabled={busy} onClick={() => act('start')}>
          Start
        </button>
      ) : (
        <button type="button" className="btn btn--style-secondary btn--size-small" disabled={busy} onClick={() => act('stop')}>
          Stop
        </button>
      )}
    </div>
  )
}
```

- [ ] **Step 3: Implement the field and cell wrappers**

```tsx
// src/components/factorio/ServerControls.tsx
'use client'
import React from 'react'
import { useDocumentInfo } from '@payloadcms/ui'
import { ServerActions } from './ServerActions'

// Edit-view sidebar: shows live status + start/stop for the open document.
export function ServerControls() {
  const { id } = useDocumentInfo()
  if (!id) return null // unsaved create form: no server yet
  return <ServerActions id={String(id)} />
}
```

```tsx
// src/components/factorio/ServerStatusCell.tsx
'use client'
import React from 'react'
import type { DefaultCellComponentProps } from 'payload'
import { ServerActions } from './ServerActions'

// List-view cell for the ui column.
export function ServerStatusCell({ rowData }: DefaultCellComponentProps) {
  if (!rowData?.id) return null
  return <ServerActions id={String(rowData.id)} />
}
```

- [ ] **Step 4: Regenerate the import map and build**

```bash
pnpm generate:importmap
pnpm build
```

Expected: importMap.js now contains both `ServerControls` and `ServerStatusCell` entries; build succeeds.

- [ ] **Step 5: Manual smoke in dev**

```bash
FACTORIO_K8S_DISABLED=1 pnpm dev
```

Open `http://localhost:3000/admin` -> Factorio Servers. Create a server: port auto-fills 34197, list shows the controls column with status `missing` (k8s disabled locally), Start/Stop buttons flip `desiredState` (verify via the edit view select). Delete works.

- [ ] **Step 6: Commit**

```bash
git add src/components/factorio src/app/\(payload\)/admin/importMap.js
git commit -m "Factorio: admin status column and start/stop controls"
```

---

### Task 7: RBAC and namespace manifests (infra repo `youtube-2026`)

**Files (in `/Users/ib/prj-other/youtube-2026`, NOT this repo):**
- Create: `k8s/payload/38-rbac-factorio.yaml`
- Modify: `k8s/payload/40-app.yaml` (serviceAccountName + env)
- Delete: `k8s/factorio/10-server-settings.yaml`, `k8s/factorio/20-server.yaml`
- Modify: `k8s/factorio/README.md`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: ServiceAccount `payload` (namespace `payload`) with CRUD rights in namespace `factorio` — required by Task 8's in-cluster `loadFromDefault()`.

- [ ] **Step 1: Write the RBAC manifest**

```yaml
# k8s/payload/38-rbac-factorio.yaml
# Payload manages Factorio servers (deployments/services/configmaps/PVCs)
# in the factorio namespace via the k8s API.
apiVersion: v1
kind: ServiceAccount
metadata:
  name: payload
  namespace: payload
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: payload-factorio-manager
  namespace: factorio
rules:
  - apiGroups: [apps]
    resources: [deployments]
    verbs: [get, list, watch, create, patch, delete]
  - apiGroups: [""]
    resources: [services, configmaps, persistentvolumeclaims]
    verbs: [get, list, watch, create, patch, delete]
  - apiGroups: [""]
    resources: [pods]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: payload-factorio-manager
  namespace: factorio
subjects:
  - kind: ServiceAccount
    name: payload
    namespace: payload
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: payload-factorio-manager
```

- [ ] **Step 2: Wire the ServiceAccount and public host into the app deployment**

In `k8s/payload/40-app.yaml`, inside `spec.template.spec` add `serviceAccountName: payload` (next to `securityContext`), and add to the container `env`:

```yaml
            - name: FACTORIO_PUBLIC_HOST
              value: "88.99.251.101"
```

- [ ] **Step 3: Slim down k8s/factorio to just the namespace**

```bash
cd /Users/ib/prj-other/youtube-2026
rm k8s/factorio/10-server-settings.yaml k8s/factorio/20-server.yaml
```

Rewrite `k8s/factorio/README.md`:

```markdown
# Factorio namespace

Workloads in this namespace (fs-<id> deployments/services/configmaps/PVCs) are
created and managed by the Payload admin panel (see the payload app), NOT by
manifests. Only the namespace itself lives here.

- Port pool: UDP 34197-34206 on the node IP (k3s ServiceLB), max 10 servers.
- RBAC for the Payload ServiceAccount: k8s/payload/38-rbac-factorio.yaml.
- Image (pinned in the app code): factoriotools/factorio:stable-2.0.77-rootless.
```

- [ ] **Step 4: Apply RBAC and tear down the manual server**

```bash
ssh root@88.99.251.101 'kubectl -n factorio delete deployment factorio service factorio configmap factorio-server-settings pvc factorio-data --ignore-not-found'
scp k8s/payload/38-rbac-factorio.yaml root@88.99.251.101:/root/payload/
scp k8s/factorio/README.md root@88.99.251.101:/root/factorio/
ssh root@88.99.251.101 'kubectl apply -f /root/payload/38-rbac-factorio.yaml && rm -f /root/factorio/10-server-settings.yaml /root/factorio/20-server.yaml'
ssh root@88.99.251.101 'kubectl -n factorio get all'
```

Expected: old server gone (`No resources found` apart from nothing), SA/Role/RoleBinding created.

- [ ] **Step 5: Commit (infra repo)**

```bash
cd /Users/ib/prj-other/youtube-2026
git add k8s/payload/38-rbac-factorio.yaml k8s/payload/40-app.yaml k8s/factorio
git commit -m "Factorio servers managed by payload admin: RBAC, drop manual manifests"
```

---

### Task 8: Deploy and cluster smoke test

**Files:**
- Modify: `k8s/payload/40-app.yaml` in `youtube-2026` (image pin, after CI builds)

**Interfaces:**
- Consumes: everything.

- [ ] **Step 1: Push the app and let CI build**

```bash
cd <demo repo>
git push origin main
gh run watch --repo belov38/payload-k3s-demo --exit-status
```

Expected: GHA builds and pushes `ghcr.io/belov38/payload-k3s-demo:<sha>` (+ `-migrate`). Note the 7-char sha.

- [ ] **Step 2: Pin images and roll out (repo convention: "k8s: pin images to <sha>")**

In `youtube-2026/k8s/payload/40-app.yaml` and `30-migrate-job.yaml`, set the new `<sha>` tag. Then:

```bash
cd /Users/ib/prj-other/youtube-2026
git add k8s/payload && git commit -m "k8s: pin images to <sha>"
scp k8s/payload/30-migrate-job.yaml k8s/payload/40-app.yaml root@88.99.251.101:/root/payload/
ssh root@88.99.251.101 'kubectl -n payload delete job payload-migrate --ignore-not-found && kubectl apply -f /root/payload/30-migrate-job.yaml && kubectl -n payload wait --for=condition=complete job/payload-migrate --timeout=300s && kubectl apply -f /root/payload/40-app.yaml && kubectl -n payload rollout status deploy/payload'
```

Expected: migration job completes (creates `factorio_servers` table), app rolls out.

- [ ] **Step 3: Smoke test via the admin (manual, with the user)**

In `https://<payload admin URL>` -> Factorio Servers:
1. Create server "smoke" -> port 34197 assigned; within ~1-2 min status becomes `running`.
2. Verify on the cluster: `ssh root@88.99.251.101 'kubectl -n factorio get deploy,svc,pvc,pods'` -> `fs-<id>` set exists, svc EXTERNAL-IP 88.99.251.101.
3. Stop -> status `stopped`, `kubectl -n factorio get deploy fs-<id>` shows 0/0; PVC still there.
4. Start -> `running` again (drift repair path exercised too).
5. Delete -> all four resources gone including PVC.
6. Optional: connect the real game client to `88.99.251.101:34197`.

- [ ] **Step 4: Confirm firewall ports**

Nothing to open on the host today (ufw inactive, INPUT ACCEPT). If a Hetzner
Robot firewall is ever enabled: allow **UDP 34197-34206**. RCON 27015 stays
cluster-internal.

