import { type Component, createMemo, Match, Switch } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { state } from '../store'
import type { TAbstractFile } from '../types'
import type { IconTheme } from './types'

// Resolves the active icon theme for one tree entry and renders it: an inlined
// SVG for loaded asset themes or a lucide glyph for synchronous/fallback themes.
// Explorer owns the one async theme load for the selected theme; each row stays a
// synchronous render against the current cached/fallback theme.
export const FileIcon: Component<{
  entry: TAbstractFile
  expanded: boolean
  theme: IconTheme
}> = (props) => {
  const resolved = createMemo(() => {
    const e = props.entry
    return props.theme.resolve({
      kind: e.kind,
      name: e.name,
      ext: e.kind === 'file' ? e.ext.toLowerCase() : '',
      expanded: props.expanded,
      flavor: state.flavor,
    })
  })
  const svg = createMemo(() => {
    const r = resolved()
    return r.kind === 'svg' ? r : undefined
  })
  const lucide = createMemo(() => {
    const r = resolved()
    return r.kind === 'lucide' ? r : undefined
  })

  return (
    <Switch>
      <Match when={svg()}>
        {(r) => <span class="ex-icon ex-icon-svg" aria-hidden="true" innerHTML={r().markup} />}
      </Match>
      <Match when={lucide()}>
        {(r) => (
          <Dynamic
            component={r().icon}
            size={15}
            class={`ex-icon tone-${r().tone}`}
            aria-hidden="true"
          />
        )}
      </Match>
    </Switch>
  )
}
