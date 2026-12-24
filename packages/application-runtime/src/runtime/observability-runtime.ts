import type {
  CardSourceContent,
  EnvironmentSnapshotFile,
  EnvironmentSnapshotInput,
  EnvironmentSnapshotResult,
  EnvironmentSnapshotScript,
  EnvironmentSnapshotTimelineSummary,
  EnvironmentSnapshotTransformRule,
  ProviderProfileContent,
  ReadEnvironmentVfsFileInput,
  ReadEnvironmentVfsFileResult,
} from '../types.js'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type { ObservationEntry, ObservationListInput, ObservationSummary } from '../observability/types.js'
import { observationSummary } from '../observability/store.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { readLoomScript, resolveLoomScriptRendererMounts } from '../scripts/loom-script-resolution.js'
import { resolveEffectiveTextPipeline } from './transforms-runtime.js'
import { projectNarrativeNodes } from '../narrative/projection.js'
import { summaryRetiredThrough } from '../agents/session-history.js'
import type { LoomScriptMountTarget } from '../scripts/loom-script-contracts.js'

function buildWorkspacePath(
  byId: ReadonlyMap<string, { name: string; parentId?: string }>,
  entryId: string,
): string {
  const parts: string[] = []
  let current = byId.get(entryId)
  while (current) {
    parts.unshift(current.name)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return `/workspace/${parts.join('/')}`
}

function truncateUtf8Safe(buffer: Buffer, maxBytes: number): string {
  if (buffer.byteLength <= maxBytes) return buffer.toString('utf8')
  let end = maxBytes
  // Avoid cutting inside a multi-byte UTF-8 continuation sequence (10xxxxxx).
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buffer.subarray(0, end).toString('utf8')
}

export function createObservabilityRuntimeMethods(ctx: ApplicationRuntimeContext) {
  async function visible(record: ObservationSummary): Promise<boolean> {
    if (record.agentSessionId) {
      const session = await ctx.agents?.getSession(record.agentSessionId)
      if (!session || session.deletedAt) return false
      if (session.timelineId && !await ctx.narratives?.getTimeline(session.timelineId)) return false
    }
    if (record.timelineId && !await ctx.narratives?.getTimeline(record.timelineId)) return false
    if (record.origin?.installationId) {
      const installation = await ctx.documents.get(record.origin.installationId)
      if (!installation || installation.type !== applicationDocumentTypes.extensionInstallation) return false
    }
    return true
  }
  async function get(id: string): Promise<ObservationEntry | null> {
    const record = ctx.observations.get(id)
    if (!record || !await visible(record)) return null
    if (record.parentId) {
      const parent = ctx.observations.get(record.parentId)
      if (!parent || !await visible(parent)) return null
    }
    return record
  }
  return {
    // Current labels are a read projection, never persisted as historical evidence.
    async getObservationReferences(input: { references: Array<{ type: 'card' | 'timeline' | 'session' | 'resource' | 'provider' | 'run'; id: string }> }) {
      return Promise.all(input.references.map(async reference => {
        let title: string | undefined
        let source: { cardId?: string; cardName?: string; avatarAssetId?: string; presetName?: string; preset?: { metadata?: import('@loom-studio/shared').PromptResourceDisplayMetadata; origin?: { kind: string; packageId?: string; installationId?: string } } } | undefined
        if (reference.type === 'timeline') {
          const timeline = await ctx.narratives?.getTimeline(reference.id)
          if (timeline) title = timeline.title ?? ''
        }
        else if (reference.type === 'session') {
          const session = await ctx.agents?.getSession(reference.id)
          if (session && !session.deletedAt) title = session.title ?? ''
        } else if (reference.type === 'resource') title = (await ctx.promptResources.getResource(reference.id))?.label
        else if (reference.type === 'run') {
          const record = await get(reference.id)
          title = record?.title
          if (record) {
            const timeline = record.timelineId ? await ctx.narratives?.getTimeline(record.timelineId) : undefined
            const cardId = timeline?.createdFrom?.cardId
            const cardDoc = cardId ? await ctx.documents.get(cardId) : undefined
            const card = cardDoc?.type === applicationDocumentTypes.cardSource ? cardDoc.content as CardSourceContent : undefined
            const preset = record.agentPresetId ? await ctx.promptResources.getResource(record.agentPresetId) : undefined
            source = { cardId, cardName: card?.name, avatarAssetId: card?.media?.avatarAssetId,
              presetName: preset?.label, ...(preset ? { preset: { metadata: preset.metadata } } : {}) }
          }
        }
        else {
          const document = await ctx.documents.get(reference.id)
          if (reference.type === 'card' && document?.type === applicationDocumentTypes.cardSource) title = (document.content as CardSourceContent).name
          if (reference.type === 'provider' && document?.type === applicationDocumentTypes.providerProfile) title = (document.content as ProviderProfileContent).displayName
        }
        return { ...reference, title, ...(source ? { source } : {}), state: title === undefined ? reference.type === 'run' ? 'unavailable' as const : 'deleted' as const : 'available' as const }
      }))
    },
    getObservationPersistence: () => ctx.observations.persistence(),
    setObservationPersistence: (input: { enabled: boolean }) => ctx.observations.setPersistence(input.enabled),
    async listObservations(input: ObservationListInput = {}) {
      const limit = Math.max(1, Math.min(100, input.limit ?? 50))
      const records: ObservationSummary[] = []
      let cursor = input.cursor
      let dropped: number
      do {
        const page = ctx.observations.list({ ...input, cursor, limit: limit - records.length })
        dropped = page.dropped
        for (const entry of page.records) if (await visible(entry)) records.push(entry)
        cursor = page.nextCursor
      } while (cursor && records.length < limit)
      return { records, dropped, ...(cursor ? { nextCursor: cursor } : {}) }
    },
    async getObservation(input: { id: string }) {
      const record = await get(input.id)
      if (!record) return null
      const children = []
      for (const child of ctx.observations.children(record.id)) if (await visible(child)) children.push(child)
      return { record: observationSummary(record), children }
    },
    async getObservationRequest(input: { id: string }) {
      const record = await get(input.id)
      return record && (record.kind === 'request' || record.kind === 'api') ? record : null
    },
    async getObservationBuild(input: { id: string }) {
      const record = await get(input.id)
      return record?.kind === 'build' ? record : null
    },
    async getEnvironmentSnapshot(input: EnvironmentSnapshotInput = {}): Promise<EnvironmentSnapshotResult> {
      let timelineId = input.timelineId
      let branchId = input.branchId
      let presetId = input.presetId
      if (input.agentSessionId) {
        const session = await ctx.agents?.getSession(input.agentSessionId)
        if (session && !session.deletedAt) {
          timelineId ??= session.timelineId
          presetId ??= session.agentPresetId
        }
      }
      const files: EnvironmentSnapshotFile[] = []
      let workspaceRevisionId: string | undefined
      let cardId: string | undefined
      let timelineSummary: EnvironmentSnapshotTimelineSummary | undefined
      let transforms: EnvironmentSnapshotTransformRule[] | undefined
      if (timelineId && ctx.narratives) {
        const page = await ctx.narratives.getPage({ timelineId, branchId, limit: 100 }).catch(() => undefined)
        if (page) {
          branchId = page.branch.id
          cardId = page.timeline.createdFrom?.cardId
          workspaceRevisionId = page.branch.workspaceHeadRevisionId
          const pageNodes = page.nodes ?? []
          let parentBranchTitle: string | undefined
          if (page.branch.parentBranchId) {
            const parentPage = await ctx.narratives.getPage({
              timelineId,
              branchId: page.branch.parentBranchId,
              limit: 1,
            }).catch(() => undefined)
            parentBranchTitle = parentPage?.branch.title
          }
          const forkedNode = page.branch.forkedFromNodeId
            ? pageNodes.find(n => n.id === page.branch.forkedFromNodeId)
            : undefined
          let minFloor: number | undefined
          let maxFloor: number | undefined
          let userNodeCount = 0
          let narrativeNodeCount = 0
          for (const node of pageNodes) {
            if (minFloor === undefined || node.floor < minFloor) minFloor = node.floor
            if (maxFloor === undefined || node.floor > maxFloor) maxFloor = node.floor
            if (node.kind === 'user-input') userNodeCount += 1
            else narrativeNodeCount += 1
          }
          let summaryEntryCount: number | undefined
          let retiredThroughSequence: number | undefined
          if (input.agentSessionId && ctx.agents) {
            try {
              const transcriptPage = await ctx.agents.getEntryPage({ agentSessionId: input.agentSessionId, limit: 100 })
              const summaries = transcriptPage.entries.filter(e => e.entry.kind === 'work-summary')
              summaryEntryCount = summaries.length
              const latestSummary = summaries.at(-1)
              if (latestSummary) {
                retiredThroughSequence = summaryRetiredThrough(latestSummary)
              }
            } catch {
              // Transcript summary lookup must not fail the environment snapshot.
            }
          }
          timelineSummary = {
            ...(page.timeline.title ? { timelineTitle: page.timeline.title } : {}),
            ...(page.branch.title ? { branchTitle: page.branch.title } : {}),
            ...(page.branch.parentBranchId ? { parentBranchId: page.branch.parentBranchId } : {}),
            ...(parentBranchTitle ? { parentBranchTitle } : {}),
            ...(page.branch.forkedFromNodeId ? { forkedFromNodeId: page.branch.forkedFromNodeId } : {}),
            ...(forkedNode ? { forkedFromFloor: forkedNode.floor } : {}),
            totalNodes: pageNodes.length,
            sampledNodes: Math.min(pageNodes.length, 40),
            ...(page.nextCursor ? { hasMoreNodes: true } : {}),
            ...(minFloor !== undefined ? { minFloor } : {}),
            ...(maxFloor !== undefined ? { maxFloor } : {}),
            userNodeCount,
            narrativeNodeCount,
            ...(summaryEntryCount !== undefined ? { summaryEntryCount } : {}),
            ...(retiredThroughSequence !== undefined && retiredThroughSequence > 0 ? { retiredThroughSequence } : {}),
          }
          if (pageNodes.length > 0 && ctx.promptResources) {
            try {
              const sampledNodes = pageNodes.slice(-40)
              const floorByNodeId = new Map(sampledNodes.map(n => [n.id, n.floor]))
              const agg = new Map<string, EnvironmentSnapshotTransformRule>()
              const source = { kind: 'narrative' as const, timelineId, branchId }
              const describeRulePhase = (rule: { phases: readonly string[]; promptCleanDepth?: number }): EnvironmentSnapshotTransformRule['phase'] => {
                const hasPrompt = rule.phases.includes('prompt')
                const hasDisplay = rule.phases.includes('display')
                if (hasPrompt && hasDisplay) return 'both'
                if (hasPrompt) return 'prompt'
                if (hasDisplay && rule.promptCleanDepth !== undefined) return 'clean'
                return 'display'
              }
              const summarizeReplacement = (effect: { kind: string; replacement?: string }): string | undefined => {
                if (effect.kind === 'promote-reasoning') return '提取为思维链'
                if (effect.kind === 'mark') return '标记高亮'
                if (effect.kind === 'replace') {
                  const text = effect.replacement ?? ''
                  if (!text) return '清空删除'
                  if (text.length > 80) return `替换为 ${text.length} 字片段`
                  const compact = text.replace(/\s+/g, ' ').trim()
                  return compact ? `替换为 ${compact}` : '清空删除'
                }
                return undefined
              }
              for (const phase of ['prompt', 'display'] as const) {
                const effective = await resolveEffectiveTextPipeline(
                  ctx,
                  source,
                  phase,
                  input.agentSessionId,
                  input.agentSessionId ? undefined : presetId,
                ).catch(() => undefined)
                if (!effective) continue
                const enabledRules = effective.rules.filter(r => r.enabled)
                for (const rule of effective.rules) {
                  if (!agg.has(rule.id)) {
                    const replacementSummary = summarizeReplacement(rule.effect)
                    agg.set(rule.id, {
                      ruleId: rule.id,
                      name: rule.name,
                      phase: describeRulePhase(rule),
                      enabled: rule.enabled,
                      ownerKind: rule.owner.kind,
                      ...(rule.matcher?.pattern ? { pattern: rule.matcher.pattern } : {}),
                      ...(rule.matcher?.flags ? { flags: rule.matcher.flags } : {}),
                      ...(rule.effect?.kind ? { effectKind: rule.effect.kind } : {}),
                      ...(replacementSummary ? { replacementSummary } : {}),
                      ...(rule.roles?.length ? { roles: [...rule.roles] } : {}),
                      ...(rule.range?.minDepth !== undefined ? { minDepth: rule.range.minDepth } : {}),
                      ...(rule.range?.maxDepth !== undefined ? { maxDepth: rule.range.maxDepth } : {}),
                      ...(rule.promptCleanDepth !== undefined ? { promptCleanDepth: rule.promptCleanDepth } : {}),
                      ...(rule.outOfDepth ? { outOfDepth: rule.outOfDepth } : {}),
                      hitCount: 0,
                      promptHitCount: 0,
                      displayHitCount: 0,
                      matchedChars: 0,
                      matchedFloors: [],
                      charDelta: 0,
                    })
                  }
                }
                if (enabledRules.length > 0) {
                  const projection = await projectNarrativeNodes(
                    { timelineId, branchId, nodes: sampledNodes },
                    { phase, rules: enabledRules, budget: { maxEntries: 40, maxInputCharacters: 200_000, maxOutputCharacters: 200_000 } },
                  ).catch(() => undefined)
                  if (projection) {
                    const floorsByRule = new Map<string, Set<number>>()
                    for (const match of projection.matches) {
                      const rec = agg.get(match.ruleId)
                      if (!rec) continue
                      rec.hitCount += 1
                      if (phase === 'prompt') rec.promptHitCount = (rec.promptHitCount ?? 0) + 1
                      else rec.displayHitCount = (rec.displayHitCount ?? 0) + 1
                      rec.matchedChars = (rec.matchedChars ?? 0) + match.match.length
                      const fl = floorByNodeId.get(match.entryId)
                      if (!rec.sampleMatch && match.match) {
                        const normalized = match.match.replace(/\s+/g, ' ').trim()
                        rec.sampleMatch = normalized.length > 160 ? `${normalized.slice(0, 160)}…` : normalized
                        if (fl !== undefined) rec.sampleFloor = fl
                      }
                      if (fl !== undefined) {
                        let set = floorsByRule.get(match.ruleId)
                        if (!set) { set = new Set(); floorsByRule.set(match.ruleId, set) }
                        set.add(fl)
                      }
                    }
                    for (const [ruleId, floors] of floorsByRule) {
                      const rec = agg.get(ruleId)
                      if (!rec) continue
                      const merged = new Set([...rec.matchedFloors, ...floors])
                      rec.matchedFloors = [...merged].sort((a, b) => a - b).slice(0, 50)
                    }
                    for (const entry of projection.entries) {
                      const delta = entry.text.length - entry.originalText.length
                      if (delta !== 0 && entry.appliedRuleIds.length === 1) {
                        const rec = agg.get(entry.appliedRuleIds[0]!)
                        if (rec) rec.charDelta += delta
                      }
                    }
                    for (const diag of projection.diagnostics) {
                      if (!diag.ruleId) continue
                      const rec = agg.get(diag.ruleId)
                      if (!rec) continue
                      rec.diagnostics = [...(rec.diagnostics ?? []), diag.message]
                    }
                  }
                }
              }
              transforms = [...agg.values()]
            } catch {
              // Transform trace errors must not fail the environment snapshot.
            }
          }
          const workspace = await ctx.workspaces.get(page.branch.workspaceHeadRevisionId)
          if (workspace) {
            const byId = new Map(workspace.entries.map(entry => [entry.id, entry]))
            for (const entry of workspace.entries) {
              const path = buildWorkspacePath(byId, entry.id)
              const sizeBytes = entry.kind === 'file' && 'text' in entry.content
                ? Buffer.byteLength(entry.content.text, 'utf8')
                : undefined
              files.push({
                path,
                kind: entry.kind === 'directory' ? 'directory' : 'file',
                source: 'workspace',
                ...(sizeBytes !== undefined ? { sizeBytes } : {}),
                ...(entry.kind === 'file' && !entry.parentId && entry.name === 'MEMORY.md' ? { inPrompt: true } : {}),
              })
            }
          }
          try {
            const readonlyEntries = await ctx.extensionReadonlyFiles.resolve({ timelineId, branchId }, cardId)
            for (const entry of readonlyEntries) {
              files.push({
                path: entry.path,
                kind: entry.kind,
                source: 'extension',
                ...(entry.kind === 'file' && entry.content !== undefined ? { sizeBytes: Buffer.byteLength(entry.content, 'utf8') } : {}),
              })
            }
          } catch {
            // Extension readonly file provider errors must not fail the environment snapshot.
          }
        }
      }
      files.sort((left, right) => left.path.localeCompare(right.path))

      const scripts: EnvironmentSnapshotScript[] = []
      if (ctx.blobs) {
        const currentTargets: LoomScriptMountTarget[] = [{ kind: 'user' }]
        if (presetId) currentTargets.push({ kind: 'preset', presetId })
        if (cardId) currentTargets.push({ kind: 'card', cardId })
        try {
          const resolved = await resolveLoomScriptRendererMounts(ctx, { currentTargets, cardId })
          for (const mount of resolved.mounts) {
            const scriptDoc = await readLoomScript(ctx.documents, mount.script.id).catch(() => undefined)
            scripts.push({
              mountId: mount.mountId,
              scriptId: mount.script.id,
              fileName: mount.script.name || mount.script.id,
              enabled: mount.enabled,
              status: mount.enabled ? 'active' : 'unavailable',
              ...(scriptDoc?.content.sourceDigest ? { sourceDigest: scriptDoc.content.sourceDigest } : {}),
            })
          }
          for (const unavailable of resolved.unavailableMounts) {
            const scriptDoc = await readLoomScript(ctx.documents, unavailable.scriptDocumentId).catch(() => undefined)
            scripts.push({
              mountId: unavailable.mountId,
              scriptId: unavailable.scriptDocumentId,
              fileName: scriptDoc?.content.name || unavailable.scriptDocumentId,
              enabled: unavailable.enabled,
              status: unavailable.reason === 'adoption-required' ? 'stale' : 'unavailable',
              ...(scriptDoc?.content.sourceDigest ? { sourceDigest: scriptDoc.content.sourceDigest } : {}),
              unavailableReason: unavailable.message,
            })
          }
        } catch {
          // Script resolution errors must not fail the environment snapshot.
        }
      }

      return {
        capturedAt: ctx.now(),
        ...(timelineId ? { timelineId } : {}),
        ...(branchId ? { branchId } : {}),
        ...(workspaceRevisionId ? { workspaceRevisionId } : {}),
        files,
        scripts,
        ...(timelineSummary ? { timeline: timelineSummary } : {}),
        ...(transforms ? { transforms } : {}),
      }
    },
    async readEnvironmentVfsFile(input: ReadEnvironmentVfsFileInput): Promise<ReadEnvironmentVfsFileResult> {
      let timelineId = input.timelineId
      let branchId = input.branchId
      if (input.agentSessionId) {
        const session = await ctx.agents?.getSession(input.agentSessionId)
        if (session && !session.deletedAt) {
          timelineId ??= session.timelineId
        }
      }
      if (!timelineId || !ctx.narratives) {
        throw new Error('Timeline context is required to read VFS files')
      }
      const page = await ctx.narratives.getPage({ timelineId, branchId, limit: 1 })
      branchId = page.branch.id
      const cardId = page.timeline.createdFrom?.cardId
      const maxBytes = Math.max(1024, Math.min(1024 * 1024, input.maxBytes ?? 256 * 1024))

      let rawText: string | undefined
      if (input.source === 'workspace') {
        const workspace = await ctx.workspaces.get(page.branch.workspaceHeadRevisionId)
        if (workspace) {
          const byId = new Map(workspace.entries.map(entry => [entry.id, entry]))
          const matched = workspace.entries.find(entry => entry.kind === 'file' && buildWorkspacePath(byId, entry.id) === input.path)
          if (matched && matched.kind === 'file' && 'text' in matched.content) {
            rawText = matched.content.text
          }
        }
      } else {
        const readonlyEntries = await ctx.extensionReadonlyFiles.resolve({ timelineId, branchId }, cardId)
        const matched = readonlyEntries.find(entry => entry.kind === 'file' && entry.path === input.path)
        if (matched && matched.content !== undefined) {
          rawText = matched.content
        }
      }

      if (rawText === undefined) {
        throw new Error(`VFS file not found: ${input.path}`)
      }
      const buffer = Buffer.from(rawText, 'utf8')
      const sizeBytes = buffer.byteLength
      const truncated = sizeBytes > maxBytes
      const content = truncated ? truncateUtf8Safe(buffer, maxBytes) : rawText
      return {
        path: input.path,
        source: input.source,
        content,
        sizeBytes,
        truncated,
      }
    },
    disposeObservations: () => ctx.observations.dispose(),
  }
}
