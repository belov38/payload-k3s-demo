import type { CollectionConfig } from 'payload'

import { oauth2ProxyStrategy } from '../auth/oauth2ProxyStrategy'

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'email',
  },
  auth: {
    // No passwords: identity comes from oauth2-proxy headers only
    disableLocalStrategy: true,
    strategies: [oauth2ProxyStrategy],
  },
  fields: [
    {
      name: 'email',
      type: 'email',
      required: true,
      unique: true,
    },
    {
      name: 'name',
      type: 'text',
    },
    {
      name: 'sub',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        readOnly: true,
        description: 'Keycloak subject id (X-Forwarded-User)',
      },
    },
  ],
}
