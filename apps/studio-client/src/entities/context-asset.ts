import type { JsonObject } from './common.js'
import type { StudioRpcOutputs } from '../shared/api/trpc-client.js'
export type ContextAssetNode = {
  avatarUrl?: string
  body?: string
  category?: 'preset' | 'lore' | 'logic' | 'runtime' | 'history' | (string & {})
  children?: ContextAssetNode[]
  configRows?: Array<{ label: string; value: string }>
  enabled?: boolean
  extra?: JsonObject
  id: string
  isSection?: boolean
  kind: 'module' | 'folder' | 'entry' | 'script' | 'virtual' | 'slot' | 'message' | (string & {})
  label: string
  meta?: string
  readOnly?: boolean
  skeletonPatch?: {
    items?: PromptCompositionItem[]
    zones?: Array<{
      id: string
      parentId: string | null
      displayName: string
      band: 'stable-prefix' | 'narrative' | 'lower-context' | 'current-turn' | 'fresh-tail'
      orderIndex: number
      accepts?: Array<'preset' | 'lore' | 'narrativeChat' | 'narrativeHistory' | 'sessionHistory' | 'runtime'>
      renderHint?: {
        providerRoleHint?: 'system' | 'assistant' | 'user'
        wrapper?: 'section' | 'message'
      }
    }>
  }
  slotRanks?: ProjectionSlotRank[]
  projection?: {
    entryOrder?: number
    lifecycle?: string
    order?: string
    reason?: string
    slotKey?: string
    slotOrder?: number
    sourceKind?: 'actual' | 'virtual'
    zoneId: string
  }
  capabilities?: PromptCompositionCapabilities
}

export type ProjectionSlotRank = {
  zoneId: string
  slotKey: string
  rankKey: string
}

export type PromptCompositionCapabilities = {
  activation?: PromptActivationCapability
  lifecycle?: { lifecycle: string }
  targetAnchorId?: string
  localDepth?: number
  roleHint?: PromptProviderRole
  projection?: {
    entryOrderHint?: number
    bindingId?: string
    zoneId: string
    order?: string
    reason?: string
    slotKey?: string
    slotOrderHint?: number
    sourceKind?: 'actual' | 'virtual'
  }
}

type PromptProviderRole = 'system' | 'assistant' | 'user'

type PromptCompositionItemBase = {
  id: string
  orderIndex: number
  displayName: string
  activation?: unknown
  renderHint?: {
    providerRoleHint?: PromptProviderRole
    wrapper?: 'section' | 'message'
  }
}

export type PromptCompositionZone = PromptCompositionItemBase & {
  kind: 'zone'
  parentId: string | null
  band: 'stable-prefix' | 'narrative' | 'lower-context' | 'current-turn' | 'fresh-tail'
  accepts?: Array<'preset' | 'lore' | 'narrativeChat' | 'narrativeHistory' | 'sessionHistory' | 'runtime'>
}

type PromptCompositionSlot = PromptCompositionItemBase & {
  kind: 'slot'
  bindingId: string
  zoneId?: string
  messageMode?: 'context' | 'native'
  slotKey?: string
}

export type PromptCompositionEntry = PromptCompositionItemBase & {
  kind: 'entry'
  source:
    | { kind: 'preset'; nodeId: string }
    | { kind: 'binding'; bindingId: string }
}

export type PromptMessageBlock = PromptCompositionItemBase & {
  kind: 'message'
  role: PromptProviderRole
  items: Array<PromptCompositionZone | PromptCompositionSlot | PromptCompositionEntry>
}

export type PromptCompositionItem = PromptMessageBlock | PromptCompositionZone | PromptCompositionSlot | PromptCompositionEntry

export type PromptActivationCapability = NonNullable<NonNullable<StudioRpcOutputs['application']['getPromptResource']['resource']['rootNode']['capabilities']>['activation']>
