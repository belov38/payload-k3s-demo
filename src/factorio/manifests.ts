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
