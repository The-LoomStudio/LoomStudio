import { officialChatProviderIds } from '../provider-settings/model/chat-provider.js'
import { t as translate } from '../../shared/i18n/index.js'
import { formatEntityReference, type EntityReference } from '@loom-studio/shared'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { cardMediaUrl } from '../../shared/lib/card-media.js'

export type EntityReferenceView = { title: string; uri?: string; avatarUrl?: string; note?: string }

export async function loadEntityReference(api: StudioApi, reference: EntityReference): Promise<EntityReferenceView> {
  const { id, type } = reference
  if (type === 'card') {
    const { card } = await api.cards.get(id)
    return { title: card.name, uri: formatEntityReference({ kind: 'entity', type, id: card.id }), avatarUrl: cardMediaUrl(card.id, 'avatar', card.media?.avatarAssetId, card.version, card.updatedAt) }
  }
  if (type === 'timeline') {
    const { timeline } = await api.narratives.get(id)
    return { title: timeline.title ?? translate('narrative.reference.timeline'), uri: formatEntityReference({ ...reference, id: timeline.id }) }
  }
  if (type === 'session') {
    const { session } = await api.agentSessions.get(id)
    return { title: session.title ?? translate('narrative.reference.agentSession'), uri: formatEntityReference(reference) }
  }
  if (type === 'run') return { title: translate('narrative.reference.run'), uri: formatEntityReference(reference), note: translate('narrative.reference.availableRun') }
  if (type === 'resource') {
    const { resource } = await api.promptResources.get(id)
    const target = { kind: 'entity' as const, type, id: resource.id, nodeId: resource.rootNode.id }
    return { title: resource.rootNode.label, uri: formatEntityReference(target) }
  }
  if (type === 'extension') {
    const extension = (await api.extensions.list()).items.find(item => item.packageId === id)
    if (!extension) throw new Error(translate('narrative.reference.extensionMissing'))
    return { title: extension.displayName, uri: formatEntityReference(reference) }
  }
  // No direct provider lookup is exposed; do not claim a missing first-page entry was deleted.
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    const result = await api.providerProfiles.list({ cursor, limit: 100 })
    const provider = result.providerProfiles.find(item => item.id === id)
    if (provider) return officialChatProviderIds.has(provider.providerExtensionId)
      ? { title: provider.displayName, uri: formatEntityReference(reference) }
      : { title: provider.displayName, note: translate('observation.providerDirectUnavailable') }
    if (!result.nextCursor) throw new Error(translate('narrative.reference.providerMissing'))
    cursor = result.nextCursor
  }
  throw new Error(translate('narrative.reference.providerLimit'))
}
