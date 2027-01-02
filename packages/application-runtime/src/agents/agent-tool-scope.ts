import { stringify } from 'yaml'
import { macroSelectionMatches, normalizeMacroDefaultLabels, normalizeMacroOptions, normalizeMacroSelections, type JsonObject, type MacroOptions, type MacroSelectionMap } from '@loom-studio/shared'
import { listDocuments, writeDocument } from '../foundation/document-store.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import type { CardSourceContent } from '../types.js'
import { decideAgentApproval, mutationApprovalScope, parseAgentApprovalPolicy, type AgentApprovalPolicy } from './approval-policy.js'
import { createWorkspaceRuntimeMethods } from '../runtime/workspace-runtime.js'
import type { VfsEntry, VfsGlobalCatalogEntry } from '../vfs/types.js'
import type { NarrativePage, PromptResourceNodeDraft, PromptResourceNodePatch, PromptResourceTreeNode } from '../data/index.js'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type { RuntimeRequestContext, StateMutationOperation } from '../types.js'
import type { TextTransformRuleEntry } from '../transforms/history-text.js'
import type { ToolExecutionScope } from './tool-registry.js'
import { listPresetScriptAttachments } from '../vfs/script-attachments.js'
import { createNarrativeReader } from '../narrative/access.js'
import { projectNarrativeSample } from '../narrative/projection.js'
import { isExtensionResourceAvailable, readAvailableExtensionInstallations } from '../runtime/extension-resource-access.js'
import { fromStoredResource } from '../prompt/prompt-resource-mapper.js'
import { createPromptRuntimeMethods } from '../runtime/prompt-runtime.js'
import { inspectApplicationMacros } from '../runtime/macros-runtime.js'
import { narrativeWriteContext, promptResourceWriteContext, requireDocumentParticipant } from '../runtime/context.js'
import { getApplicationStateSnapshot, applyApplicationStateMutation, previewApplicationStateMutation, readApplicationStateSchema } from '../state/state.js'
import { assertNarrativeExecutionSource, guardNarrativeWrite, type NarrativeExecutionSource } from '../runtime/swipe-runtime.js'
import { normalizeMacros } from '../cards/card.js'
import {
  readTimelineCardMacroConfig,
  readTimelinePresetConfig,
  timelineCardMacroPresetKey,
  timelinePresetConfigId,
  type TimelinePresetConfigContent,
} from '../prompt/timeline-preset-config.js'

type AgentToolScopeContext = Pick<ApplicationRuntimeContext,
  'agentCheckpoints' | 'agentTools' | 'blobs' | 'createId' | 'dataEngine' | 'documents' | 'macroProviders' | 'narratives'
  | 'extensionReadonlyFiles' | 'workspaces' | 'narrativeContext' | 'now' | 'promptResources' | 'states' | 'swipes'
>

/** Bind tool I/O to the prepared turn without making PromptBuild own mutation implementations. */
export async function createAgentToolScope(ctx: AgentToolScopeContext, input: {
  base: ToolExecutionScope
  presetId: string
  approvalPolicy?: AgentApprovalPolicy
  sessionId: string
  runId: string
  narrative?: { page: NarrativePage; rules: TextTransformRuleEntry[] }
  narrativeSource?: NarrativeExecutionSource
  requestContext?: RuntimeRequestContext
}): Promise<ToolExecutionScope> {
  const { presetId, sessionId, runId, narrative, requestContext } = input
  const narratives = ctx.narratives
  const scope: ToolExecutionScope = { ...input.base }
  if (narrative) {
    requestContext?.abortSignal?.throwIfAborted()
    const files = await ctx.extensionReadonlyFiles.resolve({
      timelineId: narrative.page.timeline.id, branchId: narrative.page.branch.id,
    }, narrative.page.timeline.createdFrom?.cardId)
    requestContext?.abortSignal?.throwIfAborted()
    scope.vfs = [...(scope.vfs ?? []), ...files]
  }
  scope.narrativeSource = input.narrativeSource
  const assertSource = async () => {
    if (input.narrativeSource) await assertNarrativeExecutionSource(ctx, input.narrativeSource)
  }
  const writeSource = <T>(work: () => T): T => input.narrativeSource
    ? guardNarrativeWrite(ctx, input.narrativeSource, work) : work()
  scope.assertNarrativeSource = assertSource
  scope.withNarrativeWrite = writeSource
  scope.globalResourceCatalog = async (): Promise<VfsGlobalCatalogEntry[]> => {
    const cards = await listDocuments<CardSourceContent>(ctx.documents, applicationDocumentTypes.cardSource)
    const entries = new Map<string, {
      id: string
      resourceKind: 'preset' | 'lore'
      label: string
      owners: string[]
      cards: Array<{ cardId: string; cardName: string }>
    }>()
    for (const card of cards) {
      const installations = await readAvailableExtensionInstallations(ctx.documents, card.id)
      for (const id of card.content.promptResourceIds ?? []) {
        const resource = await ctx.promptResources.getResource(id)
        if (!resource || resource.tombstoned || !['preset', 'lore'].includes(resource.resourceKind) || !isExtensionResourceAvailable(resource.metadata.origin, installations)) continue
        const existing = entries.get(id) ?? {
          id,
          resourceKind: resource.resourceKind as 'preset' | 'lore',
          label: resource.label,
          owners: [],
          cards: [],
        }
        const ownerLabel = `${card.content.name} (${card.id})`
        if (!existing.owners.includes(ownerLabel)) existing.owners.push(ownerLabel)
        if (!existing.cards.some(item => item.cardId === card.id)) {
          existing.cards.push({ cardId: card.id, cardName: card.content.name })
        }
        entries.set(id, existing)
      }
    }
    // Include standalone library presets & lorebooks not bound to any card.
    const globalInstallations = await readAvailableExtensionInstallations(ctx.documents)
    let cursor: string | undefined
    do {
      const page = await ctx.promptResources.listResources({ cursor, limit: 100 })
      for (const resource of page.resources) {
        if (resource.tombstoned || !['preset', 'lore'].includes(resource.resourceKind)) continue
        if (!isExtensionResourceAvailable(resource.metadata.origin, globalInstallations)) continue
        if (!entries.has(resource.id)) {
          entries.set(resource.id, {
            id: resource.id,
            resourceKind: resource.resourceKind as 'preset' | 'lore',
            label: resource.label,
            owners: [],
            cards: [],
          })
        }
      }
      cursor = page.nextCursor
    } while (cursor)
    return [...entries.values()]
  }
  scope.vfsAttachments = () => listPresetScriptAttachments(ctx, presetId, scope.availableExtensionInstallations)
  const policy = parseAgentApprovalPolicy(input.approvalPolicy)
  const mutationHandler = requestContext?.agentRun?.onMutationApproval
  if (mutationHandler || policy) scope.approveMutation = async (preview, signal) => {
    signal.throwIfAborted()
    const approvalScope = mutationApprovalScope(preview)
    const effectivePolicy = preview.authorScope === 'global' && policy?.[approvalScope] !== 'deny' ? { ...policy, [approvalScope]: 'ask' as const } : policy
    const decision = await decideAgentApproval(effectivePolicy, mutationApprovalScope(preview), mutationHandler ? () => mutationHandler(preview, signal) : undefined)
    scope.observeToolEvent?.({ kind: 'mutation-approval', preview, decision, mode: effectivePolicy?.[mutationApprovalScope(preview)] ?? 'ask' })
    return decision
  }
  const historyHandler = requestContext?.agentRun?.onHistoryReadApproval
  if (historyHandler || policy) scope.requestHistoryApproval = async (action, signal) => {
    signal?.throwIfAborted()
    const decision = await decideAgentApproval(policy, 'historyRead', historyHandler ? () => historyHandler(action, signal) : undefined)
    scope.observeToolEvent?.({ kind: 'history-approval', action, decision, mode: policy?.historyRead ?? 'ask' })
    return decision
  }
  const allowedTimelineTarget = narrative?.page
    ? { scope: 'timeline' as const, timelineId: narrative.page.timeline.id, branchId: narrative.page.branch.id }
    : undefined
  if (allowedTimelineTarget) {
    const workspace = createWorkspaceRuntimeMethods(ctx)
    scope.workspace = {
      snapshot: async () => {
        await assertSource()
        const revision = await workspace.getTimelineWorkspace(allowedTimelineTarget)
        await assertSource()
        const entries: VfsEntry[] = [{ path: '/workspace', kind: 'directory', binding: { kind: 'workspace', revisionId: revision.id, entryId: '' } }]
        const byId = new Map(revision.entries.map(entry => [entry.id, entry]))
        const pathOf = (entry: typeof revision.entries[number]): string => entry.parentId ? `${pathOf(byId.get(entry.parentId)!)}/${entry.name}` : `/workspace/${entry.name}`
        for (const entry of revision.entries) entries.push({ path: pathOf(entry), kind: entry.kind,
          binding: { kind: 'workspace', revisionId: revision.id, entryId: entry.id },
          ...(entry.kind === 'file' ? 'text' in entry.content ? { content: entry.content.text } : { state: 'locked' as const } : {}),
        })
        return entries
      },
      mutate: async (expectedRevisionId, operations) => {
        const result = await writeSource(() => workspace.mutateTimelineWorkspace({ ...allowedTimelineTarget, expectedRevisionId, operations }, requestContext))
        scope.observeToolEvent?.({ kind: 'workspace-commit', changesetId: result.mutation.changesetId })
        return { changesetId: result.mutation.changesetId }
      },
    }
    scope.sessionMacros = {
      read: async () => {
        await assertSource()
        const [presetCfg, cardCfg] = await Promise.all([
          readTimelinePresetConfig(ctx.documents, allowedTimelineTarget.timelineId, presetId),
          readTimelineCardMacroConfig(ctx.documents, allowedTimelineTarget.timelineId),
        ])
        await assertSource()
        return {
          timelineId: allowedTimelineTarget.timelineId,
          presetId,
          version: presetCfg.version,
          cardVersion: cardCfg.version,
          preset: presetCfg.macroSelections as Record<string, unknown>,
          card: cardCfg.macroSelections as Record<string, unknown>,
        }
      },
      write: async macroInput => {
        const [currentPreset, currentCard] = await Promise.all([
          readTimelinePresetConfig(ctx.documents, allowedTimelineTarget.timelineId, presetId),
          readTimelineCardMacroConfig(ctx.documents, allowedTimelineTarget.timelineId),
        ])
        if (currentPreset.version !== macroInput.expectedVersion || currentCard.version !== macroInput.expectedCardVersion) {
          throw Object.assign(new Error('Session macros changed after reading. Read /session/macros.yaml again.'), { code: 'vfs.baseline_changed' })
        }
        let nextPreset: MacroSelectionMap
        let nextCard: MacroSelectionMap
        try {
          nextPreset = macroInput.preset !== undefined
            ? normalizeMacroSelections(macroInput.preset as MacroSelectionMap)
            : currentPreset.macroSelections
          nextCard = macroInput.card !== undefined
            ? normalizeMacroSelections(macroInput.card as MacroSelectionMap)
            : currentCard.macroSelections
        } catch (error) {
          throw Object.assign(
            new Error(error instanceof Error ? error.message : 'Invalid session macro selections.'),
            { code: 'vfs.resource_config_invalid' },
          )
        }
        const combinedSelections: MacroSelectionMap = { ...nextCard, ...nextPreset }
        const { macroInspection } = await inspectApplicationMacros(ctx, {
          presetId,
          timelineTarget: {
            timelineId: allowedTimelineTarget.timelineId,
            branchId: allowedTimelineTarget.branchId,
          },
          macroSelections: combinedSelections,
        })
        const assertSelectionValid = (scopeKind: 'card' | 'preset', entries: MacroSelectionMap) => {
          for (const [name, selection] of Object.entries(entries)) {
            const sourceId = typeof selection === 'string' ? selection : selection.sourceId
            const isCardSource = sourceId.startsWith('card:')
            if (scopeKind === 'card' && !isCardSource) {
              throw Object.assign(
                new Error(`Card macro selection must reference a card source: ${name}`),
                { code: 'vfs.resource_config_invalid' },
              )
            }
            if (scopeKind === 'preset' && isCardSource) {
              throw Object.assign(
                new Error(`Preset macro selection cannot reference a card source: ${name}`),
                { code: 'vfs.resource_config_invalid' },
              )
            }
            const entry = macroInspection.entries.find(item => item.name.toLowerCase() === name)
            if (!entry?.candidates.some(candidate => macroSelectionMatches(selection, candidate))) {
              throw Object.assign(
                new Error(`Macro candidate is unavailable: ${name}`),
                { code: 'vfs.resource_config_invalid' },
              )
            }
          }
        }
        assertSelectionValid('card', nextCard)
        assertSelectionValid('preset', nextPreset)
        const result = await writeSource(() => ctx.dataEngine.transact(
          narrativeWriteContext(requestContext, 'application.codeact.sessionMacros'),
          dataTx => requireDocumentParticipant(ctx).participateTransaction(dataTx, async documents => {
            const writtenCard = await writeDocument<TimelinePresetConfigContent>(documents, {
              id: timelinePresetConfigId(allowedTimelineTarget.timelineId, timelineCardMacroPresetKey),
              type: applicationDocumentTypes.timelinePresetConfig,
              content: { timelineId: allowedTimelineTarget.timelineId, presetId: timelineCardMacroPresetKey, macroSelections: nextCard },
            })
            const writtenPreset = await writeDocument<TimelinePresetConfigContent>(documents, {
              id: timelinePresetConfigId(allowedTimelineTarget.timelineId, presetId),
              type: applicationDocumentTypes.timelinePresetConfig,
              content: { timelineId: allowedTimelineTarget.timelineId, presetId, macroSelections: nextPreset },
            })
            return { version: writtenPreset.version, cardVersion: writtenCard.version }
          }),
        ))
        return {
          version: result.value.value.version,
          cardVersion: result.value.value.cardVersion,
          changesetId: result.commit.changesetId,
        }
      },
    }
  }
  const stateTargetKey = (target: Parameters<typeof getApplicationStateSnapshot>[1]) =>
    target.scope === 'global' ? 'global' : `timeline:${target.timelineId}:${target.branchId}`
  const stateTargetLabel = (target: Parameters<typeof getApplicationStateSnapshot>[1]) =>
    target.scope === 'global' ? '全局 State' : '剧情 State'
  const recordBeforeStateMutation = async (target: Parameters<typeof getApplicationStateSnapshot>[1]) => {
    const before = await getApplicationStateSnapshot(ctx, target)
    await ctx.agentCheckpoints.recordBeforeMutation({
      sessionId,
      runId,
      entityKind: 'state',
      entityId: stateTargetKey(target),
      entityName: stateTargetLabel(target),
      operation: 'update',
      beforeSnapshotJson: JSON.stringify({ target, revisionId: before.revisionId, value: before.value }),
      beforeUpdatedAt: before.revisionId,
    })
  }
  const markAfterStateMutation = async (target: Parameters<typeof getApplicationStateSnapshot>[1], revisionId: string) => {
    await ctx.agentCheckpoints.markAfterMutation({
      runId,
      entityKind: 'state',
      entityId: stateTargetKey(target),
      afterUpdatedAt: revisionId,
    })
  }
  scope.state = {
    defaultTarget: allowedTimelineTarget ?? { scope: 'global' as const },
    canAccess: target => target.scope === 'global'
      || (allowedTimelineTarget !== undefined
        && target.timelineId === allowedTimelineTarget.timelineId
        && target.branchId === allowedTimelineTarget.branchId),
    read: async target => {
      if (target.scope === 'timeline') await assertSource()
      const snapshot = await getApplicationStateSnapshot(ctx, target)
      if (target.scope === 'timeline') await assertSource()
      return { revisionId: snapshot.revisionId, value: snapshot.value }
    },
    readSchema: async (target, options) => {
      if (target.scope === 'timeline') await assertSource()
      const schema = await readApplicationStateSchema(ctx, target, options)
      if (target.scope === 'timeline') await assertSource()
      return schema
    },
    validate: async stateInput => {
      if (stateInput.target.scope === 'timeline') await assertSource()
      await previewApplicationStateMutation(ctx, {
        target: stateInput.target,
        expectedRevisionId: stateInput.expectedRevisionId,
        operations: stateInput.operations as unknown as StateMutationOperation[],
      })
    },
    update: async stateInput => {
      await recordBeforeStateMutation(stateInput.target)
      const result = await writeSource(() => applyApplicationStateMutation(ctx, {
        target: stateInput.target,
        expectedRevisionId: stateInput.expectedRevisionId,
        operations: stateInput.operations as unknown as StateMutationOperation[],
        idempotencyKey: stateInput.idempotencyKey,
      }, requestContext))
      await markAfterStateMutation(stateInput.target, result.snapshot.revisionId)
      scope.observeToolEvent?.({ kind: 'state-commit', revisionId: result.snapshot.revisionId, changesetId: result.mutation.changesetId })
      return { revisionId: result.snapshot.revisionId }
    },
    write: async stateInput => {
      if (!stateInput.pointer)
        throw Object.assign(new Error('Write a State property under /state/data, not the complete State snapshot.'), { code: 'vfs.write_unsupported' })
      await recordBeforeStateMutation(stateInput.target)
      const result = await writeSource(() => applyApplicationStateMutation(ctx, {
        target: stateInput.target,
        expectedRevisionId: stateInput.expectedRevisionId,
        operations: [{ op: 'set', path: stateInput.pointer, value: stateInput.value }],
        idempotencyKey: stateInput.idempotencyKey,
      }, requestContext))
      await markAfterStateMutation(stateInput.target, result.snapshot.revisionId)
      scope.observeToolEvent?.({ kind: 'state-commit', revisionId: result.snapshot.revisionId, changesetId: result.mutation.changesetId })
      return {
        revisionId: result.snapshot.revisionId,
        changesetId: result.mutation.changesetId,
      }
    },
    remove: async stateInput => {
      if (!stateInput.pointer)
        throw Object.assign(new Error('Delete a State property under /state/data, not the complete State snapshot.'), { code: 'vfs.write_unsupported' })
      await recordBeforeStateMutation(stateInput.target)
      const result = await writeSource(() => applyApplicationStateMutation(ctx, {
        target: stateInput.target,
        expectedRevisionId: stateInput.expectedRevisionId,
        operations: [{ op: 'remove', path: stateInput.pointer }],
        idempotencyKey: stateInput.idempotencyKey,
      }, requestContext))
      await markAfterStateMutation(stateInput.target, result.snapshot.revisionId)
      scope.observeToolEvent?.({ kind: 'state-commit', revisionId: result.snapshot.revisionId, changesetId: result.mutation.changesetId })
      return {
        revisionId: result.snapshot.revisionId,
        changesetId: result.mutation.changesetId,
      }
    },
  }
  const recordBeforePromptMutation = async (resource: NonNullable<Awaited<ReturnType<typeof ctx.promptResources.getResource>>>) => {
    if (resource.resourceKind !== 'preset' && resource.resourceKind !== 'lore') return
    const entityKind = resource.resourceKind === 'preset' ? 'preset' : 'lore'
    await ctx.agentCheckpoints.recordBeforeMutation({
      sessionId,
      runId,
      entityKind,
      entityId: resource.id,
      entityName: resource.rootNode.label,
      operation: 'update',
      beforeSnapshotJson: JSON.stringify(fromStoredResource(resource)),
      beforeUpdatedAt: resource.updatedAt,
    })
  }
  const markAfterPromptMutation = async (resource: { id: string; resourceKind: string; updatedAt: string }) => {
    if (resource.resourceKind !== 'preset' && resource.resourceKind !== 'lore') return
    await ctx.agentCheckpoints.markAfterMutation({
      runId,
      entityKind: resource.resourceKind,
      entityId: resource.id,
      afterUpdatedAt: resource.updatedAt,
    })
  }
  scope.readPromptResourceConfig = async resourceId => {
    const resource = await ctx.promptResources.getResource(resourceId)
    if (!resource) throw Object.assign(new Error(`Prompt Resource not found: ${resourceId}`), { code: 'vfs.not_found' })
    const catalog = await scope.globalResourceCatalog!()
    const referencedByCards = catalog.find(entry => entry.id === resourceId)?.owners ?? []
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
      const [loreMounts, toolMounts] = await Promise.all([
        ctx.promptResources.listLoreMounts({ source: { kind: 'preset', id: resourceId } }),
        ctx.promptResources.listPresetToolMounts({ presetResourceId: resourceId }),
      ])
      doc.switches = {
        useCardLore: meta.useCardLore !== false,
        useGlobalLore: meta.useGlobalLore !== false,
        useCardText: meta.useCardText !== false,
        useGlobalText: meta.useGlobalText !== false,
      }
      if (meta.macros !== undefined) doc.macros = meta.macros
      if (meta.macroOptions !== undefined) doc.macroOptions = meta.macroOptions
      if (meta.macroDefaultLabels !== undefined) doc.macroDefaultLabels = meta.macroDefaultLabels
      doc.loreMounts = loreMounts.map(mount => mount.resolvedLoreResourceId ?? mount.loreResourceId)
      doc.toolMounts = toolMounts.map(mount => ({ toolId: mount.toolId, defaultEnabled: mount.defaultEnabled }))
      return { yaml: stringify(doc), version: resource.version, toolMounts: doc.toolMounts as unknown[] }
    }
    return { yaml: stringify(doc), version: resource.version }
  }
  scope.configurePromptResourceTopLevel = async configInput => {
    const resource = await ctx.promptResources.getResource(configInput.resourceId)
    if (!resource) throw Object.assign(new Error(`Prompt Resource not found: ${configInput.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== configInput.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read @resource.yaml again before writing.'), { code: 'vfs.baseline_changed' })
    await recordBeforePromptMutation(resource)
    const nextMetadata: JsonObject = { ...resource.metadata }
    const patch = configInput.patch
    if (patch.switches) {
      if (patch.switches.useCardLore !== undefined) nextMetadata.useCardLore = patch.switches.useCardLore
      if (patch.switches.useGlobalLore !== undefined) nextMetadata.useGlobalLore = patch.switches.useGlobalLore
      if (patch.switches.useCardText !== undefined) nextMetadata.useCardText = patch.switches.useCardText
      if (patch.switches.useGlobalText !== undefined) nextMetadata.useGlobalText = patch.switches.useGlobalText
    }
    if (patch.macros !== undefined) nextMetadata.macros = normalizeMacros(patch.macros, 'Preset')
    if (patch.macroOptions !== undefined) {
      try {
        nextMetadata.macroOptions = normalizeMacroOptions(patch.macroOptions as MacroOptions) as JsonObject
      } catch (error) {
        throw Object.assign(
          new Error(error instanceof Error ? error.message : 'Invalid macroOptions configuration.'),
          { code: 'vfs.resource_config_invalid' },
        )
      }
    }
    if (patch.macroDefaultLabels !== undefined) nextMetadata.macroDefaultLabels = normalizeMacroDefaultLabels(patch.macroDefaultLabels)
    const metadataChanged = JSON.stringify(nextMetadata) !== JSON.stringify(resource.metadata)
    const result = await ctx.dataEngine.transact(
      { ...promptResourceWriteContext(requestContext), reason: 'application.codeact.configureResource' },
      async dataTx => {
        const store = ctx.promptResources.transaction(dataTx)
        let updated = resource
        if (metadataChanged) {
          updated = store.mutateResource({
            resourceId: resource.id,
            mutations: [{ kind: 'resource.update', patch: { metadata: nextMetadata } }],
          })
        }
        if (patch.loreMounts !== undefined && resource.resourceKind === 'preset') {
          const existingMounts = store.listLoreMounts({ source: { kind: 'preset', id: resource.id } })
          const existingById = new Map(
            existingMounts.map(mount => [mount.resolvedLoreResourceId ?? mount.loreResourceId, mount]),
          )
          const nextMounts = patch.loreMounts.map((item, orderIndex) => {
            const loreResourceId = typeof item === 'string' ? item : (item.resourceId ?? '')
            if (!loreResourceId) throw Object.assign(new Error('loreMounts entry must specify a valid Lore resourceId.'), { code: 'vfs.resource_config_invalid' })
            const existing = existingById.get(loreResourceId)
            return {
              loreResourceId: existing?.loreResourceId ?? loreResourceId,
              orderIndex,
              ...(existing?.reference ? { reference: existing.reference } : {}),
              origin: existing?.origin ?? { kind: 'manual' },
            }
          })
          const unchanged = existingMounts.length === nextMounts.length && existingMounts.every((mount, index) => {
            const next = nextMounts[index]!
            return mount.loreResourceId === next.loreResourceId
              && mount.orderIndex === next.orderIndex
              && JSON.stringify(mount.reference ?? null) === JSON.stringify(next.reference ?? null)
              && JSON.stringify(mount.origin ?? null) === JSON.stringify(next.origin ?? null)
          })
          if (!unchanged) {
            store.replaceLoreMounts({
              expectedMountIds: existingMounts.map(mount => mount.id),
              source: { kind: 'preset', id: resource.id },
              mounts: nextMounts,
            })
          }
        }
        return updated
      },
    )
    await markAfterPromptMutation(result.value)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.value.id, version: result.value.version, changesetId: result.commit.changesetId })
    return { version: result.value.version, changesetId: result.commit.changesetId }
  }
  scope.createPromptResource = async createInput => {
    const rootId = ctx.createId('prompt-node')
    const rootNode: PromptResourceTreeNode = {
      id: rootId,
      label: createInput.label,
      kind: 'module',
      enabled: true,
      ...(createInput.resourceKind === 'preset' ? {
        children: [{
          id: ctx.createId('prompt-node'),
          label: 'User Input',
          kind: 'virtual',
          enabled: true,
          capabilities: { targetAnchorId: '@chat.input' },
        }],
      } : { children: [] }),
    }
    const created = await ctx.promptResources.createResource({
      resourceKind: createInput.resourceKind,
      label: createInput.label,
      rootNode,
      metadata: createInput.resourceKind === 'preset'
        ? { historyPolicy: 'persistent', delivery: 'stream', useCardLore: true, useGlobalLore: true }
        : {},
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.createResource',
    })
    await ctx.agentCheckpoints.recordBeforeMutation({
      sessionId,
      runId,
      entityKind: createInput.resourceKind,
      entityId: created.resource.id,
      entityName: created.resource.rootNode.label,
      operation: 'create',
      beforeSnapshotJson: null,
      beforeUpdatedAt: null,
    })
    await markAfterPromptMutation(created.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: created.resource.id, version: created.resource.version, changesetId: created.commit.changesetId })
    return {
      resourceId: created.resource.id,
      label: created.resource.label,
      version: created.resource.version,
      changesetId: created.commit.changesetId,
    }
  }
  scope.mutatePromptResource = async resourceInput => {
    const resource = await ctx.promptResources.getResource(resourceInput.resourceId)
    if (!resource) throw new Error(`Prompt Resource not found: ${resourceInput.resourceId}`)
    if (!isExtensionResourceAvailable(resource.metadata.origin, scope.availableExtensionInstallations)) {
      throw new Error(`Prompt Resource is not available in this context: ${resourceInput.resourceId}`)
    }
    if (resource.resourceKind === 'preset' && hasActiveChatInputAnchor(resource.rootNode)) {
      assertPresetSkeletonIntegrityAfterMutations(resource.rootNode, resourceInput.mutations)
    }
    await recordBeforePromptMutation(resource)
    const result = await ctx.promptResources.mutateResource({
      ...resourceInput,
      ...promptResourceWriteContext(requestContext),
      reason: 'application.tool.updatePromptResource',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, version: result.resource.version, changesetId: result.commit.changesetId })
    return {
      id: result.resource.id,
      version: result.resource.version,
      changesetId: result.commit.changesetId,
    }
  }
  scope.writePromptResource = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before writing.'), { code: 'vfs.baseline_changed' })
    await recordBeforePromptMutation(resource)
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations: [{
        kind: 'node.update',
        nodeId: input.nodeId,
        patch: { body: input.body },
      }],
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.write',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, version: result.resource.version, changesetId: result.commit.changesetId })
    return { version: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.configurePromptResource = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before writing Metadata.'), { code: 'vfs.baseline_changed' })
    if (resource.resourceKind === 'preset' && (input.patch.enabled === false || 'capabilities' in input.patch)) {
      assertPresetSkeletonIntegrityAfterPatch(resource.rootNode, input.nodeId, input.patch as PromptResourceNodePatch)
    }
    await recordBeforePromptMutation(resource)
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations: [{
        kind: 'node.update',
        nodeId: input.nodeId,
        patch: input.patch as PromptResourceNodePatch,
      }],
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.configure',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, version: result.resource.version, changesetId: result.commit.changesetId })
    return { version: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.movePromptResource = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before moving the node.'), { code: 'vfs.baseline_changed' })
    if (resource.resourceKind === 'preset' && hasActiveChatInputAnchor(resource.rootNode)) {
      assertPresetSkeletonIntegrityAfterMutations(resource.rootNode, [{
        kind: 'node.move',
        nodeId: input.nodeId,
        parentId: input.parentNodeId,
        orderIndex: input.orderIndex,
      }])
    }
    await recordBeforePromptMutation(resource)
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations: [{
        kind: 'node.move',
        nodeId: input.nodeId,
        parentId: input.parentNodeId,
        orderIndex: input.orderIndex,
      }],
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.move',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, version: result.resource.version, changesetId: result.commit.changesetId })
    return { version: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.deletePromptResourceNode = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before deleting the node.'), { code: 'vfs.baseline_changed' })
    if (resource.resourceKind === 'preset') {
      assertPresetSkeletonIntegrityAfterDisable(resource.rootNode, input.nodeId)
    }
    await recordBeforePromptMutation(resource)
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations: [{
        kind: 'node.delete',
        nodeId: input.nodeId,
      }],
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.delete',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, version: result.resource.version, changesetId: result.commit.changesetId })
    return { version: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.createPromptResourceNode = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before creating a node.'), { code: 'vfs.baseline_changed' })
    await recordBeforePromptMutation(resource)
    const nodeId = ctx.createId('prompt-node')
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations: [{
        kind: 'node.create',
        parentId: input.parentNodeId,
        node: { ...input.node, id: nodeId },
      }],
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.create',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', nodeId, version: result.resource.version, changesetId: result.commit.changesetId })
    return { nodeId, version: result.resource.version, changesetId: result.commit.changesetId }
  }
  const buildSubtreeCreateMutations = (
    source: PromptResourceTreeNode,
    parentNodeId: string,
    options?: { name?: string; rootOrderIndex?: number },
  ) => {
    const mutations: Array<{
      kind: 'node.create'
      parentId: string
      node: PromptResourceNodeDraft
    }> = []
    let nodeCount = 0
    const append = (node: PromptResourceTreeNode, parentId: string, orderIndex?: number, isRoot = false): string => {
      const id = ctx.createId('prompt-node')
      nodeCount += 1
      mutations.push({
        kind: 'node.create',
        parentId,
        node: {
          id,
          label: isRoot && options?.name !== undefined ? options.name : node.label,
          kind: node.kind,
          ...(orderIndex === undefined ? {} : { orderIndex }),
          ...(node.category === undefined ? {} : { category: node.category }),
          ...(node.meta === undefined ? {} : { meta: node.meta }),
          ...(node.enabled === undefined ? {} : { enabled: node.enabled }),
          ...(node.body === undefined ? {} : { body: node.body }),
          ...(node.capabilities === undefined ? {} : { capabilities: node.capabilities }),
          ...(node.extra === undefined ? {} : { extra: node.extra }),
        },
      })
      node.children?.forEach((child, index) => append(child, id, index))
      return id
    }
    const nodeId = append(source, parentNodeId, options?.rootOrderIndex, true)
    return { nodeId, nodeCount, mutations }
  }
  scope.copyPromptResourceNode = async input => {
    const resource = await ctx.promptResources.getResource(input.resourceId)
    if (!resource)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (resource.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before copying the node.'), { code: 'vfs.baseline_changed' })
    if (resource.rootNodeId === input.sourceNodeId)
      throw Object.assign(new Error('Prompt Resource root must be copied as a resource, not as a node.'), { code: 'vfs.root_copy' })
    const source = findPromptResourceTreeNode(resource.rootNode, input.sourceNodeId)
    if (!source)
      throw Object.assign(new Error(`Prompt Resource node not found: ${input.sourceNodeId}`), { code: 'vfs.not_found' })
    await recordBeforePromptMutation(resource)
    const { nodeId, nodeCount, mutations } = buildSubtreeCreateMutations(source, input.parentNodeId, { name: input.name })
    const result = await ctx.promptResources.mutateResource({
      resourceId: input.resourceId,
      mutations,
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.copy',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', nodeId, version: result.resource.version, changesetId: result.commit.changesetId })
    return { nodeId, nodeCount, version: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.copyPromptResourceNodeCrossResource = async copyInput => {
    const [sourceResource, targetResource] = await Promise.all([
      ctx.promptResources.getResource(copyInput.sourceResourceId),
      ctx.promptResources.getResource(copyInput.targetResourceId),
    ])
    if (!sourceResource || !targetResource)
      throw Object.assign(new Error('Source or target Prompt Resource not found.'), { code: 'vfs.not_found' })
    if (sourceResource.version !== copyInput.sourceExpectedVersion || targetResource.version !== copyInput.targetExpectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read both resources again before copying.'), { code: 'vfs.baseline_changed' })
    if (sourceResource.resourceKind !== targetResource.resourceKind)
      throw Object.assign(new Error(`Cannot copy ${sourceResource.resourceKind} node into ${targetResource.resourceKind}.`), { code: 'vfs.cross_resource_kind_mismatch' })
    const sourceNode = findPromptResourceTreeNode(sourceResource.rootNode, copyInput.sourceNodeId)
    if (!sourceNode) throw Object.assign(new Error(`Source node not found: ${copyInput.sourceNodeId}`), { code: 'vfs.not_found' })
    await recordBeforePromptMutation(targetResource)
    const { nodeId, nodeCount, mutations } = buildSubtreeCreateMutations(sourceNode, copyInput.targetParentNodeId, { name: copyInput.name })
    const result = await ctx.promptResources.mutateResource({
      resourceId: targetResource.id,
      mutations,
      ...promptResourceWriteContext(requestContext),
      reason: 'application.codeact.copyCrossResource',
    })
    await markAfterPromptMutation(result.resource)
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: result.resource.id, nodeId, version: result.resource.version, changesetId: result.commit.changesetId })
    return { nodeId, nodeCount, targetVersion: result.resource.version, changesetId: result.commit.changesetId }
  }
  scope.movePromptResourceNodeCrossResource = async moveInput => {
    const [sourceResource, targetResource] = await Promise.all([
      ctx.promptResources.getResource(moveInput.sourceResourceId),
      ctx.promptResources.getResource(moveInput.targetResourceId),
    ])
    if (!sourceResource || !targetResource)
      throw Object.assign(new Error('Source or target Prompt Resource not found.'), { code: 'vfs.not_found' })
    if (sourceResource.version !== moveInput.sourceExpectedVersion || targetResource.version !== moveInput.targetExpectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read both resources again before moving.'), { code: 'vfs.baseline_changed' })
    if (sourceResource.resourceKind !== targetResource.resourceKind)
      throw Object.assign(new Error(`Cannot move ${sourceResource.resourceKind} node into ${targetResource.resourceKind}.`), { code: 'vfs.cross_resource_kind_mismatch' })
    if (sourceResource.rootNodeId === moveInput.sourceNodeId)
      throw Object.assign(new Error('Prompt Resource root cannot be moved.'), { code: 'vfs.root_move' })
    const sourceNode = findPromptResourceTreeNode(sourceResource.rootNode, moveInput.sourceNodeId)
    if (!sourceNode) throw Object.assign(new Error(`Source node not found: ${moveInput.sourceNodeId}`), { code: 'vfs.not_found' })
    if (sourceResource.resourceKind === 'preset') {
      assertPresetSkeletonIntegrityAfterDisable(sourceResource.rootNode, moveInput.sourceNodeId)
    }
    await recordBeforePromptMutation(sourceResource)
    await recordBeforePromptMutation(targetResource)
    const { nodeId, mutations } = buildSubtreeCreateMutations(sourceNode, moveInput.targetParentNodeId, { rootOrderIndex: moveInput.orderIndex })
    const txResult = await ctx.dataEngine.transact(
      { ...promptResourceWriteContext(requestContext), reason: 'application.codeact.moveCrossResource' },
      async dataTx => {
        const store = ctx.promptResources.transaction(dataTx)
        const updatedTarget = store.mutateResource({ resourceId: targetResource.id, mutations })
        const updatedSource = store.mutateResource({
          resourceId: sourceResource.id,
          mutations: [{ kind: 'node.delete', nodeId: moveInput.sourceNodeId }],
        })
        return { updatedSource, updatedTarget }
      },
    )
    await markAfterPromptMutation(txResult.value.updatedSource)
    await markAfterPromptMutation(txResult.value.updatedTarget)
    scope.observeToolEvent?.({
      kind: 'prompt-resource-commit',
      resourceId: txResult.value.updatedTarget.id,
      nodeId,
      version: txResult.value.updatedTarget.version,
      changesetId: txResult.commit.changesetId,
    })
    return {
      nodeId,
      sourceVersion: txResult.value.updatedSource.version,
      targetVersion: txResult.value.updatedTarget.version,
      changesetId: txResult.commit.changesetId,
    }
  }
  scope.duplicatePromptResource = async input => {
    const source = await ctx.promptResources.getResource(input.resourceId)
    if (!source)
      throw Object.assign(new Error(`Prompt Resource not found: ${input.resourceId}`), { code: 'vfs.not_found' })
    if (source.version !== input.expectedVersion)
      throw Object.assign(new Error('Prompt Resource changed after it was read. Read it again before copying the resource.'), { code: 'vfs.baseline_changed' })
    const duplicate = await createPromptRuntimeMethods(ctx).duplicatePromptResource({
      resourceId: input.resourceId,
      ...(input.name === undefined ? {} : { name: input.name }),
    }, requestContext)
    if (duplicate.resource.resourceKind === 'preset' || duplicate.resource.resourceKind === 'lore') {
      const entityKind = duplicate.resource.resourceKind === 'preset' ? 'preset' : 'lore'
      await ctx.agentCheckpoints.recordBeforeMutation({
        sessionId,
        runId,
        entityKind,
        entityId: duplicate.resource.id,
        entityName: duplicate.resource.rootNode.label,
        operation: 'create',
        beforeSnapshotJson: null,
        beforeUpdatedAt: null,
      })
      await ctx.agentCheckpoints.markAfterMutation({
        runId,
        entityKind,
        entityId: duplicate.resource.id,
        afterUpdatedAt: duplicate.resource.updatedAt,
      })
    }
    scope.observeToolEvent?.({ kind: 'prompt-resource-commit', resourceId: duplicate.resource.id, version: duplicate.resource.version, changesetId: duplicate.mutation.changesetId })
    return {
      resourceId: duplicate.resource.id,
      label: duplicate.resource.rootNode.label,
      version: duplicate.resource.version,
      changesetId: duplicate.mutation.changesetId,
    }
  }
  if (narrative && narratives) {
    const narrativeReader = createNarrativeReader({
      store: narratives, context: ctx.narrativeContext,
      timelineId: narrative.page.timeline.id, branchId: narrative.page.branch.id,
      cardId: narrative.page.timeline.createdFrom?.cardId,
    })
    scope.narrative = {
      timelineId: narrative.page.timeline.id,
      branchId: narrative.page.branch.id,
      sample: async (input, signal, approveHistory) => {
        await assertSource()
        const sample = await narrativeReader.sample(input, signal, approveHistory)
        await assertSource()
        if (input.view !== 'prompt') return sample
        return projectNarrativeSample(sample, {
          phase: 'prompt', rules: narrative.rules,
          maxNodes: input.maxNodes, maxCharacters: input.maxCharacters,
        })
      },
      appendNode: async ({ content }) => writeSource(async () => {
        await assertSource()
        const currentBranch = await narratives.getBranch(narrative.page.branch.id)
        if (!currentBranch) throw new Error(`Narrative branch not found: ${narrative.page.branch.id}`)
        const result = await narratives.appendNode({
          ...narrativeWriteContext(requestContext, 'application.tool.appendNarrative'),
          timelineId: narrative.page.timeline.id,
          branchId: narrative.page.branch.id,
          expectedHeadNodeId: currentBranch.headNodeId ?? null,
          stateRevisionId: currentBranch.stateHeadRevisionId,
          body: { format: 'loom-markdown.v1', raw: content },
          source: {
            agentSessionId: sessionId,
            runId,
          },
        })
        if (input.narrativeSource) input.narrativeSource.cursorNodeId = result.node.id
        scope.observeToolEvent?.({ kind: 'narrative-commit', nodeId: result.node.id, changesetId: result.commit.changesetId })
        return { nodeId: result.node.id, floor: result.node.floor }
      }),
      editNode: async ({ nodeId: requestedNodeId, floor, content, expectedRaw }) => writeSource(async () => {
        await assertSource()
        const branch = await narratives.getBranch(narrative.page.branch.id)
        let nodeId = requestedNodeId
        if (floor !== undefined) {
          let cursor = branch?.headNodeId
          while (cursor) {
            const page = await narratives.getPage({ timelineId: narrative.page.timeline.id, branchId: narrative.page.branch.id, cursor, limit: 100 })
            nodeId = page.nodes.find(node => node.floor === floor)?.id
            if (nodeId) break
            cursor = page.nextCursor
          }
          if (!nodeId) throw new Error(`Narrative floor ${floor} is unavailable on this path`)
        }
        const target = nodeId ? await narratives.getNode(nodeId) : undefined
        if (!branch?.headNodeId || !nodeId || !target || target.timelineId !== narrative.page.timeline.id) {
          throw new Error(`Narrative node ${nodeId} is not editable from branch ${narrative.page.branch.id}`)
        }
        const expectedHeadNodeId = branch.headNodeId
        const result = await ctx.dataEngine.transact(
          narrativeWriteContext(requestContext, 'application.tool.editNarrative'),
          async dataTx => {
            const edited = narratives.transaction(dataTx).editBranchNode({
              ...(sessionId === narrative.page.timeline.id ? { executionRunId: runId } : {}),
              timelineId: narrative.page.timeline.id,
              branchId: narrative.page.branch.id,
              nodeId,
              expectedHeadNodeId,
              expectedBody: expectedRaw === undefined ? target.body : { ...target.body, raw: expectedRaw },
              body: { format: 'loom-markdown.v1', raw: content },
            })
            return { nodeId: edited.replacements[0]!.node.id, headNodeId: edited.branch.headNodeId }
          },
        )
        if (input.narrativeSource) input.narrativeSource.cursorNodeId = result.value.headNodeId
        scope.observeToolEvent?.({ kind: 'narrative-commit', nodeId: result.value.nodeId, changesetId: result.commit.changesetId })
        return { nodeId: result.value.nodeId, floor: target.floor }
      }),
    }
  }
  return scope
}

function findPromptResourceTreeNode(
  root: PromptResourceTreeNode,
  nodeId: string,
): PromptResourceTreeNode | undefined {
  if (root.id === nodeId) return root
  for (const child of root.children ?? []) {
    const found = findPromptResourceTreeNode(child, nodeId)
    if (found) return found
  }
  return undefined
}

function hasActiveChatInputAnchor(node: PromptResourceTreeNode, excludedNodeId?: string): boolean {
  if (node.id === excludedNodeId || node.enabled === false) return false
  const caps = node.capabilities as { targetAnchorId?: string } | undefined
  if ((node.kind === 'virtual' || node.kind === 'slot') && (caps?.targetAnchorId === '@chat.input' || node.id === '@chat.input')) {
    return true
  }
  return (node.children ?? []).some(child => hasActiveChatInputAnchor(child, excludedNodeId))
}

function assertPresetSkeletonIntegrityAfterDisable(root: PromptResourceTreeNode, targetNodeId: string): void {
  if (!hasActiveChatInputAnchor(root)) return
  if (!hasActiveChatInputAnchor(root, targetNodeId)) {
    throw Object.assign(
      new Error('Cannot remove or disable the active @chat.input anchor in a Preset.'),
      { code: 'vfs.preset_skeleton_invalid' },
    )
  }
}

function assertPresetSkeletonIntegrityAfterPatch(
  root: PromptResourceTreeNode,
  targetNodeId: string,
  patch: PromptResourceNodePatch,
): void {
  assertPresetSkeletonIntegrityAfterMutations(root, [{ kind: 'node.update', nodeId: targetNodeId, patch }])
}

function assertPresetSkeletonIntegrityAfterMutations(
  root: PromptResourceTreeNode,
  mutations: ReadonlyArray<{ kind: string; nodeId?: string; parentId?: string | null; orderIndex?: number; patch?: PromptResourceNodePatch; rootNode?: PromptResourceTreeNode }>,
): void {
  if (!hasActiveChatInputAnchor(root)) return
  let working = structuredClone(root)
  const removeNode = (node: PromptResourceTreeNode, id: string): PromptResourceTreeNode | undefined => {
    if (!node.children) return undefined
    const index = node.children.findIndex(child => child.id === id)
    if (index >= 0) return node.children.splice(index, 1)[0]
    for (const child of node.children) {
      const removed = removeNode(child, id)
      if (removed) return removed
    }
    return undefined
  }
  const patchNode = (node: PromptResourceTreeNode, id: string, patch: PromptResourceNodePatch): void => {
    if (node.id === id) {
      if (patch.enabled !== undefined) node.enabled = patch.enabled === null ? undefined : patch.enabled
      if (patch.capabilities !== undefined) node.capabilities = patch.capabilities
      return
    }
    for (const child of node.children ?? []) patchNode(child, id, patch)
  }
  for (const mutation of mutations) {
    if (mutation.kind === 'tree.replace' && mutation.rootNode) {
      working = structuredClone(mutation.rootNode)
    } else if (mutation.kind === 'node.delete' && mutation.nodeId) {
      removeNode(working, mutation.nodeId)
    } else if (mutation.kind === 'node.update' && mutation.nodeId && mutation.patch) {
      patchNode(working, mutation.nodeId, mutation.patch)
    } else if (mutation.kind === 'node.move' && mutation.nodeId && mutation.parentId) {
      const moving = removeNode(working, mutation.nodeId)
      const parent = findPromptResourceTreeNode(working, mutation.parentId)
      if (moving && parent) {
        parent.children ??= []
        const at = Math.max(0, Math.min(mutation.orderIndex ?? parent.children.length, parent.children.length))
        parent.children.splice(at, 0, moving)
      }
    }
  }
  if (!hasActiveChatInputAnchor(working)) {
    throw Object.assign(
      new Error('Cannot remove or disable the active @chat.input anchor in a Preset.'),
      { code: 'vfs.preset_skeleton_invalid' },
    )
  }
}
