import {
  type DvCell,
  type DvLink,
  type DvResult,
  type DvTaskBullet,
  type DvTaskPart,
  type DvTaskResult,
  isDvExternal,
  isDvLink,
  isDvProgress,
} from '@opal/core/dataview'
import { createCalendar } from '@opal/core/dataview/calendar'
import { embeddedNoteText } from '@opal/core/dataview/embed'
import { makeFragment } from '@opal/dom'
import { type App, Keymap, Notice, parseLinktext, resolveSubpath, type TFile } from 'obsidian'

const imageExtension = /^(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i

function appendLink(parent: HTMLElement, link: DvLink, line?: number) {
  const anchor = parent.createEl('a', { cls: 'internal-link', text: link.label, href: '#' })
  anchor.dataset.href = link.target
  anchor.dataset.target = link.target
  anchor.dataset.path = link.path
  if (link.embed) anchor.classList.add('opal-dataview-embed')
  if (line !== undefined) anchor.dataset.line = String(line)
}

interface NoteEmbed {
  anchor: HTMLAnchorElement
  file: TFile
}

const pendingEmbeds = new WeakMap<HTMLElement, NoteEmbed[]>()

export function cancelDataviewEmbeds(host: HTMLElement) {
  pendingEmbeds.delete(host)
}

// Resolve before comparing render signatures, but only read notes for a mounted
// result. The index deliberately does not retain the full text of every note.
export function prepareDataviewEmbeds(app: App, root: HTMLElement, origin: string) {
  let notes: NoteEmbed[] | undefined
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a.opal-dataview-embed')) {
    const path = anchor.dataset.path!
    const file = path
      ? ((path.toLowerCase().endsWith('.md') ? app.vault.getFileByPath(path) : undefined) ??
        app.metadataCache.getFirstLinkpathDest(path, origin) ??
        app.vault.getFileByPath(path))
      : app.vault.getFileByPath(origin)
    if (!file) continue
    anchor.dataset.path = file.path
    if (imageExtension.test(file.extension)) {
      const label = anchor.textContent || file.name
      const size = /^([1-9]\d*)(?:x([1-9]\d*))?$/.exec(label)
      anchor.empty()
      const image = anchor.createEl('img', {
        attr: { alt: size ? file.name : label, loading: 'lazy', decoding: 'async' },
      })
      if (size) {
        image.setAttribute('width', size[1])
        if (size[2]) image.setAttribute('height', size[2])
      }
      image.src = app.vault.getResourcePath(file)
    } else if (file.extension.toLowerCase() === 'md') {
      anchor.dataset.revision = `${file.stat.mtime}:${file.stat.size}`
      const wrapper = makeFragment(root.ownerDocument).createSpan('opal-dataview-note-embed')
      anchor.replaceWith(wrapper)
      wrapper.append(anchor)
      notes ??= []
      notes.push({ anchor, file })
    }
  }
  return notes
}

export async function mountDataviewEmbeds(app: App, host: HTMLElement, notes: NoteEmbed[]) {
  pendingEmbeds.set(host, notes)
  const current = () => pendingEmbeds.get(host) === notes
  try {
    for (const { anchor, file } of notes) {
      if (!current() || !host.contains(anchor)) return
      const text = await app.vault.cachedRead(file).catch(() => undefined)
      if (!current() || !host.contains(anchor)) return
      if (
        text === undefined ||
        file.path !== anchor.dataset.path ||
        app.vault.getFileByPath(file.path) !== file ||
        `${file.stat.mtime}:${file.stat.size}` !== anchor.dataset.revision
      )
        continue
      const body = embeddedNoteText(text, anchor.dataset.target!)
      if (body) {
        // Text only: never invoke MarkdownRenderer, even for an apparently safe note.
        const preview = makeFragment(host.ownerDocument).createSpan({
          cls: 'opal-dataview-embed-body',
          text: body,
        })
        anchor.after(preview)
      }
    }
  } finally {
    if (current()) cancelDataviewEmbeds(host)
  }
}

export function openDataviewLink(app: App, root: HTMLElement, event: MouseEvent) {
  if (event.button !== 0 && event.button !== 1) return
  const targetElement = event.target as Element | null
  const anchor = targetElement?.closest('a')
    ? targetElement.closest<HTMLAnchorElement>('a.internal-link[data-path][data-target]')
    : targetElement
        ?.closest('.opal-dataview-task-text')
        ?.parentElement?.querySelector<HTMLAnchorElement>(':scope > a[data-line]')
  if (!anchor || !root.contains(anchor)) return
  event.preventDefault()
  event.stopPropagation()
  const path = anchor.dataset.path!
  const file =
    app.vault.getFileByPath(path) ??
    (anchor.dataset.line === undefined
      ? app.metadataCache.getFirstLinkpathDest(path, app.workspace.getActiveFile()?.path ?? '')
      : null)
  if (!file) return
  const { subpath } = parseLinktext(anchor.dataset.target!)
  const cache =
    subpath && file.extension.toLowerCase() === 'md' ? app.metadataCache.getFileCache(file) : null
  const line =
    anchor.dataset.line === undefined
      ? cache
        ? resolveSubpath(cache, subpath)?.start.line
        : undefined
      : Number(anchor.dataset.line)
  const leaf = app.workspace.getLeaf(event.button === 1 || Keymap.isModEvent(event))
  void leaf
    .openFile(file, line === undefined ? undefined : { eState: { line } })
    .catch(() => new Notice(`Could not open ${file.path}.`))
}

// Data from a note is only ever rendered as text, validated URLs or DOM-built controls.
export function appendDataviewCell(parent: HTMLElement, value: unknown, inline = false): void {
  if (value == null) {
    parent.createSpan({ cls: 'opal-dataview-null', text: '–' })
  } else if (isDvLink(value)) {
    appendLink(parent, value)
  } else if (isDvExternal(value)) {
    // Use the canonical URL, not a string that may be reparsed relative to Obsidian.
    let url: URL
    try {
      url = new URL(value.url)
    } catch {
      parent.append(value.label)
      return
    }
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      parent.append(value.label)
      return
    }
    parent.createEl('a', {
      cls: 'external-link',
      text: value.label,
      href: url.href,
      attr: { target: '_blank', rel: 'noopener noreferrer' },
    })
  } else if (isDvProgress(value)) {
    const label = `${value.value} / ${value.max}`
    const progress = parent.createEl('progress', { text: label, attr: { 'aria-label': label } })
    progress.max = value.max
    progress.value = value.value
  } else if (Array.isArray(value)) {
    if (inline || !value.length) {
      if (!value.length) parent.append('[]')
      value.forEach((item, index) => {
        if (index) parent.append(', ')
        appendDataviewCell(parent, item, true)
      })
    } else {
      const list = parent.createEl('ul', { cls: 'opal-dataview-cell-list' })
      for (const item of value) appendDataviewCell(list.createEl('li'), item)
    }
  } else if (typeof value === 'object') {
    parent.append('{ ')
    Object.entries(value).forEach(([key, item], index) => {
      if (index) parent.append(', ')
      parent.createSpan({ cls: 'opal-dataview-object-key', text: `${key}: ` })
      appendDataviewCell(parent, item, true)
    })
    parent.append(' }')
  } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    parent.append(String(value))
  }
}

type ToggleTask = (task: DvTaskResult['task'], checked: boolean) => Promise<boolean>

export type TaskControls = Map<string, HTMLInputElement>

function appendTaskParts(parent: HTMLElement, parts: readonly DvTaskPart[]) {
  for (const part of parts) {
    if (typeof part === 'string') parent.append(part)
    else if ('tag' in part) appendTaskParts(parent.createEl(part.tag), part.children)
    else appendDataviewCell(parent, part, true)
  }
}

function renderTask(
  list: HTMLElement,
  entry: DvTaskResult | DvTaskBullet,
  controls: TaskControls,
  toggle: ToggleTask,
) {
  const item = list.createEl('li')
  if ('task' in entry) {
    item.addClass('opal-dataview-task')
    renderCheckbox(item, entry, controls, toggle)
  } else if (entry.parts) appendTaskParts(item, entry.parts)
  else item.textContent = entry.text
  if (entry.children?.length) {
    const sublist = item.createEl('ul', { cls: 'opal-dataview-tasks' })
    for (const child of entry.children) renderTask(sublist, child, controls, toggle)
  }
}

function renderCheckbox(
  item: HTMLElement,
  { task, page, parts }: DvTaskResult,
  controls: TaskControls,
  toggle: ToggleTask,
) {
  const row = item.createDiv({ cls: 'opal-dataview-task-row' })
  const box = row.createEl('input', { type: 'checkbox' })
  const text = row.createSpan({
    cls: 'opal-dataview-task-text',
    attr: { 'data-status': task.status },
  })
  if (parts) appendTaskParts(text, parts)
  else text.textContent = task.text
  const setStatus = (checked: boolean, status: DvTaskResult['task']['status']) => {
    box.checked = checked
    text.dataset.status = status
  }
  box.setAttribute('aria-label', task.text || `Task on line ${task.line + 1}`)
  let snapshot = task
  let saving = false
  setStatus(task.checked, task.status)
  const key = JSON.stringify([task.path, task.line])
  box.dataset.opalDvTask = key
  controls.set(key, box)
  box.addEventListener('change', (event) => {
    event.stopPropagation()
    const next = box.checked
    setStatus(snapshot.checked, snapshot.status)
    if (saving || !event.isTrusted) return
    saving = true
    box.setAttribute('aria-disabled', 'true')
    void toggle(snapshot, next)
      .then((markerOnly) => {
        // A planner edit can insert another occurrence or remove the row.
        // Let the shared index publish the actual next source revision.
        if (!markerOnly) return
        snapshot = {
          ...snapshot,
          checked: next,
          status: next ? 'done' : 'todo',
          marker: next ? 'x' : ' ',
        }
        setStatus(snapshot.checked, snapshot.status)
      })
      .catch(
        (error: unknown) =>
          new Notice(
            error instanceof Error
              ? `Dataview: ${error.message}`
              : 'Dataview: Could not update task.',
          ),
      )
      .finally(() => {
        saving = false
        box.removeAttribute('aria-disabled')
      })
  })
  appendLink(row, page, task.line)
}

function sameGroup(a: DvCell, b: DvCell): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      JSON.stringify(a) === JSON.stringify(b))
  )
}

function renderTasks(
  root: HTMLElement,
  tasks: readonly DvTaskResult[],
  controls: TaskControls,
  toggle: ToggleTask,
) {
  const groups = [{ el: root, key: null as DvCell, list: undefined as HTMLElement | undefined }]
  for (const result of tasks) {
    const keys = result.groups ?? []
    let shared = 0
    while (
      shared < keys.length &&
      shared + 1 < groups.length &&
      sameGroup(keys[shared], groups[shared + 1].key)
    )
      shared++
    groups.length = shared + 1
    for (let i = shared; i < keys.length; i++) {
      const group = groups[i].el.createDiv({ cls: 'opal-dataview-task-group' })
      const title = group.createDiv({ cls: 'opal-dataview-task-group-label' })
      appendDataviewCell(title, keys[i], true)
      groups.push({ el: group, key: keys[i], list: undefined })
    }
    const group = groups[keys.length]
    group.list ??= group.el.createEl('ul', { cls: 'opal-dataview-tasks' })
    renderTask(group.list, result, controls, toggle)
  }
}

export function renderDataviewResult(
  root: HTMLElement,
  result: DvResult,
  controls: TaskControls,
  toggle: ToggleTask,
) {
  if (result.kind === 'calendar') {
    root.append(createCalendar(root.ownerDocument, result.entries))
  } else if (result.kind === 'table' && result.rows.length) {
    const table = root.createEl('table', { cls: 'opal-dataview-table' })
    const head = table.createTHead().insertRow()
    for (const header of result.headers)
      head.createEl('th', { text: header, attr: { scope: 'col' } })
    const body = table.createTBody()
    for (const values of result.rows) {
      const row = body.insertRow()
      for (const value of values) {
        const cell = row.insertCell()
        if (value !== null) appendDataviewCell(cell, value)
      }
    }
  } else if (result.kind === 'list' && result.items.length) {
    const list = root.createEl('ul')
    result.items.forEach((value, index) => {
      const item = list.createEl('li')
      const id = result.ids?.[index]
      if (id !== undefined) {
        appendDataviewCell(item, id, true)
        if (value !== null) item.append(': ')
      }
      if (value !== null || id === undefined) appendDataviewCell(item, value, true)
    })
  } else if (result.kind === 'task' && result.tasks.length) {
    renderTasks(root, result.tasks, controls, toggle)
  } else root.createEl('p', { cls: 'opal-dataview-status', text: 'No matching results.' })
}
