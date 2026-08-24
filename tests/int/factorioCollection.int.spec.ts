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
