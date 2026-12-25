/** Roving focus is scoped to the enabled buttons in one toolbar or menu. */
export function toolbarIndex(key: string, current: number, count: number): number {
  if (current < 0 || current >= count) return -1
  switch (key) {
    case 'Home':
      return 0
    case 'End':
      return count - 1
    case 'ArrowUp':
    case 'ArrowLeft':
      return (current + count - 1) % count
    case 'ArrowDown':
    case 'ArrowRight':
      return (current + 1) % count
    default:
      return -1
  }
}

export function isToolbarKey(event: KeyboardEvent): boolean {
  return !(
    event.defaultPrevented ||
    event.isComposing ||
    event.key === 'Process' ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
}
