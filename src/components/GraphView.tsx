import Maximize2 from 'lucide-solid/icons/maximize-2'
import X from 'lucide-solid/icons/x'
import {
  type Component,
  createEffect,
  createResource,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js'
import {
  advanceSimulation,
  canHitTestSimulation,
  createGraphSimulation,
  createSimulationFrameRunner,
  type GraphSimulation,
  NEIGHBOR_OFFSETS,
  reheatSimulation,
  type SimulationFrameRunner,
  type SimulationNode,
  selectLabelNodeIndices,
  spatialBucketKey,
} from '../graph/simulation'
import type { GraphData, GraphMode } from '../metadata/types'
import { activePath, closeOverlays, getMetadata, openFile, state } from '../store'
import { PALETTES, type Palette } from '../theme/catppuccin'
import './GraphView.css'
import { buttonVariants } from './ui/buttonVariants'

const TAU = Math.PI * 2
// Shared empty bucket so a missing neighbour cell iterates zero times without
// a per-frame allocation or an extra guard branch in the hot repulsion loop.
const NO_NEIGHBORS: number[] = []
const MAX_NODE_RADIUS = 12
const PICK_RADIUS_PADDING = 4
// Cell size exceeds the maximum padded pick radius, so every possible hit is in
// the pointer bucket or one of its immediate neighbours.
const HIT_TEST_CELL = 32

const SIMULATION_WORK_UNITS_PER_FRAME = 8192
const SIMULATION_FRAME_BUDGET_MS = 4
const EMPTY_GRAPH: GraphData = {
  nodes: [],
  edges: [],
  budget: {
    sourceNodes: 0,
    sourceEdges: 0,
    nodeLimit: 0,
    edgeLimit: 0,
    sampled: false,
  },
}

// Radius grows with link count but is capped so hubs don't dominate. Used by
// the renderer (circle + label offset) and hit-testing, so it stays a function.
function nodeRadius(degree: number): number {
  return Math.min(MAX_NODE_RADIUS, 3 + Math.sqrt(degree) * 1.5)
}

function withAlpha(hex: string, a: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${a})`
}
function graphSummary(data: GraphData | undefined): string {
  if (!data) return 'Waiting for graph data'
  const shownNodes = data.nodes.length.toLocaleString()
  const shownEdges = data.edges.length.toLocaleString()
  if (!data.budget.sampled) return `${shownNodes} notes · ${shownEdges} links`
  return `${shownNodes} of ${data.budget.sourceNodes.toLocaleString()} notes · ${shownEdges} of ${data.budget.sourceEdges.toLocaleString()} links · sampled`
}

export const GraphView: Component = () => {
  const [renderMode, setRenderMode] = createSignal<GraphMode>('sampled')
  const [graph] = createResource(
    () => [state.indexVersion, renderMode()] as const,
    async ([, mode]) => (await getMetadata()?.graph(mode)) ?? EMPTY_GRAPH,
  )

  let canvas: HTMLCanvasElement | undefined
  let ctx: CanvasRenderingContext2D | null = null
  let ro: ResizeObserver | undefined

  let simulation: GraphSimulation = createGraphSimulation(EMPTY_GRAPH)
  let nodes = simulation.nodes
  let edges = simulation.edges
  let hitBuckets = new Map<number, number[]>()
  let hitIndexDirty = true

  let frameRunner: SimulationFrameRunner | undefined
  let running = false
  let dpr = 1
  let reduce = false
  let resizeRaf = 0
  let drawRaf = 0
  let hoverRaf = 0
  let hoverX = 0
  let hoverY = 0
  let pausedForVisibility = false
  let canvasRect: DOMRectReadOnly | null = null
  const [layoutStatus, setLayoutStatus] = createSignal('Graph layout ready')

  const initialPalette = PALETTES[state.flavor]
  let cachedFlavor = state.flavor
  let edgeStrokeStyle = withAlpha(initialPalette.overlay2, 0.35)
  let focusStrokeStyle = withAlpha(initialPalette.text, 0.9)
  let mutedLabelStyle = withAlpha(initialPalette.text, 0.72)

  let labelScale = Number.NaN
  let labelFont = ''
  let focusLabelFont = ''

  let listeners: AbortController | undefined

  // Camera in CSS pixels: world point (wx,wy) -> screen offset + wx*scale.
  let scale = 1
  let offsetX = 0
  let offsetY = 0
  let userMoved = false

  let pressNode: SimulationNode | null = null
  let dragNode: SimulationNode | null = null
  let hoverNode: SimulationNode | null = null
  let panning = false
  let didDrag = false
  let downX = 0
  let downY = 0
  let lastX = 0
  let lastY = 0

  function cacheAlphaColors(pal: Palette): void {
    edgeStrokeStyle = withAlpha(pal.overlay2, 0.35)
    focusStrokeStyle = withAlpha(pal.text, 0.9)
    mutedLabelStyle = withAlpha(pal.text, 0.72)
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
      if (resizeRaf) {
        cancelAnimationFrame(resizeRaf)
        resizeRaf = 0
      }
      if (drawRaf) {
        cancelAnimationFrame(drawRaf)
        drawRaf = 0
      }
      cancelScheduledHover()
      if (running) {
        frameRunner?.pause()
        pausedForVisibility = true
        setLayoutStatus(`Graph layout paused; ${graphSummary(graph())}`)
      }
      return
    }
    scheduleResize()
    if (!pausedForVisibility) return
    pausedForVisibility = false
    if (running) {
      setLayoutStatus(`Laying out graph; ${graphSummary(graph())}`)
      frameRunner?.start()
    }
  }

  function buildSim(data: GraphData): void {
    frameRunner?.pause()
    running = false
    pausedForVisibility = false
    pressNode = null
    dragNode = null
    hoverNode = null
    simulation = createGraphSimulation(data)
    nodes = simulation.nodes
    edges = simulation.edges
    frameRunner = createSimulationFrameRunner({
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      advance: () => {
        const startedAt = performance.now()
        return advanceSimulation(simulation, {
          maxWorkUnits: SIMULATION_WORK_UNITS_PER_FRAME,
          deadline: () => performance.now() - startedAt >= SIMULATION_FRAME_BUDGET_MS,
        })
      },
      onAdvance: finishSimulationSlice,
    })
    invalidateHitIndex()
  }

  function invalidateHitIndex(): void {
    hitIndexDirty = true
  }

  function currentHitBuckets(): Map<number, number[]> {
    if (!hitIndexDirty) return hitBuckets
    const buckets = new Map<number, number[]>()
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const key = spatialBucketKey(
        Math.floor(node.x / HIT_TEST_CELL),
        Math.floor(node.y / HIT_TEST_CELL),
      )
      const arr = buckets.get(key)
      if (arr) arr.push(i)
      else buckets.set(key, [i])
    }
    hitBuckets = buckets
    hitIndexDirty = false
    return hitBuckets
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
    const activeFile = activePath()

    drawNodeGroup(c, pal.subtext0, (node) => node.id !== activeFile && node !== hoverNode)
    if (drawNodeGroup(c, pal.text, (node) => node === hoverNode && node.id !== activeFile)) {
      strokeFocusedNodes(c)
    }
    if (drawNodeGroup(c, pal.peach, (node) => node.id === activeFile)) {
      strokeFocusedNodes(c)
    }
  }

  function drawNodeGroup(
    c: CanvasRenderingContext2D,
    fillStyle: string,
    shouldDraw: (node: SimulationNode) => boolean,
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
    const labelIndices = selectLabelNodeIndices(nodes, {
      scale,
      activeId: activePath(),
      hoverId: hoverNode?.id,
    })
    updateLabelFonts()
    c.textAlign = 'center'
    c.textBaseline = 'top'
    c.font = labelFont
    for (const index of labelIndices) {
      const node = nodes[index]
      const focus = node === hoverNode || node.id === activePath()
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

  function finishSimulationSlice(result: { ticksCompleted: number; settled: boolean }): boolean {
    if (result.ticksCompleted > 0) {
      invalidateHitIndex()
      if (!reduce) draw()
    }
    if (!result.settled || dragNode) return running

    running = false
    pausedForVisibility = false
    if (!userMoved) fit()
    draw()
    setLayoutStatus(`Graph layout ready; ${graphSummary(graph())}`)
    return false
  }

  function start(): void {
    if (running) return
    running = true
    setLayoutStatus(`Laying out graph; ${graphSummary(graph())}`)
    if (document.hidden) {
      pausedForVisibility = true
      return
    }
    frameRunner?.start()
  }

  function reheat(): void {
    reheatSimulation(simulation)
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

  function pick(sx: number, sy: number): SimulationNode | null {
    if (!canHitTestSimulation(reduce, running)) return null
    const wx = (sx - offsetX) / scale
    const wy = (sy - offsetY) / scale
    const gx = Math.floor(wx / HIT_TEST_CELL)
    const gy = Math.floor(wy / HIT_TEST_CELL)
    const buckets = currentHitBuckets()
    let best: SimulationNode | null = null
    let bestD = Infinity
    for (const [ox, oy] of NEIGHBOR_OFFSETS) {
      const arr = buckets.get(spatialBucketKey(gx + ox, gy + oy)) ?? NO_NEIGHBORS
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
      simulation.pinnedNode = dragNode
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
    simulation.pinnedNode = null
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
    reheat()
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

  // Rebuild + cooperatively (re)lay out whenever the graph data changes.
  createEffect(() => {
    const data = graph()
    if (!data) return
    buildSim(data)
    userMoved = false
    fit()
    draw()
    start()
  })

  // Repaint an idle canvas when the theme or active note changes.
  createEffect(
    on(
      () => [state.flavor, activePath()] as const,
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
    frameRunner?.pause()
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
        <div class="graph-heading">
          <span class="graph-title">Graph view</span>
          <span class="graph-stats">{graphSummary(graph())}</span>
          <span class="graph-layout-status" role="status" aria-live="polite" aria-atomic="true">
            {graph.loading ? 'Building graph…' : layoutStatus()}
          </span>
        </div>
        <div class="graph-actions">
          <button
            type="button"
            class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
            title="Fit to screen"
            aria-label="Fit to screen"
            onClick={recenter}
          >
            <Maximize2 size={16} />
          </button>
          <button
            type="button"
            class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
            title="Close (Esc)"
            aria-label="Close graph view"
            onClick={() => closeOverlays()}
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div class="graph-stage">
        <Show when={renderMode() === 'full' || graph()?.budget.sampled}>
          <div
            class="graph-mode-notice"
            classList={{ 'is-full': renderMode() === 'full' }}
            role="note"
          >
            <span>
              {renderMode() === 'full'
                ? `Full graph mode renders all ${graph()?.budget.sourceNodes.toLocaleString() ?? '…'} notes and ${graph()?.budget.sourceEdges.toLocaleString() ?? '…'} links and may be slow.`
                : `Sampled for performance. The full graph costs ${graph()?.budget.sourceNodes.toLocaleString() ?? '…'} notes and ${graph()?.budget.sourceEdges.toLocaleString() ?? '…'} links and may be slow.`}
            </span>
            <button
              type="button"
              class="graph-mode-action"
              aria-pressed={renderMode() === 'full'}
              onClick={() => setRenderMode(renderMode() === 'full' ? 'sampled' : 'full')}
            >
              {renderMode() === 'full' ? 'Use sampled graph' : 'Render full graph'}
            </button>
          </div>
        </Show>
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
