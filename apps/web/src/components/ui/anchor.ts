export type Placement = 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end'

export function anchorPopup(
  anchor: HTMLElement,
  positioner: HTMLElement,
  getPlacement: () => Placement,
  gap: number,
) {
  const margin = 8
  const doc = anchor.ownerDocument
  const win = doc.defaultView!
  function update() {
    const placement = getPlacement()
    const rect = anchor.getBoundingClientRect()
    const viewport = doc.documentElement
    const width = positioner.offsetWidth
    const height = positioner.offsetHeight
    const spaceTop = rect.top - gap - margin
    const spaceBottom = viewport.clientHeight - rect.bottom - gap - margin
    let top = placement.startsWith('top')
    if (
      top
        ? spaceTop < height && spaceBottom > spaceTop
        : spaceBottom < height && spaceTop > spaceBottom
    )
      top = !top
    const rtl = win.getComputedStyle(anchor).direction === 'rtl'
    const left = placement.endsWith('-start')
      ? rtl
        ? rect.right - width
        : rect.left
      : placement.endsWith('-end')
        ? rtl
          ? rect.left
          : rect.right - width
        : rect.left + (rect.width - width) / 2
    const x = Math.max(margin, Math.min(left, viewport.clientWidth - width - margin))
    positioner.style.left = `${x}px`
    positioner.style.top = `${Math.max(margin, top ? rect.top - gap - height : rect.bottom + gap)}px`
    positioner.style.setProperty(
      '--popup-available-height',
      `${Math.max(0, top ? spaceTop : spaceBottom)}px`,
    )
    positioner.style.setProperty(
      '--arrow-left',
      `${Math.max(8, Math.min(width - 8, rect.left + rect.width / 2 - x))}px`,
    )
    positioner.dataset.placement = top
      ? placement.replace(/^bottom/, 'top')
      : placement.replace(/^top/, 'bottom')
  }
  update()
  const resize = new ResizeObserver(update)
  resize.observe(anchor)
  resize.observe(positioner)
  win.addEventListener('resize', update)
  win.addEventListener('scroll', update, { capture: true, passive: true })
  return () => {
    resize.disconnect()
    win.removeEventListener('resize', update)
    win.removeEventListener('scroll', update, true)
  }
}
