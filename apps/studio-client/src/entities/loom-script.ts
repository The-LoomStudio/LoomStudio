import type { LoomScriptOwner, LoomScriptContributionDefinition, LoomScriptSettingDefinition, LoomScriptSettings, RendererUsages, TextRuleUsages } from '@loom-studio/shared/loom-scripts'
export type { LoomScriptOwner, LoomScriptMount } from '@loom-studio/shared/loom-scripts'

export type LoomScript = {
  id: string
  version: number
  owner: LoomScriptOwner
  formatVersion: 1
  metadataId: string
  scriptVersion: string
  name: string
  runtime: import('@loom-studio/shared/loom-scripts').LoomScriptRuntime
  requires?: string[]
  settings?: LoomScriptSettingDefinition[]
  tags?: string[]
  textResourceIds?: Record<string, string>
  contributions: LoomScriptContributionDefinition[]
  requestedCapabilities: string[]
  source: { blobId: string; mediaType: 'text/javascript' | 'text/markdown'; fileName: string }
  sourceDigest: string
  createdAt: string
  updatedAt: string
}

export type ResolvedLoomScriptRendererMount = {
  mountId: string
  mountVersion?: number
  settings?: LoomScriptSettings
  ruleUsage?: TextRuleUsages
  rendererUsage?: RendererUsages
  target?: import('@loom-studio/shared/loom-scripts').LoomScriptMountTarget
  enabled: boolean
  orderIndex: number
  grantedCapabilities: string[]
  script: Pick<LoomScript, 'id' | 'version' | 'name' | 'metadataId' | 'scriptVersion' | 'requestedCapabilities' | 'contributions' | 'runtime' | 'requires'>
  source: string
}

export type UnavailableLoomScriptMount = {
  mountId: string
  scriptDocumentId: string
  enabled: boolean
  available: false
  severity: 'warning'
  reason: 'script-missing' | 'installation-missing'
  message: string
}
