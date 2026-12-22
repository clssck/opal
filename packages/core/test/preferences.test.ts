import { describe, expect, test } from 'bun:test'
import { readPlannerSettings, TaskPlanner, type PlannerSettings } from '../src/planner'
import {
  describePreferences,
  parsePreferences,
  PREFERENCES_PATH,
  serializePreferences,
} from '../src/preferences'
import { readTemplateSettings, type TemplateSettings } from '../src/templates'

function planner(): PlannerSettings {
  const settings = readPlannerSettings(undefined)
  settings.statuses.push({ marker: '?', name: 'Waiting', status: 'on-hold', next: 'x' })
  settings.filters.push(
    { name: 'Open', query: 'not done', view: 'all' },
    { name: 'Soon', query: 'not done\ndue before tomorrow', view: 'upcoming' },
  )
  return settings
}

const templates: TemplateSettings = readTemplateSettings({
  folder: 'Kits/Templates',
  rules: [
    { folder: '', template: 'Kits/Templates/Base.md' },
    { folder: 'Books/Reviews', template: 'Kits/Templates/Review.md' },
  ],
})

type Edit = (value: Record<string, any>) => void // oxlint-disable-line no-explicit-any

function file(edit: Edit = () => {}) {
  const value = JSON.parse(serializePreferences(planner(), templates, null))
  edit(value)
  return JSON.stringify(value)
}

describe('portable preferences file', () => {
  test('round-trips statuses, saved filters and template rules without local-only fields', () => {
    const local = { ...planner(), globalQuery: 'path does not include Templates/' }
    const source = serializePreferences(local, templates, null)
    expect(source.endsWith('\n')).toBe(true)
    const parsed = parsePreferences(source)
    expect(parsed).toEqual({
      version: 1,
      planner: { statuses: planner().statuses, filters: planner().filters },
      templates,
    })
    expect(source).not.toContain('globalQuery')
    expect(describePreferences(parsed)).toBe('5 statuses, 2 saved filters and 2 template rules')
    expect(PREFERENCES_PATH).toBe('opal-preferences.json')
  })

  test('rejects text that is not a version 1 file with exactly the portable fields', () => {
    expect(() => parsePreferences('')).toThrow('not valid JSON')
    expect(() => parsePreferences('{')).toThrow('not valid JSON')
    for (const source of ['null', '[]', '1', '"x"', '{}', '{"modules":{"tasks":false}}']) {
      expect(() => parsePreferences(source)).toThrow(PREFERENCES_PATH)
    }
    expect(() => parsePreferences(file((v) => (v.version = 2)))).toThrow('Unsupported')
    expect(() => parsePreferences(file((v) => (v.version = '1')))).toThrow('Unsupported')
    expect(() => parsePreferences(file((v) => delete v.version))).toThrow(PREFERENCES_PATH)
    expect(() => parsePreferences(file((v) => (v.modules = {})))).toThrow(PREFERENCES_PATH)
    expect(() => parsePreferences(file((v) => delete v.templates))).toThrow(PREFERENCES_PATH)
    expect(() => parsePreferences(file((v) => (v.planner.globalQuery = 'x')))).toThrow(
      PREFERENCES_PATH,
    )
    expect(() => parsePreferences(file((v) => (v.planner.statuses[0].extra = 1)))).toThrow(
      PREFERENCES_PATH,
    )
    expect(() => parsePreferences(file((v) => (v.templates.rules[0].extra = 1)))).toThrow(
      PREFERENCES_PATH,
    )
    // A hostile key can never ride along with the allowed ones.
    expect(() =>
      parsePreferences(
        '{"version":1,"__proto__":{},"planner":{"statuses":[],"filters":[]},"templates":{}}',
      ),
    ).toThrow(PREFERENCES_PATH)
  })

  test('rejects a broken section instead of silently falling back to defaults', () => {
    const cases: Edit[] = [
      (v) => v.planner.statuses.shift(),
      (v) => (v.planner.statuses[0].next = 'missing'),
      (v) => (v.planner.statuses[0].marker = '[ '),
      (v) => v.planner.statuses.push({ ...v.planner.statuses[0] }),
      (v) => (v.planner.statuses[1].status = 'nonsense'),
      (v) => (v.planner.statuses = {}),
      (v) => (v.planner.filters[0].view = 'nowhere'),
      (v) => (v.planner.filters[0].name = ' '),
      (v) => (v.planner.filters[0].query = 7),
      (v) => (v.planner.filters[1].name = ' open '),
      (v) => (v.planner.filters = null),
      (v) => (v.planner.filters[0].query = 'preset missing_preset'),
      (v) => (v.planner.filters[0].query = 'frobnicate all the things'),
    ]
    for (const edit of cases) expect(() => parsePreferences(file(edit))).toThrow()
  })

  test('rejects template libraries and rules that could escape the vault or hide data', () => {
    const library = 'Kits/Templates'
    const unsafeTemplates = [
      '../Secret.md',
      `${library}/../Secret.md`,
      '.obsidian/plugins/x.md',
      `${library}/.hidden/Note.md`,
      'C:\\Templates\\Base.md',
      'https://example.com/Base.md',
      '/Kits/Templates/Base.md',
      'Kits/Templates2/Base.md',
      `${library}/Base.txt`,
      `${library}\u0000/Base.md`,
      7,
    ]
    for (const template of unsafeTemplates) {
      expect(() =>
        parsePreferences(file((v) => (v.templates.rules[1].template = template))),
      ).toThrow('template')
    }
    const unsafeFolders = [
      '../Notes',
      'Notes/../..',
      '/Notes',
      'Notes/',
      '.git',
      library,
      `${library}/Sub`,
      3,
    ]
    for (const folder of unsafeFolders) {
      expect(() => parsePreferences(file((v) => (v.templates.rules[1].folder = folder)))).toThrow(
        'template',
      )
    }
    for (const folder of ['', '.obsidian', '../Templates', 'C:/Templates', 'a\\b', 0]) {
      expect(() => parsePreferences(file((v) => (v.templates.folder = folder)))).toThrow('template')
    }
    // Two rules for one folder would hide the second one.
    expect(() => parsePreferences(file((v) => (v.templates.rules[1].folder = '')))).toThrow(
      'template',
    )
    expect(() => parsePreferences(file((v) => v.templates.rules.push(null)))).toThrow(
      PREFERENCES_PATH,
    )
  })

  test('only creates or replaces an Opal preferences file, and checks the data it writes', () => {
    const own = serializePreferences(planner(), templates, null)
    expect(serializePreferences(planner(), templates, own)).toBe(own)
    for (const previous of [
      '',
      'notes the user wrote here',
      '{"theme":"dark"}',
      '{"version":2,"planner":{"statuses":[],"filters":[]},"templates":{}}',
      file((v) => (v.templates.rules[0].template = '../x.md')),
    ]) {
      expect(() => serializePreferences(planner(), templates, previous)).toThrow()
    }
    const brokenStatuses = planner()
    brokenStatuses.statuses[1].next = 'missing'
    expect(() => serializePreferences(brokenStatuses, templates, null)).toThrow()
    const unsafe = { folder: 'Kits/Templates', rules: [{ folder: '..', template: 'x.md' }] }
    expect(() => serializePreferences(planner(), unsafe, null)).toThrow('template')
  })
})

describe('TaskPlanner.replaceSettings', () => {
  const host = (saved: PlannerSettings[]) => ({
    save: (settings: PlannerSettings) => void saved.push(settings),
    edit: async () => undefined,
    open: () => undefined,
    notify: () => undefined,
  })

  test('persists, republishes and keeps the local global query, even while disabled', () => {
    const saved: PlannerSettings[] = []
    const instance = new TaskPlanner(host(saved), { globalQuery: 'not done' })
    const seen: PlannerSettings[] = []
    instance.subscribe((state) => seen.push(state.settings))
    const { statuses, filters } = planner()
    instance.replaceSettings({ statuses, filters })
    expect(instance.settings).toEqual({ statuses, filters, globalQuery: 'not done' })
    expect(saved).toEqual([instance.settings])
    expect(seen.at(-1)).toBe(instance.settings)
    instance.destroy()
  })

  test('rejects a broken transition graph without persisting or changing anything', () => {
    const saved: PlannerSettings[] = []
    const instance = new TaskPlanner(host(saved))
    const before = instance.settings
    const broken = planner()
    broken.statuses[0].next = 'missing'
    expect(() => instance.replaceSettings(broken)).toThrow('next status')
    expect(instance.settings).toBe(before)
    expect(saved).toEqual([])
    instance.destroy()
    expect(() => instance.replaceSettings(planner())).toThrow('closed')
  })
})
