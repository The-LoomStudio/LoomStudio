import type { WorkspaceMutation } from '../runtime/workspace-runtime.js'
import { createHash } from 'node:crypto'
import type {
  PromptResourceNodePatch,
  PromptResourceNodeDraft,
  PromptResourceStore,
  PromptResourceTreeNode,
} from '../data/index.js'
import { createId, type JsonObject, type JsonValue } from '@loom-studio/shared'
import { applyPatch, parsePatch } from 'diff'
import { parse, stringify } from 'yaml'
import { listVfs, readVfs, searchVfs, vfsError, vfsPath, type VfsListingStatus } from './read.js'
import type {
  VfsAuthorSummaryPreview,
  VfsBinding,
  VfsApprovalControl,
  VfsEntry,
  VfsGlobalCatalogEntry,
  VfsMutationDecision,
  VfsMutationPreview,
  VfsReadObservation,
  VfsResourceMetaPreview,
  VfsStateTarget,
} from './types.js'

export type VfsResourceConfigPatch = {
  switches?: {
    useCardLore?: boolean
    useGlobalLore?: boolean
    useCardText?: boolean
    useGlobalText?: boolean
  }
  macros?: Record<string, string>
  macroOptions?: Record<string, unknown>
  macroDefaultLabels?: Record<string, string>
  loreMounts?: Array<string | { resourceId?: string; path?: string }>
}

export type ResourceVfsOptions = {
  workspace?: {
    snapshot(): Promise<VfsEntry[]>
    mutate(expectedRevisionId: string, operations: WorkspaceMutation[]): Promise<{ changesetId: string }>
  }
  projections: readonly VfsEntry[]
  resourceMode?: 'play' | 'author'
  narrative?: {
    snapshot(path: string, signal: AbortSignal, control?: VfsApprovalControl): Promise<VfsEntry[]>
    write(input: { nodeId: string; expectedRaw: string; content: string }): Promise<{ nodeId: string }>
  }
  sessionMacros?: {
    read(): Promise<{
      timelineId: string
      presetId: string
      version: number
      cardVersion: number
      preset: Record<string, unknown>
      card: Record<string, unknown>
    }>
    write?(input: {
      expectedVersion: number
      expectedCardVersion: number
      preset?: Record<string, unknown>
      card?: Record<string, unknown>
    }): Promise<{ version: number; cardVersion: number; changesetId?: string }>
  }
  resources?: {
    store: Pick<PromptResourceStore, 'getResource'>
    ids: readonly string[]
    globalCatalog?(): Promise<VfsGlobalCatalogEntry[]>
    access(resourceId: string, nodeId: string): 'read' | 'locked' | 'hidden'
    readResourceConfig?(resourceId: string): Promise<{ yaml: string; version: number; toolMounts?: unknown[] }>
    configureResource?(input: {
      resourceId: string
      expectedVersion: number
      patch: VfsResourceConfigPatch
    }): Promise<{ version: number; changesetId: string }>
    createResource?(input: {
      resourceKind: 'preset' | 'lore'
      label: string
    }): Promise<{ resourceId: string; label: string; version: number; changesetId: string }>
    write?(input: {
      resourceId: string
      nodeId: string
      expectedVersion: number
      body: string
    }): Promise<{ version: number; changesetId: string }>
    configure?(input: {
      resourceId: string
      nodeId: string
      expectedVersion: number
      patch: PromptResourceNodePatch
    }): Promise<{ version: number; changesetId: string }>
    move?(input: {
      resourceId: string
      nodeId: string
      parentNodeId: string
      orderIndex: number
      expectedVersion: number
    }): Promise<{ version: number; changesetId: string }>
    moveCrossResource?(input: {
      sourceResourceId: string
      sourceNodeId: string
      sourceExpectedVersion: number
      targetResourceId: string
      targetParentNodeId: string
      targetExpectedVersion: number
      orderIndex: number
    }): Promise<{ nodeId: string; sourceVersion: number; targetVersion: number; changesetId: string }>
    delete?(input: {
      resourceId: string
      nodeId: string
      expectedVersion: number
    }): Promise<{ version: number; changesetId: string }>
    create?(input: {
      resourceId: string
      parentNodeId: string
      expectedVersion: number
      node: Omit<PromptResourceNodeDraft, 'id'>
    }): Promise<{ nodeId: string; version: number; changesetId: string }>
    copyNode?(input: {
      resourceId: string
      sourceNodeId: string
      parentNodeId: string
      expectedVersion: number
      name?: string
    }): Promise<{ nodeId: string; nodeCount: number; version: number; changesetId: string }>
    copyNodeCrossResource?(input: {
      sourceResourceId: string
      sourceNodeId: string
      sourceExpectedVersion: number
      targetResourceId: string
      targetParentNodeId: string
      targetExpectedVersion: number
      name?: string
    }): Promise<{ nodeId: string; nodeCount: number; targetVersion: number; changesetId: string }>
    duplicateResource?(input: {
      resourceId: string
      expectedVersion: number
      name?: string
    }): Promise<{ resourceId: string; label: string; version: number; changesetId: string }>
  }
  approveMutation?(preview: VfsMutationPreview, signal: AbortSignal): Promise<VfsMutationDecision>
  state?: {
    target: VfsStateTarget
    canAccess(target: VfsStateTarget): boolean
    read(target: VfsStateTarget): Promise<{ revisionId: string; value: JsonObject }>
    readSchema?(target: VfsStateTarget, options?: { mountPrefix?: string }): Promise<JsonObject>
    validate?(input: {
      target: VfsStateTarget
      expectedRevisionId: string
      operations: Array<{ op: 'set'; path: string; value: JsonValue } | { op: 'remove'; path: string }>
    }): Promise<void>
    write?(input: {
      target: VfsStateTarget
      pointer: string
      expectedRevisionId: string
      value: JsonValue
      idempotencyKey: string
    }): Promise<{ revisionId: string; changesetId?: string }>
    remove?(input: {
      target: VfsStateTarget
      pointer: string
      expectedRevisionId: string
      idempotencyKey: string
    }): Promise<{ revisionId: string; changesetId?: string }>
  }
  sessionFiles?: () => Promise<VfsTextAttachment[]>
  attachments?: () => Promise<VfsTextAttachment[]>
}

export type VfsTextAttachment = {
  identity: string
  name: string
  binding: VfsBinding
  read(signal: AbortSignal): Promise<string>
}

type File = VfsEntry & {
  identity: string
  stateValue?: JsonValue
  resourceScope?: 'mounted' | 'library' | 'card'
  resourceKind?: 'preset' | 'lore'
  load?(signal: AbortSignal): Promise<string>
}
type ObservedRead = {
  observation: VfsReadObservation
  ranges: Array<[number, number]>
}

export type ResourceVfs = ReturnType<typeof createResourceVfs>

export function createResourceVfs(options: ResourceVfsOptions) {
  // Retained only for this host scope, independently of individual JavaScript sandboxes.
  const pathOwners = new Map<string, string>()
  const observed = new Map<string, ObservedRead>()
  let authorMode = options.resourceMode === 'author'
  let globalAuthor = false

  async function workspaceStructure(action: 'create' | 'move' | 'delete' | 'copy', args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
    if (!options.workspace) throw vfsError('vfs.not_found', 'Workspace is unavailable')
    const path = vfsPath(args[0])
    const files = await snapshot(path, signal)
    const source = files.find(file => file.path === path)
    if (!source || source.binding?.kind !== 'workspace') throw vfsError('vfs.not_found', 'Workspace entry is unavailable')
    claim(path, source.identity)
    const binding = source.binding
    const operations: WorkspaceMutation[] = []
    let resultPath = path
    if (action === 'create') {
      const draft = args[1] as { name?: unknown; kind?: unknown; content?: unknown } | undefined
      if (args.length !== 2 || source.kind !== 'directory' || !draft || typeof draft.name !== 'string'
        || (draft.kind !== 'file' && draft.kind !== 'directory') || (draft.content !== undefined && typeof draft.content !== 'string'))
        throw vfsError('vfs.invalid_arguments', 'Use ctx.create(directory, { name, kind: "file" | "directory", content?: string }).')
      operations.push({ kind: 'create', entry: { id: createId(), parentId: binding.entryId || undefined, name: draft.name,
        ...(draft.kind === 'directory' ? { kind: 'directory' } : { kind: 'file', content: { text: draft.content as string ?? '' } }) } })
      resultPath = `${path}/${draft.name}`
    } else {
      if (!binding.entryId) throw vfsError('vfs.write_unsupported', 'The Workspace root cannot be changed')
      if (action === 'delete') {
        if (args.length !== 1) throw vfsError('vfs.invalid_arguments', 'Use ctx.delete(path).')
        operations.push({ kind: 'delete', entryId: binding.entryId })
      } else {
        if (args.length !== 2) throw vfsError('vfs.invalid_arguments', 'Use ctx.move(source, destination) or ctx.copy(source, destination).')
        resultPath = vfsPath(args[1])
        const parentPath = resultPath.slice(0, resultPath.lastIndexOf('/'))
        const parent = files.find(file => file.path === parentPath)
        if (parent?.kind !== 'directory' || parent.binding?.kind !== 'workspace') throw vfsError('vfs.not_directory', 'Destination parent must be inside this Workspace')
        claim(parentPath, parent.identity)
        const name = resultPath.slice(resultPath.lastIndexOf('/') + 1)
        if (action === 'move') operations.push({ kind: 'move', entryId: binding.entryId, parentId: parent.binding.entryId || undefined, name })
        else operations.push({ kind: 'copy', entryId: binding.entryId, parentId: parent.binding.entryId || undefined, name })
      }
    }
    const before = source.content ?? files.filter(file => file.path === path || file.path.startsWith(`${path}/`)).map(file => file.path).join('\n')
    const created = operations[0]?.kind === 'create' ? operations[0].entry : undefined
    const after = action === 'delete' ? '' : created?.kind === 'file' && 'text' in created.content ? `${resultPath}\n${created.content.text}` : resultPath
    await approveMutation({ action, path, kind: 'workspace', before, after }, signal, control)
    const result = await options.workspace.mutate(binding.revisionId, operations)
    return { path: resultPath, parentPath: path, sourcePath: path, modified: true, changesetId: result.changesetId }
  }

  function claim(path: string, identity: string) {
    const owner = pathOwners.get(path)
    if (owner !== undefined && owner !== identity) {
      throw vfsError('vfs.path_rebound', `The target previously at ${path} was replaced. Start a fresh resource scope before accessing its replacement.`)
    }
    pathOwners.set(path, identity)
  }

  async function buildAuthorSummary(signal: AbortSignal): Promise<VfsAuthorSummaryPreview> {
    const mountedCount = options.resources?.ids.length ?? 0
    if (!options.resources?.globalCatalog) {
      return { mountedCount, libraryPresetCount: 0, libraryLoreCount: 0, cardCount: 0, cardResourceCount: 0 }
    }
    signal.throwIfAborted()
    const catalog = await options.resources.globalCatalog()
    let libraryPresetCount = 0
    let libraryLoreCount = 0
    const cardIds = new Set<string>()
    const cardResourceIds = new Set<string>()
    for (const entry of catalog) {
      const hasCards = (entry.cards?.length ?? 0) > 0 || entry.owners.length > 0
      if (!hasCards) {
        if (entry.resourceKind === 'preset') libraryPresetCount += 1
        else libraryLoreCount += 1
      } else {
        cardResourceIds.add(entry.id)
        if (entry.cards?.length) {
          for (const card of entry.cards) cardIds.add(card.cardId)
        } else {
          for (const owner of entry.owners) cardIds.add(owner)
        }
      }
    }
    return {
      mountedCount,
      libraryPresetCount,
      libraryLoreCount,
      cardCount: cardIds.size,
      cardResourceCount: cardResourceIds.size,
    }
  }

  async function renderFallbackResourceConfig(
    resource: NonNullable<Awaited<ReturnType<NonNullable<ResourceVfsOptions['resources']>['store']['getResource']>>>,
    referencedByCards: string[],
  ): Promise<string> {
    const meta = resource.metadata as Record<string, unknown>
    const originRaw = meta.origin as { kind?: string; packageId?: string } | undefined
    const origin = originRaw?.kind === 'extension-package'
      ? `extension-package:${originRaw.packageId ?? 'unknown'}`
      : originRaw?.kind ?? 'personal'
    const doc: Record<string, unknown> = {
      kind: resource.resourceKind,
      origin,
      ...(referencedByCards.length ? { referencedByCards } : {}),
    }
    if (resource.resourceKind === 'preset') {
      doc.switches = {
        useCardLore: meta.useCardLore !== false,
        useGlobalLore: meta.useGlobalLore !== false,
        useCardText: meta.useCardText !== false,
        useGlobalText: meta.useGlobalText !== false,
      }
      if (meta.macros !== undefined) doc.macros = meta.macros
      if (meta.macroOptions !== undefined) doc.macroOptions = meta.macroOptions
      if (meta.macroDefaultLabels !== undefined) doc.macroDefaultLabels = meta.macroDefaultLabels
    }
    return stringify(doc)
  }

  async function appendResourceEntries(
    files: File[],
    resources: Array<NonNullable<Awaited<ReturnType<NonNullable<ResourceVfsOptions['resources']>['store']['getResource']>>>>,
    parentDir: string,
    scope: 'mounted' | 'library' | 'card',
    path: string,
    includeRootContent: boolean,
    ownersByResourceId: ReadonlyMap<string, string[]>,
    signal: AbortSignal,
  ) {
    const roots = allocateNames(resources.map(resource => ({ id: resource.id, label: resource.label })))
    for (const [index, resource] of resources.entries()) {
      signal.throwIfAborted()
      const root = `${parentDir}/${roots[index]}`
      const state = options.resources!.access(resource.id, resource.rootNodeId)
      const resourceKind = resource.resourceKind === 'preset' ? 'preset' as const : 'lore' as const
      files.push({
        path: root, kind: 'directory', identity: `resource:${scope}:${resource.id}`,
        resourceScope: scope, resourceKind,
        binding: {
          kind: 'prompt-resource', resourceId: resource.id, nodeId: resource.rootNodeId,
          version: resource.version, field: 'body',
        },
        ...(state === 'locked' ? { state: 'locked' as const } : {}),
      })
      if (state !== 'read') continue
      if (!includeRootContent && path !== root && !path.startsWith(`${root}/`)) continue

      const visit = (nodes: PromptResourceTreeNode[], parent: string, disabled: boolean, depth = 0) => {
        if (depth > 128 || files.length > 20_000) throw vfsError('vfs.view_limit', 'Resource view exceeds the traversal budget. Narrow the mounted resources.')
        const visible = nodes.filter(node => options.resources!.access(resource.id, node.id) !== 'hidden'
          && (authorMode || (!disabled && node.enabled !== false)))
        const names = allocateNames(visible.map(node => ({
          id: node.id, label: node.label,
          extension: typeof node.body === 'string' && !node.children?.length ? node.kind === 'script' ? '.js' : '.md' : undefined,
        })))
        for (const [childIndex, node] of visible.entries()) {
          if (files.length > 20_000) throw vfsError('vfs.view_limit', 'Resource view exceeds the traversal budget. Narrow the mounted resources.')
          const current = `${parent}/${names[childIndex]}`
          const access = options.resources!.access(resource.id, node.id)
          const isDirectory = Boolean(node.children?.length) || typeof node.body !== 'string'
          const nodeState = access === 'locked' ? 'locked' : disabled || node.enabled === false ? 'disabled' : undefined
          const binding: VfsBinding = { kind: 'prompt-resource', resourceId: resource.id, nodeId: node.id, version: resource.version, field: 'body' }
          const metadataBinding: VfsBinding = { ...binding, field: 'metadata' }
          const metadataPath = isDirectory ? `${current}/@meta.yaml` : `${current}.meta.yaml`
          files.push({
            path: current, kind: isDirectory ? 'directory' : 'file', identity: `node:${scope}:${resource.id}:${node.id}`,
            resourceScope: scope, resourceKind,
            ...(nodeState ? { state: nodeState } : {}),
            binding,
            ...(!isDirectory ? { content: access === 'read' ? node.body : undefined } : {}),
          })
          if (access !== 'read') continue
          if (authorMode) files.push({
            path: metadataPath,
            kind: 'file',
            identity: `metadata:${scope}:${resource.id}:${node.id}`,
            resourceScope: scope, resourceKind,
            content: stringify(nodeMetadata(node)),
            binding: metadataBinding,
          })
          if (isDirectory) {
            if (typeof node.body === 'string') {
              files.push({
                path: `${current}/@body.md`, kind: 'file',
                identity: `body:${scope}:${resource.id}:${node.id}`,
                resourceScope: scope, resourceKind,
                content: node.body, binding,
              })
            }
            if (includeRootContent || path === current || path.startsWith(`${current}/`))
              visit(node.children ?? [], current, disabled || node.enabled === false, depth + 1)
          }
        }
      }
      if (typeof resource.rootNode.body === 'string') files.push({
        path: `${root}/@body.md`, kind: 'file', identity: `body:${scope}:${resource.id}:${resource.rootNode.id}`,
        resourceScope: scope, resourceKind,
        content: resource.rootNode.body,
        binding: { kind: 'prompt-resource', resourceId: resource.id, nodeId: resource.rootNode.id, version: resource.version, field: 'body' },
      })
      if (authorMode) {
        files.push({
          path: `${root}/@meta.yaml`,
          kind: 'file',
          identity: `metadata:${scope}:${resource.id}:${resource.rootNode.id}`,
          resourceScope: scope, resourceKind,
          content: stringify(nodeMetadata(resource.rootNode)),
          binding: {
            kind: 'prompt-resource', resourceId: resource.id, nodeId: resource.rootNode.id,
            version: resource.version, field: 'metadata',
          },
        })
        const referencedByCards = ownersByResourceId.get(resource.id) ?? []
        files.push({
          path: `${root}/@resource.yaml`,
          kind: 'file',
          identity: `resource-config:${scope}:${resource.id}`,
          resourceScope: scope, resourceKind,
          binding: {
            kind: 'prompt-resource', resourceId: resource.id, nodeId: resource.rootNode.id,
            version: resource.version, field: 'resource-config',
          },
          load: async () => {
            if (options.resources?.readResourceConfig) {
              const cfg = await options.resources.readResourceConfig(resource.id)
              return cfg.yaml
            }
            return renderFallbackResourceConfig(resource, referencedByCards)
          },
        })
      }
      visit(resource.rootNode.children ?? [], root, resource.rootNode.enabled === false)
    }
  }

  async function snapshot(path: string, signal: AbortSignal, includeRootContent = false, control?: VfsApprovalControl): Promise<File[]> {
    signal.throwIfAborted()
    const files: File[] = options.projections.map(entry => ({ ...entry, identity: `projection:${entry.path}` }))
    if (options.narrative && (path === '/' || path === '/narrative' || path.startsWith('/narrative/'))) {
      const entries = await options.narrative.snapshot(path, signal, control)
      files.push(...entries.map(entry => ({ ...entry, identity: `narrative:${entry.path}` })))
    }
    if (options.workspace && (path === '/' || path === '/workspace' || path.startsWith('/workspace/'))) {
      files.push(...(await options.workspace.snapshot()).map(entry => ({ ...entry, identity: `workspace:${entry.binding?.kind === 'workspace' ? entry.binding.entryId : entry.path}` })))
    }
    if (!files.some(entry => entry.path === '/')) files.unshift({ path: '/', kind: 'directory', identity: 'root' })
    if (options.resources) {
      files.push({ path: '/resources', kind: 'directory', identity: 'resources' })
      if (includeRootContent || path === '/resources' || path.startsWith('/resources/')) {
        files.push({ path: '/resources/mounted', kind: 'directory', identity: 'resources:mounted' })
        if (globalAuthor) {
          files.push({ path: '/resources/library', kind: 'directory', identity: 'resources:library' })
          files.push({ path: '/resources/cards', kind: 'directory', identity: 'resources:cards' })
        }

        const needsMounted = includeRootContent || path === '/resources/mounted' || path.startsWith('/resources/mounted/')
        const needsLibrary = globalAuthor && (includeRootContent || path === '/resources/library' || path.startsWith('/resources/library/'))
        const needsCards = globalAuthor && (includeRootContent || path === '/resources/cards' || path.startsWith('/resources/cards/'))
        const globalCatalog = (globalAuthor && (needsLibrary || needsCards || needsMounted))
          ? await options.resources.globalCatalog!()
          : []
        const ownersByResourceId = new Map(globalCatalog.map(entry => [entry.id, entry.owners]))

        if (needsMounted) {
          const mountedResources = []
          for (const id of new Set(options.resources.ids)) {
            signal.throwIfAborted()
            const resource = await options.resources.store.getResource(id)
            if (resource && !resource.tombstoned && (authorMode || resource.rootNode.enabled !== false)
              && options.resources.access(id, resource.rootNodeId) !== 'hidden') {
              mountedResources.push(resource)
            }
          }
          await appendResourceEntries(files, mountedResources, '/resources/mounted', 'mounted', path, includeRootContent, ownersByResourceId, signal)
        }

        if (needsLibrary) {
          files.push({ path: '/resources/library/presets', kind: 'directory', identity: 'resources:library:presets' })
          files.push({ path: '/resources/library/lore', kind: 'directory', identity: 'resources:library:lore' })
          const needsPresets = includeRootContent || path === '/resources/library/presets' || path.startsWith('/resources/library/presets/')
          const needsLore = includeRootContent || path === '/resources/library/lore' || path.startsWith('/resources/library/lore/')
          if (needsPresets || needsLore) {
            const presetResources = []
            const loreResources = []
            for (const entry of globalCatalog) {
              const hasCards = (entry.cards?.length ?? 0) > 0 || entry.owners.length > 0
              if (hasCards) continue
              signal.throwIfAborted()
              const resource = await options.resources.store.getResource(entry.id)
              if (!resource || resource.tombstoned || options.resources.access(entry.id, resource.rootNodeId) === 'hidden') continue
              if (resource.resourceKind === 'preset') {
                if (needsPresets) presetResources.push(resource)
              } else if (resource.resourceKind === 'lore') {
                if (needsLore) loreResources.push(resource)
              }
            }
            if (needsPresets) {
              await appendResourceEntries(files, presetResources, '/resources/library/presets', 'library', path, includeRootContent, ownersByResourceId, signal)
            }
            if (needsLore) {
              await appendResourceEntries(files, loreResources, '/resources/library/lore', 'library', path, includeRootContent, ownersByResourceId, signal)
            }
          }
        }

        if (needsCards) {
          const cardGroups = new Map<string, { cardId: string; cardName: string; resourceIds: string[] }>()
          for (const entry of globalCatalog) {
            if (entry.cards?.length) {
              for (const card of entry.cards) {
                const group = cardGroups.get(card.cardId) ?? { cardId: card.cardId, cardName: card.cardName, resourceIds: [] }
                if (!group.resourceIds.includes(entry.id)) group.resourceIds.push(entry.id)
                cardGroups.set(card.cardId, group)
              }
            } else if (entry.owners.length > 0) {
              for (const owner of entry.owners) {
                const group = cardGroups.get(owner) ?? { cardId: owner, cardName: owner, resourceIds: [] }
                if (!group.resourceIds.includes(entry.id)) group.resourceIds.push(entry.id)
                cardGroups.set(owner, group)
              }
            }
          }
          const groups = [...cardGroups.values()]
          const cardNames = allocateNames(groups.map(group => ({ id: group.cardId, label: group.cardName })))
          for (const [index, group] of groups.entries()) {
            const cardPath = `/resources/cards/${cardNames[index]}`
            files.push({ path: cardPath, kind: 'directory', identity: `card:${group.cardId}` })
            if (!includeRootContent && path !== cardPath && !path.startsWith(`${cardPath}/`)) continue
            const cardResources = []
            for (const resourceId of group.resourceIds) {
              signal.throwIfAborted()
              const resource = await options.resources.store.getResource(resourceId)
              if (resource && !resource.tombstoned && options.resources.access(resourceId, resource.rootNodeId) !== 'hidden') {
                cardResources.push(resource)
              }
            }
            await appendResourceEntries(files, cardResources, cardPath, 'card', path, includeRootContent, ownersByResourceId, signal)
          }
        }
      }
    }
    if (options.sessionMacros && authorMode) {
      files.push({ path: '/session', kind: 'directory', identity: 'session' })
      if (includeRootContent || path === '/session' || path === '/session/macros.yaml') {
        const snapshotData = await options.sessionMacros.read()
        signal.throwIfAborted()
        const binding: VfsBinding = {
          kind: 'session-macros',
          timelineId: snapshotData.timelineId,
          presetId: snapshotData.presetId,
          version: snapshotData.version,
          cardVersion: snapshotData.cardVersion,
        }
        files.push({
          path: '/session/macros.yaml',
          kind: 'file',
          identity: `session-macros:${snapshotData.timelineId}:${snapshotData.presetId}`,
          binding,
          content: stringify({ preset: snapshotData.preset, card: snapshotData.card }),
        })
      }
    }
    const state = options.state
    if (state?.canAccess(state.target)) {
      const appendStateTree = async (prefix: string, target: VfsStateTarget, idPrefix: string) => {
        const stateSnapshot = await state.read(target)
        signal.throwIfAborted()
        if (!state.canAccess(target)) throw vfsError('vfs.permission_changed', 'State access changed during reading.')
        const binding = (pointer: string): VfsBinding => ({
          kind: 'state', target, revisionId: stateSnapshot.revisionId, pointer,
        })
        files.push({
          path: `${prefix}/current.yaml`, kind: 'file', identity: `${idPrefix}:`,
          stateValue: stateSnapshot.value, load: async () => stringify(stateSnapshot.value),
          state: 'current', binding: binding(''),
        })
        if (state.readSchema) {
          files.push({
            path: `${prefix}/@schema.yaml`, kind: 'file', identity: `${idPrefix}-schema`,
            load: async () => stringify(await state.readSchema!(target, { mountPrefix: prefix })),
            state: 'current',
          })
        }
        const visit = (value: JsonValue, parent: string, pointer: string, depth = 0) => {
          if (depth > 128 || files.length > 20_000) throw vfsError('vfs.view_limit', 'State view exceeds the traversal budget. Narrow the State path.')
          if (value === null || typeof value !== 'object' || Array.isArray(value)) return
          for (const [key, child] of Object.entries(value)) {
            if (files.length > 20_000) throw vfsError('vfs.view_limit', 'State view exceeds the traversal budget. Narrow the State path.')
            const segment = safeSegment(key)
            const childPath = `${parent}/${segment}`
            const childPointer = `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`
            files.push({ path: childPath, kind: 'directory', identity: `${idPrefix}-dir:${childPointer}` })
            files.push({
              path: `${childPath}/@value.yaml`, kind: 'file', identity: `${idPrefix}:${childPointer}`,
              stateValue: child, load: async () => stringify(child), state: 'current', binding: binding(childPointer),
            })
            if (includeRootContent || path === childPath || path.startsWith(`${childPath}/`)) visit(child, childPath, childPointer, depth + 1)
          }
        }
        files.push({ path: `${prefix}/data`, kind: 'directory', identity: `${idPrefix}-data` })
        visit(stateSnapshot.value, `${prefix}/data`, '')
      }

      files.push({ path: '/state', kind: 'directory', identity: 'state' })
      const canAccessGlobal = state.target.scope === 'timeline' && state.canAccess({ scope: 'global' })
      if (path === '/' && includeRootContent || path === '/state' || path.startsWith('/state/')) {
        if (canAccessGlobal) {
          files.push({ path: '/state/global', kind: 'directory', identity: 'state-global' })
        }
        const onlyGlobalSubtree = canAccessGlobal && (path === '/state/global' || path.startsWith('/state/global/'))
        if (!onlyGlobalSubtree) {
          await appendStateTree('/state', state.target, 'state')
        }
        if (canAccessGlobal && (includeRootContent || path === '/state/global' || path.startsWith('/state/global/'))) {
          await appendStateTree('/state/global', { scope: 'global' }, 'state-global')
        }
      }
    }
    if (options.attachments) {
      files.push({ path: '/attachments', kind: 'directory', identity: 'attachments' })
      if (path === '/attachments' || path.startsWith('/attachments/') || path === '/' && includeRootContent) {
        const attachments = await options.attachments()
        const names = allocateNames(attachments.map(item => ({ id: item.identity, label: item.name })))
        attachments.forEach((item, index) => files.push({
          path: `/attachments/${names[index]}`, kind: 'file', identity: item.identity,
          binding: item.binding, load: item.read,
        }))
      }
    }
    if (options.sessionFiles) {
      files.push({ path: '/session-files', kind: 'directory', identity: 'session-files' })
      if (path === '/session-files' || path.startsWith('/session-files/') || path === '/' && includeRootContent) {
        for (const item of await options.sessionFiles()) files.push({
          path: `/session-files/${item.name}`, kind: 'file', identity: item.identity,
          binding: item.binding, load: item.read,
        })
      }
    }
    signal.throwIfAborted()
    const unique = new Set<string>()
    for (const file of files) {
      if (unique.has(file.path)) throw vfsError('vfs.path_collision', `Conflicting virtual path: ${file.path}.`)
      unique.add(file.path)
    }
    return files
  }

  async function listingStatusFor(path: string, files: readonly File[], signal: AbortSignal): Promise<VfsListingStatus | undefined> {
    const mode = authorMode ? (globalAuthor ? 'author:global' : 'author:mounted') : 'play'
    if (path === '/') {
      return { text: `mode=${mode}`, data: { mode } }
    }
    if (path === '/context' || path.startsWith('/context/')) {
      const prefix = `${path}/`
      let injected = 0
      let notTriggered = 0
      let agentOnly = 0
      for (const file of files) {
        if (file.kind !== 'file' || !file.path.startsWith(prefix)) continue
        if (file.state === 'injected') injected += 1
        else if (file.state === 'not-triggered') notTriggered += 1
        else if (file.state === 'agent-only') agentOnly += 1
      }
      return {
        text: `injected=${injected}, not-triggered=${notTriggered}, agent-only=${agentOnly}`,
        data: { injected, notTriggered, agentOnly },
      }
    }
    if (path === '/resources') {
      if (!globalAuthor) {
        const mounted = options.resources?.ids.length ?? 0
        return { text: `mode=${mode}, mounted=${mounted}`, data: { mode, mounted } }
      }
      const summary = await buildAuthorSummary(signal)
      const library = summary.libraryPresetCount + summary.libraryLoreCount
      return {
        text: `mode=${mode}, mounted=${summary.mountedCount}, library=${library}, cards=${summary.cardCount}`,
        data: { mode, mounted: summary.mountedCount, libraryPresets: summary.libraryPresetCount, libraryLore: summary.libraryLoreCount, cards: summary.cardCount },
      }
    }
    return undefined
  }

  return {
    getMode() {
      return { mode: authorMode ? 'author' as const : 'play' as const, scope: globalAuthor ? 'global' as const : 'mounted' as const }
    },
    revokeAuthorMode() {
      authorMode = false
      globalAuthor = false
      observed.clear()
      return { mode: 'play' as const, scope: 'mounted' as const }
    },
    async setAuthorMode(args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
      const requestedScope = args[1] ?? 'mounted'
      if (args.length < 1 || args.length > 2 || typeof args[0] !== 'boolean'
        || (requestedScope !== 'mounted' && requestedScope !== 'global') || (!args[0] && args.length > 1))
        throw vfsError('vfs.invalid_arguments', "Use ctx.setAuthorMode(true, 'mounted' | 'global') or ctx.setAuthorMode(false).")
      const nextGlobal = args[0] && requestedScope === 'global'
      signal.throwIfAborted()
      if (nextGlobal && !options.resources?.globalCatalog)
        throw vfsError('vfs.author_unavailable', 'Global character resources are unavailable in this host.')
      if (args[0] && (!authorMode || nextGlobal && !globalAuthor)) {
        if (!options.approveMutation) throw vfsError('vfs.author_denied', 'Author mode requires user approval in this host.')
        const authorSummary = nextGlobal ? await buildAuthorSummary(signal) : {
          mountedCount: options.resources?.ids.length ?? 0,
          libraryPresetCount: 0,
          libraryLoreCount: 0,
          cardCount: 0,
          cardResourceCount: 0,
        }
        await approveMutation({
          action: 'author-mode', path: '/resources', kind: 'prompt-resource',
          authorScope: nextGlobal ? 'global' : 'mounted',
          authorSummary,
          before: authorMode ? '本轮已挂载资源的作者视图。' : '游玩视图：正文，不包含停用条目与作者元数据。',
          after: nextGlobal
            ? `本轮 Run 开放全局作者视图：已挂载 ${authorSummary.mountedCount} 份 · 公共库 ${authorSummary.libraryPresetCount} 份预设 / ${authorSummary.libraryLoreCount} 本世界书 · ${authorSummary.cardCount} 张角色卡的 ${authorSummary.cardResourceCount} 份绑定资源。共享资源修改会影响关联角色；每次修改仍需单独批准。`
            : `本轮 Run 开放已挂载资源的作者视图（${authorSummary.mountedCount} 份）：包括停用条目、节点元数据与顶层配置。每次修改仍需单独批准。`,
        }, signal, control)
      }
      signal.throwIfAborted()
      authorMode = args[0]
      globalAuthor = nextGlobal
      observed.clear()
      return { mode: authorMode ? 'author' : 'play', scope: globalAuthor ? 'global' : 'mounted' }
    },
    async ls(args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
      const path = vfsPath(args[0] ?? '/')
      const files = await snapshot(path, signal, false, control)
      const target = files.find(file => file.path === path)
      if (target?.state === 'locked') throw vfsError('vfs.locked', 'This directory is locked.')
      const prefix = path === '/' ? '/' : `${path}/`
      for (const file of files.filter(file => file.path === path || file.path.startsWith(prefix) && !file.path.slice(prefix.length).includes('/')))
        claim(file.path, file.identity)
      const status = await listingStatusFor(path, files, signal)
      return listVfs(files, args, status)
    },
    async search(args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
      const input = args[0] as { path?: unknown } | undefined
      const path = vfsPath(input?.path ?? '/')
      const files = await snapshot(path, signal, true, control)
      const prefix = path === '/' ? '/' : `${path}/`
      for (const file of files.filter(file => file.path === path || file.path.startsWith(prefix))) claim(file.path, file.identity)
      if (files.find(file => file.path === path)?.state === 'locked') throw vfsError('vfs.locked', 'This resource is locked.')
      let scannedChars = 0
      for (const file of files) {
        if (file.load && (file.path === path || file.path.startsWith(prefix))) {
          signal.throwIfAborted()
          file.content = await file.load(signal)
        }
        if (file.kind === 'file' && file.state !== 'locked' && (file.path === path || file.path.startsWith(prefix))) {
          scannedChars += file.content?.length ?? 0
          if (scannedChars > 2 * 1024 * 1024)
            throw vfsError('vfs.search_budget', 'Search exceeds 2 Mi characters of source text. Narrow the path; no complete search result was returned.')
        }
      }
      return searchVfs(files, args)
    },
    async read(args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
      const path = vfsPath(args[0])
      const files = await snapshot(path, signal, false, control)
      const file = files.find(item => item.path === path)
      if (file) claim(path, file.identity)
      if (file?.load) file.content = await file.load(signal)
      signal.throwIfAborted()
      const result = readVfs(files, args)
      const previous = observed.get(path)
      const sameBinding = previous && sameBindingVersion(previous.observation.binding, result.observation.binding)
      observed.set(path, {
        observation: structuredClone(result.observation),
        ranges: sameBinding
          ? mergeRanges(previous.ranges, [result.observation.startLine, result.observation.endLine])
          : [[result.observation.startLine, result.observation.endLine]],
      })
      return result
    },
    async readValue(args: unknown[], signal: AbortSignal, control?: VfsApprovalControl) {
      if (args.length !== 1) throw vfsError('vfs.invalid_arguments', 'Use ctx.readValue(path) for a State value.')
      const path = vfsPath(args[0])
      const files = await snapshot(path, signal, false, control)
      const file = files.find(item => item.path === path)
      if (!file) throw vfsError('vfs.not_found', `Path unavailable: ${path}. Use ctx.ls to discover the value file.`)
      claim(path, file.identity)
      if (file.state === 'locked') throw vfsError('vfs.locked', 'This resource is not readable in the current scope.')
      if (file.binding?.kind !== 'state')
        throw vfsError('vfs.value_unsupported', 'readValue supports State value files only. Use ctx.read for text; choose @value.yaml inside a State property directory.')
      const value = file.stateValue!
      if (JSON.stringify(value).length > 16 * 1024)
        throw vfsError('vfs.value_too_large', 'This State value exceeds the structured read budget. Choose a smaller property; no partial value was returned.')
      const totalLines = (await file.load!(signal)).split('\n').length
      signal.throwIfAborted()
      const observation = { path, startLine: 1, endLine: totalLines, totalLines, binding: file.binding }
      observed.set(path, { observation: structuredClone(observation), ranges: [[1, totalLines]] })
      return { value: structuredClone(value), observation }
    },
    async write(
      args: unknown[],
      signal: AbortSignal,
      operationId: string = createId(),
      approvalControl?: VfsApprovalControl,
    ) {
      if (args.length < 2 || args.length > 3)
        throw vfsError('vfs.invalid_arguments', 'Use ctx.write(path, value, { mode?: "replace", allowTypeChange?: boolean }).')
      const path = vfsPath(args[0])
      const rawOptions = args[2] === undefined ? {} : args[2]
      if (typeof rawOptions !== 'object' || rawOptions === null || Array.isArray(rawOptions)
        || Object.keys(rawOptions).some(key => key !== 'mode' && key !== 'allowTypeChange')
        || ((rawOptions as { allowTypeChange?: unknown }).allowTypeChange !== undefined && typeof (rawOptions as { allowTypeChange?: unknown }).allowTypeChange !== 'boolean')
        || ((rawOptions as { mode?: unknown }).mode !== undefined && (rawOptions as { mode?: unknown }).mode !== 'replace')) {
        throw vfsError('vfs.invalid_options', 'Use mode: replace and an optional boolean allowTypeChange for State values only.')
      }
      const observedValue = observed.get(path)
      if (!observedValue?.observation.binding)
        throw vfsError('vfs.read_required', 'Read this exact path first. The read result provides the write baseline.')
      const files = await snapshot(path, signal, false, approvalControl)
      const file = files.find(item => item.path === path)
      if (!file) throw vfsError('vfs.not_found', `Path unavailable: ${path}.`)
      if (file.load) file.content = await file.load(signal)
      claim(path, file.identity)
      if (file.state === 'locked') throw vfsError('vfs.locked', 'This resource is visible but not writable in the current scope.')
      if (!sameBindingVersion(observedValue.observation.binding, file.binding))
        throw vfsError('vfs.baseline_changed', 'The resource changed after it was read. Read the path again before writing.')
      if (observedValue.ranges.length !== 1 || observedValue.ranges[0]![0] !== 1
        || observedValue.ranges[0]![1] !== observedValue.observation.totalLines)
        throw vfsError('vfs.full_read_required', 'A full resource read is required before replace. Use a narrower read only for inspection.')
      const binding = file.binding
      if ('allowTypeChange' in rawOptions && binding?.kind !== 'state')
        throw vfsError('vfs.invalid_options', 'allowTypeChange is only supported for State values.')
      if (binding?.kind === 'workspace') {
        if (typeof args[1] !== 'string') throw vfsError('vfs.value_invalid', 'Workspace text must be a string.')
        await approveMutation({ action: 'replace', path, kind: 'workspace', before: file.content!, after: args[1] }, signal, approvalControl)
        const result = await options.workspace!.mutate(binding.revisionId, [{ kind: 'write', entryId: binding.entryId, content: args[1] }])
        return { path, modified: true, changesetId: result.changesetId }
      }
      if (binding?.kind === 'narrative') {
        if (typeof args[1] !== 'string' || !args[1].trim())
          throw vfsError('vfs.value_invalid', 'Narrative content must be nonempty text.')
        await approveMutation({ action: 'replace', path, kind: 'narrative', before: file.content!, after: args[1] }, signal, approvalControl)
        await options.narrative!.write({ nodeId: binding.nodeId, expectedRaw: binding.raw, content: args[1] })
        return { path, modified: true }
      }
      if (binding?.kind === 'session-macros') {
        requireAuthorMode()
        if (typeof args[1] !== 'string') throw vfsError('vfs.value_invalid', 'Session macros must be a YAML string.')
        if (!options.sessionMacros?.write) throw vfsError('vfs.write_unavailable', 'Session macro writing is unavailable in this scope.')
        const parsed = parseSessionMacrosYaml(args[1])
        await approveMutation({
          action: 'replace', path, kind: 'prompt-resource',
          before: file.content!, after: args[1],
        }, signal, approvalControl)
        const result = await options.sessionMacros.write({
          expectedVersion: binding.version,
          expectedCardVersion: binding.cardVersion,
          preset: parsed.preset,
          card: parsed.card,
        })
        return {
          path, kind: 'session-macros', version: result.version, cardVersion: result.cardVersion,
          ...(result.changesetId ? { changesetId: result.changesetId } : {}), modified: true,
        }
      }
      if (binding?.kind === 'prompt-resource') {
        requireAuthorMode()
        if (typeof args[1] !== 'string') throw vfsError('vfs.value_invalid', 'Prompt Resource bodies must be strings.')
        if (binding.field === 'resource-config') {
          if (!options.resources?.configureResource) throw vfsError('vfs.write_unavailable', 'Prompt Resource top-level config writing is unavailable in this scope.')
          const patch = parseResourceConfigYaml(args[1], file.content!)
          await approveMutation({
            action: 'replace', path, kind: binding.kind,
            before: file.content!, after: args[1],
            resourceMeta: await buildResourceMeta(file, signal),
          }, signal, approvalControl)
          const result = await options.resources.configureResource({
            resourceId: binding.resourceId,
            expectedVersion: binding.version,
            patch,
          })
          return {
            path, kind: binding.kind, field: binding.field, resourceId: binding.resourceId,
            version: result.version, changesetId: result.changesetId, modified: true,
          }
        }
        if (binding.field === 'metadata') {
          const patch = parseNodeMetadata(args[1])
          if (!options.resources?.configure) throw vfsError('vfs.write_unavailable', 'Prompt Resource Metadata writing is unavailable in this scope.')
          await approveMutation({
            action: 'replace', path, kind: binding.kind,
            before: file.content!, after: args[1],
            resourceMeta: await buildResourceMeta(file, signal),
          }, signal, approvalControl)
          const result = await options.resources.configure({
            resourceId: binding.resourceId,
            nodeId: binding.nodeId,
            expectedVersion: binding.version,
            patch,
          })
          return {
            path, kind: binding.kind, field: binding.field, resourceId: binding.resourceId, nodeId: binding.nodeId,
            version: result.version, changesetId: result.changesetId, modified: true,
          }
        }
        if (!options.resources?.write) throw vfsError('vfs.write_unavailable', 'Prompt Resource writing is unavailable in this scope.')
        await approveMutation({
          action: 'replace', path, kind: binding.kind,
          before: file.content!, after: args[1],
          resourceMeta: await buildResourceMeta(file, signal),
        }, signal, approvalControl)
        const result = await options.resources.write({
          resourceId: binding.resourceId,
          nodeId: binding.nodeId,
          expectedVersion: binding.version,
          body: args[1],
        })
        return {
          path, kind: binding.kind, resourceId: binding.resourceId, nodeId: binding.nodeId,
          version: result.version, changesetId: result.changesetId, modified: true,
        }
      }
      if (binding?.kind === 'state') {
        if (!binding.pointer) throw vfsError('vfs.write_unsupported', 'Write a State property under /state/data, not the complete State snapshot.')
        if (!options.state?.write) throw vfsError('vfs.write_unavailable', 'State writing is unavailable in this scope.')
        const previous = file.stateValue!
        const kind = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
        const previousKind = kind(previous)
        const nextKind = kind(args[1])
        if ((previousKind === 'object' || previousKind === 'array') && nextKind !== previousKind
          && !(rawOptions as { allowTypeChange?: boolean }).allowTypeChange)
          throw vfsError('vfs.type_change', `State value is ${previousKind}, but the replacement is ${nextKind}. Pass the actual JavaScript value, not serialized YAML/JSON. Use allowTypeChange: true only for an intentional type change; approval and Schema checks still apply.`)
        if (options.state.validate) {
          await options.state.validate({
            target: binding.target,
            expectedRevisionId: binding.revisionId,
            operations: [{ op: 'set', path: binding.pointer, value: args[1] as JsonValue }],
          })
        }
        const before = await file.load!(signal)
        await approveMutation({
          action: 'replace', path, kind: binding.kind,
          before, after: stringify(args[1] as JsonValue),
          target: binding.target, pointer: binding.pointer,
        }, signal, approvalControl)
        const result = await options.state.write({
          target: binding.target,
          pointer: binding.pointer,
          expectedRevisionId: binding.revisionId,
          value: args[1] as JsonValue,
          idempotencyKey: operationId,
        })
        return {
          path, kind: binding.kind, pointer: binding.pointer,
          revisionId: result.revisionId, ...(result.changesetId ? { changesetId: result.changesetId } : {}),
          modified: true,
        }
      }
      throw vfsError('vfs.write_unsupported', 'This VFS file is not a writable domain resource.')
    },
    async patch(args: unknown[], signal: AbortSignal, approvalControl?: VfsApprovalControl) {
      if (args.length !== 2 || typeof args[1] !== 'string')
        throw vfsError('vfs.invalid_arguments', 'Use ctx.patch(path, unifiedDiff).')
      const path = vfsPath(args[0])
      const files = await snapshot(path, signal)
      const file = files.find(item => item.path === path)
      if (!file) throw vfsError('vfs.not_found', `Path unavailable: ${path}.`)
      claim(path, file.identity)
      if (file.state === 'locked') throw vfsError('vfs.locked', 'This resource is visible but not writable in the current scope.')
      if (file.binding?.kind !== 'prompt-resource' && file.binding?.kind !== 'workspace')
        throw vfsError('vfs.write_unsupported', 'Patch supports Workspace text and Prompt Resource bodies only. For State, readValue the exact @value.yaml path and write a JavaScript value.')
      const observedValue = observed.get(path)
      if (!observedValue?.observation.binding)
        throw vfsError('vfs.read_required', 'Read the target range first. The read result provides the patch baseline.')
      if (!sameBindingVersion(observedValue.observation.binding, file.binding))
        throw vfsError('vfs.baseline_changed', 'The resource changed after it was read. Read the path again before applying the patch.')
      if (file.binding.kind === 'prompt-resource' && file.binding.field !== 'body')
        throw vfsError('vfs.write_unsupported', 'Patch is only available for Prompt Resource bodies; write Metadata or Resource config as YAML.')
      if (file.binding.kind === 'prompt-resource' && !options.resources?.write)
        throw vfsError('vfs.write_unavailable', 'Prompt Resource writing is unavailable in this scope.')
      if (typeof file.content !== 'string')
        throw vfsError('vfs.not_file', 'The target does not contain writable text.')
      if (file.binding.kind === 'prompt-resource') requireAuthorMode()

      let patches: ReturnType<typeof parsePatch>
      try {
        patches = parsePatch(args[1])
      } catch (error) {
        throw vfsError('vfs.patch_invalid', `Invalid unified diff: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (patches.length !== 1 || !patches[0]!.hunks.length)
        throw vfsError('vfs.patch_invalid', 'Provide one non-empty single-file unified diff.')
      const parsed = patches[0]!
      if (parsed.oldFileName !== path || parsed.newFileName !== path)
        throw vfsError('vfs.patch_target_mismatch', 'The --- and +++ paths must equal the ctx.patch path.')

      const before = file.content
      const lines = before.replace(/\n$/, '').split('\n')
      let previousEnd = 0
      let offset = 0
      for (const hunk of parsed.hunks) {
        if (hunk.lines.some(line => line.startsWith('\\')))
          throw vfsError('vfs.patch_invalid', 'EOF newline markers are not accepted; the original newline style is preserved.')
        const oldLines = hunk.lines
          .filter(line => line.startsWith(' ') || line.startsWith('-'))
          .map(line => line.slice(1))
        if (!oldLines.length)
          throw vfsError('vfs.patch_context_required', 'Every patch block needs existing text as context; insertion-only patches are not supported.')
        const matches: number[] = []
        for (let index = 0; index + oldLines.length <= lines.length; index++) {
          if (oldLines.every((line, lineIndex) => lines[index + lineIndex] === line)) matches.push(index)
        }
        if (!matches.length)
          throw vfsError('vfs.patch_context_mismatch', 'The old text or context does not match. Read the current range and create a new patch.')
        if (matches.length !== 1)
          throw vfsError('vfs.patch_ambiguous', 'The old context matches multiple locations. Add more surrounding context.')
        const start = matches[0]!
        if (start < previousEnd)
          throw vfsError('vfs.patch_overlap', 'Patch blocks must be ordered and must not overlap.')
        for (let line = start + 1; line <= start + oldLines.length; line++) {
          if (!observedValue.ranges.some(([first, last]) => line >= first && line <= last))
            throw vfsError('vfs.patch_range_not_read', 'The patch touches unread text. Read the complete affected range first.')
        }
        hunk.oldStart = start + 1
        hunk.newStart = start + offset + (hunk.newLines ? 1 : 0)
        previousEnd = start + oldLines.length
        offset += hunk.newLines - hunk.oldLines
      }

      const applied = applyPatch(before.endsWith('\n') ? before : `${before}\n`, parsed, { fuzzFactor: 0 })
      if (applied === false)
        throw vfsError('vfs.patch_context_mismatch', 'The patch could not be applied exactly; nothing was written. Read the current text and try again.')
      const after = before.endsWith('\n') ? applied : applied.replace(/\n$/, '')
      if (after === before) return { path, kind: file.binding.kind, modified: false }
      signal.throwIfAborted()
      await approveMutation({
        action: 'patch', path, kind: file.binding.kind, before, after,
        ...(file.binding.kind === 'prompt-resource' ? { resourceMeta: await buildResourceMeta(file, signal) } : {}),
      }, signal, approvalControl)
      if (file.binding.kind === 'workspace') {
        const result = await options.workspace!.mutate(file.binding.revisionId, [{ kind: 'write', entryId: file.binding.entryId, content: after }])
        return { path, modified: true, changesetId: result.changesetId, mode: 'patch' }
      }
      const result = await options.resources!.write!({
        resourceId: file.binding.resourceId,
        nodeId: file.binding.nodeId,
        expectedVersion: file.binding.version,
        body: after,
      })
      return {
        path, kind: file.binding.kind, resourceId: file.binding.resourceId, nodeId: file.binding.nodeId,
        version: result.version, changesetId: result.changesetId, modified: true, mode: 'patch',
      }
    },
    async move(args: unknown[], signal: AbortSignal, approvalControl?: VfsApprovalControl) {
      if (typeof args[0] === 'string' && (args[0] === '/workspace' || args[0].startsWith('/workspace/'))) return workspaceStructure('move', args, signal, approvalControl)
      if (args.length !== 3 || typeof args[1] !== 'string' || typeof args[2] !== 'number'
        || !Number.isSafeInteger(args[2]) || args[2] < 0)
        throw vfsError('vfs.invalid_arguments', 'Use ctx.move(path, parentPath, orderIndex).')
      const path = vfsPath(args[0])
      const parentPath = vfsPath(args[1])
      const target = await resolveStructuralTarget(path, signal)
      const parent = await resolveDirectory(parentPath, signal)
      if (!target.binding || target.binding.kind !== 'prompt-resource' || !parent.binding || parent.binding.kind !== 'prompt-resource')
        throw vfsError('vfs.write_unsupported', 'Move is currently available only for Prompt Resource nodes.')
      if (target.binding.resourceId === parent.binding.resourceId) {
        if (target.binding.nodeId === parent.binding.nodeId)
          throw vfsError('vfs.cycle', 'A node cannot move into itself.')
        if (!options.resources?.move) throw vfsError('vfs.write_unavailable', 'Prompt Resource moving is unavailable in this scope.')
        await approveMutation({
          action: 'move', path, kind: 'prompt-resource',
          before: stringify({ path }),
          after: stringify({ path, parentPath, orderIndex: args[2] }),
          resourceMeta: await buildResourceMeta(target.file, signal, parentPath),
        }, signal, approvalControl)
        const result = await options.resources.move({
          resourceId: target.binding.resourceId,
          nodeId: target.binding.nodeId,
          parentNodeId: parent.binding.nodeId,
          orderIndex: args[2],
          expectedVersion: target.binding.version,
        })
        return {
          path, parentPath, kind: 'prompt-resource', resourceId: target.binding.resourceId,
          nodeId: target.binding.nodeId, version: result.version, changesetId: result.changesetId, modified: true,
        }
      }
      // Cross-resource atomic move (same resourceKind only).
      if (target.identity.startsWith('resource:'))
        throw vfsError('vfs.root_move', 'A Prompt Resource root cannot be moved into another resource.')
      if (!options.resources?.moveCrossResource)
        throw vfsError('vfs.cross_resource', 'Cross-resource node move is unavailable in this scope.')
      const [sourceResource, targetResource] = await Promise.all([
        options.resources.store.getResource(target.binding.resourceId),
        options.resources.store.getResource(parent.binding.resourceId),
      ])
      if (!sourceResource || !targetResource) throw vfsError('vfs.not_found', 'Source or target Prompt Resource is unavailable.')
      if (sourceResource.resourceKind !== targetResource.resourceKind)
        throw vfsError('vfs.cross_resource_kind_mismatch', `Cannot move a ${sourceResource.resourceKind} node into a ${targetResource.resourceKind} resource.`)
      await approveMutation({
        action: 'move', path, kind: 'prompt-resource',
        before: stringify({ removeFrom: path, sourceResource: sourceResource.label }),
        after: stringify({ moveInto: parentPath, targetResource: targetResource.label, orderIndex: args[2], atomic: true }),
        resourceMeta: await buildResourceMeta(target.file, signal, parentPath),
      }, signal, approvalControl)
      const result = await options.resources.moveCrossResource({
        sourceResourceId: target.binding.resourceId,
        sourceNodeId: target.binding.nodeId,
        sourceExpectedVersion: target.binding.version,
        targetResourceId: parent.binding.resourceId,
        targetParentNodeId: parent.binding.nodeId,
        targetExpectedVersion: parent.binding.version,
        orderIndex: args[2],
      })
      return {
        path, parentPath, kind: 'prompt-resource',
        sourceResourceId: target.binding.resourceId, targetResourceId: parent.binding.resourceId,
        nodeId: result.nodeId, sourceVersion: result.sourceVersion, targetVersion: result.targetVersion,
        changesetId: result.changesetId, modified: true,
      }
    },
    async delete(args: unknown[], signal: AbortSignal, approvalControl?: VfsApprovalControl, operationId: string = createId()) {
      if (typeof args[0] === 'string' && (args[0] === '/workspace' || args[0].startsWith('/workspace/'))) return workspaceStructure('delete', args, signal, approvalControl)
      if (args.length !== 1) throw vfsError('vfs.invalid_arguments', 'Use ctx.delete(path).')
      const path = vfsPath(args[0])
      if (path.startsWith('/state/data/') || path.startsWith('/state/global/data/')) {
        if (!options.state?.remove) throw vfsError('vfs.write_unavailable', 'State deletion is unavailable in this scope.')
        const valuePath = path.endsWith('/@value.yaml') ? path : `${path}/@value.yaml`
        const observedValue = observed.get(valuePath)
        if (!observedValue?.observation.binding)
          throw vfsError('vfs.read_required', `Read ${valuePath} first. The read result provides the delete baseline.`)
        const files = await snapshot(valuePath, signal, false, approvalControl)
        const file = files.find(item => item.path === valuePath)
        if (!file || file.binding?.kind !== 'state' || !file.binding.pointer)
          throw vfsError('vfs.not_found', `State property unavailable: ${path}.`)
        claim(valuePath, file.identity)
        if (!sameBindingVersion(observedValue.observation.binding, file.binding))
          throw vfsError('vfs.baseline_changed', 'The State property changed after it was read. Read it again before deleting.')
        if (observedValue.ranges.length !== 1 || observedValue.ranges[0]![0] !== 1
          || observedValue.ranges[0]![1] !== observedValue.observation.totalLines)
          throw vfsError('vfs.full_read_required', 'A full read of the State value is required before deleting.')
        const binding = file.binding
        if (options.state.validate) {
          await options.state.validate({
            target: binding.target,
            expectedRevisionId: binding.revisionId,
            operations: [{ op: 'remove', path: binding.pointer }],
          })
        }
        const before = await file.load!(signal)
        await approveMutation({
          action: 'delete', path: valuePath, kind: 'state',
          before, after: '',
          target: binding.target, pointer: binding.pointer,
        }, signal, approvalControl)
        const result = await options.state.remove({
          target: binding.target,
          pointer: binding.pointer,
          expectedRevisionId: binding.revisionId,
          idempotencyKey: operationId,
        })
        return {
          path: valuePath, kind: 'state', pointer: binding.pointer,
          revisionId: result.revisionId, ...(result.changesetId ? { changesetId: result.changesetId } : {}),
          modified: true,
        }
      }
      const target = await resolveStructuralTarget(path, signal)
      if (!target.binding || target.binding.kind !== 'prompt-resource')
        throw vfsError('vfs.write_unsupported', 'Delete is currently available only for Prompt Resource nodes, Workspace entries, or State properties.')
      const resource = await options.resources?.store.getResource(target.binding.resourceId)
      if (target.identity.startsWith('resource:') || resource?.rootNodeId === target.binding.nodeId)
        throw vfsError('vfs.root_delete', 'The Prompt Resource root cannot be deleted through VFS.')
      if (!options.resources?.delete) throw vfsError('vfs.write_unavailable', 'Prompt Resource deletion is unavailable in this scope.')
      await approveMutation({
        action: 'delete', path, kind: 'prompt-resource',
        before: target.metadata?.content ?? path, after: '',
        resourceMeta: await buildResourceMeta(target.file, signal),
      }, signal, approvalControl)
      const result = await options.resources.delete({
        resourceId: target.binding.resourceId,
        nodeId: target.binding.nodeId,
        expectedVersion: target.binding.version,
      })
      return {
        path, kind: 'prompt-resource', resourceId: target.binding.resourceId,
        nodeId: target.binding.nodeId, version: result.version, changesetId: result.changesetId, modified: true,
      }
    },
    async create(args: unknown[], signal: AbortSignal, approvalControl?: VfsApprovalControl, operationId: string = createId()) {
      if (typeof args[0] === 'string' && (args[0] === '/workspace' || args[0].startsWith('/workspace/'))) return workspaceStructure('create', args, signal, approvalControl)
      if (args.length !== 2 || typeof args[1] !== 'object' || args[1] === null || Array.isArray(args[1]))
        throw vfsError('vfs.invalid_arguments', 'Use ctx.create(parentPath, { label, kind?, body?, ...metadata }) or ctx.create(stateDir, { key, value }).')
      const parentPath = vfsPath(args[0])
      if (parentPath === '/state/data' || parentPath.startsWith('/state/data/')
        || parentPath === '/state/global/data' || parentPath.startsWith('/state/global/data/')) {
        if (!options.state?.write) throw vfsError('vfs.write_unavailable', 'State creation is unavailable in this scope.')
        const spec = args[1] as Record<string, unknown>
        if (Object.keys(spec).some(k => k !== 'key' && k !== 'value')
          || typeof spec.key !== 'string' || !spec.key.length || !Object.hasOwn(spec, 'value')) {
          throw vfsError('vfs.invalid_arguments', 'Use ctx.create(stateParentDir, { key: string, value: JsonValue }).')
        }
        const isGlobal = parentPath === '/state/global/data' || parentPath.startsWith('/state/global/data/')
        const isDataRoot = parentPath === '/state/data' || parentPath === '/state/global/data'
        const baselinePath = isDataRoot
          ? (isGlobal ? '/state/global/current.yaml' : '/state/current.yaml')
          : `${parentPath}/@value.yaml`
        const observedParent = observed.get(baselinePath)
        if (!observedParent?.observation.binding)
          throw vfsError('vfs.read_required', `Read ${baselinePath} first. The read result provides the create baseline.`)
        const files = await snapshot(baselinePath, signal, false, approvalControl)
        const parentFile = files.find(item => item.path === baselinePath)
        if (!parentFile || parentFile.binding?.kind !== 'state')
          throw vfsError('vfs.not_found', `State parent unavailable: ${parentPath}.`)
        claim(baselinePath, parentFile.identity)
        if (!sameBindingVersion(observedParent.observation.binding, parentFile.binding))
          throw vfsError('vfs.baseline_changed', 'The State parent changed after it was read. Read it again before creating.')
        if (observedParent.ranges.length !== 1 || observedParent.ranges[0]![0] !== 1
          || observedParent.ranges[0]![1] !== observedParent.observation.totalLines)
          throw vfsError('vfs.full_read_required', 'A full read of the State parent is required before creating a child key.')
        const parentValue = parentFile.stateValue
        if (!isObjectRecord(parentValue))
          throw vfsError('vfs.not_directory', 'State create parent must be a JSON object.')
        const key = spec.key
        if (Object.hasOwn(parentValue, key))
          throw vfsError('vfs.already_exists', `State key already exists at ${parentPath}/${safeSegment(key)}. Use ctx.write to update it.`)
        const childValue = spec.value as JsonValue
        const encodedKey = key.replaceAll('~', '~0').replaceAll('/', '~1')
        const childPointer = `${parentFile.binding.pointer}/${encodedKey}`
        const childPath = `${parentPath}/${safeSegment(key)}/@value.yaml`
        const binding = parentFile.binding
        if (options.state.validate) {
          await options.state.validate({
            target: binding.target,
            expectedRevisionId: binding.revisionId,
            operations: [{ op: 'set', path: childPointer, value: childValue }],
          })
        }
        await approveMutation({
          action: 'create', path: childPath, kind: 'state',
          before: '', after: stringify(childValue),
          target: binding.target, pointer: childPointer,
        }, signal, approvalControl)
        const result = await options.state.write({
          target: binding.target,
          pointer: childPointer,
          expectedRevisionId: binding.revisionId,
          value: childValue,
          idempotencyKey: operationId,
        })
        return {
          parentPath, path: childPath, kind: 'state', pointer: childPointer,
          revisionId: result.revisionId, ...(result.changesetId ? { changesetId: result.changesetId } : {}),
          modified: true,
        }
      }
      // Support creating a brand-new empty Preset or Lorebook under /resources/library/{presets,lore}
      if (parentPath === '/resources/library/presets' || parentPath === '/resources/library/lore') {
        requireAuthorMode()
        if (!globalAuthor) throw vfsError('vfs.author_required', 'Creating library resources requires global author mode. Use ctx.setAuthorMode(true, "global").')
        if (!options.resources?.createResource) throw vfsError('vfs.write_unavailable', 'Creating new Prompt Resources is unavailable in this scope.')
        const spec = args[1] as { label?: unknown }
        if (typeof spec.label !== 'string' || !spec.label.trim())
          throw vfsError('vfs.create_invalid', 'Creating a resource requires a non-empty label.')
        const resourceKind = parentPath === '/resources/library/presets' ? 'preset' as const : 'lore' as const
        const label = spec.label.trim()
        await approveMutation({
          action: 'create', path: parentPath, kind: 'prompt-resource',
          before: '', after: stringify({ parentPath, resourceKind, label }),
          resourceMeta: { scope: 'library', resourceKind, origin: 'personal' },
        }, signal, approvalControl)
        const result = await options.resources.createResource({ resourceKind, label })
        return {
          parentPath, kind: 'prompt-resource', resource: true, resourceKind,
          resourceId: result.resourceId, label: result.label, version: result.version,
          changesetId: result.changesetId, modified: true,
        }
      }
      const parent = await resolveStructuralTarget(parentPath, signal)
      if (!parent.binding || parent.binding.kind !== 'prompt-resource')
        throw vfsError('vfs.write_unsupported', 'Create is currently available only inside a Prompt Resource or /resources/library/{presets,lore}.')
      if (parent.identity.startsWith('body:'))
        throw vfsError('vfs.not_directory', 'The create parent must be a directory.')
      if (!options.resources?.create) throw vfsError('vfs.write_unavailable', 'Prompt Resource creation is unavailable in this scope.')
      const node = parseNodeDraft(args[1])
      await approveMutation({
        action: 'create', path: parentPath, kind: 'prompt-resource',
        before: '', after: stringify({ parentPath, ...node }),
        resourceMeta: await buildResourceMeta(parent.file, signal),
      }, signal, approvalControl)
      const result = await options.resources.create({
        resourceId: parent.binding.resourceId,
        parentNodeId: parent.binding.nodeId,
        expectedVersion: parent.binding.version,
        node,
      })
      return {
        parentPath, kind: 'prompt-resource', nodeId: result.nodeId,
        version: result.version, changesetId: result.changesetId, modified: true,
      }
    },
    async copy(args: unknown[], signal: AbortSignal, approvalControl?: VfsApprovalControl) {
      if (typeof args[0] === 'string' && (args[0] === '/workspace' || args[0].startsWith('/workspace/'))) return workspaceStructure('copy', args, signal, approvalControl)
      if (args.length < 2 || args.length > 3 || typeof args[1] !== 'string')
        throw vfsError('vfs.invalid_arguments', 'Use ctx.copy(sourcePath, destinationPath, { name? }).')
      const sourcePath = vfsPath(args[0])
      const destinationPath = vfsPath(args[1])
      const copyOptions = parseCopyOptions(args[2])
      const source = await resolveStructuralTarget(sourcePath, signal)
      if (!source.binding || source.binding.kind !== 'prompt-resource')
        throw vfsError('vfs.write_unsupported', 'Copy is currently available only for Prompt Resource nodes.')

      if (source.identity.startsWith('resource:')) {
        const expectedLibraryDir = source.file.resourceKind === 'preset' ? '/resources/library/presets' : '/resources/library/lore'
        if (destinationPath !== '/resources' && destinationPath !== expectedLibraryDir)
          throw vfsError('vfs.copy_destination', `A Prompt Resource root can only be copied into ${expectedLibraryDir} or /resources.`)
        if (!options.resources?.duplicateResource)
          throw vfsError('vfs.write_unavailable', 'Prompt Resource duplication is unavailable in this scope.')
        await approveMutation({
          action: 'copy', path: sourcePath, kind: 'prompt-resource',
          before: stringify({ sourcePath }),
          after: stringify({ destinationPath, name: copyOptions.name ?? `${sourcePath.split('/').at(-1)} Copy`, resource: 'prompt-resource' }),
          resourceMeta: await buildResourceMeta(source.file, signal, destinationPath),
        }, signal, approvalControl)
        const result = await options.resources.duplicateResource({
          resourceId: source.binding.resourceId,
          expectedVersion: source.binding.version,
          ...(copyOptions.name === undefined ? {} : { name: copyOptions.name }),
        })
        return {
          sourcePath, destinationPath, kind: 'prompt-resource', resourceId: result.resourceId,
          label: result.label, version: result.version, changesetId: result.changesetId,
          modified: true, resource: true,
        }
      }

      const parent = await resolveDirectory(destinationPath, signal)
      if (!parent.binding || parent.binding.kind !== 'prompt-resource')
        throw vfsError('vfs.copy_destination', 'Copy the node into a Prompt Resource directory.')
      if (source.binding.resourceId !== parent.binding.resourceId) {
        if (!options.resources?.copyNodeCrossResource)
          throw vfsError('vfs.cross_resource', 'Cross-resource node copy is unavailable in this scope.')
        const [sourceResource, targetResource] = await Promise.all([
          options.resources.store.getResource(source.binding.resourceId),
          options.resources.store.getResource(parent.binding.resourceId),
        ])
        if (!sourceResource || !targetResource) throw vfsError('vfs.not_found', 'Source or target Prompt Resource is unavailable.')
        if (sourceResource.resourceKind !== targetResource.resourceKind)
          throw vfsError('vfs.cross_resource_kind_mismatch', `Cannot copy a ${sourceResource.resourceKind} node into a ${targetResource.resourceKind} resource.`)
        await approveMutation({
          action: 'copy', path: sourcePath, kind: 'prompt-resource',
          before: stringify({ sourcePath, sourceResource: sourceResource.label }),
          after: stringify({ destinationPath, targetResource: targetResource.label, ...(copyOptions.name === undefined ? {} : { name: copyOptions.name }), subtree: true }),
          resourceMeta: await buildResourceMeta(source.file, signal, destinationPath),
        }, signal, approvalControl)
        const result = await options.resources.copyNodeCrossResource({
          sourceResourceId: source.binding.resourceId,
          sourceNodeId: source.binding.nodeId,
          sourceExpectedVersion: source.binding.version,
          targetResourceId: parent.binding.resourceId,
          targetParentNodeId: parent.binding.nodeId,
          targetExpectedVersion: parent.binding.version,
          ...(copyOptions.name === undefined ? {} : { name: copyOptions.name }),
        })
        return {
          sourcePath, destinationPath, kind: 'prompt-resource',
          sourceResourceId: source.binding.resourceId, targetResourceId: parent.binding.resourceId,
          nodeId: result.nodeId, nodeCount: result.nodeCount, version: result.targetVersion,
          changesetId: result.changesetId, modified: true,
        }
      }
      if (source.binding.nodeId === parent.binding.nodeId || destinationPath.startsWith(`${sourcePath}/`))
        throw vfsError('vfs.cycle', 'A node cannot be copied into itself or its subtree.')
      if (!options.resources?.copyNode)
        throw vfsError('vfs.write_unavailable', 'Prompt Resource node copying is unavailable in this scope.')
      await approveMutation({
        action: 'copy', path: sourcePath, kind: 'prompt-resource',
        before: stringify({ sourcePath }),
        after: stringify({ destinationPath, ...(copyOptions.name === undefined ? {} : { name: copyOptions.name }), subtree: true }),
        resourceMeta: await buildResourceMeta(source.file, signal, destinationPath),
      }, signal, approvalControl)
      const result = await options.resources.copyNode({
        resourceId: source.binding.resourceId,
        sourceNodeId: source.binding.nodeId,
        parentNodeId: parent.binding.nodeId,
        expectedVersion: source.binding.version,
        ...(copyOptions.name === undefined ? {} : { name: copyOptions.name }),
      })
      return {
        sourcePath, destinationPath, kind: 'prompt-resource', resourceId: source.binding.resourceId,
        nodeId: result.nodeId, nodeCount: result.nodeCount, version: result.version,
        changesetId: result.changesetId, modified: true,
      }
    },
    observation(path: string) {
      const value = observed.get(path)
      return value ? structuredClone(value.observation) : undefined
    },
  }

  function requireAuthorMode() {
    if (!authorMode) throw vfsError('vfs.author_required', 'Resource editing requires approved author mode. Use ctx.setAuthorMode(true).')
  }

  async function buildResourceMeta(file: File, signal: AbortSignal, destinationPath?: string): Promise<VfsResourceMetaPreview | undefined> {
    if (file.binding?.kind !== 'prompt-resource') return undefined
    const resourceId = file.binding.resourceId
    const resource = await options.resources?.store.getResource(resourceId)
    const originRaw = resource?.metadata?.origin as { kind?: string; packageId?: string } | undefined
    const origin = originRaw?.kind === 'extension-package'
      ? `extension-package:${originRaw.packageId ?? 'unknown'}`
      : originRaw?.kind ?? 'personal'
    let referencedByCards: string[] | undefined
    if (options.resources?.globalCatalog) {
      signal.throwIfAborted()
      const entry = (await options.resources.globalCatalog()).find(item => item.id === resourceId)
      if (entry?.owners.length) referencedByCards = entry.owners
    }
    return {
      scope: file.resourceScope ?? 'mounted',
      resourceKind: file.resourceKind ?? (resource?.resourceKind === 'preset' ? 'preset' : 'lore'),
      origin,
      ...(referencedByCards?.length ? { referencedByCards } : {}),
      ...(destinationPath ? { destinationPath } : {}),
    }
  }

  async function resolveStructuralTarget(path: string, signal: AbortSignal): Promise<{
    identity: string
    file: File
    binding?: VfsBinding
    metadata?: File
  }> {
    requireAuthorMode()
    const files = await snapshot(path, signal, false)
    const target = files.find(file => file.path === path)
    if (!target) throw vfsError('vfs.not_found', `Path unavailable: ${path}.`)
    claim(path, target.identity)
    if (target.state === 'locked') throw vfsError('vfs.locked', 'This resource is visible but not writable in the current scope.')
    if (target.binding?.kind !== 'prompt-resource')
      throw vfsError('vfs.write_unsupported', 'This path is not a Prompt Resource node.')
    if (target.binding.field !== 'body')
      throw vfsError('vfs.write_unsupported', 'Use the node path, not its Metadata file, for structural operations.')
    const targetBinding = target.binding
    const metadata = files.find(file => file.binding?.kind === 'prompt-resource'
      && file.binding.field === 'metadata'
      && file.binding.resourceId === targetBinding.resourceId
      && file.binding.nodeId === targetBinding.nodeId)
    if (!metadata) throw vfsError('vfs.not_found', `Metadata is unavailable for ${path}.`)
    const baseline = observed.get(metadata.path)
    if (!baseline?.observation.binding)
      throw vfsError('vfs.read_required', `Read ${metadata.path} before changing the node structure.`)
    if (baseline.observation.startLine !== 1 || baseline.observation.endLine !== baseline.observation.totalLines)
      throw vfsError('vfs.full_read_required', 'Read the complete Metadata file before changing the node structure.')
    if (!sameBindingVersion(baseline.observation.binding, metadata.binding))
      throw vfsError('vfs.baseline_changed', 'The node changed after its Metadata was read. Read it again before changing structure.')
    return { identity: target.identity, file: target, binding: targetBinding, metadata }
  }

  async function resolveDirectory(path: string, signal: AbortSignal): Promise<{ binding?: VfsBinding; file: File }> {
    const files = await snapshot(path, signal, false)
    const target = files.find(file => file.path === path)
    if (!target) throw vfsError('vfs.not_found', `Parent path unavailable: ${path}.`)
    if (target.kind !== 'directory') throw vfsError('vfs.not_directory', 'The move parent must be a directory.')
    if (target.state === 'locked') throw vfsError('vfs.locked', 'The target directory is locked.')
    claim(path, target.identity)
    if (target.binding?.kind !== 'prompt-resource')
      throw vfsError('vfs.write_unsupported', 'The target directory is not a Prompt Resource node.')
    const targetBinding = target.binding
    const metadata = files.find(file => file.binding?.kind === 'prompt-resource'
      && file.binding.field === 'metadata'
      && file.binding.resourceId === targetBinding.resourceId
      && file.binding.nodeId === targetBinding.nodeId)
    if (!metadata) throw vfsError('vfs.not_found', `Metadata is unavailable for ${path}.`)
    const baseline = observed.get(metadata.path)
    if (!baseline?.observation.binding)
      throw vfsError('vfs.read_required', `Read ${metadata.path} before changing the node structure.`)
    if (baseline.observation.startLine !== 1 || baseline.observation.endLine !== baseline.observation.totalLines)
      throw vfsError('vfs.full_read_required', 'Read the complete Metadata file before changing the node structure.')
    if (!sameBindingVersion(baseline.observation.binding, metadata.binding))
      throw vfsError('vfs.baseline_changed', 'The target directory changed after its Metadata was read. Read it again before changing structure.')
    return { binding: targetBinding, file: target }
  }

  async function approveMutation(
    preview: VfsMutationPreview,
    signal: AbortSignal,
    approvalControl?: VfsApprovalControl,
  ): Promise<void> {
    signal.throwIfAborted()
    if (!options.approveMutation) return
    let globalTarget: File | undefined
    if (globalAuthor && preview.kind === 'prompt-resource' && preview.action !== 'author-mode'
      && preview.path.startsWith('/resources/')) {
      globalTarget = (await snapshot(preview.path, signal)).find(file => file.path === preview.path)
      if (globalTarget?.binding?.kind === 'prompt-resource') {
        const resourceId = globalTarget.binding.resourceId
        const owners = (await options.resources!.globalCatalog!()).find(entry => entry.id === resourceId)?.owners
        const ownership = owners?.length ? `关联角色：${owners.join('、')}。修改共享资源会影响所有引用者。` : '独立公共库或当前已挂载资源。'
        preview = {
          ...preview, authorScope: 'global',
          before: `${ownership}\n\n${preview.before}`, after: `${ownership}\n\n${preview.after}`,
        }
      }
    }
    const decision = await (approvalControl
      ? approvalControl.waitForUser(() => options.approveMutation!(preview, signal))
      : options.approveMutation(preview, signal))
    signal.throwIfAborted()
    if (decision?.decision !== 'allow' && decision?.decision !== 'deny')
      throw vfsError('vfs.approval_invalid', 'Approval must explicitly allow or deny the proposed change. Nothing was written.')
    if (decision.decision === 'deny')
      throw vfsError('vfs.denied', decision.reason ?? 'The proposed resource change was denied.')
    if (globalTarget) {
      const current = (await snapshot(preview.path, signal)).find(file => file.path === preview.path)
      if (!current || current.identity !== globalTarget.identity || current.state === 'locked')
        throw vfsError('vfs.baseline_changed', 'Resource ownership or access changed during approval. Read it again.')
    }
  }
}

function mergeRanges(ranges: Array<[number, number]>, next: [number, number]): Array<[number, number]> {
  const sorted = [...ranges, next].sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const [start, end] of sorted) {
    const previous = merged.at(-1)
    if (previous && start <= previous[1] + 1) previous[1] = Math.max(previous[1], end)
    else merged.push([start, end])
  }
  return merged
}

function nodeMetadata(node: PromptResourceTreeNode): JsonObject {
  return {
    label: node.label,
    ...(node.category === undefined ? {} : { category: node.category }),
    ...(node.meta === undefined ? {} : { meta: node.meta }),
    ...(node.enabled === undefined ? {} : { enabled: node.enabled }),
    ...(node.capabilities === undefined ? {} : { capabilities: node.capabilities }),
    ...(node.extra === undefined ? {} : { extra: node.extra }),
  }
}

function parseNodeMetadata(source: string): PromptResourceNodePatch {
  let value: unknown
  try {
    value = parse(source)
  } catch (error) {
    throw vfsError('vfs.metadata_invalid', `Metadata YAML is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isObjectRecord(value))
    throw vfsError('vfs.metadata_invalid', 'Metadata must be a YAML object.')
  const allowed = new Set(['label', 'category', 'meta', 'enabled', 'capabilities', 'extra'])
  const unknown = Object.keys(value).find(key => !allowed.has(key))
  if (unknown) throw vfsError('vfs.metadata_invalid', `Metadata field is not writable through VFS: ${unknown}`)
  if (value.label !== undefined && typeof value.label !== 'string')
    throw vfsError('vfs.metadata_invalid', 'Metadata label must be a string.')
  if (value.category !== undefined && value.category !== null && typeof value.category !== 'string')
    throw vfsError('vfs.metadata_invalid', 'Metadata category must be a string or null.')
  if (value.meta !== undefined && value.meta !== null && typeof value.meta !== 'string')
    throw vfsError('vfs.metadata_invalid', 'Metadata meta must be a string or null.')
  if (value.enabled !== undefined && value.enabled !== null && typeof value.enabled !== 'boolean')
    throw vfsError('vfs.metadata_invalid', 'Metadata enabled must be a boolean or null.')
  if (value.extra !== undefined && value.extra !== null && !isObjectRecord(value.extra))
    throw vfsError('vfs.metadata_invalid', 'Metadata extra must be an object or null.')
  return value as PromptResourceNodePatch
}

function parseResourceConfigYaml(source: string, previousSource: string): VfsResourceConfigPatch {
  let nextValue: unknown
  let prevValue: unknown
  try {
    nextValue = parse(source)
  } catch (error) {
    throw vfsError('vfs.resource_config_invalid', `Resource config YAML is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    prevValue = parse(previousSource)
  } catch {
    prevValue = {}
  }
  if (!isObjectRecord(nextValue))
    throw vfsError('vfs.resource_config_invalid', 'Resource config must be a YAML object.')
  const prevObj = isObjectRecord(prevValue) ? prevValue : {}
  const allowed = new Set(['kind', 'origin', 'referencedByCards', 'toolMounts', 'switches', 'macros', 'macroOptions', 'macroDefaultLabels', 'loreMounts'])
  const unknown = Object.keys(nextValue).find(key => !allowed.has(key))
  if (unknown) throw vfsError('vfs.resource_config_invalid', `Resource config field is not supported: ${unknown}`)
  // Enforce read-only toolMounts in Phase 1
  if (nextValue.toolMounts !== undefined && JSON.stringify(nextValue.toolMounts) !== JSON.stringify(prevObj.toolMounts)) {
    throw vfsError('vfs.readonly_field', 'toolMounts is read-only in this scope and cannot be modified through VFS.')
  }
  const patch: VfsResourceConfigPatch = {}
  if (nextValue.switches !== undefined) {
    if (!isObjectRecord(nextValue.switches)) throw vfsError('vfs.resource_config_invalid', 'switches must be an object.')
    const sw: NonNullable<VfsResourceConfigPatch['switches']> = {}
    for (const key of ['useCardLore', 'useGlobalLore', 'useCardText', 'useGlobalText'] as const) {
      const val = nextValue.switches[key]
      if (val !== undefined) {
        if (typeof val !== 'boolean') throw vfsError('vfs.resource_config_invalid', `switches.${key} must be a boolean.`)
        sw[key] = val
      }
    }
    patch.switches = sw
  }
  if (nextValue.macros !== undefined) {
    if (!isObjectRecord(nextValue.macros)) throw vfsError('vfs.resource_config_invalid', 'macros must be a string map.')
    const macros: Record<string, string> = {}
    for (const [k, v] of Object.entries(nextValue.macros)) {
      if (typeof v !== 'string') throw vfsError('vfs.resource_config_invalid', `macros.${k} must be a string.`)
      macros[k] = v
    }
    patch.macros = macros
  }
  if (nextValue.macroOptions !== undefined) {
    if (!isObjectRecord(nextValue.macroOptions)) throw vfsError('vfs.resource_config_invalid', 'macroOptions must be an object.')
    patch.macroOptions = nextValue.macroOptions
  }
  if (nextValue.macroDefaultLabels !== undefined) {
    if (!isObjectRecord(nextValue.macroDefaultLabels)) throw vfsError('vfs.resource_config_invalid', 'macroDefaultLabels must be a string map.')
    const labels: Record<string, string> = {}
    for (const [k, v] of Object.entries(nextValue.macroDefaultLabels)) {
      if (typeof v !== 'string') throw vfsError('vfs.resource_config_invalid', `macroDefaultLabels.${k} must be a string.`)
      labels[k] = v
    }
    patch.macroDefaultLabels = labels
  }
  if (nextValue.loreMounts !== undefined) {
    if (!Array.isArray(nextValue.loreMounts)) throw vfsError('vfs.resource_config_invalid', 'loreMounts must be an array.')
    patch.loreMounts = nextValue.loreMounts.map(item => {
      if (typeof item === 'string') return item
      if (isObjectRecord(item) && (typeof item.resourceId === 'string' || typeof item.path === 'string')) {
        return {
          ...(typeof item.resourceId === 'string' ? { resourceId: item.resourceId } : {}),
          ...(typeof item.path === 'string' ? { path: item.path } : {}),
        }
      }
      throw vfsError('vfs.resource_config_invalid', 'Each loreMounts item must be a resource ID string or { resourceId / path }.')
    })
  }
  return patch
}

function parseSessionMacrosYaml(source: string): { preset?: Record<string, unknown>; card?: Record<string, unknown> } {
  let value: unknown
  try {
    value = parse(source)
  } catch (error) {
    throw vfsError('vfs.session_macros_invalid', `Session macros YAML is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isObjectRecord(value))
    throw vfsError('vfs.session_macros_invalid', 'Session macros must be a YAML object with preset and/or card keys.')
  const unknown = Object.keys(value).find(key => key !== 'preset' && key !== 'card')
  if (unknown) throw vfsError('vfs.session_macros_invalid', `Unsupported session macros key: ${unknown}`)
  if (value.preset !== undefined && !isObjectRecord(value.preset))
    throw vfsError('vfs.session_macros_invalid', 'Session macros preset must be an object.')
  if (value.card !== undefined && !isObjectRecord(value.card))
    throw vfsError('vfs.session_macros_invalid', 'Session macros card must be an object.')
  return {
    ...(value.preset !== undefined ? { preset: value.preset as Record<string, unknown> } : {}),
    ...(value.card !== undefined ? { card: value.card as Record<string, unknown> } : {}),
  }
}

function parseNodeDraft(value: object): Omit<PromptResourceNodeDraft, 'id'> {
  if (!isObjectRecord(value)) throw vfsError('vfs.create_invalid', 'Create spec must be an object.')
  const allowed = new Set(['label', 'kind', 'category', 'meta', 'enabled', 'body', 'capabilities', 'extra'])
  const unknown = Object.keys(value).find(key => !allowed.has(key))
  if (unknown) throw vfsError('vfs.create_invalid', `Create field is not supported: ${unknown}`)
  if (typeof value.label !== 'string' || !value.label.trim())
    throw vfsError('vfs.create_invalid', 'Create requires a non-empty label.')
  if (value.kind !== undefined && typeof value.kind !== 'string')
    throw vfsError('vfs.create_invalid', 'Create kind must be a string.')
  if (value.body !== undefined && value.body !== null && typeof value.body !== 'string')
    throw vfsError('vfs.create_invalid', 'Create body must be a string or null.')
  if (value.category !== undefined && value.category !== null && typeof value.category !== 'string')
    throw vfsError('vfs.create_invalid', 'Create category must be a string or null.')
  if (value.meta !== undefined && value.meta !== null && typeof value.meta !== 'string')
    throw vfsError('vfs.create_invalid', 'Create meta must be a string or null.')
  if (value.enabled !== undefined && value.enabled !== null && typeof value.enabled !== 'boolean')
    throw vfsError('vfs.create_invalid', 'Create enabled must be a boolean or null.')
  if (value.extra !== undefined && value.extra !== null && !isObjectRecord(value.extra))
    throw vfsError('vfs.create_invalid', 'Create extra must be an object or null.')
  return {
    label: value.label,
    kind: (value.kind ?? 'entry') as PromptResourceNodeDraft['kind'],
    ...(value.category === undefined || value.category === null ? {} : { category: value.category as PromptResourceNodeDraft['category'] }),
    ...(value.meta === undefined || value.meta === null ? {} : { meta: value.meta as string }),
    ...(value.enabled === undefined || value.enabled === null ? {} : { enabled: value.enabled as boolean }),
    ...(value.body === undefined || value.body === null ? {} : { body: value.body as string }),
    ...(value.capabilities === undefined ? {} : { capabilities: value.capabilities }),
    ...(value.extra === undefined || value.extra === null ? {} : { extra: value.extra as JsonObject }),
  }
}

function parseCopyOptions(value: unknown): { name?: string } {
  if (value === undefined) return {}
  if (!isObjectRecord(value) || Object.keys(value).some(key => key !== 'name'))
    throw vfsError('vfs.invalid_options', 'Copy options may contain only: name.')
  if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim()))
    throw vfsError('vfs.copy_invalid', 'Copy name must be a non-empty string.')
  return value.name === undefined ? {} : { name: value.name.trim() }
}

function isObjectRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function allocateNames(items: { id: string; label: string; extension?: string }[]): string[] {
  const names = items.map(item => {
    const name = safeSegment(item.label.normalize('NFC'))
    return item.extension && !name.toLowerCase().endsWith(item.extension) ? `${name}${item.extension}` : name
  })
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return names.map((name, index) => counts.get(name)! > 1
    ? `${name}~${createHash('sha256').update(items[index]!.id).digest('hex').slice(0, 10)}` : name)
}

function safeSegment(value: string): string {
  if (!value) return '%00'
  if (value === '.' || value === '..') return value.replaceAll('.', '%2E')
  return Array.from(value, char => {
    const code = char.charCodeAt(0)
    return '%/\\@'.includes(char) || code < 32 || code === 127
      ? `%${code.toString(16).toUpperCase().padStart(2, '0')}`
      : char
  }).join('')
}

function sameBindingVersion(
  observed: VfsBinding | undefined,
  current: VfsBinding | undefined,
): boolean {
  if (!observed || !current || observed.kind !== current.kind) return false
  if (observed.kind === 'workspace' && current.kind === 'workspace')
    return observed.entryId === current.entryId && observed.revisionId === current.revisionId
  if (observed.kind === 'narrative' && current.kind === 'narrative')
    return observed.nodeId === current.nodeId && observed.timelineId === current.timelineId
      && observed.branchId === current.branchId && observed.raw === current.raw
  if (observed.kind === 'prompt-resource' && current.kind === 'prompt-resource')
    return observed.resourceId === current.resourceId
      && observed.nodeId === current.nodeId
      && observed.version === current.version
      && observed.field === current.field
  if (observed.kind === 'session-macros' && current.kind === 'session-macros')
    return observed.timelineId === current.timelineId
      && observed.presetId === current.presetId
      && observed.version === current.version
      && observed.cardVersion === current.cardVersion
  if (observed.kind === 'state' && current.kind === 'state')
    return observed.revisionId === current.revisionId
      && observed.pointer === current.pointer
      && JSON.stringify(observed.target) === JSON.stringify(current.target)
  if (observed.kind === 'script' && current.kind === 'script')
    return observed.documentId === current.documentId && observed.version === current.version
  return false
}
