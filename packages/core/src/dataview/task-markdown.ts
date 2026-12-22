import MarkdownIt from 'markdown-it'
import { isLocalLinkTarget, markdownTarget } from '../metadata'
import { inferOutlink } from './values'
import type { DvLink, DvTaskPart } from './types'
import { Link } from './vendor/data-model/value'

// Parse inline Markdown only. Never hand a task to a host Markdown processor:
// it could recursively mount queries, load images or run plugin code.
const markdown = new MarkdownIt({ html: false })
markdown.inline.ruler.before('link', 'task-wikilink', (state, silent) => {
  if (!state.src.startsWith('[[', state.pos)) return false
  const end = state.src.indexOf(']]', state.pos + 2)
  if (end < 0 || end >= state.posMax) return false
  if (!silent) state.push('wiki', '', 0).content = state.src.slice(state.pos + 2, end)
  state.pos = end + 2
  return true
})

export function taskParts(text: string, resolve: (link: Link) => DvLink): DvTaskPart[] | undefined {
  if (!/[*_~`[<&\\]/.test(text)) return
  const tokens = markdown.parseInline(text, {})[0]?.children
  if (!tokens) return
  const parts: DvTaskPart[] = []
  const stack = [parts]
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const current = stack[stack.length - 1]
    switch (token.type) {
      case 'em_open':
      case 'strong_open':
      case 's_open': {
        const children: DvTaskPart[] = []
        const tag = token.type === 'em_open' ? 'em' : token.type === 's_open' ? 's' : 'strong'
        current.push({ tag, children })
        stack.push(children)
        break
      }
      case 'em_close':
      case 'strong_close':
      case 's_close':
        stack.pop()
        break
      case 'code_inline':
        current.push({ tag: 'code', children: [token.content] })
        break
      case 'wiki': {
        const [path, alias] = token.content.split('|', 2)
        const target = path.trim()
        if (isLocalLinkTarget(target)) current.push(resolve(Link.infer(target, false, alias)))
        else current.push(alias || target)
        break
      }
      case 'link_open': {
        const url = String(token.attrGet('href') ?? '')
        let label = ''
        while (++i < tokens.length && tokens[i].type !== 'link_close') label += tokens[i].content
        if (/^(?:https?:\/\/|mailto:)/i.test(url) && URL.canParse(url)) {
          current.push({ kind: 'external', url, label })
        } else {
          const target = markdownTarget(url)
          current.push(isLocalLinkTarget(target) ? resolve(inferOutlink(target, label)) : label)
        }
        break
      }
      case 'softbreak':
      case 'hardbreak':
        current.push('\n')
        break
      default:
        if (token.content) current.push(token.content)
    }
  }
  return parts
}
