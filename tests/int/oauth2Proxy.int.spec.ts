import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'

let payload: Payload

const sub = 'test-sub-0000-1111'
const email = 'jit@example.com'

const headers = (extra: Record<string, string> = {}) =>
  new Headers({
    'X-Forwarded-User': sub,
    'X-Forwarded-Email': email,
    'X-Forwarded-Preferred-Username': email,
    ...extra,
  })

describe('oauth2-proxy strategy', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    await payload.delete({ collection: 'users', where: { sub: { equals: sub } } })
  })

  afterAll(async () => {
    await payload.delete({ collection: 'users', where: { sub: { equals: sub } } })
  })

  it('returns no user without headers', async () => {
    const { user } = await payload.auth({ headers: new Headers() })
    expect(user).toBeNull()
  })

  it('provisions a user on first request and reuses it afterwards', async () => {
    const first = await payload.auth({ headers: headers() })
    expect(first.user).toMatchObject({ collection: 'users', email, sub, _strategy: 'oauth2-proxy' })

    const second = await payload.auth({ headers: headers() })
    expect(second.user?.id).toBe(first.user?.id)

    const { totalDocs } = await payload.count({ collection: 'users', where: { sub: { equals: sub } } })
    expect(totalDocs).toBe(1)
  })

  it('syncs email and name changes from headers', async () => {
    const { user } = await payload.auth({
      headers: headers({ 'X-Forwarded-Email': 'renamed@example.com', 'X-Forwarded-Preferred-Username': 'renamed' }),
    })
    expect(user).toMatchObject({ sub, email: 'renamed@example.com', name: 'renamed' })
  })

  it('re-links an existing email to a new subject', async () => {
    const before = await payload.auth({ headers: headers() })
    const { user } = await payload.auth({ headers: headers({ 'X-Forwarded-User': `${sub}-new` }) })
    expect(user?.id).toBe(before.user?.id)
    expect(user).toMatchObject({ sub: `${sub}-new`, email })

    await payload.delete({ collection: 'users', where: { sub: { equals: `${sub}-new` } } })
  })
})
