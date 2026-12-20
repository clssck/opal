import {
  activePath,
  commitCreatedFiles,
  getAdapter,
  getMetadata,
  getTaskPlanner,
  notify,
  openCreator,
  openFile,
  parentPath,
  rebuildWaypointMembership,
  refreshWaypointsFor,
  setFlavor,
  setOverlay,
  showVaultSelector,
  state,
  switchToDemoVault,
  toggleSettings,
  updateWaypoint,
} from '../store'
import { FLAVORS } from '../theme/catppuccin'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import { registerPlugin } from './api'

// Web-native equivalents of the Obsidian core plugins users expect: daily
// notes, the graph view, and one-shot theme switches. They register through the
// same command API community-style plugins would use.
export function registerBuiltins(): void {
  registerPlugin({
    id: 'opal-builtins',
    name: 'Opal built-ins',
    setup: (ctx) => {
      ctx.addCommand({
        id: 'opal:new-canvas',
        name: 'Create new canvas',
        icon: 'square-axis-vertical',
        enabled: () => state.settings.modules.canvas,
        run: () => {
          const path = activePath()
          openCreator('canvas', path ? parentPath(path) : '')
        },
      })
      ctx.addCommand({
        id: 'opal:daily-note',
        name: "Open today's daily note",
        hotkey: 'Mod+Shift+D',
        icon: 'calendar',
        run: () => void openDailyNote(),
      })
      ctx.addCommand({
        id: 'opal:graph',
        name: 'Open graph view',
        hotkey: 'Mod+G',
        icon: 'share-2',
        run: () => setOverlay('graph', true),
      })
      ctx.addCommand({
        id: 'opal:planner',
        name: 'Open Tasks & Calendar',
        icon: 'calendar',
        enabled: () => state.status === 'ready' && getTaskPlanner() !== null,
        run: () => setOverlay('planner', true),
      })
      ctx.addCommand({
        id: 'opal:settings',
        name: 'Open settings',
        hotkey: 'Mod+,',
        icon: 'settings',
        run: () => toggleSettings(),
      })
      ctx.addCommand({
        id: 'opal:vault-selector',
        name: 'Vault: Choose another vault',
        icon: 'folder-open',
        run: () => runVaultAction(showVaultSelector),
      })
      ctx.addCommand({
        id: 'opal:demo-vault',
        name: DEMO_VAULT_ACTIONS.open.commandName,
        icon: 'archive',
        run: () => runVaultAction(() => switchToDemoVault()),
      })
      ctx.addCommand({
        id: 'opal:reset-demo-vault',
        name: DEMO_VAULT_ACTIONS.reset.commandName,
        icon: 'refresh-cw',
        run: () => runVaultAction(() => switchToDemoVault({ reset: true })),
      })
      ctx.addCommand({
        id: 'opal:update-waypoint',
        name: 'Update waypoint in this note',
        icon: 'map',
        enabled: () => /\.md$/i.test(activePath() ?? ''),
        run: () => {
          const path = activePath()
          if (path) void updateWaypoint(path)
        },
      })
      ctx.addCommand({
        id: 'opal:rebuild-waypoints',
        name: 'Rebuild waypoint membership',
        icon: 'refresh-cw',
        run: () => void rebuildWaypointMembership(),
      })
      for (const f of FLAVORS) {
        ctx.addCommand({
          id: `opal:flavor-${f.id}`,
          name: `Theme: ${f.label}`,
          icon: 'palette',
          run: () => setFlavor(f.id),
        })
      }
    },
  })
}

async function runVaultAction(action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  }
}

// Today's note at `Daily/YYYY-MM-DD.md`; created from a tiny template the first
// time it's opened (create() makes the `Daily/` folder if absent).
async function openDailyNote(): Promise<void> {
  const adapter = getAdapter()
  if (!adapter) return
  const stamp = dailyStamp()
  const path = `Daily/${stamp}.md`
  let created = false
  const exists = await adapter.exists(path)
  if (getAdapter() !== adapter) return
  if (!exists) {
    const template = `# ${stamp}\n\n`
    try {
      await adapter.create(path, template)
      if (getAdapter() !== adapter) return
      commitCreatedFiles([path])
      void getMetadata()?.update(path, template)
      created = true
    } catch {
      // Lost a create race (or it appeared meanwhile) — fall through and open it.
    }
  }
  if (getAdapter() !== adapter) return
  await openFile(path)
  if (created) void refreshWaypointsFor('Daily')
}

function dailyStamp(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
