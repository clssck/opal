import { localDay } from '@opal/core/planner/model'
import {
  focusGroups,
  relativeDue,
  taskBreadcrumb,
  type TaskItem,
  type TaskPriority,
} from '@opal/core/tasks'
import {
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  Equal,
  LinkHorizontal as Link2,
  ListTree,
  SlidersHorizontal,
  Tags,
  Target,
} from '~/icons/lucide'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  type ParentComponent,
  Show,
  untrack,
} from 'solid-js'
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs'
import { parseMarkdown } from '../metadata/parse'
import type { Backlink, Heading, TagCount } from '../metadata/types'
import {
  activePath,
  completeFocusTask,
  getMetadata,
  openFile,
  openTaskSource,
  plannerSnapshot,
  type RightTab,
  setOverlay,
  setRightTab,
  state,
} from '../store'
import { createDebouncedDocument } from './debouncedDocument'
import './RightSidebar.css'

type AsyncTab = Extract<RightTab, 'backlinks' | 'tags' | 'focus'>
const NO_MOUNTED_TABS: ReadonlySet<AsyncTab> = new Set()

function isAsyncTab(tab: RightTab): tab is AsyncTab {
  return tab === 'backlinks' || tab === 'tags' || tab === 'focus'
}
function sameBacklinks(previous: readonly Backlink[], next: readonly Backlink[]): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    const before = previous[i]
    const after = next[i]
    if (
      before.from !== after.from ||
      before.title !== after.title ||
      before.contexts.length !== after.contexts.length
    )
      return false
    for (let j = 0; j < before.contexts.length; j++) {
      if (
        before.contexts[j].line !== after.contexts[j].line ||
        before.contexts[j].text !== after.contexts[j].text
      )
        return false
    }
  }
  return true
}

function sameTags(previous: readonly TagCount[], next: readonly TagCount[]): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    if (previous[i].tag !== next[i].tag || previous[i].count !== next[i].count) return false
  }
  return true
}

function sameTasks(previous: readonly TaskItem[], next: readonly TaskItem[]): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    const before = previous[i]
    const after = next[i]
    if (
      before.path !== after.path ||
      before.line !== after.line ||
      before.checked !== after.checked ||
      before.status !== after.status ||
      before.text !== after.text ||
      before.raw !== after.raw ||
      before.marker !== after.marker ||
      before.due !== after.due ||
      before.done !== after.done ||
      before.scheduled !== after.scheduled ||
      before.start !== after.start ||
      before.created !== after.created ||
      before.recurring !== after.recurring ||
      before.priority !== after.priority ||
      before.tags.length !== after.tags.length
    )
      return false
    for (let j = 0; j < before.tags.length; j++) {
      if (before.tags[j] !== after.tags[j]) return false
    }
  }
  return true
}

function sameHeadings(previous: readonly Heading[], next: readonly Heading[]): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    const before = previous[i]
    const after = next[i]
    if (
      before.level !== after.level ||
      before.text !== after.text ||
      before.line !== after.line ||
      before.slug !== after.slug
    )
      return false
  }
  return true
}

// Deep equality for parsed frontmatter values (scalars, Dates, arrays, plain objects).
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, i) => sameValue(item, b[i]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    return keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  }
  return false
}

type PropertyEntry = [string, unknown]

function sameProperties(
  previous: readonly PropertyEntry[],
  next: readonly PropertyEntry[],
): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    if (previous[i][0] !== next[i][0] || !sameValue(previous[i][1], next[i][1])) return false
  }
  return true
}

const TABS: { id: RightTab; label: string; icon: typeof Link2 }[] = [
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
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long' })
const WEEKDAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'long' })

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/
const WIKILINK = /!?\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g

// Backlink contexts are raw source lines. Show them the way the linking note
// reads: no list/task markers, and wikilinks as their alias, else the note name
// (last path segment), else the heading of a same-note link like [[#Setup]].
function readableContext(line: string): string {
  return line
    .replace(LIST_MARKER, '')
    .replace(
      WIKILINK,
      (_, target: string, heading: string | undefined, alias: string | undefined) =>
        alias || target.slice(target.lastIndexOf('/') + 1) || heading || '',
    )
}

// Only the visible panel fetches on index changes. Keep its last answer during
// refreshes and ignore responses after the source changes or the sidebar closes.
// One request is in flight at a time: index changes that land meanwhile collapse
// into a single follow-up for the newest key, so a busy worker never queues
// answers nobody will display, and reselecting a key already being fetched
// reuses that request.
function createSidebarQuery<Key, Row>(
  source: () => Key | null,
  query: (key: Key) => Promise<Row[]> | Row[] | undefined,
  equalRows: (previous: Row[], next: Row[]) => boolean,
  equalKey: (previous: Key, next: Key) => boolean = Object.is,
) {
  // Undefined is loading; null is a failed query, never an empty result.
  const [rows, setRows] = createSignal<Row[] | null>()
  let snapshot: { key: Key; value: Row[] } | undefined
  let loading = false
  let target: Key | null = null
  onCleanup(() => {
    target = null
  })

  const apply = (key: Key, next: Row[]): void => {
    const value = snapshot && equalRows(snapshot.value, next) ? snapshot.value : next
    snapshot = { key, value }
    setRows(value)
  }

  const fetchKey = (key: Key): void => {
    const request = query(key)
    if (!request) {
      // Metadata is not ready yet: still loading, not a failure.
      setRows(undefined)
      return
    }
    if (Array.isArray(request)) {
      apply(key, request)
      return
    }

    loading = true
    const settle = (fresh?: Row[]): void => {
      loading = false
      if (target === null) return
      if (equalKey(key, target)) {
        if (fresh) apply(key, fresh)
        else setRows(null)
      } else if (!snapshot || !equalKey(snapshot.key, target)) {
        fetchKey(target)
      }
    }
    void request.then(settle, () => settle())
  }

  createEffect(source, (key) => {
    target = key
    if (key === null) return
    if (snapshot && equalKey(snapshot.key, key)) {
      setRows(snapshot.value)
      return
    }
    if (untrack(rows) === null) setRows(undefined)
    if (!loading) fetchKey(key)
  })
  return { rows, apply }
}

const SIDEBAR_TABS_ID = 'right-sidebar-tabs'

const SidebarPanel: ParentComponent<{ id: RightTab; activeTab: RightTab }> = (props) => (
  <div
    class={props.id === 'focus' ? 'focus' : 'rsb-panel'}
    role='tabpanel'
    id={`${SIDEBAR_TABS_ID}-panel-${props.id}`}
    aria-labelledby={`${SIDEBAR_TABS_ID}-trigger-${props.id}`}
    tabindex={0}
    hidden={props.activeTab !== props.id}
  >
    {props.children}
  </div>
)

export const RightSidebar: Component = () => {
  const [tab, setTab] = createSignal<RightTab>(() => state.ui.rightTab)
  const mountedAsyncTabs = createMemo<ReadonlySet<AsyncTab>>((prev) => {
    const mounted = prev ?? NO_MOUNTED_TABS
    const id = tab()
    return isAsyncTab(id) && !mounted.has(id) ? new Set(mounted).add(id) : mounted
  })

  const select = (id: RightTab): void => {
    setTab(id)
    setRightTab(id)
  }

  const { path: docPath, content: docContent } = createDebouncedDocument()

  // One parse of the debounced live doc feeds both Outline and Properties. It runs
  // only while one of those tabs is shown (docContent isn't even tracked
  // otherwise); switching to one parses the current debounced content.
  const needsMeta = createMemo(() => tab() === 'outline' || tab() === 'properties')
  const meta = createMemo(() => {
    if (!needsMeta()) return null
    const path = docPath()
    return path ? parseMarkdown(path, docContent()) : null
  })
  // Structural equality keeps the rendered rows when a reparse yields the same data.
  const headings = createMemo<readonly Heading[]>(() => meta()?.headings ?? [], {
    equals: sameHeadings,
  })
  const properties = createMemo<readonly PropertyEntry[]>(
    () => {
      const fm = meta()?.frontmatter
      return fm ? Object.entries(fm) : []
    },
    { equals: sameProperties },
  )

  const path = createMemo(() => activePath())
  const { rows: backlinks, apply: applyBacklinks } = createSidebarQuery(
    () => (tab() === 'backlinks' ? ([path(), state.indexVersion] as const) : null),
    ([notePath]) => (notePath ? getMetadata()?.backlinks(notePath) : []),
    sameBacklinks,
    ([beforePath, beforeVersion], [afterPath, afterVersion]) =>
      beforePath === afterPath && beforeVersion === afterVersion,
  )
  const { rows: tags, apply: applyTags } = createSidebarQuery(
    () => (tab() === 'tags' ? state.indexVersion : null),
    () => getMetadata()?.tags(),
    sameTags,
  )
  const { rows: legacyTasks, apply: applyTasks } = createSidebarQuery(
    () => (tab() === 'focus' && !state.settings.modules.tasks ? state.indexVersion : null),
    () =>
      getMetadata()
        ?.tasks()
        .then((items) => items.filter(({ marker }) => !marker || /^[ xX/-]$/.test(marker))),
    sameTasks,
  )
  const planned = () => (state.settings.modules.tasks ? plannerSnapshot() : undefined)
  const tasks = () => (state.settings.modules.tasks ? planned()?.tasks : legacyTasks())

  // Warm inactive metadata tabs once after initial indexing. Later autosaves
  // query only the visible panel, and identical results keep their signal identity.
  createEffect(
    () =>
      state.index.done
        ? untrack(() => ({ active: tab(), notePath: path(), version: state.indexVersion }))
        : null,
    (snapshot) => {
      if (!snapshot) return
      const metadata = getMetadata()
      if (!metadata) return
      const { active, notePath, version } = snapshot
      let current = true
      void Promise.all([
        active === 'backlinks' ? null : notePath ? metadata.backlinks(notePath) : [],
        active === 'tags' ? null : metadata.tags(),
        active === 'focus' || state.settings.modules.tasks
          ? null
          : metadata
              .tasks()
              .then((items) => items.filter(({ marker }) => !marker || /^[ xX/-]$/.test(marker))),
      ]).then(
        ([nextBacklinks, nextTags, nextTasks]) => {
          if (!current || state.indexVersion !== version) return
          if (nextBacklinks && tab() !== 'backlinks' && path() === notePath)
            applyBacklinks([notePath, version], nextBacklinks)
          if (nextTags && tab() !== 'tags') applyTags(version, nextTags)
          if (nextTasks && tab() !== 'focus') applyTasks(version, nextTasks)
        },
        () => {
          // A warmup failure doesn't affect the foreground panel's query.
        },
      )
      return () => {
        current = false
      }
    },
  )
  const today = () => planned()?.today ?? localDay()
  const groups = createMemo(() => focusGroups(tasks() ?? [], today()))
  const [focusFilter, setFocusFilter] = createSignal<
    'today' | 'upcoming' | 'overdue' | 'unplanned'
  >('today')
  const selectedTasks = createMemo(() => groups()[focusFilter()])
  const emptyTasks = {
    today: 'No tasks for today. Check Upcoming or schedule a task for today.',
    upcoming: 'No upcoming tasks. Give a task a future due date.',
    overdue: 'No overdue tasks. Check Today for your next task.',
    unplanned: 'No unplanned tasks. Add a checkbox without a date in a note.',
  }
  const dateHeading = createMemo(() => {
    const [y, m, d] = today().split('-').map(Number)
    const date = new Date(y, m - 1, d)
    return `${y}, ${MONTH_FMT.format(date)} ${d} - ${WEEKDAY_FMT.format(date)}`
  })

  const searchTag = (name: string): void => {
    setOverlay('search', true)
    // Defer one frame so a freshly-mounted SearchPanel has attached its listener.
    window.requestAnimationFrame(() =>
      window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } })),
    )
  }

  return (
    <div class='rsb'>
      <div class='rsb-tabs'>
        <Tabs
          id={SIDEBAR_TABS_ID}
          value={tab()}
          onValueChange={({ value }) => select(value as RightTab)}
        >
          <TabsList class='w-full' aria-label='Right sidebar'>
            {TABS.map(({ id, label, icon: Icon }) => (
              <TabsTrigger value={id} class='min-w-0 flex-1 px-1' aria-label={label} title={label}>
                <Icon size={16} />
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div class='rsb-body'>
        <SidebarPanel id='backlinks' activeTab={tab()}>
          <Show when={mountedAsyncTabs().has('backlinks')}>
            <Show when={backlinks() !== undefined} fallback={<p class='rsb-empty'>Loading…</p>}>
              <For
                each={backlinks() ?? []}
                fallback={
                  <p class='rsb-empty'>
                    {!path()
                      ? 'Open a note to see its backlinks.'
                      : backlinks() === null
                        ? 'Could not load backlinks. Reopen Links to retry.'
                        : 'No backlinks. Link to this note from another note using [[double brackets]].'}
                  </p>
                }
              >
                {(b) => (
                  <button type='button' class='rsb-item' onClick={() => void openFile(b.from)}>
                    <div class='rsb-item-title'>{b.title}</div>
                    <For each={b.contexts}>
                      {(c) => <div class='rsb-ctx'>{readableContext(c.text)}</div>}
                    </For>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </SidebarPanel>

        <SidebarPanel id='outline' activeTab={tab()}>
          <Show when={tab() === 'outline'}>
            <For
              each={headings()}
              fallback={
                <p class='rsb-empty'>
                  {docPath()
                    ? 'No headings. Start a line with # and a space to add a heading.'
                    : 'Open a note to see its outline.'}
                </p>
              }
            >
              {(h) => (
                <button
                  type='button'
                  class={['rsb-h', `rsb-h-${h.level}`]}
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
        </SidebarPanel>

        <SidebarPanel id='tags' activeTab={tab()}>
          <Show when={mountedAsyncTabs().has('tags')}>
            <Show when={tags() !== undefined} fallback={<p class='rsb-empty'>Loading…</p>}>
              <For
                each={tags() ?? []}
                fallback={
                  <p class='rsb-empty'>
                    {tags() === null
                      ? 'Could not load tags. Reopen Tags to retry.'
                      : 'No tags. Type #project in a note to create a tag.'}
                  </p>
                }
              >
                {(t) => (
                  <button
                    type='button'
                    class='rsb-tag'
                    title={`Search #${t.tag}`}
                    onClick={() => searchTag(t.tag)}
                  >
                    <span class='rsb-tag-name'>#{t.tag}</span>
                    <span class='rsb-count'>{t.count}</span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </SidebarPanel>

        <SidebarPanel id='properties' activeTab={tab()}>
          <Show when={tab() === 'properties'}>
            <For
              each={properties()}
              fallback={
                <p class='rsb-empty'>
                  {docPath()
                    ? 'No properties. Add a field like status: draft between two --- lines at the top of this note.'
                    : 'Open a note to see its properties.'}
                </p>
              }
            >
              {([key, value]) => (
                <div class='rsb-prop'>
                  <div class='rsb-prop-key'>{key}</div>
                  <div class='rsb-prop-val'>
                    <PropValue value={value} />
                  </div>
                </div>
              )}
            </For>
          </Show>
        </SidebarPanel>

        <SidebarPanel id='focus' activeTab={tab()}>
          <Show when={mountedAsyncTabs().has('focus')}>
            <div class='focus-head'>
              <h3 class='focus-title'>Focus On Today</h3>
              <div class='focus-date'>{dateHeading()}</div>
              <Show when={state.settings.modules.tasks}>
                <button
                  type='button'
                  class='focus-planner'
                  onClick={() => setOverlay('planner', true)}
                >
                  Open Tasks &amp; Calendar
                </button>
              </Show>
            </div>

            <div class='focus-cards'>
              <FocusCard
                n={groups().today.length}
                label='Today'
                active={focusFilter() === 'today'}
                onClick={() => setFocusFilter('today')}
              />
              <FocusCard
                n={groups().upcoming.length}
                label='Upcoming'
                active={focusFilter() === 'upcoming'}
                onClick={() => setFocusFilter('upcoming')}
              />
              <FocusCard
                n={groups().overdue.length}
                label='Overdue'
                alert={groups().overdue.length > 0}
                active={focusFilter() === 'overdue'}
                onClick={() => setFocusFilter('overdue')}
              />
              <FocusCard
                n={groups().unplanned.length}
                label='Unplanned'
                active={focusFilter() === 'unplanned'}
                onClick={() => setFocusFilter('unplanned')}
              />
            </div>

            <Show when={!planned()?.error} fallback={<p class='rsb-empty'>{planned()?.error}</p>}>
              <Show when={tasks() !== undefined} fallback={<p class='rsb-empty'>Loading…</p>}>
                <For
                  each={selectedTasks()}
                  fallback={
                    <p class='rsb-empty'>
                      {tasks() === null
                        ? 'Could not load tasks. Reopen Focus to retry.'
                        : emptyTasks[focusFilter()]}
                    </p>
                  }
                >
                  {(task) => <FocusRow task={task} today={today()} />}
                </For>
              </Show>
            </Show>
          </Show>
        </SidebarPanel>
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
    type='button'
    class={['focus-card', { alert: props.alert, active: props.active }]}
    aria-pressed={props.active ? 'true' : 'false'}
    onClick={() => props.onClick?.()}
  >
    <div class='focus-card-n'>{String(props.n)}</div>
    <div class='focus-card-l'>{props.label}</div>
  </button>
)

const FocusRow: Component<{ task: TaskItem; today: string }> = (props) => (
  <div class='focus-task'>
    <input
      type='checkbox'
      class='focus-cb'
      checked={false}
      aria-label={`Complete: ${props.task.text}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void completeFocusTask(props.task)
      }}
    />
    <button type='button' class='focus-task-body' onClick={() => openTaskSource(props.task)}>
      <div class='focus-task-top'>
        <Show when={PRIORITY_ICONS[props.task.priority]} keyed>
          {(Icon) => (
            <span
              class={['focus-prio-icon', `prio-${props.task.priority}`]}
              title={`Priority: ${PRIORITY_LABELS[props.task.priority]}`}
            >
              <Icon size={14} />
            </span>
          )}
        </Show>
        <span class='focus-task-text' title={props.task.text}>
          {props.task.text}
        </span>
      </div>
      <div class='focus-task-meta'>
        <span class='focus-crumb'>{taskBreadcrumb(props.task.path)}</span>
      </div>
      <Show when={props.task.due || props.task.scheduled || props.task.start}>
        <div class='focus-dates'>
          <Show when={props.task.due}>
            {(when) => <span title={`Due ${when()}`}>Due {relativeDue(when(), props.today)}</span>}
          </Show>
          <Show when={props.task.scheduled}>
            {(when) => (
              <span title={`Scheduled ${when()}`}>
                Scheduled {relativeDue(when(), props.today)}
              </span>
            )}
          </Show>
          <Show when={props.task.start}>
            {(when) => (
              <span title={`Start ${when()}`}>Start {relativeDue(when(), props.today)}</span>
            )}
          </Show>
        </div>
      </Show>
    </button>
  </div>
)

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
          fallback={<span class='rsb-prop-scalar'>{scalarText(props.value)}</span>}
        >
          <code class='rsb-prop-code'>{JSON.stringify(props.value)}</code>
        </Show>
      }
    >
      {(arr) => (
        <div class='rsb-prop-chips'>
          <For each={arr()} fallback={<span class='rsb-prop-scalar'>—</span>}>
            {(item) => <span class='rsb-chip'>{scalarText(item)}</span>}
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
