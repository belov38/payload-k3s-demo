export const PORT_POOL_START = 34197
export const PORT_POOL_SIZE = 10

export const PORT_POOL: number[] = Array.from({ length: PORT_POOL_SIZE }, (_, i) => PORT_POOL_START + i)

export class PortPoolExhaustedError extends Error {
  constructor() {
    super(
      `All ${PORT_POOL_SIZE} ports (${PORT_POOL_START}-${PORT_POOL_START + PORT_POOL_SIZE - 1}) are in use — server limit reached`,
    )
    this.name = 'PortPoolExhaustedError'
  }
}

export function allocatePort(usedPorts: number[]): number {
  const free = PORT_POOL.find((p) => !usedPorts.includes(p))
  if (free === undefined) throw new PortPoolExhaustedError()
  return free
}
