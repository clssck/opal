import { debounce } from '@solid-primitives/scheduled'
import {
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  ChevronUp,
  Equal,
  Link2,
  ListTree,
  SlidersHorizontal,
  Tags,
  Target,
} from 'lucide-solid'
import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs'
import { parseMarkdown } from '../metadata/parse'
import type { TaskItem, TaskPriority } from '../metadata/types'
import {
  activeDocument,
  activePath,
  getMetadata,
  localToday,
  openFile,
  type RightTab,
  setOverlay,
  setRightTab,
  setTaskStatusAt,
  state,
} from '../store'
import { focusGroups } from '../tasks'
import './RightSidebar.css'

type Tab = RightTab | 'properties' | 'focus'

const TABS: { id: Tab; label: string; icon: typeof Link2 }[] = [
  { id: 'backlinks', label: 'Links', icon: Link2 },
  { id: 'outline', label: 'Outline', icon: ListTree },
  { id: 'tags', label: 'Tags', icon: Tags },
  { id: 'properties', label: 'Properties', icon: SlidersHorizontal },
  { id: 'focus', label: 'Focus', icon: Target },
]

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  highest: 'Highest',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  lowest: 'Lowest',
  none: '',
}

const PRIORITY_ICONS: Partial<Record<TaskPriority, typeof ChevronUp>> = {
  highest: ChevronsUp,
  high: ChevronUp,
  medium: Equal,
  low: ChevronDown,
  lowest: ChevronsDown,
}

// Locale formatters built once. The Focus panel only ever formats relative to
// "today", so these are stateless and shared across rows.
const RTF = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long' })
const WEEKDAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'long' })

export const RightSidebar: Component = () => {
  // 'properties' and 'focus' aren't part of the store's RightTab union, so the
  // active tab is held locally. The three core tabs still round-trip through the
  // store (so an external setRightTab and the "reveal sidebar" side effect keep
  // working); this effect mirrors store -> local for that case.
  const [tab, setTab] = createSignal<Tab>(state.ui.rightTab)
  createEffect(() => setTab(state.ui.rightTab))

  const select = (id: Tab): void => {
    setTab(id)
    if (id !== 'properties' && id !== 'focus') setRightTab(id)
  }

  const [docContent, setSidebarDocContent] = createSignal(activeDocument()?.content ?? '')
  const pushSidebarContent = debounce((content: string) => setSidebarDocContent(content), 300)
  let lastSidebarPath = activeDocument()?.path

  createEffect(() => {
    const doc = activeDocument()
    const content = doc?.content ?? ''
    if (doc?.path !== lastSidebarPath) {
      lastSidebarPath = doc?.path
      pushSidebarContent.clear()
      setSidebarDocContent(content)
    } else {
      pushSidebarContent(content)
    }
  })
  onCleanup(() => pushSidebarContent.clear())

  // One parse of the debounced live doc feeds both Outline and Properties.
  const meta = createMemo(() => {
    const doc = activeDocument()
    return doc ? parseMarkdown(doc.path, docContent()) : null
  })
  const headings = createMemo(() => meta()?.headings ?? [])
  const properties = createMemo(() => {
    const fm = meta()?.frontmatter
    return fm ? Object.entries(fm) : []
  })

  const [backlinks, { mutate: cacheBacklinks }] = createResource(
    () => (tab() === 'backlinks' ? { path: activePath(), v: state.indexVersion } : null),
    async (s) => (s.path ? ((await getMetadata()?.backlinks(s.path)) ?? []) : []),
  )
  const [tags, { mutate: cacheTags }] = createResource(
    () => (tab() === 'tags' ? state.indexVersion : null),
    async () => (await getMetadata()?.tags()) ?? [],
  )

  const today = localToday()
  const [tasks, { mutate: cacheTasks }] = createResource(
    () => (tab() === 'focus' ? state.indexVersion : null),
    async () => (await getMetadata()?.tasks()) ?? [],
  )

  // Warm inactive metadata tabs once after initial indexing. Their normal
  // resources remain visibility-keyed, so later autosaves refresh only the
  // panel the user is actually looking at.
  createEffect(
    on(
      () => state.index.done,
      (done) => {
        if (!done) return
        const metadata = getMetadata()
        if (!metadata) return
        const active = tab()
        const path = activePath()
        void Promise.all([
          active === 'backlinks'
            ? Promise.resolve(null)
            : path
              ? metadata.backlinks(path)
              : Promise.resolve([]),
          active === 'tags' ? Promise.resolve(null) : metadata.tags(),
          active === 'focus' ? Promise.resolve(null) : metadata.tasks(),
        ])
          .then(([nextBacklinks, nextTags, nextTasks]) => {
            if (nextBacklinks && tab() !== 'backlinks' && activePath() === path)
              cacheBacklinks(nextBacklinks)
            if (nextTags && tab() !== 'tags') cacheTags(nextTags)
            if (nextTasks && tab() !== 'focus') cacheTasks(nextTasks)
          })
          .catch(() => undefined)
      },
    ),
  )
  const groups = createMemo(() => focusGroups(tasks() ?? [], today))
  const [focusFilter, setFocusFilter] = createSignal<'today' | 'overdue' | 'unplanned'>('today')
  const selectedTasks = createMemo(() => {
    const g = groups()
    if (focusFilter() === 'today') return [...g.today, ...g.upcoming]
    if (focusFilter() === 'overdue') return g.overdue
    return g.unplanned
  })
  const dateHeading = createMemo(() => {
    const [y, m, d] = today.split('-').map(Number)
    const date = new Date(y, m - 1, d)
    return `${y}, ${MONTH_FMT.format(date)} ${d} - ${WEEKDAY_FMT.format(date)}`
  })

  const searchTag = (name: string): void => {
    setOverlay('search', true)
    // Defer one frame so a freshly-mounted SearchPanel has attached its listener.
    requestAnimationFrame(() =>
      window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } })),
    )
  }

  return (
    <div class="rsb">
      <div class="rsb-tabs">
        <Tabs value={tab()} onChange={(v) => select(v as Tab)}>
          <TabsList class="w-full">
            <For each={TABS}>
              {(t) => (
                <TabsTrigger
                  value={t.id}
                  class="min-w-0 flex-1 px-1"
                  aria-label={t.label}
                  title={t.label}
                >
                  <Dynamic component={t.icon} size={16} />
                </TabsTrigger>
              )}
            </For>
          </TabsList>
        </Tabs>
      </div>

      <div class="rsb-body">
        <Show when={tab() === 'backlinks'}>
          <Show
            when={backlinks.latest !== undefined || !backlinks.loading}
            fallback={<p class="rsb-empty">Loading…</p>}
          >
            <For each={backlinks() ?? []} fallback={<p class="rsb-empty">No backlinks</p>}>
              {(b) => (
                <button type="button" class="rsb-item" onClick={() => void openFile(b.from)}>
                  <div class="rsb-item-title">{b.title}</div>
                  <For each={b.contexts}>{(c) => <div class="rsb-ctx">{c.text}</div>}</For>
                </button>
              )}
            </For>
          </Show>
        </Show>

        <Show when={tab() === 'outline'}>
          <For each={headings()} fallback={<p class="rsb-empty">No headings</p>}>
            {(h) => (
              <button
                type="button"
                class="rsb-h"
                classList={{ [`rsb-h-${h.level}`]: true }}
                style={{ 'padding-left': `${(h.level - 1) * 14 + 10}px` }}
                title={h.text}
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent('opal:scroll-to-line', {
                      detail: {
                        line: h.line,
                        path: activePath() ?? undefined,
                        groupId: state.activePaneId,
                      },
                    }),
                  )
                }
              >
                {h.text}
              </button>
            )}
          </For>
        </Show>

        <Show when={tab() === 'tags'}>
          <Show
            when={tags.latest !== undefined || !tags.loading}
            fallback={<p class="rsb-empty">Loading…</p>}
          >
            <For each={tags() ?? []} fallback={<p class="rsb-empty">No tags</p>}>
              {(t) => (
                <button
                  type="button"
                  class="rsb-tag"
                  title={`Search #${t.tag}`}
                  onClick={() => searchTag(t.tag)}
                >
                  <span class="rsb-tag-name">#{t.tag}</span>
                  <span class="rsb-count">{t.count}</span>
                </button>
              )}
            </For>
          </Show>
        </Show>

        <Show when={tab() === 'properties'}>
          <For each={properties()} fallback={<p class="rsb-empty">No properties</p>}>
            {([key, value]) => (
              <div class="rsb-prop">
                <div class="rsb-prop-key">{key}</div>
                <div class="rsb-prop-val">
                  <PropValue value={value} />
                </div>
              </div>
            )}
          </For>
        </Show>

        <Show when={tab() === 'focus'}>
          <div class="focus">
            <div class="focus-head">
              <h3 class="focus-title">Focus On Today</h3>
              <div class="focus-date">{dateHeading()}</div>
            </div>

            <div class="focus-cards">
              <FocusCard
                n={groups().today.length + groups().upcoming.length}
                label="Todo"
                active={focusFilter() === 'today'}
                onClick={() => setFocusFilter('today')}
              />
              <FocusCard
                n={groups().overdue.length}
                label="Overdue"
                alert={groups().overdue.length > 0}
                active={focusFilter() === 'overdue'}
                onClick={() => setFocusFilter('overdue')}
              />
              <FocusCard
                n={groups().unplanned.length}
                label="Unplanned"
                active={focusFilter() === 'unplanned'}
                onClick={() => setFocusFilter('unplanned')}
              />
            </div>

            <Show when={tasks() !== undefined} fallback={<p class="rsb-empty">Loading…</p>}>
              <For each={selectedTasks()} fallback={<p class="rsb-empty">Nothing here.</p>}>
                {(task) => <FocusRow task={task} today={today} />}
              </For>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}

const FocusCard: Component<{
  n: number
  label: string
  alert?: boolean
  active?: boolean
  onClick?: () => void
}> = (props) => (
  <button
    type="button"
    class="focus-card"
    classList={{ alert: props.alert ?? false, active: props.active ?? false }}
    onClick={() => props.onClick?.()}
  >
    <div class="focus-card-n">{props.n}</div>
    <div class="focus-card-l">{props.label}</div>
  </button>
)

const FocusRow: Component<{ task: TaskItem; today: string }> = (props) => (
  <div class="focus-task">
    <input
      type="checkbox"
      class="focus-cb"
      checked={false}
      aria-label={`Complete: ${props.task.text}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void setTaskStatusAt(props.task.path, props.task.line, 'done')
      }}
    />
    <button
      type="button"
      class="focus-task-body"
      onClick={() => {
        // Capture the target pane at click time: openFile lands in it, and the
        // deferred scroll stays bound to it even if the active pane changes before
        // the frame fires (two split panes can show the same task path).
        const groupId = state.activePaneId
        void openFile(props.task.path, { groupId }).then((opened) => {
          if (!opened) return
          requestAnimationFrame(() => {
            if (activePath(groupId) !== props.task.path) return
            window.dispatchEvent(
              new CustomEvent('opal:scroll-to-line', {
                detail: { line: props.task.line, path: props.task.path, groupId },
              }),
            )
          })
        })
      }}
    >
      <div class="focus-task-top">
        <Show when={PRIORITY_ICONS[props.task.priority]}>
          {(icon) => (
            <span
              class="focus-prio-icon"
              classList={{ [`prio-${props.task.priority}`]: true }}
              title={`Priority: ${PRIORITY_LABELS[props.task.priority]}`}
            >
              <Dynamic component={icon()} size={14} />
            </span>
          )}
        </Show>
        <span class="focus-task-text" title={props.task.text}>
          {props.task.text}
        </span>
        <Show when={props.task.due ?? props.task.scheduled}>
          {(when) => (
            <span class="focus-due" title={when()}>
              {relativeDue(when(), props.today)}
            </span>
          )}
        </Show>
      </div>
      <div class="focus-task-meta">
        <span class="focus-crumb">{breadcrumb(props.task.path)}</span>
      </div>
    </button>
  </div>
)

// "in 3 days" / "today" / "2 months ago". Both args are local YYYY-MM-DD; the
// diff is computed in UTC to dodge DST drift, then bucketed into the widest unit.
function relativeDue(due: string, today: string): string {
  const [ay, am, ad] = due.split('-').map(Number)
  const [by, bm, bd] = today.split('-').map(Number)
  const days = Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86_400_000)
  if (Math.abs(days) < 31) return RTF.format(days, 'day')
  const months = Math.round(days / 30)
  if (Math.abs(months) < 12) return RTF.format(months, 'month')
  return RTF.format(Math.round(days / 365), 'year')
}

// "Folder › Note" (or just "Note" at the vault root), from a task's file path.
function breadcrumb(path: string): string {
  const parts = path.split('/')
  const note = parts[parts.length - 1].replace(/\.md$/i, '')
  return parts.length > 1 ? `${parts[parts.length - 2]} › ${note}` : note
}

// Renders a frontmatter value: arrays as chips, objects as compact JSON,
// everything else as plain text.
const PropValue: Component<{ value: unknown }> = (props) => {
  const asArray = createMemo<unknown[] | null>(() =>
    Array.isArray(props.value) ? props.value : null,
  )
  return (
    <Show
      when={asArray()}
      fallback={
        <Show
          when={isPlainObject(props.value)}
          fallback={<span class="rsb-prop-scalar">{scalarText(props.value)}</span>}
        >
          <code class="rsb-prop-code">{JSON.stringify(props.value)}</code>
        </Show>
      }
    >
      {(arr) => (
        <div class="rsb-prop-chips">
          <For each={arr()} fallback={<span class="rsb-prop-scalar">—</span>}>
            {(item) => <span class="rsb-chip">{scalarText(item)}</span>}
          </For>
        </div>
      )}
    </Show>
  )
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date)
}

function scalarText(v: unknown): string {
  if (v === null || v === undefined) return '—'
  // YAML dates (e.g. `created: 2026-06-24`) parse to Date — show them as-written.
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? String(v) : v.toISOString().slice(0, 10)
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}
