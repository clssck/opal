import {
  type DvCell,
  type DvLink,
  type DvResult,
  type DvTaskBullet,
  type DvTaskPart,
  type DvTaskResult,
  isDvExternal,
  isDvLink,
  isDvProgress,
} from '@opal/core/dataview'
import { calendarHtml } from '@opal/core/dataview/calendar'
import { escapeHtml } from '../markdown/util'

const EMPTY_RESULT = '<p class="dv-empty">No results.</p>'
export type TaskMarker = (task: DvTaskResult['task']) => string

export type EmbedMarker = (link: DvLink) => string

export function renderResult(result: DvResult, markTask?: TaskMarker, embed?: EmbedMarker): string {
  switch (result.kind) {
    case 'table':
      return renderTable(result.headers, result.rows, embed)
    case 'list':
      return result.items.length
        ? `<ul class="dv-list">${result.items
            .map((item, index) => {
              const id = result.ids?.[index]
              const prefix = id == null ? '' : renderCell(id, embed) + (item === null ? '' : ': ')
              return `<li>${prefix}${renderCell(item, embed)}</li>`
            })
            .join('')}</ul>`
        : EMPTY_RESULT
    case 'task':
      return result.tasks.length ? renderTasks(result.tasks, markTask, embed) : EMPTY_RESULT
    case 'calendar':
      return calendarHtml(result.entries)
  }
}

export function renderError(message: string): string {
  return `<div class="dv-error">Dataview: ${escapeHtml(message)}</div>`
}

function renderTable(headers: string[], rows: DvCell[][], embed?: EmbedMarker): string {
  const head = `<thead><tr>${headers.map((header) => `<th scope="col">${escapeHtml(header)}</th>`).join('')}</tr></thead>`
  const body = rows.length
    ? rows
        .map(
          (row) => `<tr>${row.map((cell) => `<td>${renderCell(cell, embed)}</td>`).join('')}</tr>`,
        )
        .join('')
    : `<tr><td class="dv-empty" colspan="${headers.length}">No results.</td></tr>`
  return `<div class="dv-table-scroll" role="region" aria-label="Dataview results table" tabindex="0"><table class="dv-table">${head}<tbody>${body}</tbody></table></div>`
}

const TASK_LIST = '<ul class="dv-tasklist contains-task-list">'

function renderTaskPart(part: DvTaskPart, embed?: EmbedMarker): string {
  if (typeof part === 'string' || !('tag' in part)) return renderCell(part, embed)
  return `<${part.tag}>${part.children.map((child) => renderTaskPart(child, embed)).join('')}</${part.tag}>`
}

function renderTasks(
  rows: (DvTaskResult | DvTaskBullet)[],
  markTask?: TaskMarker,
  embed?: EmbedMarker,
): string {
  let html = TASK_LIST
  let previous: string[] = []
  for (const row of rows) {
    const { children, parts } = row
    const raw = 'task' in row ? row.task.text : row.text
    const text = parts ? parts.map((part) => renderTaskPart(part, embed)).join('') : escapeHtml(raw)
    if (!('task' in row)) {
      html += `<li>${text}`
      if (children?.length) html += renderTasks(children, markTask, embed)
      html += '</li>'
      continue
    }
    const { task, page, groups } = row
    // Keep an outer group open when only an inner key changes. Cell values
    // (especially links) can be equal without sharing object identity.
    const keys = groups?.map((cell) => JSON.stringify(cell) ?? '') ?? []
    let common = 0
    while (common < keys.length && keys[common] === previous[common]) common++
    html += '</ul></li>'.repeat(previous.length - common)
    for (let i = common; i < keys.length; i++) {
      html += `<li class="dv-task-group"><strong>${renderCell(groups?.[i], embed) || '–'}</strong>${TASK_LIST}`
    }
    previous = keys
    const status = escapeHtml(task.status ?? (task.checked ? 'done' : 'todo'))
    const checked = task.checked ? ' checked' : ''
    const marker = markTask ? ` data-dv-task="${escapeHtml(markTask(task))}"` : ''
    const label = escapeHtml(task.text || `Task in ${page.label}`)
    html += `<li class="task-list-item dv-task" data-task-status="${status}"><input class="task-list-item-checkbox" type="checkbox" disabled aria-label="${label}" data-task-status="${status}"${checked}${marker}><span class="task-text">${text}</span> <span class="dv-task-source">${renderLink(page)}</span>`
    if (children?.length) html += renderTasks(children, markTask, embed)
    html += '</li>'
  }
  return html + '</ul></li>'.repeat(previous.length) + '</ul>'
}

export function renderCell(value: unknown, embed?: EmbedMarker): string {
  if (value == null) return ''
  if (typeof value !== 'object') return escapeHtml(String(value))
  if (isDvLink(value)) {
    const anchor = renderLink(value)
    if (value.embed !== true) return anchor
    const marker = embed ? ` data-dv-embed="${escapeHtml(embed(value))}"` : ''
    return `<span class="dv-embed"${marker}>${anchor}</span>`
  }
  if (isDvExternal(value))
    return `<a class="external-link" href="${escapeHtml(value.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(value.label)}</a>`
  if (isDvProgress(value)) {
    const label = escapeHtml(`${value.value} / ${value.max}`)
    return `<progress value="${escapeHtml(String(value.value))}" max="${escapeHtml(String(value.max))}" aria-label="${label}">${label}</progress>`
  }
  if (Array.isArray(value)) return value.map((cell) => renderCell(cell, embed)).join(', ')
  return `{${Object.entries(value)
    .map(([key, cell]) => `${escapeHtml(key)}: ${renderCell(cell, embed)}`)
    .join(', ')}}`
}

function renderLink(link: DvLink): string {
  const path = escapeHtml(link.path)
  const target = escapeHtml(link.target)
  return `<a class="internal-link" href="#" data-path="${path}" data-href="${target}" data-target="${target}">${escapeHtml(link.label)}</a>`
}
