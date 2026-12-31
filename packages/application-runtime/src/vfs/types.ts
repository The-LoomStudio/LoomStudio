export type VfsEntry = {
  path: string
  kind: 'directory' | 'file'
  content?: string
  state?: 'injected' | 'not-triggered' | 'agent-only' | 'current' | 'disabled' | 'locked'
  binding?: VfsBinding
}

export type VfsBinding =
  | { kind: 'session-attachment'; assetId: string }
  | { kind: 'workspace'; entryId: string; revisionId: string }
  | { kind: 'prompt-resource'; resourceId: string; nodeId: string; version: number; field: 'body' | 'metadata' | 'resource-config' }
  | { kind: 'session-macros'; timelineId: string; presetId: string; version: number; cardVersion: number }
  | { kind: 'state'; target: VfsStateTarget; revisionId: string; pointer: string }
  | { kind: 'script'; documentId: string; version: number; blobId: string; mountId: string }
  | { kind: 'narrative'; nodeId: string; timelineId: string; branchId: string; raw: string }

export type VfsStateTarget = { scope: 'global' } | { scope: 'timeline'; timelineId: string; branchId: string }

export type VfsReadObservation = {
  path: string
  startLine: number
  endLine: number
  totalLines: number
  binding?: VfsBinding
}

export type VfsGlobalCatalogEntry = {
  id: string
  resourceKind?: 'preset' | 'lore'
  label?: string
  owners: string[]
  cards?: Array<{ cardId: string; cardName: string }>
}

export type VfsResourceMetaPreview = {
  scope: 'mounted' | 'library' | 'card'
  resourceKind?: 'preset' | 'lore'
  origin?: string
  referencedByCards?: string[]
  destinationPath?: string
}

export type VfsAuthorSummaryPreview = {
  mountedCount: number
  libraryPresetCount: number
  libraryLoreCount: number
  cardCount: number
  cardResourceCount: number
}

export type VfsMutationPreview = {
  authorScope?: 'mounted' | 'global'
  action: 'replace' | 'patch' | 'move' | 'delete' | 'create' | 'copy' | 'author-mode'
  path: string
  kind: 'prompt-resource' | 'state' | 'narrative' | 'workspace'
  before: string
  after: string
  target?: VfsStateTarget
  pointer?: string
  resourceMeta?: VfsResourceMetaPreview
  authorSummary?: VfsAuthorSummaryPreview
}

export type VfsMutationDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason?: string }

export type VfsApprovalControl = {
  waitForUser<T>(operation: () => Promise<T>): Promise<T>
}
