import { Maximize2, X } from 'lucide-solid'
import {
  type Component,
  createEffect,
  createResource,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js'
import type { GraphData } from '../metadata/types'
import { closeOverlays, getMetadata, openFile, state } from '../store'
import { PALETTES, type Palette } from '../theme/catppuccin'
import './GraphView.css'

const TAU = Math.PI * 2

// Spatial-hash neighbour cells visited per node, in the same order as the
// original nested -1..1 sweep so force accumulation stays bit-identical.
const NEIGHBOR_OFFSETS: [number, number][] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 0],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
]

// Shared empty bucket so a missing neighbour cell iterates zero times without
// a per-frame allocation or an extra guard branch in the hot repulsion loop.
const NO_NEIGHBORS: number[] = []
const MAX_NODE_RADIUS = 22
const PICK_RADIUS_PADDING = 4
// Cell size exceeds the maximum padded pick radius, so every possible hit is in
// the pointer bucket or one of its immediate neighbours.
const HIT_TEST_CELL = 32
const SPATIAL_HASH_OFFSET = 0x8000
const SPATIAL_HASH_MASK = 0xffff

function bucketKey(gx: number, gy: number): number {
  const x = (gx + SPATIAL_HASH_OFFSET) & SPATIAL_HASH_MASK
  const y = (gy + SPATIAL_HASH_OFFSET) & SPATIAL_HASH_MASK
  return ((x << 16) | y) >>> 0
}

interface SimNode {
  id: string
  title: string
  degree: number
  x: number
  y: number
  vx: number
  vy: number
}

// Radius grows with link count but is capped so hubs don't dominate. Used by
// the renderer (circle + label offset) and hit-testing, so it stays a function.
function nodeRadius(degree: number): number {
  return Math.min(MAX_NODE_RADIUS, 4 + Math.sqrt(degree) * 2.4)
}

function withAlpha(hex: string, a: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${a})`
}

export const GraphView: Component = () => {
  const [graph] = createResource(
    () => state.indexVersion,
    async () => (await getMetadata()?.graph()) ?? { nodes: [], edges: [] },
  )

  let canvas: HTMLCanvasElement | undefined
  let ctx: CanvasRenderingContext2D | null = null
  let ro: ResizeObserver | undefined

  let nodes: SimNode[] = []
  let edges: [number, number][] = []
  let hitBuckets = new Map<number, number[]>()
  let hitIndexDirty = true

  let raf = 0
  let running = false
  let alpha = 0
  let dpr = 1
  let reduce = false
  let resizeRaf = 0
  let drawRaf = 0
  let hoverRaf = 0
  let hoverX = 0
  let hoverY = 0
  let pausedForVisibility = false
  let canvasRect: DOMRectReadOnly | null = null

  const initialPalette = PALETTES[state.flavor]
  let cachedFlavor = state.flavor
  let edgeStrokeStyle = withAlpha(initialPalette.overlay0, 0.22)
  let focusStrokeStyle = withAlpha(initialPalette.text, 0.9)
  let mutedLabelStyle = withAlpha(initialPalette.text, 0.82)

  let labelScale = Number.NaN
  let labelFont = ''
  let focusLabelFont = ''

  let listeners: AbortController | undefined

  // Camera in CSS pixels: world point (wx,wy) -> screen offset + wx*scale.
  let scale = 1
  let offsetX = 0
  let offsetY = 0
  let userMoved = false

  let pressNode: SimNode | null = null
  let dragNode: SimNode | null = null
  let hoverNode: SimNode | null = null
  let panning = false
  let didDrag = false
  let downX = 0
  let downY = 0
  let lastX = 0
  let lastY = 0

  function cacheAlphaColors(pal: Palette): void {
    edgeStrokeStyle = withAlpha(pal.overlay0, 0.22)
    focusStrokeStyle = withAlpha(pal.text, 0.9)
    mutedLabelStyle = withAlpha(pal.text, 0.82)
  }

  function updateLabelFonts(): void {
    if (labelScale === scale) return
    labelScale = scale
    labelFont = `${11 / scale}px ui-sans-serif, system-ui, sans-serif`
    focusLabelFont = `${12 / scale}px ui-sans-serif, system-ui, sans-serif`
  }

  function refreshCanvasRect(): void {
    canvasRect = canvas?.getBoundingClientRect() ?? null
  }

  function currentCanvasRect(): DOMRectReadOnly | null {
    if (!canvasRect) refreshCanvasRect()
    return canvasRect
  }

  function runScheduledResize(): void {
    resizeRaf = 0
    resize()
  }

  function scheduleResize(): void {
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(runScheduledResize)
  }

  function runScheduledDraw(): void {
    drawRaf = 0
    if (running) return
    draw()
  }

  function scheduleDraw(): void {
    if (running || drawRaf) return
    drawRaf = requestAnimationFrame(runScheduledDraw)
  }

  function runScheduledHover(): void {
    hoverRaf = 0
    if (!canvas || pressNode || panning) return
    updateHover(canvas, hoverX, hoverY)
  }

  function scheduleHover(sx: number, sy: number): void {
    hoverX = sx
    hoverY = sy
    if (hoverRaf) return
    hoverRaf = requestAnimationFrame(runScheduledHover)
  }

  function cancelScheduledHover(): void {
    if (!hoverRaf) return
    cancelAnimationFrame(hoverRaf)
    hoverRaf = 0
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      if (running) {
        cancelAnimationFrame(raf)
        raf = 0
        pausedForVisibility = true
      }
      return
    }
    if (!pausedForVisibility) return
    pausedForVisibility = false
    if (running && !reduce) raf = requestAnimationFrame(frame)
  }

  function buildSim(data: GraphData): void {
    const n = Math.max(1, data.nodes.length)
    nodes = data.nodes.map((node, i) => {
      const angle = (i / n) * TAU
      const radius = 80 + ((i * 37) % 140)
      return {
        id: node.id,
        title: node.title,
        degree: node.degree,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
      }
    })
    const indexOf = new Map<string, number>()
    nodes.forEach((node, i) => {
      indexOf.set(node.id, i)
    })
    edges = []
    for (const e of data.edges) {
      const s = indexOf.get(e.source)
      const t = indexOf.get(e.target)
      if (s !== undefined && t !== undefined && s !== t) edges.push([s, t])
    }
    invalidateHitIndex()
  }

  function tick(): void {
    const n = nodes.length
    if (n === 0) return
    const repulse = 1400 * alpha
    const springLen = 64
    const springK = 0.04 * alpha
    const gravity = 0.02 * alpha
    const damping = 0.86
    const cell = 96

    const buckets = buildBuckets(cell)
    applyRepulsion(buckets, repulse, cell)
    applySprings(springLen, springK)
    applyGravity(gravity, damping)
    invalidateHitIndex()
  }

  // Bucket nodes into a spatial hash so repulsion stays ~linear on big vaults.
  function buildBuckets(cell: number): Map<number, number[]> {
    const buckets = new Map<number, number[]>()
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const key = bucketKey(Math.floor(node.x / cell), Math.floor(node.y / cell))
      const arr = buckets.get(key)
      if (arr) arr.push(i)
      else buckets.set(key, [i])
    }
    return buckets
  }

  function invalidateHitIndex(): void {
    hitIndexDirty = true
  }

  function currentHitBuckets(): Map<number, number[]> {
    if (!hitIndexDirty) return hitBuckets
    const buckets = new Map<number, number[]>()
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const key = bucketKey(Math.floor(node.x / HIT_TEST_CELL), Math.floor(node.y / HIT_TEST_CELL))
      const arr = buckets.get(key)
      if (arr) arr.push(i)
      else buckets.set(key, [i])
    }
    hitBuckets = buckets
    hitIndexDirty = false
    return hitBuckets
  }

  function applyRepulsion(buckets: Map<number, number[]>, repulse: number, cell: number): void {
    const n = nodes.length
    for (let i = 0; i < n; i++) {
      const a = nodes[i]
      const gx = Math.floor(a.x / cell)
      const gy = Math.floor(a.y / cell)
      for (const [ox, oy] of NEIGHBOR_OFFSETS) {
        const arr = buckets.get(bucketKey(gx + ox, gy + oy)) ?? NO_NEIGHBORS
        for (const j of arr) {
          if (j <= i) continue
          const b = nodes[j]
          let dx = a.x - b.x
          let dy = a.y - b.y
          let d2 = dx * dx + dy * dy
          if (d2 < 0.01) {
            dx = (i - j) * 0.1 + 0.05
            dy = 0.05
            d2 = dx * dx + dy * dy
          }
          const dist = Math.sqrt(d2)
          const force = repulse / d2
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          a.vx += fx
          a.vy += fy
          b.vx -= fx
          b.vy -= fy
        }
      }
    }
  }

  // Springs pull linked notes toward a rest length.
  function applySprings(springLen: number, springK: number): void {
    for (const [s, t] of edges) {
      const a = nodes[s]
      const b = nodes[t]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
      const f = ((dist - springLen) / dist) * springK
      const fx = dx * f
      const fy = dy * f
      a.vx += fx
      a.vy += fy
      b.vx -= fx
      b.vy -= fy
    }
  }

  // Centre gravity + integrate with damping.
  function applyGravity(gravity: number, damping: number): void {
    const n = nodes.length
    for (let i = 0; i < n; i++) {
      const node = nodes[i]
      if (node === dragNode) {
        node.vx = 0
        node.vy = 0
        continue
      }
      node.vx = (node.vx - node.x * gravity) * damping
      node.vy = (node.vy - node.y * gravity) * damping
      node.x += node.vx
      node.y += node.vy
    }
  }

  function draw(): void {
    if (!ctx || !canvas) return
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    const flavor = state.flavor
    const pal = PALETTES[flavor]
    if (flavor !== cachedFlavor) {
      cachedFlavor = flavor
      cacheAlphaColors(pal)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.translate(offsetX, offsetY)
    ctx.scale(scale, scale)

    drawEdges(ctx)
    drawNodes(ctx, pal)
    drawLabels(ctx, pal)
  }

  function drawEdges(c: CanvasRenderingContext2D): void {
    c.lineWidth = 1 / scale
    c.strokeStyle = edgeStrokeStyle
    c.beginPath()
    for (const [s, t] of edges) {
      const a = nodes[s]
      const b = nodes[t]
      c.moveTo(a.x, a.y)
      c.lineTo(b.x, b.y)
    }
    c.stroke()
  }

  function drawNodes(c: CanvasRenderingContext2D, pal: Palette): void {
    const activeFile = state.activeFile

    drawNodeGroup(c, pal.blue, (node) => node.id !== activeFile && node !== hoverNode)
    if (drawNodeGroup(c, pal.mauve, (node) => node === hoverNode && node.id !== activeFile)) {
      strokeFocusedNodes(c)
    }
    if (drawNodeGroup(c, pal.peach, (node) => node.id === activeFile)) {
      strokeFocusedNodes(c)
    }
  }

  function drawNodeGroup(
    c: CanvasRenderingContext2D,
    fillStyle: string,
    shouldDraw: (node: SimNode) => boolean,
  ): boolean {
    c.fillStyle = fillStyle
    c.beginPath()
    let hasNodes = false
    for (const node of nodes) {
      if (!shouldDraw(node)) continue
      const r = nodeRadius(node.degree)
      c.moveTo(node.x + r, node.y)
      c.arc(node.x, node.y, r, 0, TAU)
      hasNodes = true
    }
    if (hasNodes) c.fill()
    return hasNodes
  }

  function strokeFocusedNodes(c: CanvasRenderingContext2D): void {
    c.lineWidth = 2 / scale
    c.strokeStyle = focusStrokeStyle
    c.stroke()
  }

  // Labels only where they stay legible: focus nodes always, hubs when zoomed,
  // everything on a small graph. Keeps a 10k-node view uncluttered and cheap.
  function drawLabels(c: CanvasRenderingContext2D, pal: Palette): void {
    const labelAll = nodes.length <= 140
    const activeFile = state.activeFile
    updateLabelFonts()
    c.textAlign = 'center'
    c.textBaseline = 'top'
    c.font = labelFont
    for (const node of nodes) {
      const focus = node === hoverNode || node.id === activeFile
      if (!focus && !(labelAll || (scale > 0.85 && node.degree >= 3))) continue
      if (focus) {
        c.fillStyle = pal.text
        c.font = focusLabelFont
      } else {
        c.fillStyle = mutedLabelStyle
      }
      c.fillText(node.title, node.x, node.y + nodeRadius(node.degree) + 3 / scale)
      if (focus) c.font = labelFont
    }
  }

  function frame(): void {
    if (document.hidden) {
      raf = 0
      pausedForVisibility = true
      return
    }
    tick()
    draw()
    alpha *= 0.985
    if (alpha > 0.02 || dragNode) {
      raf = requestAnimationFrame(frame)
    } else {
      raf = 0
      running = false
      pausedForVisibility = false
      if (!userMoved) {
        fit()
        draw()
      }
    }
  }

  function start(): void {
    if (running || reduce) return
    running = true
    if (document.hidden) {
      pausedForVisibility = true
      return
    }
    raf = requestAnimationFrame(frame)
  }

  function reheat(): void {
    if (reduce) {
      scheduleDraw()
      return
    }
    alpha = Math.max(alpha, 0.6)
    start()
  }

  function fit(): void {
    if (!canvas) return
    const w = canvas.clientWidth || 1
    const h = canvas.clientHeight || 1
    if (nodes.length === 0) {
      scale = 1
      offsetX = w / 2
      offsetY = h / 2
      return
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const node of nodes) {
      const r = nodeRadius(node.degree)
      minX = Math.min(minX, node.x - r)
      minY = Math.min(minY, node.y - r)
      maxX = Math.max(maxX, node.x + r)
      maxY = Math.max(maxY, node.y + r)
    }
    const gw = Math.max(1, maxX - minX)
    const gh = Math.max(1, maxY - minY)
    const pad = 72
    scale = Math.min(2.4, Math.max(0.15, Math.min((w - pad) / gw, (h - pad) / gh)))
    offsetX = w / 2 - ((minX + maxX) / 2) * scale
    offsetY = h / 2 - ((minY + maxY) / 2) * scale
  }

  function pick(sx: number, sy: number): SimNode | null {
    const wx = (sx - offsetX) / scale
    const wy = (sy - offsetY) / scale
    const gx = Math.floor(wx / HIT_TEST_CELL)
    const gy = Math.floor(wy / HIT_TEST_CELL)
    const buckets = currentHitBuckets()
    let best: SimNode | null = null
    let bestD = Infinity
    for (const [ox, oy] of NEIGHBOR_OFFSETS) {
      const arr = buckets.get(bucketKey(gx + ox, gy + oy)) ?? NO_NEIGHBORS
      for (const i of arr) {
        const node = nodes[i]
        const r = nodeRadius(node.degree) + PICK_RADIUS_PADDING
        const dx = node.x - wx
        const dy = node.y - wy
        const d2 = dx * dx + dy * dy
        if (d2 <= r * r && d2 < bestD) {
          bestD = d2
          best = node
        }
      }
    }
    return best
  }

  function onPointerDown(e: PointerEvent): void {
    if (!canvas) return
    cancelScheduledHover()
    canvas.setPointerCapture(e.pointerId)
    const rect = currentCanvasRect()
    if (!rect) return
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    downX = sx
    downY = sy
    lastX = sx
    lastY = sy
    didDrag = false
    const hit = pick(sx, sy)
    if (hit) {
      pressNode = hit
      panning = false
    } else {
      panning = true
      canvas.style.cursor = 'grabbing'
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (!canvas) return
    const rect = currentCanvasRect()
    if (!rect) return
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    if (pressNode || panning) {
      dragOrPan(sx, sy)
      return
    }
    scheduleHover(sx, sy)
  }

  function dragOrPan(sx: number, sy: number): void {
    if (!didDrag && Math.hypot(sx - downX, sy - downY) > 4) {
      didDrag = true
      userMoved = true
    }
    if (didDrag && pressNode) {
      dragNode = pressNode
      dragNode.x = (sx - offsetX) / scale
      dragNode.y = (sy - offsetY) / scale
      dragNode.vx = 0
      dragNode.vy = 0
      invalidateHitIndex()
      reheat()
    } else if (didDrag && panning) {
      offsetX += sx - lastX
      offsetY += sy - lastY
      scheduleDraw()
    }
    lastX = sx
    lastY = sy
  }

  function updateHover(c: HTMLCanvasElement, sx: number, sy: number): void {
    const hit = pick(sx, sy)
    if (hit !== hoverNode) {
      hoverNode = hit
      c.style.cursor = hit ? 'pointer' : 'grab'
      scheduleDraw()
    }
  }

  function onPointerUp(e: PointerEvent): void {
    if (canvas) {
      canvas.releasePointerCapture(e.pointerId)
      canvas.style.cursor = hoverNode ? 'pointer' : 'grab'
    }
    // A press with no real drag is a click — open the note.
    if (pressNode && !didDrag) {
      const id = pressNode.id
      closeOverlays()
      void openFile(id)
    }
    pressNode = null
    dragNode = null
    panning = false
    didDrag = false
  }

  function onPointerLeave(): void {
    cancelScheduledHover()
    if (panning || pressNode) return
    if (hoverNode) {
      hoverNode = null
      if (canvas) canvas.style.cursor = 'grab'
      scheduleDraw()
    }
  }

  function onWheel(e: WheelEvent): void {
    if (!canvas) return
    e.preventDefault()
    const rect = currentCanvasRect()
    if (!rect) return
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const next = Math.min(4, Math.max(0.15, scale * Math.exp(-e.deltaY * 0.0015)))
    const wx = (sx - offsetX) / scale
    const wy = (sy - offsetY) / scale
    scale = next
    offsetX = sx - wx * scale
    offsetY = sy - wy * scale
    userMoved = true
    scheduleDraw()
  }

  function resize(): void {
    if (!canvas || !ctx) return
    refreshCanvasRect()
    dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
    if (!userMoved) fit()
    draw()
  }

  function recenter(): void {
    userMoved = false
    fit()
    draw()
    if (!reduce) reheat()
  }

  onMount(() => {
    if (!canvas) return
    ctx = canvas.getContext('2d')
    reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    resize()
    ro = new ResizeObserver(scheduleResize)
    ro.observe(canvas)
    listeners = new AbortController()
    document.addEventListener('scroll', refreshCanvasRect, {
      capture: true,
      passive: true,
      signal: listeners.signal,
    })
    document.addEventListener('visibilitychange', onVisibilityChange, {
      signal: listeners.signal,
    })
    onVisibilityChange()
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('wheel', onWheel, { passive: false })
  })

  // Rebuild + (re)lay out whenever the graph data changes.
  createEffect(() => {
    const data = graph()
    if (!data) return
    buildSim(data)
    userMoved = false
    fit()
    if (reduce) {
      // No continuous animation: settle synchronously, then paint once.
      alpha = 1
      for (let i = 0; i < 320; i++) {
        tick()
        alpha *= 0.97
      }
      fit()
      draw()
    } else {
      alpha = 1
      start()
    }
  })

  // Repaint an idle canvas when the theme or active note changes.
  createEffect(
    on(
      () => [state.flavor, state.activeFile] as const,
      ([flavor]) => {
        if (flavor !== cachedFlavor) {
          cachedFlavor = flavor
          cacheAlphaColors(PALETTES[flavor])
        }
        if (!running) draw()
      },
    ),
  )

  onCleanup(() => {
    cancelAnimationFrame(raf)
    cancelAnimationFrame(resizeRaf)
    cancelAnimationFrame(drawRaf)
    cancelScheduledHover()
    running = false
    pausedForVisibility = false
    ro?.disconnect()
    listeners?.abort()
    if (canvas) {
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
    }
  })

  return (
    <div class="graph-ov">
      <div class="graph-header">
        <span class="graph-title">Graph view</span>
        <div class="graph-actions">
          <button type="button" class="icon-btn" title="Fit to screen" onClick={recenter}>
            <Maximize2 size={16} />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="Close (Esc)"
            onClick={() => closeOverlays()}
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div class="graph-stage">
        <canvas ref={canvas} class="graph-canvas" />
        <Show when={graph.loading}>
          <div class="graph-hint">Building graph…</div>
        </Show>
        <Show when={!graph.loading && graph()?.nodes.length === 0}>
          <div class="graph-hint">No links in this vault yet.</div>
        </Show>
      </div>
    </div>
  )
}
