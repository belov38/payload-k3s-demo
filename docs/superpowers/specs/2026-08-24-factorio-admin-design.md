# Factorio Server Admin in Payload

Date: 2026-08-24
Status: approved design, pending implementation plan

## Goal

Manage Factorio game servers on the k3s cluster (88.99.251.101) from the Payload
admin panel: create, start, stop, delete. Hard limit of 10 concurrent servers,
one UDP port each from a fixed pool. Payload talks to the Kubernetes API
directly; no operator, no reconciler loop.

## Decisions (agreed)

- **stop** = scale deployment to 0. PVC with saves is kept, the port stays
  reserved by the server.
- **delete** = remove everything: Deployment, Service, ConfigMap, PVC (saves are
  gone).
- Editable fields: display name, game password, Space Age on/off. Image version
  is hardcoded to `factoriotools/factorio:stable-2.0.77-rootless` (do NOT bump
  to 2.1.14: broken clean start, `build_base_unit_dispatch_cooldown`).
- The manually deployed server in namespace `factorio` is torn down; the admin
  panel is the only owner of that namespace's workloads.
- Port pool: **34197-34206** (10 ports). Pool exhaustion = the 10-server limit.
- Errors from k8s do not roll back Payload documents; operations are idempotent
  and re-runnable (pressing Start again repairs drift).

## Collection: `factorio-servers`

Fields:

| field | type | notes |
|---|---|---|
| `name` | text, required | display name, goes into server-settings.json |
| `gamePassword` | text, optional | empty = no password |
| `spaceAge` | checkbox, default false | maps to `DLC_SPACE_AGE` env |
| `desiredState` | select `running`/`stopped`, default `running` | single source of truth for replicas |
| `port` | number, unique, admin readOnly | allocated on create |

- k8s resource names derive from the document id: `fs-<id>` (DNS-1123 safe,
  stable across renames).
- `beforeChange` (create): allocate first free port from the pool by querying
  existing docs; none free -> ValidationError ("limit of 10 servers"). The DB
  unique constraint on `port` catches concurrent-create races.
- `afterChange`: `ensureServer(doc)`.
- `afterDelete`: `deleteServer(id)` (best effort, errors logged and surfaced).
- Live pod status is NOT stored in the DB; it is read from k8s on demand.
- Access: authenticated admin users (oauth2-proxy), same as the rest of the
  admin panel.

## K8s layer (`src/k8s/`)

Client: `@kubernetes/client-node`, `KubeConfig.loadFromDefault()` - in-cluster
ServiceAccount when deployed, local kubeconfig during development.

`factorioManifests.ts` - pure builders, doc -> manifest objects:

- PVC `fs-<id>-data`, 10Gi, storageClass `local-path`.
- ConfigMap `fs-<id>-settings` with `server-settings.json` (name, game_password,
  visibility public=false/lan=false). Seeded because the game's default has
  `public: true`, which crashes without factorio.com credentials.
- Deployment `fs-<id>`: image pinned above, rootless (uid/gid/fsGroup 1000,
  runAsNonRoot, drop ALL), `PORT=<port>`, `DLC_SPACE_AGE`, Recreate strategy,
  replicas from `desiredState`. Init container copies server-settings.json from
  the ConfigMap to the PVC **unconditionally** (admin is the source of truth;
  saves untouched). Pod template carries an annotation with a hash of the
  settings so config changes roll the pod. Probes: tcpSocket on RCON 27015.
- Service `fs-<id>`: LoadBalancer, UDP, port = `<port>`, targetPort = `<port>`,
  externalTrafficPolicy Local. k3s ServiceLB binds it on the node IP.

`factorioOps.ts`:

- `ensureServer(doc)` - server-side apply of all four resources. Idempotent;
  also the drift repair path.
- `deleteServer(id)` - delete all four resources, including the PVC.
- `getStatuses()` - list deployments/pods in the namespace once, map each
  server to `running | starting | stopped | error | missing`.

## Endpoints and admin UI

- Collection endpoints: `POST /api/factorio-servers/:id/start`,
  `POST /api/factorio-servers/:id/stop` - both just `payload.update({
  desiredState })` so all logic flows through the hooks; `GET
  /api/factorio-servers/statuses` - statuses plus connect address
  `88.99.251.101:<port>`.
- Admin components (registered via importMap): status badge + Start/Stop
  buttons as a list-view column and in the edit-view sidebar; poll statuses
  every ~5s.

## Infrastructure changes (youtube-2026 repo)

- `k8s/payload/`: add ServiceAccount `payload`; Role in namespace `factorio`
  (deployments, services, configmaps, persistentvolumeclaims, pods:
  get/list/watch/create/patch/delete; deployments/scale) + RoleBinding;
  `serviceAccountName: payload` in the app deployment.
- `k8s/factorio/`: reduce to `00-namespace.yaml` + README. Tear down the manual
  server (deployment, service, configmap, PVC) from the cluster.
- Firewall: open **UDP 34197-34206**. RCON stays cluster-internal.

## Testing

- Vitest int tests: port allocation (fresh pool, gaps, exhaustion -> error),
  manifest builders (names, port wiring, settings hash annotation, security
  context), status mapping. k8s API behind the ops interface, mocked in tests.
- e2e against the real cluster stays manual for now.

## Out of scope (YAGNI)

- Image version picker, map presets, mods management, RCON console in the
  admin, backups, multi-node scheduling, reconciler loop.
