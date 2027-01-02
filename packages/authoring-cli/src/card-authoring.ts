import { lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseDocument, stringify } from 'yaml'
import type { JsonObject } from '@loom-studio/shared'
import { ValidationCliError } from './errors.js'

export type CardOpeningEntry = {
  id: string
  title?: string
  content: string
}

export type CardOpeningSpec = {
  id: string
  title?: string
  content: string
  alternatives?: CardOpeningEntry[]
}

export type CardRuleSpec = {
  id: string
  kind: 'rule' | 'extractor'
  name?: string
  enabled?: boolean
  pattern: string
  flags?: string
  replacement?: string
  replacementFile?: string
  scope?: string
  orderIndex?: number
  metadata?: JsonObject
}

export type CompiledCardAuthoring = {
  id?: string
  name: string
  userName?: string
  description?: string
  version?: string
  author?: string
  authorNote?: string
  tags?: string[]
  opening: CardOpeningSpec
  rules: CardRuleSpec[]
  macros?: Record<string, string>
  extensionPackages?: Array<{
    packageId: string
    version?: string
    displayName?: string
    zipBase64: string
  }>
}

function parseYamlObject(text: string, path: string): Record<string, unknown> {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) {
    throw new ValidationCliError(
      `${path}: ${[...doc.errors, ...doc.warnings].map(e => e.message).join('; ')}`,
      'card.invalid_yaml',
    )
  }
  const raw = doc.toJS({ maxAliasCount: 0 })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationCliError(`${path}: Expected a YAML object`, 'card.invalid_schema')
  }
  return raw as Record<string, unknown>
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function readRootManifestFallback(projectDir: string): Promise<Record<string, unknown>> {
  const manifestPath = join(projectDir, 'manifest.json')
  if (!(await exists(manifestPath))) return {}
  try {
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

/**
 * Compile a unified card authoring directory:
 * - authoring/card/card.yaml (metadata inherits omitted fields from root manifest.json)
 * - authoring/card/openings/*.md (zero-header Markdown, strictly single-string opening contract)
 * - authoring/rules/*.yaml (regex replacement rules & text extractors, optional external .md templates)
 */
export async function compileCardAuthoringDirectory(projectDirectory: string): Promise<CompiledCardAuthoring> {
  const rootDir = resolve(projectDirectory)
  const manifest = await readRootManifestFallback(rootDir)
  const authoringDir = (await exists(join(rootDir, 'authoring'))) ? join(rootDir, 'authoring') : rootDir
  const cardDir = join(authoringDir, 'card')
  const cardYamlPath = join(cardDir, 'card.yaml')

  if (!(await exists(cardYamlPath))) {
    throw new ValidationCliError(`Missing card.yaml at ${cardYamlPath}`, 'card.missing_card_yaml')
  }

  const raw = parseYamlObject(await readFile(cardYamlPath, 'utf8'), cardYamlPath)

  // Guardrail #1: strictly reject multi-message opening formats (entries / role)
  if (raw.opening && typeof raw.opening === 'object' && !Array.isArray(raw.opening)) {
    const opObj = raw.opening as Record<string, unknown>
    if ('entries' in opObj || 'role' in opObj) {
      throw new ValidationCliError(
        `${cardYamlPath}: Opening must follow the single-string contract (multi-message entries/role are not supported)`,
        'card.invalid_opening_contract',
      )
    }
  }

  const name = (typeof raw.name === 'string' && raw.name.trim())
    || (typeof manifest.displayName === 'string' && manifest.displayName.trim())
    || (typeof manifest.name === 'string' && manifest.name.trim())
    || ''
  if (!name) {
    throw new ValidationCliError(`${cardYamlPath}: "name" is required (or inherit displayName from manifest.json)`, 'card.missing_name')
  }

  const id = (typeof raw.id === 'string' && raw.id.trim())
    || (typeof manifest.id === 'string' && manifest.id.trim())
    || undefined
  const version = (typeof raw.version === 'string' && raw.version.trim())
    || (typeof manifest.version === 'string' && manifest.version.trim())
    || undefined
  const description = (typeof raw.description === 'string')
    ? raw.description
    : (typeof manifest.description === 'string' ? manifest.description : undefined)
  const author = (typeof raw.author === 'string' && raw.author.trim())
    || (typeof manifest.author === 'string' && manifest.author.trim())
    || undefined

  // Resolve zero-header openings/*.md files (strictly single-string opening contract)
  const openingsDir = join(cardDir, 'openings')
  const openingEntries: CardOpeningEntry[] = []
  if (await exists(openingsDir)) {
    const files = (await readdir(openingsDir))
      .filter(f => f.endsWith('.md'))
      .sort((a, b) => a.localeCompare(b))
    for (const file of files) {
      const match = /^(?:\d+-)?(.+)\.md$/.exec(file)
      const slug = match ? match[1]! : file.slice(0, -3)
      const content = await readFile(join(openingsDir, file), 'utf8')
      openingEntries.push({
        id: slug,
        title: slug,
        content: content.replace(/\r\n/g, '\n'),
      })
    }
  }

  let opening: CardOpeningSpec
  if (openingEntries.length > 0) {
    const [primary, ...alternatives] = openingEntries
    opening = {
      id: primary!.id,
      ...(primary!.title ? { title: primary!.title } : {}),
      content: primary!.content,
      ...(alternatives.length > 0 ? { alternatives } : {}),
    }
  } else if (typeof raw.opening === 'string') {
    opening = { id: 'default', content: raw.opening }
  } else if (raw.opening && typeof raw.opening === 'object' && !Array.isArray(raw.opening)) {
    const opObj = raw.opening as Record<string, unknown>
    if (typeof opObj.content !== 'string') {
      throw new ValidationCliError(`${cardYamlPath}: opening.content must be a string`, 'card.invalid_opening')
    }
    opening = {
      id: typeof opObj.id === 'string' && opObj.id.trim() ? opObj.id.trim() : 'default',
      ...(typeof opObj.title === 'string' ? { title: opObj.title } : {}),
      content: opObj.content,
    }
  } else {
    opening = { id: 'default', content: '' }
  }

  // Compile authoring/rules/*.yaml
  const rulesDir = join(authoringDir, 'rules')
  const rules: CardRuleSpec[] = []
  if (await exists(rulesDir)) {
    const ruleFiles = (await readdir(rulesDir))
      .filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))
      .sort((a, b) => a.localeCompare(b))
    for (const [idx, file] of ruleFiles.entries()) {
      const filePath = join(rulesDir, file)
      const ruleObj = parseYamlObject(await readFile(filePath, 'utf8'), filePath)
      const pattern = ruleObj.pattern
      if (typeof pattern !== 'string' || !pattern) {
        throw new ValidationCliError(`${filePath}: rule "pattern" must be a non-empty string`, 'card.invalid_rule')
      }
      const kind = ruleObj.kind === 'extractor' ? 'extractor' : 'rule'
      let replacement = typeof ruleObj.replacement === 'string' ? ruleObj.replacement : undefined
      const replacementFile = typeof ruleObj.replacementFile === 'string' ? ruleObj.replacementFile : undefined
      if (replacementFile) {
        if (isAbsolute(replacementFile) || replacementFile.includes('\\')) {
          throw new ValidationCliError(`${filePath}: replacementFile must be a relative path inside authoring/rules`, 'card.invalid_rule')
        }
        const rulesRoot = await realpath(rulesDir)
        const targetPath = resolve(rulesRoot, replacementFile)
        const lexicalRel = relative(rulesRoot, targetPath)
        if (!lexicalRel || lexicalRel === '..' || lexicalRel.startsWith(`..${sep}`) || isAbsolute(lexicalRel)) {
          throw new ValidationCliError(`${filePath}: replacementFile escapes authoring/rules: ${replacementFile}`, 'card.invalid_rule')
        }
        let resolvedTarget: string
        try {
          resolvedTarget = await realpath(targetPath)
        } catch (error) {
          throw new ValidationCliError(
            `${filePath}: replacementFile not found or unreadable: ${replacementFile}`,
            'card.invalid_rule',
            error instanceof Error ? { cause: error.message } : undefined,
          )
        }
        const rel = relative(rulesRoot, resolvedTarget)
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
          throw new ValidationCliError(`${filePath}: replacementFile escapes authoring/rules: ${replacementFile}`, 'card.invalid_rule')
        }
        replacement = await readFile(resolvedTarget, 'utf8')
      }
      rules.push({
        id: typeof ruleObj.id === 'string' && ruleObj.id.trim() ? ruleObj.id.trim() : file.replace(/\.(ya?ml)$/, ''),
        kind,
        ...(typeof ruleObj.name === 'string' ? { name: ruleObj.name } : {}),
        enabled: ruleObj.enabled !== false,
        pattern,
        ...(typeof ruleObj.flags === 'string' ? { flags: ruleObj.flags } : {}),
        ...(replacement !== undefined ? { replacement } : {}),
        ...(replacementFile ? { replacementFile } : {}),
        ...(typeof ruleObj.scope === 'string' ? { scope: ruleObj.scope } : {}),
        orderIndex: typeof ruleObj.orderIndex === 'number' ? ruleObj.orderIndex : idx,
      })
    }
  }

  return {
    ...(id ? { id } : {}),
    name,
    ...(typeof raw.userName === 'string' ? { userName: raw.userName } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(version ? { version } : {}),
    ...(author ? { author } : {}),
    ...(typeof raw.authorNote === 'string' ? { authorNote: raw.authorNote } : {}),
    ...(Array.isArray(raw.tags) ? { tags: raw.tags.map(String) } : {}),
    opening,
    rules,
    ...(raw.macros && typeof raw.macros === 'object' && !Array.isArray(raw.macros)
      ? { macros: Object.fromEntries(Object.entries(raw.macros as Record<string, unknown>).map(([k, v]) => [k, String(v)])) }
      : {}),
  }
}

/**
 * Unpack a compiled card structure back into clean unified authoring files:
 * - authoring/card/card.yaml
 * - authoring/card/openings/010-<id>.md (zero-header Markdown)
 * - authoring/rules/010-<id>.yaml
 */
export async function writeCardAuthoringDirectory(
  projectDirectory: string,
  card: CompiledCardAuthoring,
): Promise<void> {
  const rootDir = resolve(projectDirectory)
  const cardDir = join(rootDir, 'authoring', 'card')
  const openingsDir = join(cardDir, 'openings')
  await mkdir(openingsDir, { recursive: true })

  const cardYaml: Record<string, unknown> = {
    name: card.name,
    ...(card.userName ? { userName: card.userName } : {}),
    ...(card.description !== undefined ? { description: card.description } : {}),
    ...(card.authorNote ? { authorNote: card.authorNote } : {}),
    ...(card.tags?.length ? { tags: card.tags } : {}),
    ...(card.macros && Object.keys(card.macros).length ? { macros: card.macros } : {}),
  }
  await writeFile(join(cardDir, 'card.yaml'), stringify(cardYaml), 'utf8')

  const allOpenings: CardOpeningEntry[] = [
    { id: card.opening.id || 'default', title: card.opening.title, content: card.opening.content },
    ...(card.opening.alternatives ?? []),
  ]
  for (const [idx, entry] of allOpenings.entries()) {
    const prefix = String((idx + 1) * 10).padStart(3, '0')
    const slug = entry.id.replace(/[^A-Za-z0-9._-]/g, '_') || `opening-${idx + 1}`
    await writeFile(join(openingsDir, `${prefix}-${slug}.md`), entry.content, 'utf8')
  }

  if (card.rules.length > 0) {
    const rulesDir = join(rootDir, 'authoring', 'rules')
    await mkdir(rulesDir, { recursive: true })
    for (const [idx, rule] of card.rules.entries()) {
      const prefix = String((idx + 1) * 10).padStart(3, '0')
      const slug = rule.id.replace(/[^A-Za-z0-9._-]/g, '_') || `rule-${idx + 1}`
      const yamlObj: Record<string, unknown> = {
        id: rule.id,
        ...(rule.kind !== 'rule' ? { kind: rule.kind } : {}),
        ...(rule.name ? { name: rule.name } : {}),
        ...(rule.enabled === false ? { enabled: false } : {}),
        pattern: rule.pattern,
        ...(rule.flags ? { flags: rule.flags } : {}),
        ...(rule.scope ? { scope: rule.scope } : {}),
      }
      if (rule.replacement !== undefined && rule.replacement.length > 120) {
        const mdFile = `${prefix}-${slug}.replacement.md`
        await writeFile(join(rulesDir, mdFile), rule.replacement, 'utf8')
        yamlObj.replacementFile = mdFile
      } else if (rule.replacement !== undefined) {
        yamlObj.replacement = rule.replacement
      }
      await writeFile(join(rulesDir, `${prefix}-${slug}.yaml`), stringify(yamlObj), 'utf8')
    }
  }
}
