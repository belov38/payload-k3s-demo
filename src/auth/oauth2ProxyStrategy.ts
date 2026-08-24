import type { AuthStrategy, AuthStrategyResult, Payload, Where } from 'payload'

/**
 * Trusts identity headers set by oauth2-proxy (Keycloak OIDC) and provisions
 * the Payload user on first sight (JIT). The app must only be reachable through
 * oauth2-proxy, otherwise these headers can be forged.
 *
 *   X-Forwarded-User               -> Keycloak subject (stable id), stored in `sub`
 *   X-Forwarded-Email              -> email
 *   X-Forwarded-Preferred-Username -> name (falls back to email)
 */
export const oauth2ProxyStrategy: AuthStrategy = {
  name: 'oauth2-proxy',
  authenticate: async ({ headers, payload }): Promise<AuthStrategyResult> => {
    const sub = headers.get('x-forwarded-user')
    const email = headers.get('x-forwarded-email')?.toLowerCase()
    if (!sub || !email) return { user: null }

    const name = headers.get('x-forwarded-preferred-username') || email

    let user = await findOne(payload, { sub: { equals: sub } })

    if (!user) {
      // Same email, new subject (account re-created in Keycloak): re-link instead of failing on unique email
      const byEmail = await findOne(payload, { email: { equals: email } })
      if (byEmail) {
        user = await payload.update({ collection: 'users', id: byEmail.id, data: { sub, name } })
        payload.logger.info({ sub, email }, 'oauth2-proxy: re-linked user to new subject')
      }
    }

    if (!user) {
      try {
        user = await payload.create({ collection: 'users', data: { sub, email, name } })
        payload.logger.info({ sub, email }, 'oauth2-proxy: provisioned new user')
      } catch (err) {
        // Two concurrent first requests can race on the unique `sub` index; the loser re-reads
        user = await findOne(payload, { sub: { equals: sub } })
        if (!user) throw err
      }
    } else if (user.email !== email || user.name !== name) {
      user = await payload.update({ collection: 'users', id: user.id, data: { email, name } })
    }

    return { user: { ...user, collection: 'users', _strategy: 'oauth2-proxy' } }
  },
}

async function findOne(payload: Payload, where: Where) {
  const { docs } = await payload.find({ collection: 'users', where, limit: 1, depth: 0 })
  return docs[0]
}
