import { describe, it, expect } from 'vitest'
import { allocatePort, PORT_POOL, PortPoolExhaustedError } from '@/factorio/ports'

describe('allocatePort', () => {
  it('pool is exactly 34197-34206', () => {
    expect(PORT_POOL).toEqual([34197, 34198, 34199, 34200, 34201, 34202, 34203, 34204, 34205, 34206])
  })

  it('returns the first port for an empty pool', () => {
    expect(allocatePort([])).toBe(34197)
  })

  it('fills gaps left by deleted servers', () => {
    expect(allocatePort([34197, 34199])).toBe(34198)
  })

  it('ignores ports outside the pool', () => {
    expect(allocatePort([34197, 12345])).toBe(34198)
  })

  it('throws PortPoolExhaustedError when all 10 ports are used', () => {
    expect(() => allocatePort([...PORT_POOL])).toThrow(PortPoolExhaustedError)
  })
})
