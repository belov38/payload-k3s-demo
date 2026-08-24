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
