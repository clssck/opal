import { beforeEach, describe, expect, it } from 'vitest'
import { DEMO_NOTES, DEMO_VAULT_DIR, DEMO_VAULT_ID } from '../src/vault/demo'
import { openDemoVault } from '../src/vault/open'
import { MemoryFileSystem } from './fixtures/filesystem'

let opfs: MemoryFileSystem

beforeEach(() => {
  opfs = new MemoryFileSystem({}, 'opfs')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => opfs.root,
      },
    },
  })
})

describe('OPFS demo vault lifecycle', () => {
  it('seeds the complete representative demo on first open', async () => {
    const adapter = await openDemoVault()

    expect(adapter).toMatchObject({ kind: 'opfs', name: 'Demo Vault', vaultId: DEMO_VAULT_ID })
    expect(DEMO_NOTES.length).toBeGreaterThanOrEqual(20)
    for (const note of DEMO_NOTES) {
      expect(opfs.exists(`${DEMO_VAULT_DIR}/${note.path}`), note.path).toBe(true)
      expect((await adapter.read(note.path)).content, note.path).toBe(note.content)
    }

    expect((await adapter.read('Welcome.md')).content).toContain('[[Wikilinks & Backlinks]]')
    expect((await adapter.read('Tasks.md')).content).toContain('- [ ]')
    const planner = (await adapter.read('Planner.md')).content
    expect(planner).toMatch(/🔁 every weekday 📅 \d{4}-\d{2}-\d{2}/)
    expect(planner).toContain('```tasks\nnot done')
    expect((await adapter.read('Callouts.md')).content).toContain('$$\\int_0^1')
    expect((await adapter.read('Dataview.md')).content).toContain('```dataview')
    const projects = (await adapter.read('Projects/Projects.md')).content
    expect(projects).toContain('%% Waypoint %%')
    expect(projects).toContain('```tasks')
    expect(projects).toContain('```dataview')
    expect((await adapter.read('Templates/Meeting.md')).content).toContain(
      '{{prompt:Topic|Planning}}',
    )
    expect((await adapter.read('Image.md')).content).toContain('![[opal.svg]]')
    expect((await adapter.read('Assets/opal.svg')).content).toContain('<svg')
  })

  it('preserves demo mutations on an ordinary open', async () => {
    await openDemoVault()
    opfs.putText(`${DEMO_VAULT_DIR}/Welcome.md`, '# My changed demo')
    opfs.putText(`${DEMO_VAULT_DIR}/Scratch.md`, '# Scratch')

    const reopened = await openDemoVault()

    expect((await reopened.read('Welcome.md')).content).toBe('# My changed demo')
    expect((await reopened.read('Scratch.md')).content).toBe('# Scratch')
  })

  it('reset reseeds only the named demo directory and leaves other OPFS data untouched', async () => {
    opfs = new MemoryFileSystem(
      {
        [DEMO_VAULT_DIR]: {
          'Welcome.md': '# stale demo',
          'Extra.md': '# should be removed',
        },
        'unrelated-cache': {
          'keep.txt': 'private app data',
        },
      },
      'opfs',
    )

    const reset = await openDemoVault({ reset: true })

    expect(opfs.text('unrelated-cache/keep.txt')).toBe('private app data')
    expect(opfs.exists(`${DEMO_VAULT_DIR}/Extra.md`)).toBe(false)
    expect((await reset.read('Welcome.md')).content).toBe(
      DEMO_NOTES.find((note) => note.path === 'Welcome.md')?.content,
    )
    for (const note of DEMO_NOTES) {
      expect(opfs.exists(`${DEMO_VAULT_DIR}/${note.path}`), note.path).toBe(true)
    }
  })
})
