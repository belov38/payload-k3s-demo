'use client'
import React, { useState } from 'react'
import { useFactorioStatuses } from './useFactorioStatuses'

const STATUS_COLOR: Record<string, string> = {
  running: '#2e7d32',
  starting: '#f9a825',
  stopped: '#757575',
  error: '#c62828',
  missing: '#c62828',
}

export function ServerActions({
  id,
  onAction,
}: {
  id: string
  onAction?: (desiredState: 'running' | 'stopped') => void
}) {
  const { servers, refresh } = useFactorioStatuses()
  const [busy, setBusy] = useState(false)
  const s = servers[id]

  const act = async (action: 'start' | 'stop') => {
    setBusy(true)
    try {
      const res = await fetch(`/api/factorio-servers/${id}/${action}`, { method: 'POST', credentials: 'include' })
      if (res.ok) onAction?.(action === 'start' ? 'running' : 'stopped')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  if (!s) return <span>…</span>

  return (
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: STATUS_COLOR[s.status] ?? 'inherit', fontWeight: 600 }}>{s.status}</span>
      <code>{s.address}</code>
      {s.desiredState === 'stopped' ? (
        <button type="button" className="btn btn--style-primary btn--size-small" disabled={busy} onClick={() => act('start')}>
          Start
        </button>
      ) : (
        <button type="button" className="btn btn--style-secondary btn--size-small" disabled={busy} onClick={() => act('stop')}>
          Stop
        </button>
      )}
    </div>
  )
}
