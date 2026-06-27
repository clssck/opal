import {
  getAdapter,
  getMetadata,
  openFile,
  refreshTree,
  refreshWaypointsFor,
  setFlavor,
  setOverlay,
  state,
  toggleSettings,
  updateWaypoint,
} from '../store'
import { FLAVORS } from '../theme/catppuccin'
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
        id: 'opal:settings',
        name: 'Open settings',
        hotkey: 'Mod+,',
        icon: 'settings',
        run: () => toggleSettings(),
      })
      ctx.addCommand({
        id: 'opal:update-waypoint',
        name: 'Update waypoint in this note',
        icon: 'map',
        run: () => {
          if (state.activeFile) void updateWaypoint(state.activeFile)
        },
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

// Today's note at `Daily/YYYY-MM-DD.md`; created from a tiny template the first
// time it's opened (create() makes the `Daily/` folder if absent).
async function openDailyNote(): Promise<void> {
  const adapter = getAdapter()
  if (!adapter) return
  const stamp = dailyStamp()
  const path = `Daily/${stamp}.md`
  let created = false
  if (!(await adapter.exists(path))) {
    const template = `# ${stamp}\n\n`
    try {
      await adapter.create(path, template)
      await refreshTree()
      void getMetadata()?.update(path, template)
      created = true
    } catch {
      // Lost a create race (or it appeared meanwhile) — fall through and open it.
    }
  }
  await openFile(path)
  if (created) void refreshWaypointsFor('Daily')
}

function dailyStamp(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
