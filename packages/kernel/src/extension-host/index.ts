export type { ExtensionObservationContext } from './types.js'
export type { ExtensionRpcHandler } from '@loom-studio/extension-sdk'
export type {
  EventCapabilityCategory,
  ExtensionAgentToolContribution,
  ExtensionAssetCapability,
  ExtensionEntityRef,
  ExtensionManifest,
  ExtensionInstallationTarget,
  ExtensionDownloadSource,
  ExtensionModuleManifest,
  ExtensionPromptResourceContribution,
  ExtensionTextExtractorContribution,
  ExtensionTextTransformRuleContribution,
  ExtensionStorageScope,
} from '@loom-studio/extension-sdk'

export type {
  ExtensionEventRegistration,
  ExtensionHost,
  ExtensionHostLogger,
  ExtensionHostOptions,
  ExtensionInstanceState,
  ExtensionModuleCapabilityGrants,
  ExtensionModuleKind,
  ExtensionModuleSummary,
  ExtensionRpcContext,
  ExtensionRpcRegistration,
  ExtensionState,
} from './types.js'

export { parseExtensionManifest } from './manifest.js'
export { createExtensionHost, sortByManifestDependencies } from './host.js'
