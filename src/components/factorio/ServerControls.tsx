'use client'
import React from 'react'
import { useDocumentInfo, useForm } from '@payloadcms/ui'
import { ServerActions } from './ServerActions'

// Edit-view sidebar: shows live status + start/stop for the open document.
export function ServerControls() {
  const { id } = useDocumentInfo()
  const { dispatchFields } = useForm()
  if (!id) return null // unsaved create form: no server yet
  return (
    <ServerActions
      id={String(id)}
      onAction={(desiredState) => dispatchFields({ type: 'UPDATE', path: 'desiredState', value: desiredState })}
    />
  )
}
