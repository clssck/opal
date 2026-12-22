import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TFolder } from '../src/types'
import { DEMO_VAULT_ACTIONS } from '../src/vault/demo'

const vaultActions = vi.hoisted(() => ({
  showSelector: vi.fn(async () => undefined),
  planner: vi.fn((): object | null => null),
  setOverlay: vi.fn(),
  switchToDemo: vi.fn(async (_options?: { reset?: boolean }) => undefined),
}))

const folderActions = vi.hoisted(() => {
  const adapter = { exists: vi.fn(async (_path: string) => false) }
  return {
    activeEditor: vi.fn<() => object | null>(() => null),
    activePath: vi.fn<() => string | null>(() => null),
    adapter,
    configure: vi.fn(async () => undefined),
    createFolderNote: vi.fn(async (_folder: string, _project?: boolean) => undefined),
    createNote: vi.fn(
      async (_folder: string, _name: string, _choose?: boolean, _options?: object) => true,
    ),
    getAdapter: vi.fn<() => typeof adapter | null>(() => null),
    insertTemplate: vi.fn(async () => undefined),
    openFile: vi.fn(async (_path: string) => undefined),
    rebuild: vi.fn(async () => undefined),
    requestProject: vi.fn(async (_folder: string) => undefined),
    requestTemplatedNote: vi.fn(async (_folder: string) => undefined),
    refresh: vi.fn(async (_path: string) => true),
    state: {
      status: 'ready',
      editorMutationFrozen: false,
      settings: { modules: { canvas: true, folders: true } },
      ui: { planner: false },
    },
    tree: vi.fn<() => TFolder | null>(() => null),
  }
})

vi.mock('../src/store', () => ({
  activePath: folderActions.activePath,
  configureFolderTemplates: folderActions.configure,
  createFolderNote: folderActions.createFolderNote,
  createNote: folderActions.createNote,
  getAdapter: folderActions.getAdapter,
  getTaskPlanner: vaultActions.planner,
  insertTemplate: folderActions.insertTemplate,
  notify: vi.fn(),
  openCreator: vi.fn(),
  openFile: folderActions.openFile,
  parentPath: (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/'))),
  rebuildWaypointMembership: folderActions.rebuild,
  requestProjectFolder: folderActions.requestProject,
  requestTemplatedNote: folderActions.requestTemplatedNote,
  setFlavor: vi.fn(),
  setOverlay: vaultActions.setOverlay,
  showVaultSelector: vaultActions.showSelector,
  state: folderActions.state,
  switchToDemoVault: vaultActions.switchToDemo,
  toggleSettings: vi.fn(),
  updateWaypoint: folderActions.refresh,
  vaultTree: folderActions.tree,
}))

vi.mock('../src/plugins/editor', () => ({ activeEditor: folderActions.activeEditor }))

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

describe('folder, template and Waypoint commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    folderActions.activeEditor.mockReturnValue(null)
    folderActions.activePath.mockReturnValue(null)
    folderActions.getAdapter.mockReturnValue(null)
    folderActions.state.status = 'ready'
    folderActions.state.editorMutationFrozen = false
    folderActions.state.settings.modules.folders = true
    folderActions.state.ui.planner = false
    folderActions.tree.mockReturnValue(null)
    registerBuiltins()
  })

  it('creates in the active note’s parent, or at the root when no file is open', async () => {
    await runCommand('opal:new-project-folder')
    await runCommand('opal:new-note-from-template')
    folderActions.activePath.mockReturnValue('Clients/Acme/Meeting.md')
    await runCommand('opal:new-project-folder')
    await runCommand('opal:new-note-from-template')

    expect(folderActions.requestProject.mock.calls).toEqual([[''], ['Clients/Acme']])
    expect(folderActions.requestTemplatedNote.mock.calls).toEqual([[''], ['Clients/Acme']])
  })

  it('offers a project dashboard only when the current folder has no homepage', async () => {
    const command = 'opal:create-project-dashboard'
    const project: TFolder = { kind: 'folder', name: 'Acme', path: 'Acme', children: [] }
    const tree: TFolder = { kind: 'folder', name: 'Vault', path: '', children: [project] }
    folderActions.tree.mockReturnValue(tree)
    await runCommand(command)
    expect(folderActions.createFolderNote).not.toHaveBeenCalled()

    folderActions.activePath.mockReturnValue('Acme/Meeting.md')
    await runCommand(command)
    expect(folderActions.createFolderNote).toHaveBeenCalledExactlyOnceWith('Acme', true)

    project.children.push({
      kind: 'file',
      name: 'index.md',
      basename: 'index',
      path: 'Acme/index.md',
      ext: 'md',
      stat: { size: 12, mtimeMs: 1 },
    })
    await runCommand(command)
    expect(folderActions.createFolderNote).toHaveBeenCalledOnce()
  })

  it('inserts into an editable Markdown note, not the planner, read view or a canvas', async () => {
    const command = 'opal:insert-template'
    folderActions.activePath.mockReturnValue('Acme/Plan.md')
    await runCommand(command)
    expect(folderActions.insertTemplate).not.toHaveBeenCalled()

    folderActions.activeEditor.mockReturnValue({})
    folderActions.state.ui.planner = true
    await runCommand(command)
    expect(folderActions.insertTemplate).not.toHaveBeenCalled()

    folderActions.state.ui.planner = false
    folderActions.activePath.mockReturnValue('Acme/Board.opalcanvas')
    await runCommand(command)
    expect(folderActions.insertTemplate).not.toHaveBeenCalled()

    folderActions.activePath.mockReturnValue('Acme/Plan.md')
    await runCommand(command)
    expect(folderActions.insertTemplate).toHaveBeenCalledOnce()
  })

  it.each(['disabled', 'no vault', 'writes frozen'] as const)(
    'blocks folder, template and waypoint commands when %s',
    async (blocked) => {
      folderActions.activeEditor.mockReturnValue({})
      folderActions.activePath.mockReturnValue('Acme/Plan.md')
      if (blocked === 'disabled') folderActions.state.settings.modules.folders = false
      if (blocked === 'no vault') folderActions.state.status = 'gate'
      if (blocked === 'writes frozen') folderActions.state.editorMutationFrozen = true

      const commands = [
        ['opal:new-project-folder', folderActions.requestProject],
        ['opal:create-project-dashboard', folderActions.createFolderNote],
        ['opal:open-folder-note', folderActions.createFolderNote],
        ['opal:new-note-from-template', folderActions.requestTemplatedNote],
        ['opal:insert-template', folderActions.insertTemplate],
        ['opal:configure-folder-templates', folderActions.configure],
        ['opal:update-waypoint', folderActions.refresh],
        ['opal:rebuild-waypoints', folderActions.rebuild],
      ] as const
      for (const [id, handler] of commands) {
        expect(getCommand(id)?.enabled?.()).toBe(false)
        await runCommand(id)
        expect(handler).not.toHaveBeenCalled()
      }
    },
  )

  it('allows configuration and rebuild without a note, but refreshes only Markdown', async () => {
    await runCommand('opal:configure-folder-templates')
    await runCommand('opal:rebuild-waypoints')
    expect(folderActions.configure).toHaveBeenCalledOnce()
    expect(folderActions.rebuild).toHaveBeenCalledOnce()

    folderActions.activePath.mockReturnValue('Acme/Board.opalcanvas')
    await runCommand('opal:update-waypoint')
    expect(folderActions.refresh).not.toHaveBeenCalled()

    folderActions.activePath.mockReturnValue('Acme/Plan.md')
    await runCommand('opal:update-waypoint')
    expect(folderActions.refresh).toHaveBeenCalledExactlyOnceWith('Acme/Plan.md')
  })

  it('keeps the daily-note shortcut and applies folder templates only to new notes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 19, 12))
      folderActions.getAdapter.mockReturnValue(folderActions.adapter)
      folderActions.adapter.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

      expect(getCommand('opal:daily-note')?.hotkey).toBe('Mod+Shift+D')
      await runCommand('opal:daily-note')
      expect(folderActions.createNote).toHaveBeenCalledExactlyOnceWith(
        'Daily',
        '2026-12-19',
        false,
        {
          fallbackContent: '# 2026-12-19\n\n',
          createParent: true,
          preserveView: true,
        },
      )
      expect(folderActions.openFile).not.toHaveBeenCalled()
      await runCommand('opal:daily-note')
      expect(folderActions.openFile).toHaveBeenCalledExactlyOnceWith('Daily/2026-12-19.md')
      expect(folderActions.createNote).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})
