import { describe, expect, it } from 'vitest'
import { createOpenRequestGate } from '../src/store-tab-race'

describe('createOpenRequestGate', () => {
  it('keeps only the newest started open request current and records its path', () => {
    const gate = createOpenRequestGate()
    const slow = gate.begin('slow.md')
    const fast = gate.begin('fast.md')

    expect(gate.isCurrent(slow)).toBe(false)
    expect(gate.isCurrent(fast)).toBe(true)
    expect(gate.pendingPath()).toBe('fast.md')
  })

  it('invalidates requests for close reset and delete paths', () => {
    const gate = createOpenRequestGate()
    const request = gate.begin()

    gate.invalidate()

    expect(gate.isCurrent(request)).toBe(false)
  })

  it('invalidates only the matching pending path for inactive tab close', () => {
    const gate = createOpenRequestGate()
    const pendingOpen = gate.begin('b.md')

    gate.invalidatePath('a.md')
    expect(gate.isCurrent(pendingOpen)).toBe(true)
    expect(gate.pendingPath()).toBe('b.md')

    gate.invalidatePath('b.md')
    expect(gate.isCurrent(pendingOpen)).toBe(false)
    expect(gate.pendingPath()).toBeNull()
  })

  it('invalidates pending opens before an inactive rename can install an old path', () => {
    const gate = createOpenRequestGate()
    const pendingOpen = gate.begin()

    gate.invalidate()

    expect(gate.isCurrent(pendingOpen)).toBe(false)
  })
})
