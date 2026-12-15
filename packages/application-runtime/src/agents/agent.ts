import type { DocumentStore } from '@loom-studio/kernel/document-store'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { readDocument } from '../foundation/document-store.js'
import type {
  ProviderModelSelection,
  ProviderProfileContent,
} from '../types.js'

export function assertNonEmpty(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${label} cannot be empty`)
  }
}

export async function assertProviderModelExists(documents: DocumentStore, model: ProviderModelSelection): Promise<void> {
  const profile = await readDocument<ProviderProfileContent>(documents, model.providerProfileId, applicationDocumentTypes.providerProfile)
  if (!profile.content.enabledModelIds.includes(model.modelId)) {
    throw new Error(`Provider model is not enabled: ${model.modelId}`)
  }
}

export const DEFAULT_MODEL_CONFIG_ID = 'default-model-config'

export async function resolveDefaultProviderModel(documents: DocumentStore): Promise<ProviderModelSelection | undefined> {
  const doc = await documents.get(DEFAULT_MODEL_CONFIG_ID)
  if (!doc || doc.type !== applicationDocumentTypes.defaultModelConfig) return undefined
  const content = doc.content as { model?: ProviderModelSelection } | null
  const model = content?.model
  if (!model || typeof model.providerProfileId !== 'string' || typeof model.modelId !== 'string') return undefined
  try {
    await assertProviderModelExists(documents, model)
    return model
  } catch {
    return undefined
  }
}
