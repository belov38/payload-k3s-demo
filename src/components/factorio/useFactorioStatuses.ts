'use client'
import { useEffect, useState } from 'react'

export type ServerRow = {
  id: number | string
  name: string
  port: number
  address: string
  desiredState: 'running' | 'stopped'
  status: 'running' | 'starting' | 'stopped' | 'error' | 'missing'
}

export function useFactorioStatuses(pollMs = 5000): {
  servers: Record<string, ServerRow>
  refresh: () => Promise<void>
} {
  const [servers, setServers] = useState<Record<string, ServerRow>>({})

  const refresh = async () => {
    try {
      const res = await fetch('/api/factorio-servers/statuses', { credentials: 'include' })
      if (!res.ok) return
      const data: { servers: ServerRow[] } = await res.json()
      setServers(Object.fromEntries(data.servers.map((s) => [String(s.id), s])))
    } catch {
      // keep last known state; next poll retries
    }
  }

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, pollMs)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollMs])

  return { servers, refresh }
}
