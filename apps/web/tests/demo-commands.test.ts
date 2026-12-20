import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_VAULT_ACTIONS } from '../src/vault/demo'

const vaultActions = vi.hoisted(() => ({
  showSelector: vi.fn(async () => undefined),
  planner: vi.fn((): object | null => null),
  setOverlay: vi.fn(),
  switchToDemo: vi.fn(async (_options?: { reset?: boolean }) => undefined),
}))

vi.mock('../src/store', () => ({
  activePath: vi.fn(() => null),
  commitCreatedFiles: vi.fn(),
  getAdapter: vi.fn(() => null),
  getMetadata: vi.fn(() => null),
  getTaskPlanner: vaultActions.planner,
  notify: vi.fn(),
  openFile: vi.fn(),
  rebuildWaypointMembership: vi.fn(),
  refreshWaypointsFor: vi.fn(),
  setFlavor: vi.fn(),
  setOverlay: vaultActions.setOverlay,
  showVaultSelector: vaultActions.showSelector,
  state: { status: 'ready' },
  switchToDemoVault: vaultActions.switchToDemo,
  toggleSettings: vi.fn(),
  updateWaypoint: vi.fn(),
}))

import { getCommand, runCommand } from '../src/plugins/api'
import { registerBuiltins } from '../src/plugins/builtins'

describe('persistent demo-vault commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    registerBuiltins()
  })

  it('always registers discoverable choose, open, and reset entries', () => {
    expect(getCommand('opal:vault-selector')?.name).toBe('Vault: Choose another vault')
    expect(getCommand('opal:demo-vault')?.name).toBe(DEMO_VAULT_ACTIONS.open.commandName)
    expect(getCommand('opal:reset-demo-vault')?.name).toBe(DEMO_VAULT_ACTIONS.reset.commandName)
  })

  it('offers the workspace planner only in a vault with Tasks enabled', async () => {
    const command = getCommand('opal:planner')
    expect(command?.name).toBe('Open Tasks & Calendar')
    expect(command?.enabled?.()).toBe(false)
    await runCommand('opal:planner')
    expect(vaultActions.setOverlay).not.toHaveBeenCalled()

    vaultActions.planner.mockReturnValueOnce({}).mockReturnValueOnce({})
    expect(command?.enabled?.()).toBe(true)
    await runCommand('opal:planner')
    expect(vaultActions.setOverlay).toHaveBeenCalledWith('planner', true)
  })

  it('routes open and deliberate reset through distinct safe store actions', async () => {
    await runCommand('opal:vault-selector')
    await runCommand('opal:demo-vault')
    await runCommand('opal:reset-demo-vault')

    expect(vaultActions.showSelector).toHaveBeenCalledOnce()
    expect(vaultActions.switchToDemo).toHaveBeenNthCalledWith(1)
    expect(vaultActions.switchToDemo).toHaveBeenNthCalledWith(2, { reset: true })
  })
})
