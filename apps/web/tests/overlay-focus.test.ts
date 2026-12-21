import { beforeEach, describe, expect, it } from 'vitest'
import {
  createOverlayFocusTracker,
  type OverlayFocusEnv,
  type OverlayFocusTracker,
} from '../src/components/ui/overlayFocus'

interface FakeFocusDom {
  env: OverlayFocusEnv<string>
  focus: (id: string | null) => void
  flush: () => void
  pending: () => number
  restored: string[]
}

// A synchronous fake DOM/timer surface. Deferred callbacks are queued and run
// only on an explicit flush(), so tests can reproduce the exact interleavings of
// exclusive overlay transitions (close then synchronously re-open before the
// deferred restore fires). "Elements" are plain string ids.
function makeEnv(): FakeFocusDom {
  let active: string | null = null
  const restored: string[] = []
  const queue = new Map<number, () => void>()
  let nextHandle = 1
  const env: OverlayFocusEnv<string> = {
    activeElement: () => active,
    restore: (el) => restored.push(el ?? '<none>'),
    defer: (fn) => {
      const handle = nextHandle++
      queue.set(handle, fn)
      return handle
    },
    cancelDefer: (handle) => {
      queue.delete(handle)
    },
  }
  return {
    env,
    focus: (id) => {
      active = id
    },
    flush: () => {
      for (const [handle, fn] of [...queue]) {
        queue.delete(handle)
        fn()
      }
    },
    pending: () => queue.size,
    restored,
  }
}

describe('overlay focus tracker', () => {
  let dom: FakeFocusDom
  let tracker: OverlayFocusTracker<string>

  beforeEach(() => {
    dom = makeEnv()
    tracker = createOverlayFocusTracker(dom.env)
  })

  it('restores the pre-overlay origin after close', () => {
    dom.focus('editor')
    tracker.enter()
    dom.focus('palette-input') // focus moved into the overlay
    tracker.exit()
    expect(dom.restored).toEqual([]) // deferred, not yet run
    dom.flush()
    expect(dom.restored).toEqual(['editor'])
  })

  it('preserves the original origin across an exclusive overlay->overlay hand-off', () => {
    dom.focus('editor')
    tracker.enter() // palette opens; origin = editor
    dom.focus('palette-input')
    tracker.exit() // palette closes; restore deferred
    dom.focus(null) // palette input removed -> activeElement is body/none
    tracker.enter() // create dialog opens synchronously, before the deferred restore
    dom.focus('name-input')
    tracker.exit() // create dialog closes
    dom.flush()
    // The original editor origin is restored, not the intermediate body/input.
    expect(dom.restored).toEqual(['editor'])
  })

  it.each(['before', 'after'])('hands focus to a command destination %s palette close', (when) => {
    dom.focus('topbar')
    tracker.enter()
    dom.focus('palette-input')
    if (when === 'after') tracker.exit()
    expect(tracker.prefer('editor')).toBe('topbar')
    if (when === 'before') tracker.exit()
    dom.flush()
    expect(dom.restored).toEqual(['editor'])
    expect(tracker.prefer('settings')).toBeNull()
    dom.focus('sidebar')
    tracker.enter()
    tracker.exit()
    dom.flush()
    expect(dom.restored).toEqual(['editor', 'sidebar'])
  })

  it('does not restore while another overlay is still open (nesting)', () => {
    dom.focus('editor')
    tracker.enter() // count 1, origin = editor
    tracker.enter() // count 2 (nested); origin unchanged
    tracker.exit() // count 1
    dom.flush()
    expect(dom.restored).toEqual([]) // still one overlay open
    tracker.exit() // count 0
    dom.flush()
    expect(dom.restored).toEqual(['editor'])
  })

  it('captures a fresh origin for each new chain and leaves nothing pending', () => {
    dom.focus('editor')
    tracker.enter()
    tracker.exit()
    dom.flush()
    expect(dom.restored).toEqual(['editor'])
    expect(dom.pending()).toBe(0)

    dom.focus('topbar')
    tracker.enter()
    tracker.exit()
    dom.flush()
    expect(dom.restored).toEqual(['editor', 'topbar'])
    expect(dom.pending()).toBe(0)
  })
})
