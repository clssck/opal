import { describe, expect, it } from 'vitest'
import { stripComments } from '../src/markdown/obsidian'

describe('stripComments', () => {
  it('strips a single-line %% comment %% span', () => {
    expect(stripComments('a %% hi %% b')).toBe('a  b')
  })

  it('hides a multi-line block delimited by bare %% lines (no leak)', () => {
    expect(stripComments('%%\nsecret\n%%')).toBe('\n\n')
  })

  it('hides Waypoint markers but keeps the generated list between them', () => {
    const out = stripComments('%% Begin Waypoint %%\n- [[A]]\n%% End Waypoint %%')
    expect(out).not.toContain('Waypoint')
    expect(out).toContain('- [[A]]')
  })

  it('preserves line count so data-line stamps stay aligned', () => {
    expect(stripComments('# H\n%% c %%\ntext').split('\n')).toHaveLength(3)
  })

  it('leaves %% inside inline code untouched', () => {
    expect(stripComments('use `%% raw %%` here')).toBe('use `%% raw %%` here')
  })
})
