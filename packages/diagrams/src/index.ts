import { render } from 'pele'

let nextDiagramId = 0

// A note may contain multiple diagrams with identical node IDs. Keep their SVG
// references local, and don't let a preview fetch images or navigate the host.
export function renderDiagram(source: string) {
  return render(source, {
    idPrefix: `opal-${++nextDiagramId}-`,
    images: false,
    links: false,
  })
}
