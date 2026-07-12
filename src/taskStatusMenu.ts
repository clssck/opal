import type { TaskStatus } from './metadata/types'
import { setTaskStatusAt } from './store'
import { statusToChar } from './tasks'
import './taskStatusMenu.css'

export interface TaskStatusMenuTarget {
  path: string
  line: number
  status: TaskStatus
}

export function taskStatusMenuTarget(
  path: string,
  line: number,
  status: TaskStatus,
): TaskStatusMenuTarget {
  return { path, line, status }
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

function markerLabel(status: TaskStatus): string {
  return `[${statusToChar(status)}]`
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
  for (const choice of CHOICES) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'task-status-menu-option'
    button.dataset.status = choice.status
    button.setAttribute('role', 'menuitemradio')
    button.setAttribute('aria-checked', String(choice.status === target.status))
    button.classList.toggle('is-active', choice.status === target.status)
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const latest = activeResolver?.() ?? target
      if (latest) void setTaskStatusAt(latest.path, latest.line, choice.status)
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
    marker.textContent = markerLabel(choice.status)
    button.appendChild(marker)

    el.appendChild(button)
  }
}

function addGlobalListeners(): void {
  if (listening) return
  listening = true
  window.addEventListener('scroll', hideTaskStatusMenu, true)
  window.addEventListener('resize', hideTaskStatusMenu)
  document.addEventListener('keydown', onDocumentKeyDown, true)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
}

function removeGlobalListeners(): void {
  if (!listening) return
  listening = false
  window.removeEventListener('scroll', hideTaskStatusMenu, true)
  window.removeEventListener('resize', hideTaskStatusMenu)
  document.removeEventListener('keydown', onDocumentKeyDown, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') hideTaskStatusMenu()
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
    hideTaskStatusMenu()
    anchor?.focus()
  }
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
  requestAnimationFrame(() => {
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
  const press = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
    show()
  }
  const keydown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      show()
      requestAnimationFrame(() => {
        const first = menuEl?.querySelector<HTMLButtonElement>('.task-status-menu-option')
        first?.focus()
      })
    } else if (event.key === 'Escape') {
      event.preventDefault()
      hideTaskStatusMenu()
    }
  }

  anchor.addEventListener('pointerenter', show)
  anchor.addEventListener('pointerleave', leave)
  anchor.addEventListener('focus', show)
  anchor.addEventListener('blur', blur)
  anchor.addEventListener('pointerdown', press)
  anchor.addEventListener('click', press)
  anchor.addEventListener('keydown', keydown)

  return () => {
    anchor.removeEventListener('pointerenter', show)
    anchor.removeEventListener('pointerleave', leave)
    anchor.removeEventListener('focus', show)
    anchor.removeEventListener('blur', blur)
    anchor.removeEventListener('pointerdown', press)
    anchor.removeEventListener('click', press)
    anchor.removeEventListener('keydown', keydown)
    if (activeAnchor === anchor) hideTaskStatusMenu()
  }
}
