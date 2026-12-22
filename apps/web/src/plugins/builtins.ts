import { isolateHistory } from '@codemirror/commands'
import type { Text } from '@codemirror/state'
import { canFormat } from '@opal/core/format'
import { taskTogglePatch } from '@opal/core/planner'
import { parseTaskLine, parseTasks, type TaskItem } from '@opal/core/tasks'
import { tocCommand } from '@opal/core/toc'
import { focusToolbarCommand } from '@opal/core/toolbar'
import { flush } from 'solid-js'
import { tabPanelDomId } from '../components/TabStrip'
import { overlayFocusTracker } from '../components/ui/overlayFocus'
import { docText } from '../editor/docText'
import {
  activePath,
  configureFolderTemplates,
  createFolderNote,
  createNote,
  getAdapter,
  getTaskPlanner,
  insertTemplate,
  notify,
  openCreator,
  openFile,
  openTaskEditorAt,
  parentPath,
  rebuildWaypointMembership,
  requestProjectFolder,
  requestTemplatedNote,
  setFlavor,
  setOverlay,
  showVaultSelector,
  state,
  switchToDemoVault,
  toggleSettings,
  toggleTaskAt,
  updateWaypoint,
  vaultTree,
} from '../store'
import { FLAVORS } from '../theme/catppuccin'
import { folderNotePath } from '../tree'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import { registerPlugin } from './api'
import { activeEditor } from './editor'

const folderActionsEnabled = (): boolean =>
  state.status === 'ready' && state.settings.modules.folders && !state.editorMutationFrozen
const currentFolder = (): string => parentPath(activePath() ?? '')

function toolbarTarget() {
  if (state.status !== 'ready' || !state.settings.modules.toolbar || state.ui.planner) return
  // The font controls stay usable when edits are frozen, so do not require an editable view.
  return (
    document
      .getElementById(tabPanelDomId(state.activePaneId))
      ?.querySelector<HTMLButtonElement>(
        '.editor > .editor-toolbar button[tabindex="0"]:enabled',
      ) ?? undefined
  )
}

function tocTarget() {
  if (state.status !== 'ready' || !state.settings.modules.toc || state.ui.planner) return null
  const path = activePath()
  if (!path || !/\.md$/i.test(path)) return null
  const view = activeEditor()
  return view && canFormat(view) ? { path, view } : null
}

function insertToc(): void {
  const target = tocTarget()
  if (!target) return
  const { path, view } = target
  const { doc, selection } = view.state
  const content = docText(doc)
  const line = doc.lineAt(selection.main.head)
  const result = tocCommand(content, path.replace(/\.md$/i, ''), line.number - 1)
  if (result.kind !== 'edit') {
    notify(
      result.kind === 'no-headings'
        ? 'This note has no headings.'
        : 'Cannot safely insert or update the table of contents here.',
    )
    return
  }

  const next = result.content
  if (next !== content) {
    // Limit the transaction to the generated span. For a pure insertion,
    // prefer the intended line start even when surrounding text repeats.
    let to = content.length
    let end = next.length
    while (to && end && content[to - 1] === next[end - 1]) {
      to--
      end--
    }
    let from = 0
    const limit = Math.min(content.length, next.length)
    while (from < limit && content[from] === next[from]) from++
    if (next.length > content.length && to <= line.from && line.from <= from) {
      from = to = line.from
      end = from + next.length - content.length
    } else {
      from = Math.min(from, to, end)
    }
    const changes = view.state.changes({ from, to, insert: next.slice(from, end) })
    view.dispatch({
      changes,
      selection: selection.map(changes, 1),
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      userEvent: 'input.toc',
    })
  }
  // The palette may still own focus until its native modal unmounts.
  overlayFocusTracker.prefer(view.contentDOM)
  view.focus()
}

const parsedTasks = new WeakMap<Text, { path: string; tasks: TaskItem[] }>()

// Obsidian's rule for both task commands: the caret's line is a real task (not
// inside a fence) whose configured status can be toggled.
function taskTarget() {
  if (state.status !== 'ready' || state.ui.planner) return
  const planner = getTaskPlanner()
  const path = activePath()
  if (!planner || !path || !/\.md$/i.test(path)) return
  const view = activeEditor()
  if (!view || !canFormat(view)) return
  const { doc, selection } = view.state
  const { number, text } = doc.lineAt(selection.main.head)
  const line = number - 1
  if (!parseTaskLine(path, line, text)) return
  let parsed = parsedTasks.get(doc)
  if (parsed?.path !== path) {
    parsed = { path, tasks: parseTasks(path, docText(doc)) }
    parsedTasks.set(doc, parsed)
  }
  const task = parsed.tasks.find((candidate) => candidate.line === line)
  if (task && taskTogglePatch(task, planner.settings.statuses)) return { path, line, text, view }
}

function editTaskAtCursor(): void {
  const target = taskTarget()
  if (!target) return
  // Unmount the palette before the dialog opens: its focus trap would hold focus,
  // and the dialog returns focus to whatever had it when it opened.
  overlayFocusTracker.prefer(target.view.contentDOM)
  flush()
  target.view.focus()
  openTaskEditorAt(target.path, target.line, target.text)
}

async function toggleTaskAtCursor(): Promise<void> {
  const target = taskTarget()
  if (!target) return
  overlayFocusTracker.prefer(target.view.contentDOM)
  target.view.focus()
  await toggleTaskAt(target.path, target.line, target.text)
}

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
        id: 'opal:edit-task',
        name: 'Edit task at cursor',
        icon: 'list-checks',
        enabled: () => !!taskTarget(),
        run: editTaskAtCursor,
      })
      ctx.addCommand({
        id: 'opal:toggle-task-status',
        name: 'Toggle task status at cursor',
        icon: 'list-checks',
        enabled: () => !!taskTarget(),
        run: toggleTaskAtCursor,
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
        id: 'opal:new-project-folder',
        name: 'New project folder',
        icon: 'folder-plus',
        enabled: folderActionsEnabled,
        run: () => requestProjectFolder(currentFolder()),
      })
      ctx.addCommand({
        id: 'opal:open-folder-note',
        name: 'Open or create the current folder note',
        icon: 'file-text',
        enabled: folderActionsEnabled,
        run: () => createFolderNote(currentFolder()),
      })
      ctx.addCommand({
        id: 'opal:create-project-dashboard',
        name: 'Create project dashboard',
        icon: 'list-checks',
        enabled: () => {
          if (!folderActionsEnabled()) return false
          const folder = currentFolder()
          return !!folder && !folderNotePath(vaultTree(), folder)
        },
        run: () => createFolderNote(currentFolder(), true),
      })
      ctx.addCommand({
        id: 'opal:new-note-from-template',
        name: 'New note from template',
        icon: 'file-plus',
        enabled: folderActionsEnabled,
        run: () => requestTemplatedNote(currentFolder()),
      })
      ctx.addCommand({
        id: `opal:${focusToolbarCommand.id}`,
        name: focusToolbarCommand.name,
        enabled: () => !!toolbarTarget(),
        run: () => {
          const button = toolbarTarget()
          if (!button) return
          overlayFocusTracker.prefer(button)
          button.focus()
        },
      })
      ctx.addCommand({
        id: 'opal:insert-toc',
        name: 'Insert table of contents',
        icon: 'list',
        enabled: () => !!tocTarget(),
        run: insertToc,
      })
      ctx.addCommand({
        id: 'opal:insert-template',
        name: 'Insert template',
        icon: 'file-text',
        enabled: () =>
          folderActionsEnabled() &&
          !state.ui.planner &&
          /\.md$/i.test(activePath() ?? '') &&
          !!activeEditor(),
        run: insertTemplate,
      })
      ctx.addCommand({
        id: 'opal:configure-folder-templates',
        name: 'Configure folder templates',
        icon: 'settings',
        enabled: folderActionsEnabled,
        run: configureFolderTemplates,
      })
      ctx.addCommand({
        id: 'opal:update-waypoint',
        name: 'Update waypoint in this note',
        icon: 'map',
        enabled: () => folderActionsEnabled() && /\.md$/i.test(activePath() ?? ''),
        run: async () => {
          const path = activePath()
          if (path) await updateWaypoint(path)
        },
      })
      ctx.addCommand({
        id: 'opal:rebuild-waypoints',
        name: 'Rebuild waypoint membership',
        icon: 'refresh-cw',
        enabled: folderActionsEnabled,
        run: rebuildWaypointMembership,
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
  const exists = await adapter.exists(path)
  if (getAdapter() !== adapter) return
  if (!exists) {
    const created = await createNote('Daily', stamp, false, {
      fallbackContent: `# ${stamp}\n\n`,
      createParent: true,
      preserveView: true,
    })
    if (created || getAdapter() !== adapter || !(await adapter.exists(path))) return
  }
  if (getAdapter() === adapter) await openFile(path)
}

function dailyStamp(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
