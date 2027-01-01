/**
 * LoomStudio Extension SDK
 *
 * API stability tiers:
 * - **Beta Stable**: Declarative resource contributions (presets, lore, scripts, themes/backgrounds,
 *   text transform rules, sandboxed renderers) and basic read APIs.
 * - **Experimental (`@experimental`)**: Deep server hooks (direct document writes, internal event bus,
 *   state migrations, direct AI channel access, VFS, archive participation) which may evolve during Beta.
 */
export type { ResourceSourceKind, ResourceSourceReference, ResourceSourceCandidate, ResourceSourceAdapter, ResourceDistribution } from './resource-sources.js'
export type * from './connections.js'
export type * from './agent-tasks.js'
export type * from './worker-context.js'
import type { ExtensionAgentTaskCreate, ExtensionAgentTaskInvoke, ExtensionAgentTaskResult, ExtensionAgentTaskSnapshot, ExtensionAgentTaskProgress } from './agent-tasks.js'
export type {
  ExtensionNarrativeSource,
  ExtensionNarrativeRead,
  ExtensionNarrativeSnapshot,
  ExtensionNarrativeActivity,
  ExtensionReadonlyFiles,
  ExtensionRecordArchive,
  ExtensionNarrativeEditInput,
  ExtensionNarrativeEditResult,
  ExtensionNarrativeAppendSwipeInput,
  ExtensionNarrativeAppendSwipeResult,
} from './narrative-work.js'
import type { ClientStyleFactory, ExtensionStyleContribution } from './styles.js'
export * from './styles.js'
import type { ExtensionIconPackContribution } from './icon-packs.js'
export * from './icon-packs.js'
import type { TextTokenCounter, TokenUsage } from '@loom-studio/shared/tokenizer/contracts'
import type {
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  AiGatewayProviderRegistration,
  AiGatewayProviderRegistrationHandle,
  ChatProviderDescriptor,
  ChatProviderRegistrationHandle,
  RegisteredAiGatewayProvider,
} from '@loom-studio/ai-gateway'
import type { ExtensionLogAccess, ExtensionLogWriter } from '@loom-studio/logging'
import type { ChatMessage, JsonObject, JsonValue, StateContribution } from '@loom-studio/shared'

export type DiagnosticSeverity = 'error' | 'warning' | 'info'

export type Diagnostic = {
  id: string
  severity: DiagnosticSeverity
  code: string
  message: string
  source: string
  packageId?: string
  moduleId?: string
  extensionId?: string
  instanceId?: string
  documentId?: string
  correlationId?: string
  callId?: string
  createdAt: string
  details?: JsonValue
  occurrences?: number
  lastSeenAt?: string
}

export type DiagnosticInput = Omit<Diagnostic, 'id' | 'createdAt' | 'occurrences' | 'lastSeenAt'> & {
  id?: string
  createdAt?: string
}

export type ActorRef = {
  kind: 'kernel' | 'client' | 'extension' | 'workspace-adapter' | 'system'
  id: string
}

export type DocumentSourceRef = {
  kind: 'workspace-file' | 'import-package' | 'generated' | 'manual' | string
  uri?: string
  adapterId?: string
  externalId?: string
}

export type TombstoneMeta = {
  deletedAt: string
  deletedBy: ActorRef
  reason?: string
}

export type DocumentMeta = {
  createdAt: string
  updatedAt: string
  createdBy: ActorRef
  updatedBy: ActorRef
  ownerExtensionId?: string
  ownerInstallationId?: string
  source?: DocumentSourceRef
  tombstone?: TombstoneMeta
}

export type DocumentRecord<T = JsonValue> = {
  id: string
  type: string
  version: number
  content: T
  meta: DocumentMeta
}

export type ChangesetOperation = {
  kind: 'create' | 'update' | 'delete' | 'restore'
  documentId: string
  type: string
  fromVersion?: number
  toVersion: number
}

export type ListDocumentsInput = {
  type?: string
  includeTombstone?: boolean
  ownerExtensionId?: string
  /** null selects legacy/global ownership; omitted leaves installation ownership unrestricted. */
  ownerInstallationId?: string | null
  limit?: number
  cursor?: string
}

export type WriteDocumentInput = {
  id?: string
  type: string
  content: JsonValue
  meta?: Partial<DocumentMeta>
  ifNotExists?: boolean
  reason?: string
  actor?: ActorRef
  correlationId?: string
  callId?: string
  parentCallId?: string
}

export type WriteDocumentResult = {
  changesetId: string
  documents: DocumentRecord[]
  operations: ChangesetOperation[]
  correlationId?: string
  callId?: string
  parentCallId?: string
}
import type { StudioEvent } from './events.js'
export type { EventMeta, StudioEvent } from './events.js'
import { extensionInstallationId, type ExtensionInstallationTarget } from './installation.js'
export { extensionInstallationId, installedExtensionContributionId, type ExtensionInstallationTarget } from './installation.js'

export type {
  ExtensionLogAccess,
  ExtensionLogFields,
  ExtensionLogPage,
  ExtensionLogQuery,
  ExtensionLogWriter,
} from '@loom-studio/logging'

export type { JsonValue } from '@loom-studio/shared'
export type { StateContribution } from '@loom-studio/shared'
export type {
  AiGatewayCapabilityDefinition,
  AiGatewayCapabilityHandler,
  AiGatewayCapabilityRegistry,
  AiGatewayFieldDefinition,
  AiGatewayFieldType,
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  AiGatewayProviderDefinition,
  AiGatewayProviderRegistration,
  AiGatewayProviderRegistrationHandle,
  AuthMode,
  CacheStrategy,
  ChatProviderDescriptor,
  ChatProviderRegistrationHandle,
  GatewayErrorCode,
  ModelRootConfig,
  NormalizedGatewayError,
  ProfiledAiGateway,
  RegisteredAiGatewayProvider,
  ThinkingEffort,
  TranslatedModelParams,
} from '@loom-studio/ai-gateway'

/** Result of explicitly committing a converter's staged batch through Studio. */
export type ExtensionImportReport = { imported: number; skipped: Array<{ key: string; reason: string }> }

export type EventVisibility = 'public' | 'protected' | 'internal'

export type EventStability = 'experimental' | 'stable' | 'deprecated'

export type EventCapabilityCategory =
  | 'documents'
  | 'narrative'
  | 'agent'
  | 'diagnostics'
  | 'platform-data'
  | 'state'
  | 'usage'
  | `extension:${string}`

/** Non-secret Provider Profile identity available to extensions with ai.profiles.read. */
export type ExtensionProviderProfileSummary = {
  id: string
  displayName: string
  providerExtensionId: string
  baseUrl?: string
  enabledModelIds: string[]
  credentialConfigured: boolean
}

/**
 * Host-mediated GET request against a Provider Profile origin. The credential is
 * injected by the Host and never returned to the extension.
 */
export type ExtensionProviderJsonRequest = {
  providerProfileId: string
  path: string
  auth?: { kind: 'bearer' | 'x-api-key' }
}

export type ExtensionProviderJsonResponse = {
  providerProfileId: string
  status: number
  ok: boolean
  body?: JsonValue
}

/**
 * Host-mediated same-origin HTTP request (GET or POST) against a configured Provider Profile
 * (e.g. /v1/models, /v1/embeddings, /v1/rerank). Host injects credentials and proxy transport.
 */
export type ExtensionProviderEndpointRequest = {
  providerProfileId: string
  method?: 'GET' | 'POST'
  path: string
  body?: JsonValue
  headers?: Record<string, string>
  auth?: { kind: 'bearer' | 'x-api-key' | 'none' }
  timeoutMs?: number
}

export type ExtensionProviderEndpointResponse = ExtensionProviderJsonResponse

/** Terminal provider call usage delivered to modules granted events.subscribe:usage. */
export type AiUsageRecordedEvent = {
  providerProfileId: string
  modelId: string
  outcome: 'completed' | 'failed' | 'cancelled'
  usage?: TokenUsage
  durationMs?: number
  providerCallId?: string
  finishedAt: string
}

export type ExtensionAssetCapability = 'assets.publish' | 'assets.read'

export type ExtensionMediaAsset = {
  id: string
  kind: string
  label?: string
  mediaType?: string
  sizeBytes: number
  width?: number
  height?: number
  ownerPackageId?: string
  ownerInstallationId?: string
  createdAt: string
}

export type EventOwner =
  | { kind: 'kernel' }
  | { kind: 'application' }
  | { kind: 'extension'; packageId: string; moduleId: string }

export type EventDefinition<TPayload extends JsonValue = JsonValue> = {
  name: string
  owner: EventOwner
  version: number
  visibility: EventVisibility
  capability?: EventCapabilityCategory
  summary: string
  stability: EventStability
  maxPayloadBytes?: number
  parse?: (payload: unknown) => TPayload
}

export type ExtensionEventDefinition<TPayload extends JsonValue = JsonValue> = Omit<EventDefinition<TPayload>, 'owner' | 'visibility' | 'capability'> & {
  visibility: Exclude<EventVisibility, 'internal'>
}

export type EventDefinitionRegistrationOwner =
  | { kind: 'platform' }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      instanceId: string
      target?: ExtensionInstallationTarget
    }

export type RegisteredEventDefinition = {
  definition: EventDefinition
  registeredBy: EventDefinitionRegistrationOwner
}

export type EventSubscriberIdentity =
  | { kind: 'platform' }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      instanceId: string
      target?: ExtensionInstallationTarget
      capabilities: readonly EventCapabilityCategory[]
    }

export type EventPublishIdentity =
  | { kind: 'kernel' }
  | { kind: 'application' }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      instanceId: string
      target?: ExtensionInstallationTarget
    }

export type ExtensionModuleRuntime = 'server' | 'client' | 'client-worker'

import { rendererSurfaces, rendererInstanceScopes } from '@loom-studio/shared/loom-scripts'
export { rendererSurfaces, rendererInstanceScopes }

export type BuiltinRendererSurface = (typeof rendererSurfaces)[number]
export type ExtensionSlotSurface = `ext:${string}/${string}`
export type RendererSurface = BuiltinRendererSurface | ExtensionSlotSurface

export type RendererInstanceScope = (typeof rendererInstanceScopes)[number]

export type RendererConflictPolicy = 'collection' | 'exclusive' | 'navigation' | 'anchored-projection'

export type RendererFallback = 'json' | 'text' | 'hidden'
export { connectIframeContext, createFrameRequestClient } from './iframe-context.js'
export type { ClientNotification, IframeContext, IframeRequestResult } from './iframe-context.js'

export type RendererMountAdapter = 'direct' | 'shadow' | 'sandbox-iframe'

export const publicThemeTokenNames = [
  '--loom-ui-scale',
  '--loom-color-background',
  '--loom-color-surface-inset',
  '--loom-color-surface',
  '--loom-color-surface-subtle',
  '--loom-color-surface-emphasis',
  '--loom-color-surface-muted',
  '--loom-color-surface-raised',
  '--loom-color-text',
  '--loom-color-text-muted',
  '--loom-color-text-subtle',
  '--loom-color-border',
  '--loom-color-border-strong',
  '--loom-color-divider',
  '--loom-color-accent',
  '--loom-color-accent-strong',
  '--loom-color-accent-soft',
  '--loom-color-accent-foreground',
  '--loom-color-danger',
  '--loom-color-danger-foreground',
  '--loom-color-danger-background',
  '--loom-color-warning',
  '--loom-color-warning-foreground',
  '--loom-color-warning-background',
  '--loom-color-info',
  '--loom-color-info-background',
  '--loom-color-success',
  '--loom-color-success-background',
  '--loom-color-selection-background',
  '--loom-font-family-sans',
  '--loom-font-family-mono',
  '--loom-font-size-1',
  '--loom-font-size-2',
  '--loom-font-size-3',
  '--loom-font-size-4',
  '--loom-font-size-5',
  '--loom-font-size-6',
  '--loom-font-size-body',
  '--loom-font-weight-4',
  '--loom-font-weight-6',
  '--loom-line-height-ui',
  '--loom-line-height-body',
  '--loom-radius-control',
  '--loom-radius-surface',
  '--loom-radius-card',
  '--loom-radius-panel',
  '--loom-motion-duration-fast',
  '--loom-motion-duration-standard',
  '--loom-motion-easing-standard',
] as const

export type PublicThemeTokenName = (typeof publicThemeTokenNames)[number]

export type ClientThemeSnapshot = {
  version: 1
  colorScheme: 'light' | 'dark'
  tokens: Record<PublicThemeTokenName, string>
}

export function applyClientThemeSnapshot(snapshot: ClientThemeSnapshot, root: HTMLElement = document.documentElement): void {
  root.style.colorScheme = snapshot.colorScheme
  for (const name of publicThemeTokenNames) root.style.setProperty(name, snapshot.tokens[name])
}

export const clientComposerSubmitSurfaces = ['narrative', 'agent'] as const

export type ClientComposerSubmitSurface = (typeof clientComposerSubmitSurfaces)[number]

export type ClientComposerSubmitTransformInput = Readonly<{
  surface: ClientComposerSubmitSurface
  mode?: 'roleplay' | 'discussion'
  content: string
  attachmentCount: number
}>

export type ClientComposerSubmitTransformResult = Readonly<{ content: string }> | void

/** Pure, synchronous transform applied to a composer submission before it is sent. */
export type ClientComposerSubmitTransform = (
  input: ClientComposerSubmitTransformInput,
) => ClientComposerSubmitTransformResult

export type ClientComposerTransformContribution = {
  id: string
  surfaces: ClientComposerSubmitSurface[]
  suggestedOrder?: number
}

export type ClientActionSurface =
  | 'composer.quick-actions'
  | 'extension.workbench.actions'
  | 'stage.header.actions'
  | 'narrative.message.actions'

export type ClientCommandInvocationSurface = ClientActionSurface | 'shortcut'

export type ClientShortcutKeyBinding = {
  /** Physical KeyboardEvent.code (e.g. 'KeyR', 'ArrowLeft', 'Slash'). */
  code: string
  /** Cross-platform primary modifier: Cmd on macOS, Ctrl on Windows/Linux. */
  mod?: boolean
  /** Explicit Control modifier. */
  ctrl?: boolean
  /** Alt / Option modifier. */
  alt?: boolean
  /** Shift modifier. */
  shift?: boolean
}

export type ClientShortcutScope = 'global' | 'narrative' | 'composer'

export type ClientCommandShortcutDeclaration = {
  /** Suggested default binding; host degrades to unbound if it conflicts with core, browser, or existing shortcuts. */
  default?: ClientShortcutKeyBinding
  /** Context scope where this shortcut is active (defaults to 'global'). */
  when?: ClientShortcutScope
  /** Whether the shortcut may fire while focus is inside an input or editor (defaults to false). */
  allowInInput?: boolean
}

export type ClientCommandShortcutTrigger = {
  binding: ClientShortcutKeyBinding
  /** Platform-formatted shortcut text, e.g. '⇧⌘R' on macOS or 'Ctrl+Shift+R' on Windows. */
  displayText: string
  /** Scope that matched the shortcut invocation. */
  scope: string
  /** True when fired from an OS key-repeat event. */
  repeat: boolean
}

export type ClientShortcutSnapshot = {
  commandId: string
  binding: ClientShortcutKeyBinding | null
  /** Ordered keycap labels for rendering, e.g. ['⇧', '⌘', 'R']. */
  parts: string[]
  /** Platform-formatted shortcut text, or empty string when unbound. */
  displayText: string
  platform: 'mac' | 'other'
}

export type ClientHostIconName = 'image' | 'refresh' | 'settings' | 'sparkles'

export type ClientCommandDeclaration = {
  id: string
  title: string
  icon?: ClientHostIconName
  /** Visual container style for action buttons (e.g. 'orb' renders a frameless circular 40x40 badge). */
  appearance?: 'default' | 'orb'
  /** Renders a custom icon host slot (`[data-loom-action-icon="<commandId>"]`) inside the button for dynamic Shadow DOM icons. */
  customIcon?: boolean
  /** Optional keyboard shortcut suggestion; all declared commands are also bindable in Studio Settings. */
  shortcut?: ClientCommandShortcutDeclaration
}

export type ClientActionCondition = {
  active?: 'timeline' | 'agent-session'
  messageRole?: 'assistant' | 'user'
}

export type ClientActionPlacement = {
  commandId: string
  surface: ClientActionSurface
  group?: string
  suggestedOrder?: number
  when?: ClientActionCondition
}

export type ExtensionSettingScope = ExtensionStorageScope['kind']

type ExtensionSettingBase = {
  id: string
  label: string
  description?: string
  group?: string
  suggestedOrder?: number
  scope?: ExtensionSettingScope
  readOnly?: boolean
  /** Auto-save is the compatibility default; manual settings require an explicit field save. */
  saveMode?: 'auto' | 'manual'
}

export type ExtensionBooleanSettingContribution = ExtensionSettingBase & {
  type: 'boolean'
  default: boolean
}

export type ExtensionTextSettingContribution = ExtensionSettingBase & {
  type: 'text'
  default: string
  placeholder?: string
  required?: boolean
  minLength?: number
  maxLength?: number
}

export type ExtensionMultilineSettingContribution = Omit<ExtensionTextSettingContribution, 'type'> & {
  type: 'multiline'
}

export type ExtensionNumberSettingContribution = ExtensionSettingBase & {
  type: 'number'
  default: number
  min?: number
  max?: number
  step?: number
}

export type ExtensionRangeSettingContribution = Omit<ExtensionNumberSettingContribution, 'type'> & {
  type: 'range'
}

export type ExtensionSelectSettingContribution = ExtensionSettingBase & {
  type: 'select'
  default: string
  options: Array<{ value: string; label: string }>
}

export type ExtensionSettingContribution =
  | ExtensionBooleanSettingContribution
  | ExtensionTextSettingContribution
  | ExtensionMultilineSettingContribution
  | ExtensionNumberSettingContribution
  | ExtensionRangeSettingContribution
  | ExtensionSelectSettingContribution

export type ClientCommandInvocationContext = {
  cardId?: string
  sourceSurface: ClientCommandInvocationSurface
  workspaceId: string
  timelineId?: string
  branchId?: string
  nodeId?: string
  messageRole?: 'assistant' | 'user'
  agentSessionId?: string
  /** Present when sourceSurface is 'shortcut'; contains sanitized key trigger metadata. */
  shortcut?: ClientCommandShortcutTrigger
}

export type ClientCommandHandler = (context: ClientCommandInvocationContext) => void | Promise<void>

export type RendererContributionDefinition = {
  id: string
  name: string
  surface: RendererSurface
  instanceScope: RendererInstanceScope
  suggestedOrder?: number
  artifactType?: string
  fallback?: RendererFallback
  adapter?: RendererMountAdapter
  /** Presentation mode for `shell.focus-surface` ('modal' uses `<dialog>.showModal()`, 'overlay' renders non-modal overlay). */
  presentation?: 'modal' | 'overlay'
}

export type RendererContributionOwner =
  | { kind: 'extension'; packageId: string; moduleId: string; target?: ExtensionInstallationTarget }
  | { kind: 'script'; scriptDocumentId: string; documentVersion: number; mountId?: string }

export type RendererContributionRef = {
  owner: RendererContributionOwner
  contributionId: string
}

export type RendererContributionIdentity = RendererContributionRef

export type RendererInstanceIdentity = RendererContributionRef & {
  scopeKey: string
}

export type ClientRendererScope = {
  kind: RendererInstanceScope
  key: string
  entity?: ExtensionEntityRef
}

export type LoomSandboxScriptRuntime = 'client-sandbox'

export type LoomSandboxRendererInput =
  | { kind: 'match'; id: string; value: JsonValue }
  | { kind: 'artifact'; id: string; artifactType: string; value: JsonValue }

export type LoomSandboxCapability = 'state.read' | 'ui.notify'

export type LoomSandboxCapabilityRequest = {
  capability: 'state.read'
  input: { target: ClientStateTarget }
} | { capability: 'ui.notify'; input: import('./iframe-context.js').ClientNotification }

export type LoomSandboxRendererWireContext = {
  /** Loom Script configuration captured at explicit activation/refresh; absent for ordinary extensions. */
  readonly scriptSettings?: Readonly<Record<string, string | number | boolean>>
  identity: {
    scriptDocumentId: string
    documentVersion: number
    contributionId: string
  }
  surface: RendererSurface
  scope: ClientRendererScope
  part?: ClientDisplayPart
  inputs: LoomSandboxRendererInput[]
  host: {
    compact: boolean
    prefersReducedMotion: boolean
    theme: 'inherit'
    themeSnapshot: ClientThemeSnapshot
    locale?: string
  }
}

export type LoomSandboxRendererContext = LoomSandboxRendererWireContext & {
  close(): void
  notifications: {
    show(input: import('./iframe-context.js').ClientNotification): Promise<void>
    dismiss?(id: string): Promise<void>
  }
  capabilities: {
    request(request: LoomSandboxCapabilityRequest): Promise<JsonValue>
  }
}

export type LoomSandboxRenderer = {
  mount(root: HTMLElement, context: LoomSandboxRendererContext): void | Promise<void>
  update?(context: LoomSandboxRendererContext): void | Promise<void>
  dispose?(): void | Promise<void>
}

export type LoomClientScriptModule = {
  renderers: Record<string, LoomSandboxRenderer>
}

export type LoomSandboxHostMessage =
  | {
      type: 'loom.renderer.bootstrap'
      protocolVersion: 1
      instanceId: string
      context: LoomSandboxRendererWireContext
    }
  | {
      type: 'loom.renderer.update'
      instanceId: string
      context: LoomSandboxRendererWireContext
    }
  | {
      type: 'loom.renderer.capability-result'
      instanceId: string
      requestId: string
      result:
        | { ok: true; value: JsonValue }
        | { ok: false; error: { code: string; message: string } }
    }
  | { type: 'loom.renderer.dispose'; instanceId: string }

export type LoomSandboxFrameMessage =
  | { type: 'loom.renderer.ready'; instanceId: string }
  | { type: 'loom.renderer.close'; instanceId: string }
  | { type: 'loom.renderer.resize'; instanceId: string; height: number }
  | {
      type: 'loom.renderer.capability-request'
      instanceId: string
      requestId: string
      request: LoomSandboxCapabilityRequest
    }
  | {
      type: 'loom.renderer.diagnostic'
      instanceId: string
      level: 'warn' | 'error'
      code: string
      message: string
      data?: JsonObject
    }

export type ClientDisplayPart =
  | { type: 'text'; content: string }
  | { type: 'artifact'; artifactType: string; content: JsonValue }

export type ClientTextSelector =
  | { kind: 'literal'; value: string }
  | { kind: 'match-ref'; matchId: string }
  | { kind: 'marker'; markerId: string }

export type ClientNodeRenderMount = {
  key: string
  target:
    | { slot: 'node.before' }
    | { slot: 'node.after' }
    | { slot: 'node.inline'; selector: ClientTextSelector; placement: 'before' | 'after' | 'replace' }
  part: ClientDisplayPart
}

export type ClientNodeDisplayProjectionContext =
  | {
      nodeId: string
      timelineId: string
      rawText: string
      displayText: string
      surface: 'narrative'
      signal: AbortSignal
    }
  | {
      messageId: string
      agentSessionId: string
      rawText: string
      displayText: string
      surface: 'agent-message'
      signal: AbortSignal
    }

export type ClientRendererContext = {
  identity: RendererContributionRef
  surface: RendererSurface
  scope: ClientRendererScope
  part?: ClientDisplayPart
  host: {
    compact: boolean
    prefersReducedMotion: boolean
    theme: 'inherit'
    themeSnapshot: ClientThemeSnapshot
    locale?: string
  }
  signal: AbortSignal
  close(): void
}

export type ClientRendererFrameHostMessage =
  | {
      type: 'loom:renderer-context'
      identity: RendererContributionRef
      surface: RendererSurface
      scope: ClientRendererScope
      part?: ClientDisplayPart
      host: ClientRendererContext['host']
    }
  | { type: 'loom:renderer-theme'; theme: ClientThemeSnapshot }
  | { type: 'loom:renderer-shortcuts'; shortcuts: ClientShortcutSnapshot[] }

export type ClientRendererFrameMessage = { type: 'loom:renderer-close' }

export type ClientNodeProjectionWithAnchors = {
  mounts: readonly ClientNodeRenderMount[]
  /** Ranges use offsets in context.displayText, never HTML or DOM offsets. */
  matches: ReadonlyMap<string, { start: number; end: number }>
}

export type ClientRenderer = {
  mount(root: HTMLElement, context: ClientRendererContext): void | ExtensionRegistrationHandle | Promise<void | ExtensionRegistrationHandle>
  update?(context: ClientRendererContext): void | Promise<void>
  projectNode?(context: ClientNodeDisplayProjectionContext): readonly ClientNodeRenderMount[] | Promise<readonly ClientNodeRenderMount[]>
  projectNodeWithAnchors?(context: ClientNodeDisplayProjectionContext): Promise<ClientNodeProjectionWithAnchors>
  frame?: { src: string; title?: string }
}

export type ClientRendererSessionHandle = ExtensionRegistrationHandle & {
  sessionId: string
  state(): 'opening' | 'connected' | 'disconnected' | 'revoked'
}

export type ClientStateTarget =
  | { scope: 'global' }
  | { scope: 'timeline'; timelineId: string; branchId: string }

export type ClientStateSnapshot = {
  scopeId: string
  target: ClientStateTarget
  revisionId: string
  value: JsonObject
  createdAt: string
}

export type ClientHistorySource =
  | { kind: 'narrative'; timelineId: string; branchId: string }
  | { kind: 'agent-session'; sessionId: string; headEntryId?: string }

export type ClientExtensionLogger = ExtensionLogWriter

export type ClientBackgroundDefinition = {
  id: string
  name: string
  description: string
  /** Host asset/file URL, normally returned by context.assets.url or context.files.url. */
  image: string
  source?: string
}

/** Static background supplied by a global package; image is a package-relative file path. */
export type ExtensionBackgroundContribution = {
  id: string
  name: string
  description: string
  image: string
}

export type RegisteredClientBackground = ClientBackgroundDefinition & {
  target?: ExtensionInstallationTarget
  key: string
  packageId: string
  /** Absent for static package contributions, which never have a Card target. */
  moduleId?: string
}

export type ClientExtensionActivationContext = {
  /** Loom Script configuration captured at explicit activation/refresh; absent for ordinary extensions. */
  readonly scriptSettings?: Readonly<Record<string, string | number | boolean>>
  styles: { register(contributionId: string, activate: ClientStyleFactory): ExtensionRegistrationHandle }
  /** Fixed for a Timeline-participating instance; changing Branch cancels the old instance. */
  timeline: { readonly target?: Readonly<import('./timeline.js').ExtensionTimelineTarget> }
  notifications: {
    show(input: import('./iframe-context.js').ClientNotification): Promise<void>
    dismiss?(id: string): Promise<void>
  }
  extension: {
    packageId: string
    moduleId: string
    instanceId: string
    version: string
    displayName: string
  }
  signal: AbortSignal
  tokens: TextTokenCounter
  logger: ClientExtensionLogger
  logs: ExtensionLogAccess
  commands: {
    register(commandId: string, handler: ClientCommandHandler): ExtensionRegistrationHandle
  }
  /** Read-only access to the current keybindings for commands declared by this extension module. */
  shortcuts: {
    get(commandId: string): ClientShortcutSnapshot | null
    list(): ClientShortcutSnapshot[]
    subscribe(handler: (snapshots: ClientShortcutSnapshot[]) => void | Promise<void>): ExtensionRegistrationHandle
  }
  composerTransforms: {
    register(contributionId: string, transform: ClientComposerSubmitTransform): ExtensionRegistrationHandle
  }
  renderers: {
    register(definition: RendererContributionDefinition, renderer: ClientRenderer): ExtensionRegistrationHandle
    open(contributionId: string, options?: { scope?: ClientRendererScope; replace?: boolean }): boolean
    close(contributionId: string, scope?: ClientRendererScope): void
    openStandalone(contributionId: string, options?: { scope?: ClientRendererScope }): ClientRendererSessionHandle
    mountSlot(
      slotId: string,
      container: HTMLElement,
      options?: { scope?: ClientRendererScope; policy?: 'collection' | 'exclusive' },
    ): ExtensionRegistrationHandle
  }
  records: {
    list(input?: { scope?: ExtensionStorageScope; recordType?: string; binding?: ExtensionEntityRef }): Promise<ExtensionRecordEntry[]>
    get(recordId: string): Promise<ExtensionRecordEntry | null>
  }
  configs: {
    list(input?: { scope?: ExtensionStorageScope }): Promise<ClientConfigEntry[]>
    get(input: { scope: ExtensionStorageScope; key: string }): Promise<ClientConfigEntry | null>
    upsert(input: {
      scope: ExtensionStorageScope
      key: string
      value: JsonValue
    }): Promise<ClientConfigEntry>
    subscribe(
      input: { scope?: ExtensionStorageScope },
      handler: (entries: ClientConfigEntry[]) => void | Promise<void>,
    ): ExtensionRegistrationHandle
  }
  state: {
    get(target: ClientStateTarget): Promise<ClientStateSnapshot>
    subscribe(
      target: ClientStateTarget,
      handler: (snapshot: ClientStateSnapshot) => void | Promise<void>,
      onError?: (error: Error) => void,
    ): ExtensionRegistrationHandle
  }
  history: {
    project(input: { source: ClientHistorySource; phase: 'classify' | 'prompt' | 'display' }): Promise<JsonValue>
    extract(input: { source: ClientHistorySource; phase?: 'classify' | 'prompt' | 'display'; extractorId: string }): Promise<JsonValue>
  }
  imports: {
    /** Commit this installation's prepared native data after the user's import action. */
    commit(sessionId: string): Promise<ExtensionImportReport>
  }
  rpc: {
    call<T extends JsonValue = JsonValue>(method: string, params?: JsonValue): Promise<T>
  }
  assets: {
    url(assetId: string): string
  }
  files: {
    url(path: string): string
  }
  backgrounds: {
    register(background: ClientBackgroundDefinition): ExtensionRegistrationHandle
    list(): RegisteredClientBackground[]
    activate(id: string): boolean
  }
}

export type ClientExtensionModule = {
  activate(context: ClientExtensionActivationContext): void | ExtensionRegistrationHandle | Promise<void | ExtensionRegistrationHandle>
}

export type ExtensionRuntimeContributions = {
  rpc?: Array<{ name: string }>
  documentTypes?: Array<{ type: string }>
  events?: Array<{
    name: string
    version: number
    visibility: Exclude<EventVisibility, 'internal'>
  }>
  renderers?: RendererContributionDefinition[]
  commands?: ClientCommandDeclaration[]
  actions?: ClientActionPlacement[]
  composerTransforms?: ClientComposerTransformContribution[]
  aiProviders?: Array<{ id: string }>
  agentToolHandlers?: Array<{ toolId: string }>
}

export type ExtensionPromptResourceKind = 'preset' | 'lore' | 'logic' | 'runtime' | 'history' | 'prompt'

export type ExtensionPromptResourceContribution = {
  id: string
  resourceKind: ExtensionPromptResourceKind
  source: string
  scriptMounts?: Array<{ scriptId: string; orderIndex?: number }>
  loreMounts?: Array<{
    resourceId?: string
    reference?: { kind: 'package'; contributionId: string } | {
      kind: 'external'
      resourceId: string
      origin?: { packageId: string; contributionId: string; target: 'global' | 'card' }
    }
    orderIndex?: number
  }>
  textUses?: Array<{
    kind: 'rule' | 'extractor'
    reference: { kind: 'package'; contributionId: string } | {
      kind: 'external'
      resourceId: string
      origin?: { packageId: string; contributionId: string; target: 'global' | 'card' }
    }
    enabled: boolean
    orderIndex?: number
  }>
  toolMounts?: import('@loom-studio/shared').ExtensionToolMount[]
}

export type ExtensionAgentToolContribution = {
  id: string
  source: string
}

export type {
  ExtensionPromptEntry,
  ExtensionPromptEntryPatch,
  ExtensionPromptProcessingContext,
  ExtensionPromptProcessingSession,
  ExtensionPromptProcessor,
} from './prompt-processing.js'
export type { ExtensionStateInitializationContext, ExtensionStateInitializer } from './state-initialization.js'
export type { ExtensionStateContentHandler } from './state-content.js'

export type ExtensionPromptAddition = {
  loreResourceIds?: string[]
  content?: Array<{
    targetAnchorId: string
    content: string
    localDepth?: number
    roleHint?: 'system' | 'developer' | 'user' | 'assistant'
    activation?: JsonObject
  }>
}

export type ExtensionPromptBuildInput = ExtensionPromptAddition & {
  presetResourceId?: string
  currentInput?: string
  activationFacts?: JsonObject
  signal?: AbortSignal
}

export type ExtensionPromptBuildResult = { messages: ChatMessage[] }

export type ExtensionTextTransformRuleContribution = {
  id: string
  source: string
}

export type ExtensionTextExtractorContribution = {
  id: string
  source: string
}

export type ExtensionCharacterContribution = {
  id: string
  name: string
  description?: string
  preview?: string
  source: string
}

export type ExtensionPackageContributions = {
  characters?: ExtensionCharacterContribution[]
  backgrounds?: ExtensionBackgroundContribution[]
  themes?: ExtensionStyleContribution[]
  styles?: ExtensionStyleContribution[]
  iconPacks?: ExtensionIconPackContribution[]
  loomScripts?: Array<{ id: string; source: string; orderIndex?: number; groupOrder?: number }>
  transformRules?: ExtensionTextTransformRuleContribution[]
  textExtractors?: ExtensionTextExtractorContribution[]
  promptResources?: ExtensionPromptResourceContribution[]
  agentTools?: ExtensionAgentToolContribution[]
  settings?: ExtensionSettingContribution[]
  connections?: import('./connections.js').ExtensionConnectionContribution[]
}

export type ExtensionModuleManifest = {
  id: string
  runtime: ExtensionModuleRuntime
  entry: string
  capabilities?: {
    'events.subscribe'?: EventCapabilityCategory[]
    'assets.publish'?: boolean
    'assets.read'?: boolean
    'ai.invoke'?: boolean
    'ai.profiles.read'?: boolean
    'ai.provider.read'?: boolean
    'ai.provider.invoke'?: boolean
    'connections.use'?: boolean
    'network.fetch'?: boolean
    'macros.provide'?: boolean
    'prompt.process'?: boolean
    'narrative.context.provide'?: boolean
    'narrative.read'?: boolean
    'narrative.write'?: boolean
    'agent.tasks'?: boolean
    'composer.submitTransform'?: boolean
    'vfs.provide'?: boolean
    'state.contribute'?: boolean
    'state.read'?: boolean
    'resources.provide'?: boolean
    'state.write'?: boolean
    'state.processContent'?: boolean
    'ui.notify'?: boolean
    [key: string]: JsonValue | undefined
  }
  contributes?: ExtensionRuntimeContributions
}

export type ExtensionDownloadSource =
  | { kind: 'git'; url: string; ref?: string }
  | { kind: 'zip'; url: string }

export type ExtensionDependency = {
  target?: 'global' | 'card'
  id: string
  version: string
  optional?: boolean
  source?: ExtensionDownloadSource
}

export type { ExtensionTimelineTarget, ExtensionTimelineExecution } from './timeline.js'

export type PackageKind = 'card' | 'preset' | 'extension'

export type PackageCharacterRoot = {
  source: string
  avatar?: string
  background?: string
  preview?: string
}

export type BundledDependencyDeclaration = {
  id: string
  version: string
  path: string
  sha256?: string
  target?: 'global' | 'card'
}

export type ExtensionManifest = {
  manifestVersion: 3
  kind?: PackageKind
  id: string
  version: string
  participation?: 'timeline'
  displayName: string
  description?: string
  icon?: string
  author?: string
  homepage?: string
  repository?: string
  distribution?: import('./resource-sources.js').ResourceDistribution
  update?: { manifestUrl: string }
  dependencies?: ExtensionDependency[]
  bundledDependencies?: BundledDependencyDeclaration[]
  character?: PackageCharacterRoot
  tags?: string[]
  engines: {
    studio: string
    loom?: string
  }
  modules?: ExtensionModuleManifest[]
  contributes?: ExtensionPackageContributions
}

export type ExtensionPackageIdentity = {
  packageId: string
  version: string
  displayName: string
  directory: string
}

export type ExtensionModuleIdentity = {
  packageId: string
  moduleId: string
  runtime: ExtensionModuleRuntime
  entry: string
}

export type ExtensionInstanceIdentity = ExtensionPackageIdentity & ExtensionModuleIdentity & {
  instanceId: string
}

export type ExtensionRegistrationHandle = {
  dispose(): void | Promise<void>
}

/** RPC context is host-owned; an extension cannot widen its identity or grants through params. */
export type ExtensionRpcHandler = (params: JsonValue | undefined, context: ExtensionRpcContext) => JsonValue | Promise<JsonValue>

/** The host supplies these provenance facts for auditing and capability checks. */
export type ExtensionRpcContext = {
  packageId: string
  moduleId: string
  instanceId: string
  clientId?: string
  correlationId?: string
  callId?: string
  parentCallId?: string
}

export type ExtensionDocumentListInput = Omit<ListDocumentsInput, 'ownerExtensionId' | 'ownerInstallationId' | 'type'> & {
  type: string
}

export type ExtensionDocumentWriteInput = Omit<
  WriteDocumentInput,
  'actor' | 'correlationId' | 'callId' | 'parentCallId' | 'meta'
> & {
  meta?: Omit<NonNullable<WriteDocumentInput['meta']>,
    'ownerExtensionId' | 'ownerInstallationId' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy' | 'tombstone'
  >
}

export type ExtensionPortablePayloadDraft = {
  fileName: string
  format: string
  mediaType: string
  schemaVersion?: number
  requirement?: {
    versionRange?: string
  }
  metadata?: JsonObject
  content: string
}

export type ExtensionPortablePayload = ExtensionPortablePayloadDraft & {
  ownerInstallationId?: string
  id: string
  artifactPayloadId: string
  packageId: string
  version: number
  createdAt: string
  updatedAt: string
}

/** Storage is namespaced to an explicit entity scope; it is not an arbitrary key-value store. */
export type ExtensionStorageScope =
  | { kind: 'global' }
  | { kind: 'card'; cardId: string }
  | { kind: 'timeline'; timelineId: string }
  | { kind: 'agent-session'; agentSessionId: string }

export const extensionStorageTokenPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function extensionStorageScopeKey(scope: ExtensionStorageScope): string {
  if (scope.kind === 'global') return 'global'
  if (scope.kind === 'card') return `card:${scope.cardId}`
  if (scope.kind === 'timeline') return `timeline:${scope.timelineId}`
  return `agent-session:${scope.agentSessionId}`
}

export function extensionConfigDocumentId(packageId: string, scope: ExtensionStorageScope, key: string, target: ExtensionInstallationTarget = { kind: 'global' }): string {
  const owner = target.kind === 'global' ? packageId : extensionInstallationId(packageId, target)
  return `extension-config:${encodeURIComponent(owner)}:${encodeURIComponent(extensionStorageScopeKey(scope))}:${encodeURIComponent(key)}`
}

export type ExtensionEntityRef =
  | { kind: 'narrative-node'; timelineId: string; nodeId: string }
  | { kind: 'agent-message'; agentSessionId: string; messageId: string }
  | { kind: 'asset'; assetId: string }
  | { kind: 'state-path'; timelineId: string; path: string }

export type ExtensionConfigEntry = {
  id: string
  packageId: string
  scope: ExtensionStorageScope
  key: string
  value: JsonValue
  version: number
  createdAt: string
  updatedAt: string
}

export type ScriptConfigEntry = Omit<ExtensionConfigEntry, 'packageId'> & { scriptDocumentId: string }
export type ClientConfigEntry = ExtensionConfigEntry | ScriptConfigEntry

export type ExtensionRecordEntry = {
  id: string
  packageId: string
  scope: ExtensionStorageScope
  recordType: string
  data: JsonValue
  bindings: ExtensionEntityRef[]
  version: number
  createdAt: string
  updatedAt: string
}

export type ExtensionMacroContext = {
  readonly timelineTarget?: Readonly<{ timelineId: string; branchId: string }>
  readonly global: JsonObject
  readonly timeline?: JsonObject
  readonly cardId?: string
  readonly presetId?: string
}

export type ExtensionMacroProvider = {
  id: string
  name: string
  resolve(context: ExtensionMacroContext): string | Promise<string>
}

/** A published default view, not a pending summary or the current append Head. */
export type NarrativeContextProjection = {
  version: string
  memory: {
    coveredThroughNodeId: string
    entries: Array<{ id: string; content: string }>
  } | null
  /** Raw starts after memory coverage (or at the root); null means no Raw. */
  rawThroughNodeId: string | null
}

export type NarrativeContextProvider = {
  id: string
  /** Read-only. Return undefined when this source is not selected for the branch. */
  resolve(context: Readonly<{ timelineId: string; branchId: string }>): Promise<NarrativeContextProjection | undefined>
  /** Publish only an already prepared result. Do not wait for an in-flight summarizer. */
  onSessionHandoff?(context: Readonly<{
    timelineId: string
    branchId: string
    agentSessionId: string
    summaryEntryId: string
    rawHeadNodeId: string | null
  }>): Promise<void>
}

export type ExtensionStateTarget =
  | { scope: 'global' }
  | { scope: 'timeline'; timelineId: string; branchId: string }

export type ExtensionStateSnapshot = {
  scopeId: string
  target: ExtensionStateTarget
  revisionId: string
  value: JsonObject
  createdAt: string
}

export type ExtensionStateMutationOperation =
  | { op: 'set'; path: string; value: JsonValue }
  | { op: 'remove'; path: string }

export type ExtensionStateMutationInput = {
  target: ExtensionStateTarget
  expectedRevisionId: string
  operations: ExtensionStateMutationOperation[]
  idempotencyKey?: string
}

export type ExtensionStateDefinitionMigration = {
  target: Extract<ExtensionStateTarget, { scope: 'timeline' }>
  expectedRevisionId: string
  expectedDefinitionVersion: number
  idempotencyKey: string
  bindings: Array<{ path: string; schema: JsonObject; value: JsonValue }>
}

export type ExtensionStateMutationResult = {
  snapshot: ExtensionStateSnapshot
  changesetId: string
}

export type ExtensionStateChangeEvent = {
  target: ExtensionStateTarget
  revisionId: string
  changesetId: string
  paths: string[]
}

export type ExtensionStateSubscription = {
  target?: ExtensionStateTarget
  /** Notify when a changed path equals, contains, or is contained by a watched path. The empty path watches the root. */
  paths?: readonly string[]
  signal?: AbortSignal
}

export type ExtensionActivationContext = {
  /** Independent Scripts expose their owner-isolated Config API here. */
  configs?: ClientExtensionActivationContext['configs']
  /** Loom Script configuration captured at explicit activation/refresh; absent for ordinary extensions. */
  readonly scriptSettings?: Readonly<Record<string, string | number | boolean>>
  /** @experimental Archive record participation may evolve during Beta. */
  archives: { registerRecords(adapter: import('./narrative-work.js').ExtensionRecordArchive): ExtensionRegistrationHandle }
  narrative: {
    /** Reads require timeline.run and are bound to its target. */
    read(input: import('./narrative-work.js').ExtensionNarrativeRead): Promise<import('./narrative-work.js').ExtensionNarrativeSnapshot>
    validate(source: import('./narrative-work.js').ExtensionNarrativeSource): Promise<boolean>
    subscribe(handler: (event: import('./narrative-work.js').ExtensionNarrativeActivity) => void | Promise<void>): ExtensionRegistrationHandle
    /** Direct optimistic edit of a node inside timeline.run; requires narrative.write. */
    editNode(input: import('./narrative-work.js').ExtensionNarrativeEditInput): Promise<import('./narrative-work.js').ExtensionNarrativeEditResult>
    /** Appends a candidate Swipe to the latest active round inside timeline.run; requires narrative.write. */
    appendSwipe(input: import('./narrative-work.js').ExtensionNarrativeAppendSwipeInput): Promise<import('./narrative-work.js').ExtensionNarrativeAppendSwipeResult>
  }
  agentTasks: {
    create(input: ExtensionAgentTaskCreate): Promise<{ sessionId: string }>
    invoke(input: ExtensionAgentTaskInvoke): Promise<ExtensionAgentTaskResult>
    read(sessionId: string): Promise<ExtensionAgentTaskSnapshot>
    /** Cursor-based progress subscription; snapshot remains authoritative after replay expiry. */
    subscribe(input: { sessionId: string; cursor?: number }): Promise<ExtensionAgentTaskProgress>
    acknowledge(sessionId: string): Promise<void>
    cancel(sessionId: string): Promise<void>
    dispose(sessionId: string): Promise<void>
  }
  /** @experimental Read-only VFS provider hook may evolve during Beta. */
  vfs: { register(provider: import('./narrative-work.js').ExtensionReadonlyFiles): ExtensionRegistrationHandle }

  timeline: {
    list(): Promise<import('./timeline.js').ExtensionTimelineTarget[]>
    subscribe(listener: () => void | Promise<void>): { dispose(): void }
    run<T>(target: import('./timeline.js').ExtensionTimelineTarget, work: (execution: import('./timeline.js').ExtensionTimelineExecution) => Promise<T>): Promise<T>
  }
  extension: {
    packageId: string
    moduleId: string
    instanceId: string
    runtime: 'server'
    version: string
    displayName: string
    directory: string
  }
  tokens: TextTokenCounter
  logger: ExtensionLogWriter
  logs: ExtensionLogAccess
  permissions: {
    /** @experimental Internal event bus access may evolve during Beta. */
  events: {
      subscribe: readonly EventCapabilityCategory[]
    }
    assets: readonly ExtensionAssetCapability[]
  }
  rpc: {
    register(name: string, handler: ExtensionRpcHandler): ExtensionRegistrationHandle
    call<T = JsonValue>(method: string, params?: JsonValue, options?: { scope?: 'installation' | 'global' }): Promise<T>
  }
  /** @experimental Internal event bus access may evolve during Beta. */
  events: {
    define<TPayload extends JsonValue = JsonValue>(definition: ExtensionEventDefinition<TPayload>): ExtensionRegistrationHandle
    emit(name: string, payload: JsonValue): StudioEvent
    subscribe(patterns: string[], handler: (event: StudioEvent) => void | Promise<void>): ExtensionRegistrationHandle
  }
  ai: {
    registerProvider(registration: AiGatewayProviderRegistration): AiGatewayProviderRegistrationHandle
    /** Register an extension-provided LLM Chat Provider descriptor (`official.*` IDs are protected). */
    registerChatProvider?(descriptor: ChatProviderDescriptor): ChatProviderRegistrationHandle
    listProviders(): RegisteredAiGatewayProvider[]
    /** Safe Provider Profile metadata; requires ai.profiles.read. */
    listProviderProfiles(): Promise<ExtensionProviderProfileSummary[]>
    /** Same-origin GET with a Host-injected Provider credential; requires ai.provider.read. */
    getProviderJson(input: ExtensionProviderJsonRequest): Promise<ExtensionProviderJsonResponse>
    /** Same-origin GET or POST against a Provider Profile origin; GET requires ai.provider.read or ai.provider.invoke, POST requires ai.provider.invoke. */
    requestProviderEndpoint(input: ExtensionProviderEndpointRequest): Promise<ExtensionProviderEndpointResponse>
    invoke(input: Omit<AiGatewayInvokeInput, 'caller'>): Promise<AiGatewayInvokeResult>
    invokeModel(input: {
      model: { providerProfileId: string; modelId: string }
      messages: ChatMessage[]
      providerOptions?: JsonObject
      delivery?: 'complete' | 'stream'
      signal?: AbortSignal
      onEvent?: (event: import('@loom-studio/ai-gateway').AiGatewayEvent) => void
    }): Promise<import('@loom-studio/ai-gateway').AiGatewayResult>
  }
  prompt: {
    registerProcessor(processor: import('./prompt-processing.js').ExtensionPromptProcessor): ExtensionRegistrationHandle
    build(input: ExtensionPromptBuildInput): Promise<ExtensionPromptBuildResult>
  }
  macros: {
    register(provider: ExtensionMacroProvider): ExtensionRegistrationHandle
  }
  narrativeContext: {
    register(provider: NarrativeContextProvider): ExtensionRegistrationHandle
  }
  resourceSources: {
    credentials: {
      get(name: string): Promise<Record<string, string> | undefined>
      set(name: string, values: Record<string, string>): Promise<void>
      remove(name: string): Promise<void>
    }
    register(adapter: import('./resource-sources.js').ResourceSourceAdapter): ExtensionRegistrationHandle
  }
  state: {
    /** Requires active timeline.run scope and ownership of accepted bindings. Definitions are shared by all branches. */
    definitions(target: Extract<ExtensionStateTarget, { scope: 'timeline' }>): Promise<{ version: number; bindings: Array<{ path: string; schema: JsonObject; installationId?: string }> }>
    migrate(input: ExtensionStateDefinitionMigration): Promise<ExtensionStateMutationResult>
    contribute(contribution: StateContribution, options?: {
      initialize?: import('./state-initialization.js').ExtensionStateInitializer
    }): ExtensionRegistrationHandle
    registerContentHandler(handler: import('./state-content.js').ExtensionStateContentHandler): ExtensionRegistrationHandle
    read(target: ExtensionStateTarget): Promise<ExtensionStateSnapshot>
    write(input: ExtensionStateMutationInput): Promise<ExtensionStateMutationResult>
    subscribe(input: ExtensionStateSubscription, handler: (event: ExtensionStateChangeEvent) => void | Promise<void>): ExtensionRegistrationHandle
  }
  agentTools: {
    register(toolId: string, handler: ExtensionAgentToolHandler): ExtensionRegistrationHandle
  }
  /** @experimental Direct document store access may evolve during Beta. */
  documents: {
    get<T = JsonValue>(id: string): Promise<DocumentRecord<T> | null>
    list(query: ExtensionDocumentListInput): Promise<DocumentRecord[]>
    write(input: ExtensionDocumentWriteInput): Promise<WriteDocumentResult>
    delete(id: string, options?: { reason?: string }): Promise<WriteDocumentResult>
  }
  portablePayloads: {
    publish(input: { artifactPayloadId?: string; payload: ExtensionPortablePayloadDraft }): Promise<ExtensionPortablePayload>
    listOwn(): Promise<ExtensionPortablePayload[]>
    readOwn(payloadId: string): Promise<ExtensionPortablePayload>
    updateOwn(input: { payloadId: string; payload: ExtensionPortablePayloadDraft }): Promise<ExtensionPortablePayload>
    deleteOwn(input: { payloadId: string }): Promise<void>
    replaceOwnCardBindings(input: { cardId: string; payloadIds: string[] }): Promise<{ cardVersion: number }>
  }
  storage: {
    /** Server-only persistent file directory, scoped by the host to this installation. */
    files?: { directory(): Promise<string> }
    configs: {
      list(input?: { scope?: ExtensionStorageScope }): Promise<ExtensionConfigEntry[]>
      get(input: { scope: ExtensionStorageScope; key: string }): Promise<ExtensionConfigEntry | null>
      upsert(input: {
        scope: ExtensionStorageScope
        key: string
        value: JsonValue
      }): Promise<ExtensionConfigEntry>
      delete(input: { scope: ExtensionStorageScope; key: string }): Promise<void>
    }
    records: {
      list(input?: {
        scope?: ExtensionStorageScope
        recordType?: string
        binding?: ExtensionEntityRef
      }): Promise<ExtensionRecordEntry[]>
      get(recordId: string): Promise<ExtensionRecordEntry | null>
      create(input: {
        scope: ExtensionStorageScope
        recordType: string
        data: JsonValue
        bindings?: ExtensionEntityRef[]
      }): Promise<ExtensionRecordEntry>
      update(input: {
        recordId: string
        scope: ExtensionStorageScope
        recordType: string
        data: JsonValue
        bindings?: ExtensionEntityRef[]
      }): Promise<ExtensionRecordEntry>
      delete(input: { recordId: string }): Promise<void>
    }
  }
  assets: {
    publish(input: {
      bytes: Uint8Array
      kind: string
      label?: string
      mediaType?: string
      width?: number
      height?: number
    }): Promise<ExtensionMediaAsset>
    read(assetId: string, options?: { maxBytes?: number }): Promise<{
      asset: ExtensionMediaAsset
      bytes: Uint8Array
    }>
    materialize(assetId: string, options?: { fileExtension?: string; maxBytes?: number }): Promise<{
      asset: ExtensionMediaAsset
      path: string
    }>
  }
  connections: {
    list(connectionId?: string): Promise<import('./connections.js').ExtensionConnectionProfileSummary[]>
    use<T>(
      input: { connectionId: string; profileId?: string },
      operation: (session: import('./connections.js').ExtensionConnectionActiveSession) => Promise<T>,
    ): Promise<T>
  }
  network: {
    fetch(input: string | URL, init?: RequestInit): Promise<Response>
  }
  services: {
    provide<TService = unknown>(serviceId: string, implementation: TService): ExtensionRegistrationHandle
    get<TService = unknown>(serviceId: string): TService | undefined
    require<TService = unknown>(serviceId: string): TService
  }
  diagnostics: {
    report(input: Omit<DiagnosticInput, 'packageId' | 'moduleId' | 'extensionId' | 'source'> & { source?: string }): void
  }
  lifecycle: {
    signal: AbortSignal
    onDispose(callback: () => void | Promise<void>): void
  }
}

export type ExtensionAgentToolHandlerInput = {
  arguments?: JsonObject
  rawInput?: string
  transport?: 'native-function' | 'provider-custom' | 'content'
}

export type ExtensionAgentToolHandlerContext = {
  signal: AbortSignal
  /** Host-generated identity for this invocation, never supplied by the model. */
  invocationId: string
  /** Authorized Narrative target for this Turn; absent for unbound Sessions. */
  narrativeTarget?: Readonly<{ scope: 'timeline'; timelineId: string; branchId: string }>
  /** Immutable origin for generated artifacts; not a live Narrative write cursor. */
  readonly narrativeSource?: Readonly<{
    timelineId: string
    branchId: string
    nodeId?: string
    groupId?: string
    candidateId?: string
    generation?: number
  }>
}

export type ExtensionAgentToolHandler = (
  input: ExtensionAgentToolHandlerInput,
  context: ExtensionAgentToolHandlerContext,
) => JsonValue | Promise<JsonValue>

export type ServerExtensionModule = {
  activate(ctx: ExtensionActivationContext): void | Promise<void>
}

export function defineServerExtension(module: ServerExtensionModule): ServerExtensionModule {
  return module
}

export { createScriptConfigClient } from './script-config-client.js'
