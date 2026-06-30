import { describe, expect, it } from 'vitest'
import { highlightCodeBlock } from '../src/markdown/codeBlock'
import { isYamlPath } from '../src/markdown/util'

describe('isYamlPath', () => {
  it('accepts YAML file extensions case-insensitively', () => {
    expect(isYamlPath('notes/config.yaml')).toBe(true)
    expect(isYamlPath('notes/config.yml')).toBe(true)
    expect(isYamlPath('notes/Config.YaML')).toBe(true)
    expect(isYamlPath('notes/Config.YmL')).toBe(true)
  })

  it('rejects paths that are not YAML files', () => {
    expect(isYamlPath('notes/config.yaml.md')).toBe(false)
    expect(isYamlPath('notes/config')).toBe(false)
    expect(isYamlPath('.yaml')).toBe(false)
    expect(isYamlPath('notes/.yml')).toBe(false)
  })

  it('accepts hidden files with YAML extensions', () => {
    expect(isYamlPath('notes/.config.yaml')).toBe(true)
    expect(isYamlPath('notes/.yamllint.yml')).toBe(true)
  })
})

describe('highlightCodeBlock', () => {
  it('renders YAML as highlighted preformatted code instead of Markdown', () => {
    const html = highlightCodeBlock('# comment\nkey: value\n', 'yaml')

    expect(html).toContain('<pre')
    expect(html).toContain('<code')
    expect(html).toContain('language-yaml')
    expect(html).toContain('hljs-comment')
    expect(html).toContain('# comment')
    expect(html).not.toContain('<h1')
    expect(html).not.toContain('</h1>')
  })

  it('escapes HTML-like YAML values', () => {
    const html = highlightCodeBlock('html: <script>alert("x")</script>\n', 'yaml')

    expect(html).toContain('<pre')
    expect(html).toContain('<code')
    expect(html).toContain('language-yaml')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('</script>')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
  })
})
