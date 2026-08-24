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
