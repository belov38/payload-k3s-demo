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
