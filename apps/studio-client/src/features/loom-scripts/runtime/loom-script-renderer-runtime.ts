import type {
  ClientRendererContext,
  ClientNotification,
  ClientRendererScope,
  ClientStateTarget,
  LoomSandboxRendererInput,
  RendererContributionDefinition,
} from '@loom-studio/extension-sdk'
import { applyRendererUsage, type RendererUsages } from '@loom-studio/shared/loom-scripts/usage'
import { isJsonObject, type JsonValue } from '@loom-studio/shared'
import type { ClientRendererHost, ClientRendererHandle } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import { rendererContributionKey } from '../../../shared/extension-renderer-runtime/renderer-registry.js'
import { mountLoomSandboxRenderer } from './sandbox-renderer-protocol.js'
import { prepareScriptSource } from './prepare-script-source.js'

export type LoomScriptRendererContribution = {
  kind: 'renderer'
  renderer: Omit<RendererContributionDefinition, 'adapter' | 'artifactType'>
  inputs: Array<{ kind: 'match'; ruleId: string } | { kind: 'artifact'; artifactType: string }>
}

type ResolvedLoomScriptMount = {
  mountId: string
  mountVersion?: number
  enabled: boolean
  orderIndex: number
  grantedCapabilities: string[]
  settings?: Readonly<Record<string, string | number | boolean>>
  rendererUsage?: RendererUsages
  script: {
    id: string
    version: number
    requestedCapabilities: string[]
    contributions: LoomScriptRendererContribution[]
    requires?: string[]
  }
  source: string
}

export type LoomScriptInputProjection = {
  entryDepth?: number
  matches: Array<{
    matchId: string
    ruleId: string
    depth?: number
    value: JsonValue
    displayRange?: { start: number; end: number }
  }>
  artifacts: Array<{
    id: string
    artifactType: string
    sourceEntryId: string
    value: JsonValue
  }>
}

export type LoomScriptRendererRuntime = {
  reconcile(mounts: readonly ResolvedLoomScriptMount[]): void
  dispose(): void
}

export function createLoomScriptRendererRuntime(input: {
  rendererHost: ClientRendererHost
  resolveInputs(scope: ClientRendererScope, contribution: LoomScriptRendererContribution): LoomScriptInputProjection | Promise<LoomScriptInputProjection>
  stateRead(target: { scope: 'global' } | { scope: 'timeline'; timelineId: string; branchId: string }): Promise<JsonValue>
  notify?(owner: string, input: ClientNotification): void
}): LoomScriptRendererRuntime {
  const active = new Map<string, { fingerprint: string; handles: ClientRendererHandle[]; instances: Set<() => void>; sourceController: AbortController }>()

  function disposeMount(mountId: string): void {
    const current = active.get(mountId)
    if (!current) return
    active.delete(mountId)
    current.sourceController.abort()
    for (const dispose of current.instances) dispose()
    for (const handle of current.handles.reverse()) void handle.dispose()
  }

  return {
    reconcile: mounts => {
      const nextIds = new Set(mounts.filter(mount => mount.enabled).map(mount => mount.mountId))
      for (const mountId of active.keys()) if (!nextIds.has(mountId)) disposeMount(mountId)

      for (const mount of [...mounts].sort((left, right) => left.orderIndex - right.orderIndex || left.mountId.localeCompare(right.mountId))) {
        if (!mount.enabled) continue
        // Running code changes only when its adoption is explicitly refreshed or changed; rendererUsage updates host visibility immediately.
        const fingerprint = `${mount.script.id}:${mount.mountVersion ?? 0}:${[...mount.grantedCapabilities].sort().join(',')}:${JSON.stringify(mount.rendererUsage ?? {})}`
        if (active.get(mount.mountId)?.fingerprint === fingerprint) continue
        disposeMount(mount.mountId)
        const declaredContributionIds = mount.script.contributions.map(item => item.renderer.id)
        const handles: ClientRendererHandle[] = []
        const instances = new Set<() => void>()
        const sourceController = new AbortController()
        let preparedSource: Promise<string> | undefined
        for (const contribution of mount.script.contributions) {
          const usage = applyRendererUsage(mount.rendererUsage?.[contribution.renderer.id])
          if (!usage.enabled) continue
          const owner = { kind: 'script' as const, scriptDocumentId: mount.script.id, documentVersion: mount.script.version, mountId: mount.mountId }
          const contributionKey = rendererContributionKey({ owner, contributionId: contribution.renderer.id })
          const effectiveCapabilities = mount.grantedCapabilities.filter(capability => mount.script.requestedCapabilities.includes(capability))
          const inline = contribution.renderer.surface === 'narrative.entry.inline' || contribution.renderer.surface === 'agent.message.inline'
          const requestedRuleIds = new Set(contribution.inputs.flatMap(item => item.kind === 'match' ? [item.ruleId] : []))
          handles.push(input.rendererHost.register({
            owner,
            definition: { ...contribution.renderer, adapter: 'sandbox-iframe' },
            mount: () => undefined,
            ...(inline ? {
              projectNodeWithAnchors: async context => {
                const scope = context.surface === 'narrative'
                  ? { kind: 'node' as const, key: context.nodeId, entity: { kind: 'narrative-node' as const, timelineId: context.timelineId, nodeId: context.nodeId } }
                  : { kind: 'message' as const, key: context.messageId, entity: { kind: 'agent-message' as const, agentSessionId: context.agentSessionId, messageId: context.messageId } }
                const projection = await input.resolveInputs(scope, contribution)
                const matches = projection.matches.filter(match => match.displayRange && (!requestedRuleIds.size || requestedRuleIds.has(match.ruleId)))
                const depth = projection.entryDepth ?? matches[0]?.depth
                const outOfDepth = usage.range !== undefined && depth !== undefined && (
                  depth < (usage.range.minDepth ?? 0) || (usage.range.maxDepth !== undefined && depth > usage.range.maxDepth)
                )
                if (outOfDepth) {
                  if (usage.outOfDepth === 'keep' || !matches.length) return { matches: new Map(), mounts: [] }
                  return {
                    matches: new Map(matches.map(match => [match.matchId, match.displayRange!])),
                    mounts: matches.map(match => ({
                      key: `${contribution.renderer.id}:${match.matchId}:hidden`,
                      target: { slot: 'node.inline' as const, selector: { kind: 'match-ref' as const, matchId: match.matchId }, placement: 'replace' as const },
                      part: { type: 'text' as const, content: '' },
                    })),
                  }
                }
                return {
                  matches: new Map(matches.map(match => [match.matchId, match.displayRange!])),
                  mounts: matches.map(match => ({
                    key: `${contribution.renderer.id}:${match.matchId}`,
                    target: { slot: 'node.inline' as const, selector: { kind: 'match-ref' as const, matchId: match.matchId }, placement: 'replace' as const },
                    part: { type: 'artifact' as const, artifactType: 'loom.match-ref', content: { matchId: match.matchId } },
                  })),
                }
              },
            } : {}),
            sandboxMount: (root, context) => {
              let disposed = false
              let generation = 0
              let currentContext = context
              let sandbox: ReturnType<typeof mountLoomSandboxRenderer> | undefined
              function dispose() {
                if (disposed) return
                disposed = true
                instances.delete(dispose)
                sandbox?.dispose()
              }
              instances.add(dispose)
              function update(nextContext: ClientRendererContext) {
                currentContext = nextContext
                const request = ++generation
                void Promise.resolve().then(async () => {
                  if (disposed || request !== generation) return
                  const projection = await input.resolveInputs(nextContext.scope, contribution)
                  if (disposed || request !== generation) return
                  const inputs = selectMountedInputs(projectLoomScriptInputs(contribution, projection), nextContext.part)
                  if (sandbox) { sandbox.update(nextContext, inputs); return }
                  let source: string
                  try {
                    preparedSource ??= prepareScriptSource(mount.source, mount.script.requires ?? [], sourceController.signal)
                    source = await preparedSource
                  } catch (error) {
                    if (disposed || request !== generation) return
                    input.rendererHost.reportDiagnostic({
                      code: 'renderer.sandbox_failed',
                      contributionKey,
                      message: error instanceof Error ? error.message : String(error),
                    })
                    return
                  }
                  if (disposed || request !== generation) return
                  sandbox = mountLoomSandboxRenderer(root, nextContext, {
                    contributionId: contribution.renderer.id,
                    declaredContributionIds,
                    grantedCapabilities: effectiveCapabilities,
                    inputs,
                    scriptDocumentId: mount.script.id,
                    documentVersion: mount.script.version,
                    source,
                    settings: mount.settings,
                    stateRead: async target => {
                      const assertTarget = () => {
                        const mounted = input.rendererHost.scopeSnapshot()
                        if (disposed || !canReadStateTarget(currentContext.scope, target)
                          || (target.scope === 'timeline' && (mounted.timelineId !== target.timelineId || mounted.branchId !== target.branchId))) {
                          throw new Error('Loom Script state.read target is outside the mounted Renderer scope')
                        }
                      }
                      assertTarget()
                      const value = await input.stateRead(target)
                      assertTarget()
                      return value
                    },
                    notify: notification => {
                      if (disposed) throw new Error('Renderer is disposed')
                      if (!input.notify) throw new Error('Notification host is unavailable')
                      input.notify(`script:${mount.script.id}`, notification)
                    },
                    onClose: () => currentContext.close(),
                    onDiagnostic: diagnostic => input.rendererHost.reportDiagnostic({
                      code: diagnostic.code === 'renderer.script_export_mismatch' ? 'renderer.script_export_mismatch' : 'renderer.sandbox_failed',
                      contributionKey,
                      message: diagnostic.message,
                    }),
                  })
                }).catch(error => {
                  if (disposed || request !== generation) return
                  input.rendererHost.reportDiagnostic({
                    code: 'renderer.projection_failed',
                    contributionKey,
                    message: error instanceof Error ? error.message : String(error),
                  })
                })
              }
              update(context)
              return {
                update,
                dispose,
              }
            },
          }))
        }
        active.set(mount.mountId, { fingerprint, handles, instances, sourceController })
      }
    },
    dispose: () => {
      for (const mountId of [...active.keys()]) disposeMount(mountId)
    },
  }
}

function selectMountedInputs(
  inputs: LoomSandboxRendererInput[],
  part: ClientRendererContext['part'],
): LoomSandboxRendererInput[] {
  if (part?.type !== 'artifact' || part.artifactType !== 'loom.match-ref' || !isRecord(part.content)) return inputs
  const matchId = part.content.matchId
  return typeof matchId === 'string' ? inputs.filter(item => item.kind !== 'match' || item.id === matchId) : inputs
}

const isRecord = isJsonObject

function canReadStateTarget(scope: ClientRendererScope, target: ClientStateTarget): boolean {
  if (target.scope === 'global') return true
  if (scope.kind === 'timeline') return scope.key === target.timelineId
  return scope.entity?.kind === 'narrative-node' && scope.entity.timelineId === target.timelineId
}

export function projectLoomScriptInputs(
  contribution: LoomScriptRendererContribution,
  projection: LoomScriptInputProjection,
): LoomSandboxRendererInput[] {
  const inputs: LoomSandboxRendererInput[] = []
  for (const requested of contribution.inputs) {
    if (requested.kind === 'match') {
      for (const match of projection.matches) {
        if (match.ruleId !== requested.ruleId || !match.displayRange) continue
        inputs.push({
          kind: 'match',
          id: match.matchId,
          value: structuredClone({ value: match.value, displayRange: { start: match.displayRange.start, end: match.displayRange.end } }),
        })
      }
      continue
    }
    for (const artifact of projection.artifacts) {
      if (artifact.artifactType !== requested.artifactType) continue
      inputs.push({
        kind: 'artifact',
        id: artifact.id,
        artifactType: artifact.artifactType,
        value: structuredClone({ value: artifact.value, sourceEntryId: artifact.sourceEntryId }),
      })
    }
  }
  return inputs
}
