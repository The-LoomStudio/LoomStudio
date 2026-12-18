import { createPromptPackageUpdateMethods } from './prompt-package-updates.js'
import { createCardPackageUpdateMethods } from './card-package-updates.js'
import { createStateMigrationMethods } from './state-migration.js'
import { createResourceAuthoringRuntimeMethods } from './resource-authoring-runtime.js'
import { createObservabilityRuntimeMethods } from './observability-runtime.js'
import type { ObservationBuild } from '../observability/types.js'
import { createApplicationRuntimeContext, type ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { initializeGlobalState } from '../state/state.js'
import { isDeepStrictEqual } from 'node:util'
import { officialAgentToolDefinitions } from '../agents/official-tools/index.js'
import type {
  AgentToolContent,
  ApplicationRuntime,
  ApplicationRuntimeOptions,
} from '../types.js'
import { applicationActor } from './context.js'
import { createCardsRuntimeMethods } from './cards-runtime.js'
import { createNarrativeRuntimeMethods } from './narrative-runtime.js'
import { createSwipeRuntimeMethods } from './swipe-runtime.js'
import { createAgentsRuntimeMethods } from './agents-runtime.js'
import { createAgentRunService } from '../agents/agent-run-service.js'
import { refreshAgentToolRegistry, toAgentToolContent, toAgentToolDefinition } from '../agents/tool-catalog.js'
import { createPromptRuntimeMethods } from './prompt-runtime.js'
import { createSearchRuntimeMethods } from './search-runtime.js'
import { createWorkspaceRuntimeMethods } from './workspace-runtime.js'
import { createStateRuntimeMethods } from './state-runtime.js'
import { createUserProfilesRuntimeMethods } from './user-profiles-runtime.js'
import { createUserBackgroundsRuntimeMethods } from './user-backgrounds-runtime.js'
import { createTransformsRuntimeMethods } from './transforms-runtime.js'
import {
  createProvidersRuntimeMethods,
  initializeOfficialFakeProviderProfiles,
} from './providers-runtime.js'
import { createExtensionsRuntimeMethods } from './extensions-runtime.js'
import { setScriptExecutionStates } from '../scripts/loom-script-text-pipeline.js'
import { createLoomScriptsRuntimeMethods } from './loom-scripts-runtime.js'
import { createOfficialContentRuntimeMethods } from './official-content-runtime.js'
import { createMacroConfigurationRuntimeMethods } from './macros-runtime.js'
import { buildExtensionPrompt } from '../prompt/extension-prompt.js'
import { readAvailableExtensionInstallations } from './extension-resource-access.js'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import { assertTimelineExtensionActive, beginTimelineExtensionWork, createTimelineExtensionParticipationMethods, hasActiveTimelineExtensionWork, runTimelineExtensionWork } from '../extensions/timeline-participation.js'
import { inspectTimelineExtensionResources } from '../extensions/resource-inspection.js'
import { createTimelineExtensionAdoptionMethods } from '../extensions/timeline-adoption.js'
import { createTimelineExtensionStateInitializationMethods } from '../extensions/timeline-state-initialization.js'
import { createTrashRuntimeMethods } from './trash-runtime.js'
import { createAgentCheckpointsRuntimeMethods } from './agent-checkpoints-runtime.js'

export function createApplicationRuntime(options: ApplicationRuntimeOptions): ApplicationRuntime {
  const ctx: ApplicationRuntimeContext = createApplicationRuntimeContext(options)
  const agentsRuntime = createAgentsRuntimeMethods(ctx)
  const narrativeRuntime = createNarrativeRuntimeMethods(ctx)
  const promptRuntime = createPromptRuntimeMethods(ctx)
  const runs = createAgentRunService(agentsRuntime)

  return {
    ...createObservabilityRuntimeMethods(ctx),
    extensionPorts: ctx.extensionPorts,
    scopeValidator: ctx.scopeValidator,
    subscribeNarrativeActivity: ctx.narrativeActivity.subscribe,
    registerReadonlyFiles: ctx.extensionReadonlyFiles.register,
    registerTimelineArchiveParticipant: ctx.timelineArchiveParticipants.register,
    setLoomScriptExecutionStates: states => setScriptExecutionStates(ctx.documents, states),
    initialize: async () => {
      await initializeGlobalState(ctx)
      await initializeOfficialFakeProviderProfiles(ctx)
      const timestamp = ctx.now()
      for (const definition of ctx.agentTools.list().map(tool =>
        officialAgentToolDefinitions.find(official => official.id === tool.id) ?? tool
      )) {
        const existing = await ctx.documents.get(definition.id)
        if (existing) {
          const content = existing.content as AgentToolContent
          if (definition.owner.namespace === 'official' && content.owner.namespace === 'official'
            && !content.origin && !isDeepStrictEqual(toAgentToolDefinition({ ...existing, content }), definition)) {
            await ctx.documents.write({
              id: definition.id,
              type: applicationDocumentTypes.agentTool,
              content: toAgentToolContent(definition, content.createdAt, timestamp),
              expectedVersion: existing.version,
              actor: applicationActor,
              reason: 'application.initializePromptResources',
            })
          }
          continue
        }
        await ctx.documents.write({
          id: definition.id,
          type: applicationDocumentTypes.agentTool,
          content: toAgentToolContent(definition, timestamp),
          expectedVersion: 'new',
          actor: applicationActor,
          reason: 'application.initializePromptResources',
        })
      }
      await refreshAgentToolRegistry(ctx)
      await ctx.trash.purgeExpired()
      await ctx.agentCheckpoints.prune()
    },

    ...createCardsRuntimeMethods(ctx),
    ...createCardPackageUpdateMethods(ctx),
    ...createStateMigrationMethods(ctx),
    ...createResourceAuthoringRuntimeMethods(ctx),
    ...narrativeRuntime,
    ...createTrashRuntimeMethods(ctx, {
      importPromptResource: promptRuntime.importPromptResource,
      importTimelineArchive: narrativeRuntime.importTimelineArchive,
    }),
    ...createAgentCheckpointsRuntimeMethods(ctx),
    ...createSwipeRuntimeMethods(ctx),
    ...agentsRuntime,
    runs,
    hasActiveWork: () => runs.hasActiveRuns() || hasActiveTimelineExtensionWork(ctx.documents),
    buildExtensionPrompt: async (input, target, packageId, timelineId, requestContext) => {
      const installationId = extensionInstallationId(packageId, target)
      if (timelineId) {
        await assertTimelineExtensionActive(ctx, ctx.documents, timelineId, installationId)
      }
      const timeline = timelineId ? await ctx.narratives?.getTimeline(timelineId) : undefined
      const cardId = timeline?.createdFrom?.cardId ?? (target.kind === 'card' ? target.cardId : undefined)
      const buildId = ctx.createId('build')
      const observation: ObservationBuild = {}
      const startedAt = performance.now()
      ctx.observations.capture(() => ctx.observations.write({
        id: buildId, kind: 'build', title: `${packageId} · Prompt Build`, status: 'running',
        timelineId,
        origin: { ...requestContext?.observationOrigin, actor: `extension:${packageId}`, packageId, installationId },
      }))
      try {
        const result = await buildExtensionPrompt({
          observation,
          build: input,
          promptResources: ctx.promptResources,
          installations: await readAvailableExtensionInstallations(ctx.documents, cardId, timelineId),
          owner: { installationId, packageId },
          processors: ctx.promptProcessors,
          ...(cardId ? { cardId } : {}),
        })
        ctx.observations.capture(() => ctx.observations.patch(buildId, {
          status: 'completed', durationMs: performance.now() - startedAt,
          availability: observation.diagnostics?.some(item => item && typeof item === 'object' && 'code' in item && String(item.code).startsWith('observation.')) ? 'partial' : 'recorded',
          build: { ...observation, messages: result.messages },
        }))
        return { messages: result.messages }
      } catch (error) {
        ctx.observations.capture(() => ctx.observations.patch(buildId, {
          status: 'failed', availability: 'partial', durationMs: performance.now() - startedAt,
          diagnostic: error instanceof Error ? error.message : String(error), build: observation,
        }))
        throw error
      }
    },
    ...createMacroConfigurationRuntimeMethods(ctx),
    ...promptRuntime,
    ...createPromptPackageUpdateMethods(ctx),
    ...createSearchRuntimeMethods(ctx),
    ...createStateRuntimeMethods(ctx),
    ...createUserProfilesRuntimeMethods(ctx),
    ...createUserBackgroundsRuntimeMethods(ctx),
    ...createWorkspaceRuntimeMethods(ctx),
    ...createTransformsRuntimeMethods(ctx),
    ...createProvidersRuntimeMethods(ctx),
    ...createExtensionsRuntimeMethods(ctx),
    ...createTimelineExtensionParticipationMethods(ctx),
    ...createTimelineExtensionAdoptionMethods(ctx),
    ...createTimelineExtensionStateInitializationMethods(ctx),
    runTimelineExtensionWork: (input, work) => runTimelineExtensionWork(ctx, input, work),
    beginTimelineExtensionWork: input => beginTimelineExtensionWork(ctx, input),
    inspectTimelineExtensionResources: input => inspectTimelineExtensionResources(ctx, input),
    ...createLoomScriptsRuntimeMethods(ctx),
    ...createOfficialContentRuntimeMethods(ctx),
  }
}
