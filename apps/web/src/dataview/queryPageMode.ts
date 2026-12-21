import { type DvAst, parseDql } from '@opal/core/dataview'

type Field = Extract<DvAst['operations'][number], { type: 'where' }>['clause']

// `file.*` properties that serialize from fields-only pages. Everything else
// (outlinks, inlinks, lists, tasks, starred) reads data those pages omit.
const FILE_PROPERTIES: Record<string, true> = {
  path: true,
  name: true,
  folder: true,
  ext: true,
  link: true,
  tags: true,
  etags: true,
  aliases: true,
  day: true,
  ctime: true,
  mtime: true,
  cday: true,
  mday: true,
  size: true,
  frontmatter: true,
  fields: true,
}

// Pure value functions. None resolves links, evaluates callbacks, or reads a row.
const FUNCTIONS: Record<string, true> = {
  contains: true,
  icontains: true,
  econtains: true,
  containsword: true,
  length: true,
  lower: true,
  upper: true,
  startswith: true,
  endswith: true,
  default: true,
  ldefault: true,
  choice: true,
  number: true,
  string: true,
  round: true,
  floor: true,
  ceil: true,
  trunc: true,
  min: true,
  max: true,
  sum: true,
  join: true,
  replace: true,
  regextest: true,
  substring: true,
  truncate: true,
  nonnull: true,
}

// Walk `a.b["c"][0]`. A chain may cross a link into another page, so no key may
// name `file` (case-insensitively): that is the only route to omitted data.
function chainIsFieldsOnly(field: Field): boolean {
  const keys: string[] = []
  let node = field
  while (node.type === 'index') {
    const { index } = node
    if (index.type !== 'literal') return false
    if (typeof index.value === 'string') keys.unshift(index.value.toLowerCase())
    else if (typeof index.value !== 'number') return false
    node = node.object
  }
  if (node.type !== 'variable') return false
  const root = node.name.toLowerCase()
  if (root === 'this' || root === 'row' || root === 'rows') return false
  if (root !== 'file') return !keys.includes('file')
  const [property, ...rest] = keys
  // Bare `file` and `file[0]` expose the whole object.
  return (
    property !== undefined && Object.hasOwn(FILE_PROPERTIES, property) && !rest.includes('file')
  )
}

function fieldsOnly(field: Field): boolean {
  switch (field.type) {
    case 'literal':
      return field.value === null || typeof field.value !== 'object'
    case 'variable':
    case 'index':
      return chainIsFieldsOnly(field)
    case 'negated':
      return fieldsOnly(field.child)
    case 'binaryop':
      return fieldsOnly(field.left) && fieldsOnly(field.right)
    case 'function':
      return (
        field.func.type === 'variable' &&
        Object.hasOwn(FUNCTIONS, field.func.name) &&
        field.arguments.every(fieldsOnly)
      )
    default:
      // Lists, objects and lambdas can hide row access or callbacks.
      return false
  }
}

function markdownSource(source: DvAst['source']): boolean {
  switch (source.type) {
    case 'folder':
      return !/\.csv$/i.test(source.folder)
    case 'tag':
      return true
    case 'negate':
      return markdownSource(source.child)
    case 'binaryop':
      return markdownSource(source.left) && markdownSource(source.right)
    default:
      // csv(), incoming and outgoing link sources read omitted data.
      return false
  }
}

function canUseFields({ header, source, operations }: DvAst): boolean {
  if (!markdownSource(source)) return false
  if (header.type === 'table') {
    if (!header.fields.every(({ field }) => fieldsOnly(field))) return false
  } else if (header.type === 'list') {
    if (header.format && !fieldsOnly(header.format)) return false
  } else return false

  return operations.every((op) => {
    switch (op.type) {
      case 'where':
        return fieldsOnly(op.clause)
      case 'sort':
        return op.fields.every(({ field }) => fieldsOnly(field))
      case 'limit':
        return op.amount.type === 'literal' && typeof op.amount.value === 'number'
      default:
        // GROUP BY exposes whole rows; FLATTEN can rebind names.
        return false
    }
  })
}

export function queryPageMode(dql: string): 'fields' | 'full' {
  try {
    return canUseFields(parseDql(dql)) ? 'fields' : 'full'
  } catch {
    // Leave syntax errors to the normal query renderer.
    return 'full'
  }
}
