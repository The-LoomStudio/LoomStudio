import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '../..')
const clientSrcRoot = resolve(repositoryRoot, 'apps/studio-client/src')
const uiSrcRoot = resolve(repositoryRoot, 'packages/loom-ui/src')
const testsRoot = resolve(repositoryRoot, 'tests')
const abstractsRoot = resolve(clientSrcRoot, 'styles/abstracts')

// Ratchet ceiling for remaining justified !important rules (inline-style overrides & [hidden] contracts).
const MAX_IMPORTANT_COUNT = 128

const failures = []

function walkFiles(dir, extensions, result = []) {
  if (!existsSync(dir)) return result
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      walkFiles(fullPath, extensions, result)
    } else if (extensions.has(extname(entry.name))) {
      result.push(fullPath)
    }
  }
  return result
}

function lexStyleSource(source, { stripStrings = false } = {}) {
  let out = ''
  let i = 0
  const len = source.length

  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      continue
    }

    // Block comment (preserve newlines for accurate line numbers)
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      if (i < len) i += 2
      continue
    }

    // Quoted string
    if (ch === '\'' || ch === '"') {
      const quote = ch
      let buf = quote
      let newlines = ''
      i += 1
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len) {
          if (source[i + 1] === '\n') newlines += '\n'
          buf += c + source[i + 1]
          i += 2
          continue
        }
        buf += c
        if (c === '\n') newlines += '\n'
        i += 1
        if (c === quote) break
      }
      out += stripStrings ? `''${newlines}` : buf
      continue
    }

    // Unquoted url(...) so protocols like url(http://...) are not misread as line comments
    if (
      (ch === 'u' || ch === 'U')
      && source.slice(i, i + 4).toLowerCase() === 'url('
      && (i === 0 || !/[\w-]/.test(source[i - 1]))
    ) {
      let j = i + 4
      while (j < len && /\s/.test(source[j])) j += 1
      if (j < len && source[j] !== '\'' && source[j] !== '"') {
        let buf = source.slice(i, j)
        let newlines = ''
        while (j < len) {
          const c = source[j]
          if (c === '\\' && j + 1 < len) {
            if (source[j + 1] === '\n') newlines += '\n'
            buf += c + source[j + 1]
            j += 2
            continue
          }
          buf += c
          if (c === '\n') newlines += '\n'
          j += 1
          if (c === ')') break
        }
        out += stripStrings ? `url()${newlines}` : buf
        i = j
        continue
      }
    }

    out += ch
    i += 1
  }

  return out
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'of', 'instanceof', 'typeof',
  'void', 'delete', 'await', 'yield', 'else', 'do', 'new', 'export', 'default',
])

function lexJsSource(source, { stripStrings = false } = {}) {
  let out = ''
  let i = 0
  const len = source.length
  // Stack entries: 'block' for normal `{...}`, 'template' for `${...}` inside a template literal
  const braceStack = []
  let inTemplateText = false
  let canStartRegex = true

  while (i < len) {
    if (inTemplateText) {
      const ch = source[i]
      if (ch === '\\' && i + 1 < len) {
        if (source[i + 1] === '\n') out += '\n'
        if (!stripStrings) out += ch + source[i + 1]
        i += 2
        continue
      }
      if (ch === '`') {
        out += stripStrings ? ' ' : '`'
        inTemplateText = false
        canStartRegex = false
        i += 1
        continue
      }
      if (ch === '$' && source[i + 1] === '{') {
        out += stripStrings ? ' ' : '${'
        braceStack.push('template')
        inTemplateText = false
        canStartRegex = true
        i += 2
        continue
      }
      if (ch === '\n' || !stripStrings) out += ch
      i += 1
      continue
    }

    const ch = source[i]
    const next = source[i + 1]

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      if (i < len) i += 2
      continue
    }

    // Regex literal (only scan on single line; ignore JSX `</tag>` and `<tag />`)
    if (ch === '/' && canStartRegex && next !== '>') {
      let prevNonSpaceIdx = i - 1
      while (prevNonSpaceIdx >= 0 && /\s/.test(source[prevNonSpaceIdx])) prevNonSpaceIdx -= 1
      if (prevNonSpaceIdx < 0 || source[prevNonSpaceIdx] !== '<') {
        let j = i + 1
        let inClass = false
        let closed = false
        while (j < len && source[j] !== '\n') {
          const rc = source[j]
          if (rc === '\\' && j + 1 < len && source[j + 1] !== '\n') {
            j += 2
            continue
          }
          if (rc === '[') inClass = true
          else if (rc === ']') inClass = false
          else if (rc === '/' && !inClass) {
            j += 1
            while (j < len && /[a-z]/i.test(source[j])) j += 1
            closed = true
            break
          }
          j += 1
        }
        if (closed) {
          out += stripStrings ? ' ' : source.slice(i, j)
          canStartRegex = false
          i = j
          continue
        }
      }
    }

    // Single or double quoted string
    if (ch === '\'' || ch === '"') {
      const quote = ch
      let buf = quote
      let newlines = ''
      i += 1
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len) {
          if (source[i + 1] === '\n') newlines += '\n'
          buf += c + source[i + 1]
          i += 2
          continue
        }
        buf += c
        if (c === '\n') newlines += '\n'
        i += 1
        if (c === quote) break
      }
      out += stripStrings ? `''${newlines}` : buf
      canStartRegex = false
      continue
    }

    // Template literal start
    if (ch === '`') {
      out += stripStrings ? ' ' : '`'
      inTemplateText = true
      i += 1
      continue
    }

    // Braces inside JS or `${...}`
    if (ch === '{') {
      braceStack.push('block')
      out += ch
      canStartRegex = true
      i += 1
      continue
    }
    if (ch === '}') {
      const kind = braceStack.pop()
      if (kind === 'template') {
        out += stripStrings ? ' ' : '}'
        inTemplateText = true
        i += 1
        continue
      }
      out += ch
      canStartRegex = true
      i += 1
      continue
    }

    // Track token context for regex vs division disambiguation
    if (ch === '!' && next !== '=') {
      // Postfix non-null assertion (`x! / y`) keeps `canStartRegex === false`; prefix `!/re/` keeps it `true`
      out += ch
      i += 1
      continue
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out += ch + next
      i += 2
      continue
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1
      while (j < len && /[\w$]/.test(source[j])) j += 1
      const word = source.slice(i, j)
      out += word
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word)
      i = j
      continue
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1
      while (j < len && /[\w.]/.test(source[j])) j += 1
      out += source.slice(i, j)
      canStartRegex = false
      i = j
      continue
    }
    if (!/\s/.test(ch)) {
      canStartRegex = ch !== ')' && ch !== ']'
    }

    out += ch
    i += 1
  }

  return out
}

function stripGlobalFunctions(source) {
  let out = ''
  let i = 0
  while (i < source.length) {
    if (source.startsWith(':global(', i)) {
      let depth = 1
      i += 8
      while (i < source.length && depth > 0) {
        if (source[i] === '(') depth += 1
        else if (source[i] === ')') depth -= 1
        i += 1
      }
    } else {
      out += source[i]
      i += 1
    }
  }
  return out
}

function resolveLocalPartial(fromFile, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const dir = dirname(fromFile)
  const base = spec.endsWith('.scss') ? spec.slice(0, -5) : spec
  const parts = base.split('/')
  const name = parts.pop()
  const prefix = parts.length ? `${parts.join('/')}/` : ''
  const candidates = [
    resolve(dir, `${prefix}_${name}.scss`),
    resolve(dir, `${prefix}${name}.scss`),
  ]
  return candidates.find(candidate => existsSync(candidate)) ?? null
}

function extractDeclaredUsedAnnotations(rawSource) {
  const declared = new Set()
  for (const match of rawSource.matchAll(/\/\/\s*style-guard-used:\s*([^\n]+)/g)) {
    for (const item of match[1].split(',')) {
      const trimmed = item.trim()
      if (trimmed) declared.add(trimmed)
    }
  }
  return declared
}

function extractDefinedClassesFromFile(scssPath, visited = new Set()) {
  if (visited.has(scssPath)) return { classes: new Set(), declaredUsed: new Set() }
  visited.add(scssPath)

  const raw = readFileSync(scssPath, 'utf8')
  const declaredUsed = extractDeclaredUsedAnnotations(raw)
  const classes = new Set()

  const noComments = lexStyleSource(raw, { stripStrings: false })
  // Follow relative local partials (@use './studio-page-dock') belonging to the same CSS Module
  for (const useMatch of noComments.matchAll(/^\s*@use\s+['"]([^'"]+)['"]/gm)) {
    const spec = useMatch[1]
    const partialPath = resolveLocalPartial(scssPath, spec)
    // Only aggregate partials that start with `_` in the same directory (module fragments, not shared mixins)
    if (partialPath && dirname(partialPath) === dirname(scssPath) && partialPath.split('/').pop().startsWith('_')) {
      const sub = extractDefinedClassesFromFile(partialPath, visited)
      for (const cls of sub.classes) classes.add(cls)
      for (const cls of sub.declaredUsed) declaredUsed.add(cls)
    }
  }

  let cleaned = lexStyleSource(raw, { stripStrings: true })
    .replace(/@(?:use|forward|include|import)\b[^;{]*;/g, '')
  cleaned = stripGlobalFunctions(cleaned)

  const tokens = cleaned.split(/([{}])/)
  for (let idx = 0; idx < tokens.length; idx += 1) {
    if (tokens[idx] === '{' && idx > 0) {
      const prev = tokens[idx - 1]
      if (prev.endsWith('#')) continue
      let header = prev.split(';').pop() ?? ''
      if (header.trim().startsWith('@')) continue
      if (header.includes(':global')) {
        header = header.replace(/:global\b[^\n,]*/g, '')
      }
      for (const clsMatch of header.matchAll(/(?<![0-9-])\.([a-zA-Z_][\w-]*)/g)) {
        classes.add(clsMatch[1])
      }
    }
  }

  return { classes, declaredUsed }
}

const styleFiles = [
  ...walkFiles(clientSrcRoot, new Set(['.scss', '.css'])),
  ...walkFiles(uiSrcRoot, new Set(['.scss', '.css'])),
]

// 1. Style anti-patterns & !important ratchet check
let totalImportant = 0
const rawBreakpointRegex = /@media\s*\(\s*max-width\s*:\s*(?:480|640|760|768|820)px\s*\)/g
const rawReducedMotionRegex = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g

for (const file of styleFiles) {
  const relPath = relative(repositoryRoot, file)
  const raw = readFileSync(file, 'utf8')
  const noComments = lexStyleSource(raw, { stripStrings: false })

  const importantHits = noComments.match(/!important\b/g)
  if (importantHits) totalImportant += importantHits.length

  const lines = noComments.split('\n')
  const isClientScss = file.startsWith(clientSrcRoot) && file.endsWith('.scss') && !file.startsWith(abstractsRoot)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/transition\s*:[^;]*\ball\b/.test(line)) {
      failures.push(`${relPath}:${i + 1}: avoid 'transition: all'; list explicit animated properties`)
    }
    if (/:has\(\s*\*\s*\)/.test(line)) {
      failures.push(`${relPath}:${i + 1}: avoid unbounded ':has(*)'; scope with direct-child ':has(> *)' or explicit selector`)
    }
    if (isClientScss && rawBreakpointRegex.test(line)) {
      rawBreakpointRegex.lastIndex = 0
      failures.push(`${relPath}:${i + 1}: use '@include respond-below(...)' instead of hardcoded standard max-width media query`)
    }
    if (isClientScss && rawReducedMotionRegex.test(line)) {
      rawReducedMotionRegex.lastIndex = 0
      failures.push(`${relPath}:${i + 1}: use '@include reduced-motion' instead of raw prefers-reduced-motion media query`)
    }
  }
}

if (totalImportant > MAX_IMPORTANT_COUNT) {
  failures.push(`Total !important count (${totalImportant}) exceeds ratchet ceiling (${MAX_IMPORTANT_COUNT}). Use '@include elevate-specificity' instead.`)
}

// 2. CSS Modules bidirectional class integrity (missing TSX refs & orphan SCSS classes)
const scssModules = styleFiles.filter(file => file.endsWith('.module.scss'))
const definedByModule = new Map()
const usedByModule = new Map()

for (const modPath of scssModules) {
  const info = extractDefinedClassesFromFile(modPath)
  definedByModule.set(modPath, info.classes)
  usedByModule.set(modPath, new Set(info.declaredUsed))
}

const tsFiles = [
  ...walkFiles(clientSrcRoot, new Set(['.ts', '.tsx'])),
  ...walkFiles(testsRoot, new Set(['.ts', '.tsx'])),
]

for (const tsPath of tsFiles) {
  const relTs = relative(repositoryRoot, tsPath)
  const raw = readFileSync(tsPath, 'utf8')
  const noComments = lexJsSource(raw, { stripStrings: false })
  let codeNoStrings = null

  for (const imp of noComments.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]+\.module\.scss)['"]/g)) {
    const ident = imp[1]
    const targetPath = resolve(dirname(tsPath), imp[2])
    if (!definedByModule.has(targetPath)) {
      failures.push(`${relTs}: imports non-existent CSS Module '${imp[2]}'`)
      continue
    }

    const definedSet = definedByModule.get(targetPath)
    const usedSet = usedByModule.get(targetPath)

    // Strip string literals & template text (keeping ${...} expressions) after capturing import paths
    codeNoStrings ??= lexJsSource(noComments, { stripStrings: true })

    const dotRegex = new RegExp(`\\b${ident}\\.([a-zA-Z_][\\w-]*)`, 'g')
    for (const hit of codeNoStrings.matchAll(dotRegex)) {
      const cls = hit[1]
      const afterIdx = hit.index + hit[0].length
      // Ignore method calls on shadowed local variables like `const styles = getComputedStyle(...); styles.getPropertyValue(...)`
      if (codeNoStrings[afterIdx] === '(') continue
      usedSet.add(cls)
      if (!definedSet.has(cls)) {
        failures.push(`${relTs}: references missing CSS Module class '${ident}.${cls}' (not defined in ${relative(repositoryRoot, targetPath)})`)
      }
    }

    // Match bracket literal accesses on noComments (before stripping strings): styles['foo']
    const bracketRegex = new RegExp(`\\b${ident}\\[\\s*['"]([^'"]+)['"]\\s*\\]`, 'g')
    for (const hit of noComments.matchAll(bracketRegex)) {
      const cls = hit[1]
      usedSet.add(cls)
      if (!definedSet.has(cls)) {
        failures.push(`${relTs}: references missing CSS Module class "${ident}['${cls}']" (not defined in ${relative(repositoryRoot, targetPath)})`)
      }
    }
  }

  // Respect explicit scoped class name assertions in tests (airp__module-name__localName)
  for (const scoped of noComments.matchAll(/airp__([\w-]+)__([\w-]+)/g)) {
    const modStem = scoped[1].replace(/_module$/, '')
    const cls = scoped[2]
    for (const [modPath, usedSet] of usedByModule.entries()) {
      if (modPath.endsWith(`/${modStem}.module.scss`) || modPath.endsWith(`/${scoped[1]}.scss`)) {
        usedSet.add(cls)
      }
    }
  }
}

for (const [modPath, definedSet] of definedByModule.entries()) {
  const usedSet = usedByModule.get(modPath)
  const orphans = [...definedSet].filter(cls => !usedSet.has(cls)).sort()
  if (orphans.length > 0) {
    failures.push(`${relative(repositoryRoot, modPath)}: unused CSS Module class(es): ${orphans.join(', ')}`)
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`✗ ${failure}`)
  }
  process.exit(1)
}

console.log(`Style health check passed (${scssModules.length} CSS Modules verified, !important count: ${totalImportant}/${MAX_IMPORTANT_COUNT})`)
