import type {
  Card,
  ContextAssetNode,
  ListExtensionInstallationsResult,
  LoreMount,
  PresetToolMount,
  PromptResource,
} from '../../../entities/index.js'
import studioLogoUrl from '../../../shared/assets/logo.svg'
import { presetIconUrl } from '../../../shared/ui/extension-icon/extension-icon.js'
import { normalizeSearchText } from '../../../shared/lib/text.js'
import { scoreResourceFrecency, type ResourceFrecencyEntry } from './resource-frecency-store.js'

export type QuickSwitchKind = 'lore' | 'preset'

export type QuickSwitchContext = {
  kind: QuickSwitchKind
  currentResourceId?: string
}

export type QuickSwitchFilterId = 'all' | 'current' | 'global' | 'unbound' | 'personal' | 'external'

export type QuickSwitchFilterOption = {
  id: QuickSwitchFilterId
  label: string
}

export type QuickSwitchStatusBadge = {
  label: string
  tone: 'current' | 'card' | 'global'
}

export type QuickSwitchIconKind = 'current-card' | 'global' | 'extension' | 'official' | 'personal' | 'model'

export type QuickSwitchResourceItem = {
  id: string
  kind: QuickSwitchKind
  resource: PromptResource
  label: string
  isCurrent: boolean
  iconKind: QuickSwitchIconKind
  iconUrl?: string
  modelId?: string
  statusBadges: QuickSwitchStatusBadge[]
  meta?: string
  secondaryMeta?: string
  isCurrentCardBound?: boolean
  isGlobalBound?: boolean
  isReadonlyGlobal?: boolean
  frecencyScore: number
}

type ExtensionIdentityLike = {
  packageId: string
  displayName: string
  iconUrl?: string
  version?: string
  fileRevision?: string
  target?: { kind: 'global' } | { kind: 'card'; cardId: string }
  archiveDigest?: string
}

function countLoreEntries(root: ContextAssetNode): number {
  let count = 0
  const visit = (node: ContextAssetNode) => {
    if (node.kind === 'entry' || node.kind === 'script') count += 1
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return count
}

function matchRank(label: string, metaText: string, normalizedQuery: string): number {
  if (!normalizedQuery) return 0
  const normLabel = normalizeSearchText(label)
  if (normLabel === normalizedQuery) return 4
  if (normLabel.startsWith(normalizedQuery)) return 3
  if (normLabel.includes(normalizedQuery)) return 2
  if (normalizeSearchText(metaText).includes(normalizedQuery)) return 1
  return -1
}

export function getQuickSwitchFilters(
  kind: QuickSwitchKind,
  hasCurrentCard: boolean,
): QuickSwitchFilterOption[] {
  if (kind === 'lore') {
    return [
      { id: 'all', label: '全部' },
      ...(hasCurrentCard ? [{ id: 'current' as const, label: '当前角色' }] : []),
      { id: 'global', label: '全局' },
      { id: 'unbound', label: '未绑定' },
      { id: 'external', label: '扩展与官方' },
    ]
  }
  return [
    { id: 'all', label: '全部' },
    { id: 'personal', label: '我的预设' },
    { id: 'external', label: '扩展与官方' },
  ]
}

export function buildQuickSwitchItems(input: {
  kind: QuickSwitchKind
  currentResourceId?: string
  query: string
  filter: QuickSwitchFilterId
  resources: PromptResource[]
  loreMounts?: LoreMount[]
  toolMounts?: PresetToolMount[]
  currentCard?: Card
  extensionInstallations?: ListExtensionInstallationsResult['installations']
  extensionIdentities?: readonly ExtensionIdentityLike[]
  defaultModel?: { providerProfileId: string; modelId: string } | null
  frecencyMap?: Record<string, ResourceFrecencyEntry>
}): {
  recent: QuickSwitchResourceItem[]
  items: QuickSwitchResourceItem[]
  bindableItems: QuickSwitchResourceItem[]
} {
  const now = Date.now()
  const normalizedQuery = normalizeSearchText(input.query)
  const identities = input.extensionIdentities ?? []
  const cardResourceIds = new Set(input.currentCard?.promptResourceIds ?? [])
  const globalMountIds = new Set(
    (input.loreMounts ?? [])
      .filter(mount => mount.source.id === 'global')
      .map(mount => mount.loreResourceId),
  )
  const globalInstallationIds = new Set(
    (input.extensionInstallations ?? [])
      .filter(inst => inst.target.kind === 'global')
      .map(inst => inst.id),
  )

  const candidates = input.resources.filter(resource => resource.resourceKind === input.kind)

  type ScoredItem = { item: QuickSwitchResourceItem; rank: number; activeTier: number }
  const scored: ScoredItem[] = []

  for (const resource of candidates) {
    const label = resource.rootNode?.label?.trim() || '未命名资源'
    const origin = resource.origin
    const isBuiltin = origin?.kind === 'builtin'
    const isExtension = origin?.kind === 'extension-package'
    const isExternal = isBuiltin || isExtension
    const isGlobalInstallation = Boolean(
      isExtension && origin.installationId && globalInstallationIds.has(origin.installationId),
    )
    const identity = isExtension
      ? identities.find(item => item.packageId === origin.packageId)
      : undefined
    const friendlyExtensionName = identity?.displayName || (isExtension ? origin.packageId : undefined)
    const isCurrent = resource.id === input.currentResourceId

    if (input.kind === 'lore') {
      const isGlobal = globalMountIds.has(resource.id) || isGlobalInstallation || isBuiltin
      const isCurrentCard = cardResourceIds.has(resource.id)
      const isUnbound = !isGlobal && !isCurrentCard

      if (input.filter === 'unbound' && !isUnbound) continue
      if (input.filter === 'external' && !isExternal) continue

      const statusBadges: QuickSwitchStatusBadge[] = []
      if (isCurrent) statusBadges.push({ label: '当前', tone: 'current' })
      if (isCurrentCard) statusBadges.push({ label: '当前角色', tone: 'card' })
      if (isGlobal) statusBadges.push({ label: '全局', tone: 'global' })

      const sourceLabel = isBuiltin ? 'Loom Studio' : friendlyExtensionName
      const entryCount = countLoreEntries(resource.rootNode)
      const meta = [`${entryCount} 个条目`, sourceLabel].filter(Boolean).join(' · ')
      const searchCorpus = `${statusBadges.map(b => b.label).join(' ')} ${sourceLabel ?? ''} ${isExtension ? origin.packageId : ''} ${meta}`
      const rank = matchRank(label, searchCorpus, normalizedQuery)
      if (rank < 0) continue

      const iconUrl = isBuiltin
        ? studioLogoUrl
        : isExtension
          ? (presetIconUrl(resource, identities) ?? identity?.iconUrl)
          : undefined
      const iconKind: QuickSwitchIconKind = isCurrentCard
        ? 'current-card'
        : isBuiltin
          ? 'official'
          : isExtension
            ? 'extension'
            : isGlobal
              ? 'global'
              : 'personal'

      const activeTier = isCurrentCard ? 2 : isGlobal ? 1 : 0

      scored.push({
        rank,
        activeTier,
        item: {
          id: resource.id,
          kind: 'lore',
          resource,
          label,
          isCurrent,
          iconKind,
          iconUrl: isCurrentCard ? undefined : iconUrl,
          statusBadges,
          meta,
          isCurrentCardBound: isCurrentCard,
          isGlobalBound: isGlobal,
          isReadonlyGlobal: isBuiltin || isGlobalInstallation,
          frecencyScore: scoreResourceFrecency(input.frecencyMap?.[resource.id], now),
        },
      })
    } else {
      if (input.filter === 'personal' && isExternal) continue
      if (input.filter === 'external' && !isExternal) continue

      const statusBadges: QuickSwitchStatusBadge[] = []
      if (isCurrent) statusBadges.push({ label: '当前', tone: 'current' })

      const sourceLabel = isBuiltin ? 'Loom Studio' : friendlyExtensionName ?? '我的预设'
      const effectiveModelId = resource.model?.modelId ?? input.defaultModel?.modelId
      const modelText = resource.model?.modelId
        ?? (input.defaultModel ? `跟随默认 · ${input.defaultModel.modelId}` : '未绑定模型')
      const toolCount = (input.toolMounts ?? []).filter(
        mount => mount.presetResourceId === resource.id && mount.defaultEnabled !== false,
      ).length
      const secondaryMeta = [toolCount > 0 ? `${toolCount} 个工具` : undefined, sourceLabel]
        .filter(Boolean)
        .join(' · ')
      const meta = [modelText, secondaryMeta].filter(Boolean).join(' · ')
      const searchCorpus = `${sourceLabel} ${isExtension ? origin.packageId : ''} ${meta}`
      const rank = matchRank(label, searchCorpus, normalizedQuery)
      if (rank < 0) continue

      const iconUrl = isBuiltin
        ? studioLogoUrl
        : (presetIconUrl(resource, identities) ?? identity?.iconUrl)
      const iconKind: QuickSwitchIconKind = isBuiltin
        ? 'official'
        : isExtension
          ? 'extension'
          : effectiveModelId
            ? 'model'
            : 'personal'

      const activeTier = !isExternal ? 1 : 0

      scored.push({
        rank,
        activeTier,
        item: {
          id: resource.id,
          kind: 'preset',
          resource,
          label,
          isCurrent,
          iconKind,
          iconUrl,
          modelId: !isExternal ? effectiveModelId : undefined,
          statusBadges,
          meta,
          secondaryMeta: secondaryMeta || undefined,
          frecencyScore: scoreResourceFrecency(input.frecencyMap?.[resource.id], now),
        },
      })
    }
  }

  scored.sort((a, b) => {
    if (normalizedQuery) {
      if (b.rank !== a.rank) return b.rank - a.rank
      if (b.item.frecencyScore !== a.item.frecencyScore) return b.item.frecencyScore - a.item.frecencyScore
      if (b.activeTier !== a.activeTier) return b.activeTier - a.activeTier
      return a.item.label.localeCompare(b.item.label)
    }
    if (a.item.isCurrent !== b.item.isCurrent) return a.item.isCurrent ? -1 : 1
    if (b.item.frecencyScore !== a.item.frecencyScore) return b.item.frecencyScore - a.item.frecencyScore
    if (b.activeTier !== a.activeTier) return b.activeTier - a.activeTier
    return a.item.label.localeCompare(b.item.label)
  })

  const allItems = scored.map(entry => entry.item)

  if (input.kind === 'lore' && input.filter === 'current') {
    return {
      recent: [],
      items: allItems.filter(item => item.isCurrentCardBound),
      bindableItems: allItems.filter(item => !item.isCurrentCardBound),
    }
  }
  if (input.kind === 'lore' && input.filter === 'global') {
    return {
      recent: [],
      items: allItems.filter(item => item.isGlobalBound),
      bindableItems: allItems.filter(item => !item.isGlobalBound),
    }
  }

  if (!normalizedQuery && input.filter === 'all') {
    const recent = allItems
      .filter(item => item.frecencyScore > 0 && !item.isCurrent)
      .slice(0, 4)
    const recentIds = new Set(recent.map(item => item.id))
    const currentItem = allItems.find(item => item.isCurrent)
    const recentWithCurrent = currentItem ? [currentItem, ...recent] : recent
    const remaining = allItems.filter(item => !recentIds.has(item.id) && !item.isCurrent)
    if (recentWithCurrent.length > 0) {
      return { recent: recentWithCurrent, items: remaining, bindableItems: [] }
    }
  }

  return { recent: [], items: allItems, bindableItems: [] }
}
