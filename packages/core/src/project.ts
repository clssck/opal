import { getWaypointFlag } from './waypoint'

function heading(folder: string) {
  const name = folder.slice(folder.lastIndexOf('/') + 1) || 'Index'
  return `# ${name.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>#~|$%=]/g, '\\$&')}`
}

export function folderHome(folder: string): string {
  return `${heading(folder)}\n\n${getWaypointFlag()}\n`
}

// The queries follow the note, including after a parent folder is moved. Neither
// folder names nor the contents of other notes are interpolated into query code.
export function projectHome(folder: string): string {
  return `${heading(folder)}

## Documents

${getWaypointFlag()}

## Open tasks & deadlines

\`\`\`tasks
not done
path starts with {{query.file.folder}}
sort by due
sort by priority
\`\`\`

## Recent changes

\`\`\`dataview
TABLE file.mtime AS "Modified"
WHERE file.path != this.file.path AND (this.file.folder = "" OR startswith(file.path, this.file.folder + "/"))
SORT file.mtime DESC, file.path ASC
LIMIT 8
\`\`\`
`
}
