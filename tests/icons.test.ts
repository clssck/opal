import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { describe, expect, it } from 'vitest'
import { ICON_THEME_IDS, ICON_THEME_OPTIONS, isIconThemeId } from '../src/icons/ids'
import { extensionCandidates } from '../src/icons/match'
import { catppuccinTheme } from '../src/icons/themes/catppuccin'
import {
  defaults as catppuccinDefaults,
  fileExtensions as catppuccinFileExtensions,
  fileNames as catppuccinFileNames,
  folderNames as catppuccinFolderNames,
  folderNamesExpanded as catppuccinFolderNamesExpanded,
} from '../src/icons/themes/catppuccin/associations.generated'
import { resolveCatppuccinIconId } from '../src/icons/themes/catppuccin/resolve'
import { resolveMaterialIconId } from '../src/icons/themes/material/resolve'
import {
  defaults as vscodeIconsDefaults,
  fileExtensions as vscodeIconsFileExtensions,
  fileNames as vscodeIconsFileNames,
  folderNames as vscodeIconsFolderNames,
  folderNamesExpanded as vscodeIconsFolderNamesExpanded,
} from '../src/icons/themes/vscode-icons/associations.generated'
import { resolveVscodeIconsIconId } from '../src/icons/themes/vscode-icons/resolve'
import type { IconCtx } from '../src/icons/types'

const file = (name: string): IconCtx => ({
  kind: 'file',
  name,
  ext: name.toLowerCase().split('.').pop() ?? '',
  expanded: false,
})
const folder = (name: string, expanded = false): IconCtx => ({
  kind: 'folder',
  name,
  ext: '',
  expanded,
})

interface AssociationTables {
  defaults: { file: string; folder: string; folderExpanded: string }
  fileExtensions: Record<string, string>
  fileNames: Record<string, string>
  folderNames: Record<string, string>
  folderNamesExpanded: Record<string, string>
}

const catppuccinAssociations: AssociationTables = {
  defaults: catppuccinDefaults,
  fileExtensions: catppuccinFileExtensions,
  fileNames: catppuccinFileNames,
  folderNames: catppuccinFolderNames,
  folderNamesExpanded: catppuccinFolderNamesExpanded,
}
const vscodeIconsAssociations: AssociationTables = {
  defaults: vscodeIconsDefaults,
  fileExtensions: vscodeIconsFileExtensions,
  fileNames: vscodeIconsFileNames,
  folderNames: vscodeIconsFolderNames,
  folderNamesExpanded: vscodeIconsFolderNamesExpanded,
}

const iconThemeRoot = url.fileURLToPath(new URL('../src/icons/themes/', import.meta.url))
const catppuccinFlavors = ['latte', 'frappe', 'macchiato', 'mocha'] as const

function associationBasenames(tables: AssociationTables): string[] {
  return [
    ...new Set([
      ...Object.values(tables.defaults),
      ...Object.values(tables.fileExtensions),
      ...Object.values(tables.fileNames),
      ...Object.values(tables.folderNames),
      ...Object.values(tables.folderNamesExpanded),
    ]),
  ].sort()
}

function svgBasenames(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.svg'))
    .map((name) => name.slice(0, -'.svg'.length))
    .sort()
}

describe('icon theme ID contract', () => {
  it('keeps option IDs in exact source-of-truth order', () => {
    expect(ICON_THEME_OPTIONS.map((option) => option.id)).toEqual(ICON_THEME_IDS)
  })

  it('accepts every declared icon theme ID', () => {
    for (const id of ICON_THEME_IDS) {
      expect(isIconThemeId(id)).toBe(true)
    }
  })

  it('rejects non-icon-theme IDs', () => {
    for (const value of ['', 'Material', 'vscode_icons', 'missing', null, undefined, 0, {}, []]) {
      expect(isIconThemeId(value)).toBe(false)
    }
  })
})

describe('extensionCandidates', () => {
  it('lists compound extensions longest-first', () => {
    expect(extensionCandidates('component.test.ts')).toEqual(['test.ts', 'ts'])
    expect(extensionCandidates('archive.tar.gz')).toEqual(['tar.gz', 'gz'])
  })

  it('returns the single extension for a simple name', () => {
    expect(extensionCandidates('Foo.md')).toEqual(['md'])
  })

  it('treats a leading dot as extensionless (mirrors extOf)', () => {
    expect(extensionCandidates('.env')).toEqual([])
    expect(extensionCandidates('Makefile')).toEqual([])
  })
})

describe('resolveMaterialIconId', () => {
  it('prefers an exact filename over its extension', () => {
    // package.json would match the json extension, but the name wins.
    expect(resolveMaterialIconId(file('package.json'))).toBe('nodejs')
    expect(resolveMaterialIconId(file('vite.config.ts'))).toBe('vite')
  })

  it('matches filenames case-insensitively', () => {
    expect(resolveMaterialIconId(file('README.md'))).toBe('readme')
  })

  it('falls back to the extension when no name matches', () => {
    expect(resolveMaterialIconId(file('notes.md'))).toBe('markdown')
    expect(resolveMaterialIconId(file('App.tsx'))).toBe('react_ts')
    expect(resolveMaterialIconId(file('main.ts'))).toBe('typescript')
  })

  it('matches extensions case-insensitively', () => {
    expect(resolveMaterialIconId(file('photo.PNG'))).toBe('image')
  })

  it('uses the shortest matching compound extension', () => {
    // "module.css" is not mapped, so it falls through to "css".
    expect(resolveMaterialIconId(file('styles.module.css'))).toBe('css')
  })

  it('returns the default file icon for an unknown extension', () => {
    expect(resolveMaterialIconId(file('mystery.xyz'))).toBe('file')
  })

  it('resolves named folders with open/closed variants, case-insensitively', () => {
    expect(resolveMaterialIconId(folder('src'))).toBe('folder-src')
    expect(resolveMaterialIconId(folder('src', true))).toBe('folder-src-open')
    expect(resolveMaterialIconId(folder('Components'))).toBe('folder-components')
  })

  it('falls back to the generic folder icon for unknown folders', () => {
    expect(resolveMaterialIconId(folder('whatever'))).toBe('folder')
    expect(resolveMaterialIconId(folder('whatever', true))).toBe('folder-open')
  })
})

describe('resolveCatppuccinIconId', () => {
  it('prefers exact filenames and then falls back to extensions', () => {
    expect(resolveCatppuccinIconId(file('package.json'))).toBe('package-json')
    expect(resolveCatppuccinIconId(file('App.tsx'))).toBe('typescript-react')
    expect(resolveCatppuccinIconId(file('main.ts'))).toBe('typescript')
  })

  it('resolves folders and generic fallbacks', () => {
    expect(resolveCatppuccinIconId(folder('src'))).toBe('folder_src')
    expect(resolveCatppuccinIconId(folder('src', true))).toBe('folder_src_open')
    expect(resolveCatppuccinIconId(folder('whatever'))).toBe('_folder')
    expect(resolveCatppuccinIconId(file('mystery.xyz'))).toBe('_file')
  })

  it('uses mocha SVGs when the app theme is not a Catppuccin flavor', () => {
    const githubDark = catppuccinTheme.resolve({ ...file('package.json'), flavor: 'github-dark' })
    const mocha = catppuccinTheme.resolve({ ...file('package.json'), flavor: 'mocha' })

    expect(githubDark.markup).toBeTruthy()
    expect(githubDark.markup).toBe(mocha.markup)
  })
})

describe('resolveVscodeIconsIconId', () => {
  it('prefers exact filenames and then falls back to extensions', () => {
    expect(resolveVscodeIconsIconId(file('package.json'))).toBe('file_type_node')
    expect(resolveVscodeIconsIconId(file('App.tsx'))).toBe('file_type_reactts')
    expect(resolveVscodeIconsIconId(file('main.ts'))).toBe('file_type_typescript')
  })

  it('resolves folders and generic fallbacks', () => {
    expect(resolveVscodeIconsIconId(folder('src'))).toBe('folder_type_src')
    expect(resolveVscodeIconsIconId(folder('src', true))).toBe('folder_type_src_opened')
    expect(resolveVscodeIconsIconId(folder('whatever'))).toBe('default_folder')
    expect(resolveVscodeIconsIconId(file('mystery.xyz'))).toBe('default_file')
  })
})

describe('vendored icon pack associations', () => {
  it('references exactly the vendored Catppuccin SVG basenames in every flavor', () => {
    const expected = associationBasenames(catppuccinAssociations)

    for (const flavor of catppuccinFlavors) {
      expect(svgBasenames(path.join(iconThemeRoot, 'catppuccin', 'svg', flavor))).toEqual(expected)
    }
  })

  it('references exactly the vendored VS Code SVG basenames', () => {
    expect(svgBasenames(path.join(iconThemeRoot, 'vscode-icons', 'svg'))).toEqual(
      associationBasenames(vscodeIconsAssociations),
    )
  })
})
