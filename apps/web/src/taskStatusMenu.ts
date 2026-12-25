import { statusToChar, type TaskStatus } from '@opal/core/tasks'
import {
  getTaskPlanner,
  openTaskEditorAt,
  plannerSettings,
  setTaskMarkerAt,
  setTaskStatusAt,
  toggleTaskAt,
} from './store'
import './taskStatusMenu.css'

export interface TaskStatusMenuTarget {
  path: string
  line: number
  status: TaskStatus
  expectedLine?: string
  marker?: string
}

export function taskStatusMenuTarget(
  path: string,
  line: number,
  status: TaskStatus,
  expectedLine?: string,
  marker?: string,
): TaskStatusMenuTarget {
  return { path, line, status, expectedLine, marker }
}

type TargetResolver = () => TaskStatusMenuTarget | null

const CHOICES: readonly { status: TaskStatus; label: string; icon: string }[] = [
  { status: 'todo', label: 'Empty', icon: '' },
  { status: 'done', label: 'Completed', icon: '✓' },
  { status: 'doing', label: 'Incomplete', icon: '/' },
  { status: 'cancelled', label: 'Cancelled', icon: '✕' },
]

const EDGE_PAD = 8
const HIDE_DELAY_MS = 140
const REMOVE_DELAY_MS = 140

let menuEl: HTMLDivElement | null = null
let activeAnchor: HTMLElement | null = null
let activeResolver: TargetResolver | null = null
let hideTimer: number | undefined
let removeTimer: number | undefined
let positionFrame: number | undefined
let listening = false

function cancelHide(): void {
  if (hideTimer !== undefined) {
    window.clearTimeout(hideTimer)
    hideTimer = undefined
  }
}

function cancelRemove(): void {
  if (removeTimer !== undefined) {
    window.clearTimeout(removeTimer)
    removeTimer = undefined
  }
}

function latestMatchingTarget(target: TaskStatusMenuTarget): TaskStatusMenuTarget | null {
  const latest = activeAnchor?.isConnected ? activeResolver?.() : null
  return latest &&
    latest.path === target.path &&
    latest.line === target.line &&
    latest.status === target.status &&
    latest.marker === target.marker &&
    latest.expectedLine === target.expectedLine
    ? latest
    : null
}

function ensureMenu(): HTMLDivElement {
  if (menuEl) return menuEl
  const el = document.createElement('div')
  el.className = 'task-status-menu'
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', 'Task status')
  el.addEventListener('pointerenter', cancelHide)
  el.addEventListener('pointerleave', scheduleHide)
  el.addEventListener('keydown', onMenuKeyDown)
  menuEl = el
  return el
}

function renderMenu(target: TaskStatusMenuTarget): void {
  const el = ensureMenu()
  el.replaceChildren()
  const instance = getTaskPlanner()
  const statuses = instance ? plannerSettings().statuses : undefined
  const choices = statuses
    ? statuses.map(({ marker, name, status }) => ({
        marker,
        label: name,
        status,
        icon: CHOICES.find((choice) => statusToChar(choice.status) === marker)?.icon ?? marker,
      }))
    : CHOICES.map((choice) => ({ ...choice, marker: statusToChar(choice.status) }))
  const rawMarker = target.marker ?? statusToChar(target.status)
  const displayedMarker =
    rawMarker === 'X' && !statuses?.some(({ marker }) => marker === 'X') ? 'x' : rawMarker
  for (const choice of choices) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'task-status-menu-option'
    button.dataset.status = choice.status
    button.setAttribute('role', 'menuitemradio')
    const selected = choice.marker === displayedMarker
    button.setAttribute('aria-checked', String(selected))
    button.classList.toggle('is-active', selected)
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const latest = latestMatchingTarget(target)
      if (latest && getTaskPlanner() === instance) {
        if (instance)
          void setTaskMarkerAt(latest.path, latest.line, choice.marker, latest.expectedLine)
        else
          void setTaskStatusAt(
            latest.path,
            latest.line,
            choice.status as TaskStatus,
            latest.expectedLine,
          )
      }
      hideTaskStatusMenu()
    })

    const icon = document.createElement('span')
    icon.className = 'task-status-menu-icon'
    icon.textContent = choice.icon
    button.appendChild(icon)

    const label = document.createElement('span')
    label.className = 'task-status-menu-label'
    label.textContent = choice.label
    button.appendChild(label)

    const marker = document.createElement('span')
    marker.className = 'task-status-menu-marker'
    marker.textContent = `[${choice.marker}]`
    button.appendChild(marker)

    el.appendChild(button)
  }
  if (instance) {
    const details = document.createElement('button')
    details.type = 'button'
    details.className = 'task-status-menu-option task-status-menu-edit'
    details.setAttribute('role', 'menuitem')
    details.textContent = 'Edit task…'
    details.addEventListener('click', () => {
      const latest = latestMatchingTarget(target)
      hideTaskStatusMenu()
      if (latest && getTaskPlanner() === instance) {
        openTaskEditorAt(latest.path, latest.line, latest.expectedLine)
      }
    })
    el.appendChild(details)
  }
}

function addGlobalListeners(): void {
  if (listening) return
  listening = true
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', hideTaskStatusMenu)
  document.addEventListener('keydown', onDocumentKeyDown, true)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
}

function removeGlobalListeners(): void {
  if (!listening) return
  listening = false
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', hideTaskStatusMenu)
  document.removeEventListener('keydown', onDocumentKeyDown, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
}

function onScroll(event: Event): void {
  if (!(event.target instanceof Node) || !menuEl?.contains(event.target)) hideTaskStatusMenu()
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !(event.target instanceof Node && menuEl?.contains(event.target)))
    hideTaskStatusMenu()
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (menuEl?.contains(target) || activeAnchor?.contains(target)) return
  hideTaskStatusMenu()
}

function onMenuKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    const anchor = activeAnchor
    anchor?.focus()
    hideTaskStatusMenu()
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
    return
  const buttons = Array.from(menuEl?.querySelectorAll<HTMLButtonElement>('button') ?? [])
  if (!buttons.length) return
  event.preventDefault()
  const current = buttons.findIndex((button) => button === event.target)
  const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (current + step + buttons.length) % buttons.length
  buttons[next]?.focus()
}

function schedulePosition(): void {
  if (positionFrame !== undefined) window.cancelAnimationFrame(positionFrame)
  positionFrame = window.requestAnimationFrame(() => {
    positionFrame = undefined
    positionMenu()
  })
}

function positionMenu(): void {
  const el = menuEl
  const anchor = activeAnchor
  if (!el || !anchor?.isConnected) {
    hideTaskStatusMenu()
    return
  }
  const rect = anchor.getBoundingClientRect()
  const menuRect = el.getBoundingClientRect()
  const spaceBelow = window.innerHeight - rect.bottom
  const placeTop = spaceBelow < menuRect.height + EDGE_PAD && rect.top > menuRect.height + EDGE_PAD
  const rawTop = placeTop ? rect.top - menuRect.height - 7 : rect.bottom + 7
  const rawLeft = rect.left + rect.width / 2 - menuRect.width / 2
  const top = Math.max(EDGE_PAD, Math.min(rawTop, window.innerHeight - menuRect.height - EDGE_PAD))
  const left = Math.max(EDGE_PAD, Math.min(rawLeft, window.innerWidth - menuRect.width - EDGE_PAD))
  el.dataset.placement = placeTop ? 'top' : 'bottom'
  el.style.left = `${Math.round(left)}px`
  el.style.top = `${Math.round(top)}px`
}

function showTaskStatusMenu(anchor: HTMLElement, resolveTarget: TargetResolver): void {
  const target = resolveTarget()
  if (!target) return
  cancelHide()
  cancelRemove()

  if (activeAnchor && activeAnchor !== anchor) activeAnchor.setAttribute('aria-expanded', 'false')
  activeAnchor = anchor
  activeResolver = resolveTarget
  anchor.setAttribute('aria-expanded', 'true')

  const el = ensureMenu()
  renderMenu(target)
  el.classList.remove('is-hiding')
  if (!el.isConnected) document.body.appendChild(el)
  addGlobalListeners()
  schedulePosition()
  window.requestAnimationFrame(() => {
    if (menuEl === el && activeAnchor === anchor) el.classList.add('is-open')
  })
}

function scheduleHide(): void {
  cancelHide()
  hideTimer = window.setTimeout(() => {
    hideTimer = undefined
    const focused = document.activeElement
    if (focused && (menuEl?.contains(focused) || activeAnchor?.contains(focused))) return
    hideTaskStatusMenu()
  }, HIDE_DELAY_MS)
}

export function hideTaskStatusMenu(): void {
  cancelHide()
  cancelRemove()
  if (positionFrame !== undefined) {
    window.cancelAnimationFrame(positionFrame)
    positionFrame = undefined
  }

  activeAnchor?.setAttribute('aria-expanded', 'false')
  activeAnchor = null
  activeResolver = null
  removeGlobalListeners()

  const el = menuEl
  if (!el) return
  el.classList.remove('is-open')
  el.classList.add('is-hiding')
  removeTimer = window.setTimeout(() => {
    removeTimer = undefined
    if (menuEl !== el || el.classList.contains('is-open')) return
    el.remove()
    el.classList.remove('is-hiding')
  }, REMOVE_DELAY_MS)
}

export function attachTaskStatusMenu(
  anchor: HTMLElement,
  target: TaskStatusMenuTarget | TargetResolver,
): () => void {
  const resolveTarget: TargetResolver = typeof target === 'function' ? target : () => target
  anchor.setAttribute('aria-haspopup', 'menu')
  anchor.setAttribute('aria-expanded', 'false')

  const show = (): void => showTaskStatusMenu(anchor, resolveTarget)
  const leave = (event: PointerEvent): void => {
    const next = event.relatedTarget
    if (next instanceof Node && menuEl?.contains(next)) return
    scheduleHide()
  }
  const blur = (event: FocusEvent): void => {
    const next = event.relatedTarget
    if (next instanceof Node && menuEl?.contains(next)) return
    scheduleHide()
  }
  const stop = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
  }
  const openMenu = (event: Event): void => {
    stop(event)
    show()
    window.requestAnimationFrame(() => {
      if (activeAnchor === anchor) menuEl?.querySelector<HTMLButtonElement>('button')?.focus()
    })
  }
  const press = (event: Event): void => {
    if (!getTaskPlanner()) {
      openMenu(event)
      return
    }
    stop(event)
    const latest = resolveTarget()
    hideTaskStatusMenu()
    if (latest) void toggleTaskAt(latest.path, latest.line, latest.expectedLine)
  }
  const keydown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') press(event)
    else if (event.key === 'ArrowDown') openMenu(event)
    else if (event.key === 'Escape') {
      event.preventDefault()
      hideTaskStatusMenu()
    }
  }

  anchor.addEventListener('pointerenter', show)
  anchor.addEventListener('pointerleave', leave)
  anchor.addEventListener('focus', show)
  anchor.addEventListener('blur', blur)
  anchor.addEventListener('pointerdown', stop)
  anchor.addEventListener('click', press)
  anchor.addEventListener('contextmenu', openMenu)
  anchor.addEventListener('keydown', keydown)

  return () => {
    anchor.removeEventListener('pointerenter', show)
    anchor.removeEventListener('pointerleave', leave)
    anchor.removeEventListener('focus', show)
    anchor.removeEventListener('blur', blur)
    anchor.removeEventListener('pointerdown', stop)
    anchor.removeEventListener('click', press)
    anchor.removeEventListener('contextmenu', openMenu)
    anchor.removeEventListener('keydown', keydown)
    if (activeAnchor === anchor) hideTaskStatusMenu()
  }
}
