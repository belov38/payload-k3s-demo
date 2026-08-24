import { LogOutIcon } from '@payloadcms/ui'
import React from 'react'

// Replaces the admin logout button: Payload's own /admin/logout only clears its cookie and the
// oauth2-proxy strategy would sign the user straight back in. Send the browser to oauth2-proxy
// sign-out instead, which in turn ends the Keycloak session (see LOGOUT_URL in k8s manifests).
export const LogoutButton: React.FC = () => (
  <a
    aria-label="Log out"
    className="nav__log-out"
    href={process.env.LOGOUT_URL || '/oauth2/sign_out'}
    title="Log out"
  >
    <LogOutIcon />
  </a>
)
