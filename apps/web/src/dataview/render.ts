import type { DvCell, DvLink, DvResult, DvTaskResult } from '@opal/core/dataview'
import { escapeHtml } from '../markdown/util'

export function renderResult(result: DvResult): string {
  switch (result.kind) {
    case 'table':
      return renderTable(result.headers, result.rows)
    case 'list':
      return `<ul class="dv-list">${result.items.map((item) => `<li>${renderCell(item)}</li>`).join('')}</ul>`
    case 'task':
      return `<ul class="dv-tasklist contains-task-list">${result.tasks.map(renderTask).join('')}</ul>`
  }
}

export function renderError(message: string): string {
  return `<div class="dv-error">${escapeHtml(message)}</div>`
}

function renderTable(headers: string[], rows: DvCell[][]): string {
  const head = `<thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('')}</tr></thead>`
  const body = `<tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${renderCell(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody>`
  return `<table class="dv-table">${head}${body}</table>`
}

function renderTask(row: DvTaskResult): string {
  const status = row.task.status ?? (row.task.checked ? 'done' : 'todo')
  const checked = status === 'done' ? ' checked' : ''
  return `<li class="task-list-item dv-task" data-task-status="${status}"><input class="task-list-item-checkbox" type="checkbox" disabled data-task-status="${status}"${checked}><span class="task-text">${escapeHtml(row.task.text)}</span> <span class="dv-task-source">${renderLink(row.page)}</span></li>`
}

function renderCell(value: DvCell): string {
  if (value === null) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return escapeHtml(String(value))
  if (isDvLink(value)) return renderLink(value)
  if (Array.isArray(value)) return value.map(renderCell).join(', ')
  return escapeHtml(stringifyObject(value))
}

function renderLink(link: DvLink): string {
  const path = escapeHtml(link.path)
  const target = escapeHtml(link.target)
  return `<a class="internal-link" data-path="${path}" data-href="${target}" data-target="${target}">${escapeHtml(link.label)}</a>`
}

function stringifyObject(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function isDvLink(value: DvCell): value is DvLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'kind' in value &&
    value.kind === 'link' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'target' in value &&
    typeof value.target === 'string' &&
    'label' in value &&
    typeof value.label === 'string'
  )
}
