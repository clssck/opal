import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { type BlockMathRange, collectBlockMathRanges } from '../src/editor/blockMath'

function collect(source: string): BlockMathRange[] {
  return collectBlockMathRanges(Text.of(source.split('\n')))
}

describe('collectBlockMathRanges', () => {
  it('collects same-line quoted block math inside a callout', () => {
    const tex = String.raw`\int_0^1 x^2 \, dx = \tfrac{1}{3}`
    const source = ['> [!example] Math', String.raw`> Inline $e^{i\pi}+1=0$`, `> $$${tex}$$`].join(
      '\n',
    )

    expect(collect(source)).toEqual([{ from: source.lastIndexOf('> $$'), to: source.length, tex }])
  })

  it('strips quote prefixes from quoted multiline block math', () => {
    const source = ['> $$', '> a &= b', '> c &= d', '> $$'].join('\n')

    expect(collect(source)).toEqual([{ from: 0, to: source.length, tex: 'a &= b\nc &= d' }])
  })

  it('does not collect quoted multiline math after an unquoted continuation', () => {
    const source = ['> $$', 'a &= b', '> $$'].join('\n')

    expect(collect(source)).toEqual([])
  })

  it('preserves leading greater-than characters in ordinary unquoted block math', () => {
    const source = ['$$', '> x', '$$'].join('\n')

    expect(collect(source)).toEqual([{ from: 0, to: source.length, tex: '> x' }])
  })
})
