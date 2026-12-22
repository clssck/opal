/// <reference lib="dom" />

import { makeElement } from '@opal/dom'

let natural: Intl.Collator | undefined

function sortKey(row: HTMLTableRowElement, column: number) {
  const text = row.cells[column].textContent?.trim()
  if (!text) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : text
}

// Capture before the host replaces its content, then focus after mounting.
export function focusedDataviewHeader(root: HTMLElement): HTMLTableCellElement | undefined {
  const focused = root.ownerDocument.activeElement
  if (focused?.matches('th > button.dv-sort') && root.contains(focused))
    return focused.parentElement as HTMLTableCellElement
}

// State belongs to a single rendered query. Keep no references to replaced DOM.
export class DataviewTable {
  private column = -1
  private direction: 'ascending' | 'descending' | undefined

  attach(table: HTMLTableElement, focusedColumn?: number): HTMLButtonElement | undefined {
    const headers = table.tHead!.rows[0].cells
    const body = table.tBodies[0]
    // A bare TABLE WITHOUT ID has a row for each match but no columns.
    if (!headers.length || body.rows[0]?.cells[0].classList.contains('dv-empty')) return
    let original: HTMLTableRowElement[] | undefined

    const apply = () => {
      const { column, direction } = this
      const active = headers[column]
      if (direction) active.setAttribute('aria-sort', direction)
      for (let i = 0; i < headers.length; i++) {
        const button = headers[i].firstElementChild as HTMLButtonElement
        const current = i === column ? direction : undefined
        button.title =
          current === 'ascending'
            ? 'Sort descending'
            : current === 'descending'
              ? 'Restore query order'
              : 'Sort ascending'
      }
      if (!direction && !original) return
      original ??= Array.from(body.rows)
      if (!direction) {
        for (const row of original) body.append(row)
        return
      }
      // Always start from the query's post-LIMIT order, including for ties.
      const rows = original.map((row) => ({ row, key: sortKey(row, column) }))
      rows.sort(({ key: a }, { key: b }) => {
        if (a === null || b === null) return Number(a === null) - Number(b === null)
        let order: number
        if (typeof a === 'number') order = typeof b === 'number' ? a - b : -1
        else if (typeof b === 'number') order = 1
        else {
          natural ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
          order = natural.compare(a, b)
        }
        return direction === 'ascending' ? order : -order
      })
      for (const { row } of rows) body.append(row)
    }

    for (let i = 0; i < headers.length; i++) {
      const header = headers[i]
      const button = makeElement(table.ownerDocument, 'button')
      button.type = 'button'
      button.className = 'dv-sort'
      button.textContent = header.textContent
      const indicator = makeElement(table.ownerDocument, 'span')
      indicator.className = 'dv-sort-indicator'
      indicator.setAttribute('aria-hidden', 'true')
      button.append(indicator)
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        headers[this.column]?.removeAttribute('aria-sort')
        this.direction =
          this.column !== i || !this.direction
            ? 'ascending'
            : this.direction === 'ascending'
              ? 'descending'
              : undefined
        this.column = i
        apply()
      })
      header.replaceChildren(button)
    }
    apply()
    if (focusedColumn !== undefined)
      return headers[focusedColumn]?.firstElementChild as HTMLButtonElement | undefined
  }
}
