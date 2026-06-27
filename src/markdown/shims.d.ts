// Ambient declarations for markdown-it plugins that ship without their own
// TypeScript types. Typed against markdown-it's plugin signatures so md.use()
// stays checked.

declare module 'markdown-it-footnote' {
  import type MarkdownIt from 'markdown-it'

  const plugin: (md: MarkdownIt) => void
  export default plugin
}

declare module 'markdown-it-task-lists' {
  import type MarkdownIt from 'markdown-it'

  interface TaskListsOptions {
    enabled?: boolean
    label?: boolean
    labelAfter?: boolean
  }
  const plugin: (md: MarkdownIt, options?: TaskListsOptions) => void
  export default plugin
}

declare module 'markdown-it-texmath' {
  import type MarkdownIt from 'markdown-it'

  interface TexmathOptions {
    engine: unknown
    delimiters?: string | string[]
    katexOptions?: Record<string, unknown>
    outerSpace?: boolean
    macros?: Record<string, string>
  }
  const plugin: (md: MarkdownIt, options?: TexmathOptions) => void
  export default plugin
}
