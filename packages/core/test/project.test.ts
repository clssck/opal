import { describe, expect, it } from 'bun:test'
import { evaluate, parseDql, type DvLink } from '@opal/core/dataview'
import { parseDataviewPage } from '@opal/core/metadata'
import { readPlannerSettings } from '@opal/core/planner/model'
import { folderHome, projectHome } from '@opal/core/project'
import { generateWaypointList, updateWaypointInContent } from '@opal/core/waypoint'
import { queryTasks } from '../src/planner/query'

const { statuses } = readPlannerSettings(null)

function runDashboard(source: string, folder: string, changed: boolean) {
  const home = `${folder}/${folder.slice(folder.lastIndexOf('/') + 1)}.md`
  const note = (path: string, content: string, mtime: number) => ({
    ...parseDataviewPage(path, content),
    mtime,
  })
  const pages = [
    note(home, source, 20000),
    note(`${folder}/Spec.md`, '- [ ] Review 📅 2028-04-04\n- [x] Shipped', changed ? 10000 : 1000),
    note(`${folder}/Nested/Spec.md`, '- [ ] First 📅 2028-04-01\n- [-] Cancelled', 5000),
    note(`${folder}-old/Spec.md`, '- [ ] Outside', 9000),
    note(`Archive/${folder}/Spec.md`, '- [ ] Other project', 8000),
    note(`Other/Notes.md`, '- [ ] Unrelated', 2000),
  ]
  if (!changed) pages.push(note(`${folder}/Draft.md`, '- [ ] No deadline', 3000))
  const fences = [...source.matchAll(/^```(tasks|dataview)\n([\s\S]*?)^```/gm)]
  const queries = Object.fromEntries(fences.map(([, kind, query]) => [kind, query]))
  const tasks = queryTasks(
    queries.tasks,
    pages.flatMap((page) => page.tasks),
    '2028-03-31',
    statuses,
    home,
  )
  const recent = evaluate(parseDql(queries.dataview), pages, home)
  if (recent.kind !== 'table') throw new Error('Missing recent files table')
  return {
    tasks: tasks.tasks.map((task) => task.text),
    files: recent.rows.map((row) => (row[0] as DvLink).path),
  }
}

describe('Project folder notes', () => {
  it('scopes live results to descendants, including after rename, edit and deletion', () => {
    const source = projectHome('Team/Design (2)+')
    expect(runDashboard(source, 'Team/Design (2)+', false)).toEqual({
      tasks: ['First', 'Review', 'No deadline'],
      files: [
        'Team/Design (2)+/Nested/Spec.md',
        'Team/Design (2)+/Draft.md',
        'Team/Design (2)+/Spec.md',
      ],
    })
    expect(runDashboard(source, 'New place', true)).toEqual({
      tasks: ['First', 'Review'],
      files: ['New place/Spec.md', 'New place/Nested/Spec.md'],
    })
  })

  it('uses the entire vault at the root and excludes the index from recent changes', () => {
    const source = projectHome('')
    const home = parseDataviewPage('index.md', source)
    const pages = [
      home,
      parseDataviewPage('A.md', '- [ ] Root'),
      parseDataviewPage('B/C.md', '- [ ] Nested'),
    ]
    const tasks = queryTasks(
      source.split('```tasks\n')[1].split('```')[0],
      pages.flatMap((page) => page.tasks),
      '2028-04-04',
      statuses,
      home.path,
    )
    expect(tasks.tasks.map((task) => task.text).sort()).toEqual(['Nested', 'Root'])
    const recent = evaluate(
      parseDql(source.split('```dataview\n')[1].split('```')[0]),
      pages,
      home.path,
    )
    if (recent.kind !== 'table') throw new Error('Missing recent files table')
    expect(recent.rows.map((row) => (row[0] as DvLink).path)).toEqual(['A.md', 'B/C.md'])
  })

  it('keeps only the generated map mutable, including in plain folder notes', () => {
    const list = generateWaypointList({
      kind: 'folder',
      path: 'Plan',
      name: 'Plan',
      children: [
        { kind: 'file', path: 'Plan/Plan.md', basename: 'Plan', ext: 'md' },
        { kind: 'file', path: 'Plan/Brief.md', basename: 'Brief', ext: 'md' },
      ],
    })
    for (const home of [projectHome, folderHome]) {
      const content = home('Plan') + '\nMy notes\n'
      const generated = updateWaypointInContent(content, list)
      expect(generated).toBe(
        content.replace(
          '%% Waypoint %%',
          '%% Begin Waypoint %%\n- [[Plan/Brief|Brief]]\n%% End Waypoint %%',
        ),
      )
    }
  })

  it('distinguishes escaped Markdown filenames from real heading links in both directions', () => {
    const origin = 'Area/Area.md'
    const pages = [
      parseDataviewPage(
        origin,
        String.raw`- [Part \[1\]](Area/Part%20%5B1%5D%23A.md)
- [Heading](Area/Part%20%5B1%5D.md#A)
- [Literal](Area/Part%2523A.md)`,
      ),
      parseDataviewPage('Area/Part [1]#A.md', ''),
      parseDataviewPage('Area/Part [1].md', '# A'),
      parseDataviewPage('Area/Part%23A.md', ''),
    ]
    const links = evaluate(parseDql('LIST WITHOUT ID file.path FROM outgoing([[]])'), pages, origin)
    if (links.kind !== 'list') throw new Error('Missing outgoing links')
    expect(new Set(links.items)).toEqual(new Set(pages.slice(1).map((page) => page.path)))
    for (const page of pages.slice(1)) {
      expect(
        evaluate(parseDql('LIST WITHOUT ID file.path FROM [[]]'), pages, page.path),
      ).toMatchObject({ items: [origin] })
    }
  })

  it('does not turn a folder name into an embed, inline query or extra instruction', () => {
    const source = projectHome('Team/![[x]] `= this.secret`\n# Tag')
    expect(source).not.toContain('![[x]]')
    expect(source).not.toContain('`= this.secret`')
    expect(source).not.toContain('\n# Tag')
  })
})
