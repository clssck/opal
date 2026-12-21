import {
  generateWaypointList,
  hasWaypoint,
  setWaypointFlag,
  updateWaypointInContent,
  type WaypointFolder,
} from '@opal/core/waypoint'
import { waypointCandidateForPath } from '@opal/core/waypoint-membership'
import type { App, Plugin, TAbstractFile, TFile, TFolder, Vault } from 'obsidian'
import { sourceEditor, writeNote } from './noteEdit'

const DEBOUNCE_MS = 60
const compareNames = new Intl.Collator('en', { numeric: true }).compare
const NO_CHANGE = new Error('Waypoint is already current.')

function parentPath(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

function basename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

function folderEntry(entry: TAbstractFile): entry is TFolder {
  return 'children' in entry
}

function fileEntry(entry: TAbstractFile): entry is TFile {
  return 'extension' in entry
}

function markdown(path: string) {
  return /\.md$/i.test(path)
}

async function readWaypointFlag(vault: Vault) {
  try {
    const json = await vault.adapter.read(`${vault.configDir}/plugins/waypoint/data.json`)
    const config = JSON.parse(json) as { waypointFlag?: unknown } | null
    if (typeof config?.waypointFlag === 'string') return config.waypointFlag
  } catch {
    // Waypoint is optional. Missing or invalid settings leave the default in place.
  }
}

function ownsWaypoints(app: App) {
  // Obsidian has no public API for checking another community plugin's status.
  const { plugins } = app as App & {
    plugins?: { plugins?: { waypoint?: unknown }; enabledPlugins?: Set<string> }
  }
  return Boolean(plugins?.plugins?.waypoint || plugins?.enabledPlugins?.has('waypoint'))
}

function waypointTree(folder: TFolder, members: ReadonlySet<string>): WaypointFolder {
  const path = folder.isRoot() ? '' : folder.path
  const children: WaypointFolder['children'][number][] = []
  for (const entry of folder.children) {
    if (folderEntry(entry)) {
      if (members.has(entry.path)) {
        // A nested waypoint already indexes this subtree; only its link target is needed.
        const named = `${entry.name}.md`
        const home =
          entry.children.find((child) => fileEntry(child) && child.name === named) ??
          entry.children.find((child) => fileEntry(child) && child.name === 'index.md')
        children.push({
          kind: 'folder',
          path: entry.path,
          name: entry.name,
          children:
            home && fileEntry(home)
              ? [{ kind: 'file', path: home.path, basename: home.basename, ext: 'md' }]
              : [],
        })
      } else {
        children.push(waypointTree(entry, members))
      }
    } else if (fileEntry(entry) && markdown(entry.path)) {
      children.push({ kind: 'file', path: entry.path, basename: entry.basename, ext: 'md' })
    }
  }
  children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
    return (
      compareNames(basename(a.path), basename(b.path)) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    )
  })
  return { kind: 'folder', path, name: folder.name, children }
}

interface ManualUpdate {
  file: TFile
  path: string
  finish: (changed: boolean) => void
}

interface HomepageRename {
  file: TFile
  oldName: string
}

export class NativeWaypoint {
  private readonly members = new Set<string>()
  private readonly inspections = new Set<string>()
  private readonly refreshes = new Set<string>()
  private readonly retry = new Set<string>()
  private readonly renames = new Map<TFolder, HomepageRename>()
  private readonly manual: ManualUpdate[] = []
  private timer?: ReturnType<typeof setTimeout>
  private work?: Promise<void>
  private generation = 0
  private revision = 0
  private ready = false
  private loaded = true
  private active = false
  private enabled = false
  private loading?: PromiseWithResolvers<void>

  constructor(
    private readonly plugin: Plugin,
    enabled: boolean,
  ) {
    this.setEnabled(enabled)
    const { vault, workspace } = plugin.app
    plugin.registerEvent(vault.on('create', (entry) => this.structuralChange(entry)))
    plugin.registerEvent(vault.on('delete', (entry) => this.structuralChange(entry, entry.path)))
    plugin.registerEvent(
      vault.on('rename', (entry, oldPath) => this.structuralChange(entry, oldPath)),
    )
    plugin.registerEvent(
      vault.on('modify', (file) => {
        if (fileEntry(file)) this.contentChange(file)
      }),
    )
    plugin.registerEvent(
      workspace.on('editor-change', (_editor, info) => {
        if (info.file) this.contentChange(info.file)
      }),
    )
    plugin.registerEvent(
      workspace.on('layout-change', () => {
        if (!this.syncOwnership() || !this.retry.size) return
        for (const path of this.retry) {
          this.inspections.add(path)
          this.refreshAncestors(path)
        }
        this.retry.clear()
        this.schedule()
      }),
    )
    plugin.register(() => {
      this.setEnabled(false)
      this.loaded = false
    })
    workspace.onLayoutReady(() => {
      this.ready = true
      this.syncOwnership()
    })
  }

  get markerReady() {
    return this.loading?.promise
  }

  setEnabled(value: boolean): void {
    if (!this.loaded || value === this.enabled) return
    this.enabled = value
    setWaypointFlag('%% Waypoint %%')
    if (value) {
      // Even if Waypoint owns regeneration, Opal still seeds new folder homes.
      const loading = Promise.withResolvers<void>()
      this.loading = loading
      void readWaypointFlag(this.plugin.app.vault).then((flag) => {
        if (this.loading !== loading) return
        if (flag) setWaypointFlag(flag)
        this.loading = undefined
        loading.resolve()
      })
    } else {
      this.loading?.resolve()
      this.loading = undefined
    }
    this.syncOwnership()
  }

  refresh(folder: string): Promise<void> {
    if (!this.syncOwnership()) return Promise.resolve()
    for (let path = folder; ; path = parentPath(path)) {
      this.inspections.add(path)
      this.refreshes.add(path)
      if (!path) break
    }
    return this.flush()
  }

  update(file: TFile): Promise<boolean> {
    if (!this.syncOwnership() || !markdown(file.path)) return Promise.resolve(false)
    const { promise, resolve } = Promise.withResolvers<boolean>()
    this.manual.push({ file, path: file.path, finish: resolve })
    void this.flush()
    return promise
  }

  rebuild(): Promise<void> {
    if (!this.syncOwnership()) return Promise.resolve()
    this.discover()
    return this.flush()
  }

  private syncOwnership(): boolean {
    const active = this.loaded && this.ready && this.enabled && !ownsWaypoints(this.plugin.app)
    if (active === this.active) return active
    this.active = active
    this.generation++
    clearTimeout(this.timer)
    this.timer = undefined
    this.members.clear()
    this.inspections.clear()
    this.refreshes.clear()
    this.retry.clear()
    this.renames.clear()
    for (const update of this.manual.splice(0)) update.finish(false)
    if (active) {
      this.discover()
      this.schedule()
    }
    return active
  }

  private discover() {
    for (const path of this.members) this.inspections.add(path)
    for (const file of this.plugin.app.vault.getMarkdownFiles()) {
      const candidate = waypointCandidateForPath(file.path)
      if (!candidate) continue
      this.inspections.add(candidate.folderPath)
      this.refreshes.add(candidate.folderPath)
    }
  }

  private refreshAncestors(folder: string) {
    for (let path = folder; ; path = parentPath(path)) {
      this.refreshes.add(path)
      if (!path) break
    }
  }

  private contentChange(file: TFile) {
    const candidate = waypointCandidateForPath(file.path)
    if (!candidate || !this.syncOwnership()) return
    this.revision++
    this.inspections.add(candidate.folderPath)
    this.refreshes.add(candidate.folderPath)
    this.schedule()
  }

  private structuralChange(entry: TAbstractFile, oldPath?: string) {
    const { vault } = this.plugin.app
    const isFolder = folderEntry(entry)
    if (
      (!isFolder && !markdown(entry.path) && !(oldPath && markdown(oldPath))) ||
      !this.syncOwnership()
    )
      return
    this.revision++
    if (oldPath !== undefined) this.refreshAncestors(parentPath(oldPath))
    this.refreshAncestors(parentPath(entry.path))

    if (!isFolder) {
      for (const path of [oldPath, entry.path]) {
        const candidate = path === undefined ? null : waypointCandidateForPath(path)
        if (candidate) this.inspections.add(candidate.folderPath)
      }
    } else {
      const present = vault.getFolderByPath(entry.path) === entry
      if (oldPath !== undefined) {
        for (const path of this.members) {
          if (path === oldPath || path.startsWith(`${oldPath}/`)) this.members.delete(path)
        }
        const oldName = `${basename(oldPath)}.md`
        if (present && oldName !== `${entry.name}.md` && !this.renames.has(entry)) {
          const file = vault.getFileByPath(`${entry.path}/${oldName}`)
          if (file) this.renames.set(entry, { file, oldName })
        }
      }
      if (present) this.inspectSubtree(entry)
    }
    this.schedule()
  }

  private inspectSubtree(folder: TFolder) {
    for (const child of folder.children) {
      if (folderEntry(child)) this.inspectSubtree(child)
      else if (waypointCandidateForPath(child.path)) {
        this.inspections.add(folder.path)
        this.refreshes.add(folder.path)
      }
    }
  }

  private schedule() {
    if (this.work) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      void this.flush()
    }, DEBOUNCE_MS)
  }

  private flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    this.work ??= Promise.resolve().then(async () => {
      try {
        while (this.syncOwnership()) {
          if (this.loading) {
            await this.loading.promise
            continue
          }
          const rename = this.renames.entries().next().value
          if (rename) {
            this.renames.delete(rename[0])
            await this.renameHome(...rename)
            continue
          }
          const folder = this.inspections.values().next().value
          if (folder !== undefined) {
            this.inspections.delete(folder)
            await this.inspect(folder, this.generation)
            continue
          }
          const manual = this.manual.shift()
          if (manual) {
            manual.finish(
              await this.write(manual.file, manual.path, this.generation, this.revision),
            )
            continue
          }
          const path = this.refreshes.values().next().value
          if (path === undefined) break
          this.refreshes.delete(path)
          if (!this.members.has(path)) continue
          const file = this.home(path)
          if (!file) continue
          const { generation, revision } = this
          await this.write(file, file.path, generation, revision)
          if (generation === this.generation && revision !== this.revision) this.refreshes.add(path)
        }
      } finally {
        this.work = undefined
      }
    })
    return this.work
  }

  private home(folder: string): TFile | null {
    const { vault } = this.plugin.app
    return folder
      ? (vault.getFileByPath(`${folder}/${basename(folder)}.md`) ??
          vault.getFileByPath(`${folder}/index.md`))
      : vault.getFileByPath('index.md')
  }

  private async read(file: TFile): Promise<string> {
    const { vault, workspace } = this.plugin.app
    const editor = sourceEditor(workspace, file)
    if (editor) return editor.getValue()
    const saved = await vault.cachedRead(file)
    return sourceEditor(workspace, file)?.getValue() ?? saved
  }

  private async inspect(folder: string, generation: number) {
    const file = this.home(folder)
    let marker = false
    if (file) {
      const path = file.path
      try {
        marker = hasWaypoint(await this.read(file))
      } catch {
        if (generation === this.generation) this.retry.add(folder)
        return
      }
      if (
        !this.active ||
        generation !== this.generation ||
        file.path !== path ||
        this.home(folder) !== file ||
        this.inspections.has(folder)
      )
        return
    }
    this.retry.delete(folder)
    if (this.members.has(folder) === marker) return
    if (marker) this.members.add(folder)
    else this.members.delete(folder)
    this.refreshAncestors(folder)
  }

  private async renameHome(folder: TFolder, { file, oldName }: HomepageRename) {
    const { vault, fileManager } = this.plugin.app
    const target = `${folder.path}/${folder.name}.md`
    const existing = vault.getAbstractFileByPath(target)
    if (
      file.path !== `${folder.path}/${oldName}` ||
      file.path === target ||
      vault.getFileByPath(file.path) !== file ||
      vault.getFolderByPath(folder.path) !== folder ||
      (existing && existing !== file) ||
      !this.syncOwnership()
    )
      return
    try {
      await fileManager.renameFile(file, target)
    } catch (error) {
      console.warn('Opal could not rename the folder homepage.', error)
    }
  }

  private async write(
    file: TFile,
    path: string,
    generation: number,
    revision: number,
  ): Promise<boolean> {
    const { vault, workspace } = this.plugin.app
    const folderPath = parentPath(path)
    const available = () =>
      this.active &&
      generation === this.generation &&
      revision === this.revision &&
      !ownsWaypoints(this.plugin.app) &&
      file.path === path &&
      vault.getFileByPath(path) === file
    if (!available()) return false
    const folder = folderPath ? vault.getFolderByPath(folderPath) : vault.getRoot()
    if (!folder) return false
    let list: string | undefined
    const transform = (text: string) => {
      if (!hasWaypoint(text)) return text
      list ??= generateWaypointList(waypointTree(folder, this.members), this.members)
      return updateWaypointInContent(text, list) ?? text
    }
    const editor = () => sourceEditor(workspace, file)
    // Do not call Vault.process at all for a stable note. Obsidian can emit a
    // modify even for a transaction that produces the same text.
    try {
      const before = await this.read(file)
      if (!available()) return false
      const after = transform(before)
      if (after === before) return false
      const update = (text: string) => {
        const next = text === before ? after : transform(text)
        if (next === text) throw NO_CHANGE
        return next
      }
      const open = editor()
      try {
        await writeNote(vault, editor, path, update, { available }, 'opal-waypoint', 'Waypoint')
      } catch (error) {
        if (error === NO_CHANGE || open || !available() || !editor()) throw error
        // The user opened the note while Vault.process was acquiring its lock.
        await writeNote(vault, editor, path, update, { available }, 'opal-waypoint', 'Waypoint')
      }
      return true
    } catch (error) {
      // A newer edit, an opening editor or loss of ownership may have stopped
      // the atomic transaction. Leave ambiguous buffers intact; retry on layout.
      if (error !== NO_CHANGE && available()) this.retry.add(folderPath)
      return false
    }
  }
}
