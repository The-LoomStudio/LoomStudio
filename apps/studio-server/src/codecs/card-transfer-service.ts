import type { createApplicationRuntime } from '@loom-studio/application-runtime'
import type { AssetStore } from '@loom-studio/kernel/asset-store'
import type { createExtensionImportConversions } from '../extensions/import-conversion.js'
import type { createStudioHttpServer } from '../http/http-server.js'
import {
  createPolyglotCardPng,
  defaultCardPng,
  encodeCardBundlePng,
  stripPngTextMetadata,
  isPng,
  readPngImageBytes,
} from './card-png.js'
import {
  decodeUnifiedCardPackageBytes,
  decodeUnifiedCardPackageV3,
  encodeUnifiedCardPackageZip,
  inspectUnifiedPackageV3,
  type UnifiedCardPackageInput,
  type CardBundleMedia,
} from './unified-package-v3.js'

type Dependencies = {
  applicationRuntime: ReturnType<typeof createApplicationRuntime>
  assets?: AssetStore
  importConversions: ReturnType<typeof createExtensionImportConversions>
}

export function createCardTransferService({ applicationRuntime, assets, importConversions }: Dependencies) {
  const readCardMedia = async (kind: 'avatar' | 'background', assetId?: string): Promise<CardBundleMedia | undefined> => {
    if (!assetId) return kind === 'avatar' ? { bytes: defaultCardPng, mediaType: 'image/png' } : undefined
    const media = await assets?.getMediaAsset(assetId)
    if (!media) throw new Error(`Card media Asset is missing: ${assetId}`)
    let bytes = await assets!.readMediaAsset(assetId, { maxBytes: 64 * 1024 * 1024 })
    const mediaType = media.mediaType ?? 'application/octet-stream'
    if (mediaType === 'image/png' && isPng(bytes)) bytes = stripPngTextMetadata(bytes)
    return { bytes, mediaType }
  }
  const readCardExport = async (cardId: string) => {
    const { artifact } = await applicationRuntime.exportCardBundle({ cardId })
    const avatar = (await readCardMedia('avatar', artifact.card.media?.avatarAssetId))!
    return {
      artifact,
      avatar,
      background: await readCardMedia('background', artifact.card.media?.coverAssetId),
    }
  }
  const importCardArchive = async (
    input: UnifiedCardPackageInput,
    clientId: string,
    newCardId?: string,
    options?: { replaceCardId?: string; replaceByArtifactId?: boolean },
  ) => {
    input.artifact.card.media = await prepareUpdateMedia(input, clientId)
    return applicationRuntime.importCardBundle({
      artifact: input.artifact,
      newCardId,
      ...(options?.replaceCardId ? { replaceCardId: options.replaceCardId } : {}),
      ...(options?.replaceByArtifactId ? { replaceByArtifactId: true } : {}),
    }, { clientId })
  }
  const prepareUpdateMedia = async (input: Pick<UnifiedCardPackageInput, 'avatar' | 'avatarSource' | 'background'>, clientId: string) => {
    const hasPackageAvatar = input.avatarSource !== 'default'
    if (!hasPackageAvatar && !input.background) return undefined
    if (!assets) throw new Error('Assets unavailable')
    const createMedia = async (media: CardBundleMedia, kind: string) => (await assets!.createMediaAsset({
      source: media.mediaType === 'image/png' && isPng(media.bytes) ? stripPngTextMetadata(media.bytes) : media.bytes,
      kind,
      mediaType: media.mediaType,
      maxBytes: 64 * 1024 * 1024,
      actor: { kind: 'client', id: clientId },
      reason: 'application.importLoomCard.media',
    })).asset.id
    const avatarAssetId = hasPackageAvatar ? await createMedia(input.avatar, 'card.avatar') : undefined
    const coverAssetId = input.background ? await createMedia(input.background, 'card.background') : undefined
    // ponytail: AssetStore writes precede the Card CAS; rejection can leave unreferenced
    // immutable assets. Reclaim through the shared asset lifecycle, not by deleting blobs here.
    return {
      ...(avatarAssetId ? { avatarAssetId } : {}),
      ...(coverAssetId ? { coverAssetId } : {}),
    }
  }
  const importArchiveAndSave = async (
    input: UnifiedCardPackageInput,
    clientId: string,
    options?: { replaceCardId?: string; replaceByArtifactId?: boolean },
  ) => {
    return importCardArchive(input, clientId, undefined, options)
  }
  const importPng = async (
    source: Uint8Array,
    clientId: string,
    options?: { replaceCardId?: string; replaceByArtifactId?: boolean },
  ) => {
    if (!assets) throw new Error('Assets unavailable')

    const unified = await inspectUnifiedPackageV3(source)
    if (unified) {
      if (unified.kind !== 'card') throw new Error('PNG package is not a Card package')
      return await importArchiveAndSave(decodeUnifiedCardPackageV3(unified.files, unified.manifest), clientId, options)
    }
    const converted = await importConversions.cardPng(source, { clientId: clientId })
    const artifact = converted.artifact
    const avatarBytes = converted.avatarBytes ?? readPngImageBytes(source)
    const media = await assets.createMediaAsset({
      source: stripPngTextMetadata(avatarBytes),
      kind: 'card.avatar',
      mediaType: 'image/png',
      maxBytes: 32 * 1024 * 1024,
      actor: { kind: 'client', id: clientId },
      reason: 'application.importCardPng.media',
    })
    artifact.card.media = {
      avatarAssetId: media.asset.id,
    }
    return applicationRuntime.importCardBundle({
      artifact,
      ...(options?.replaceCardId ? { replaceCardId: options.replaceCardId } : {}),
      ...(options?.replaceByArtifactId ? { replaceByArtifactId: true } : {}),
    }, { clientId: clientId })
  }
  const importBundleBytes = async (
    source: Uint8Array,
    clientId: string,
    options?: { replaceCardId?: string; replaceByArtifactId?: boolean },
  ) => {
    return await importArchiveAndSave(await decodeUnifiedCardPackageBytes(source), clientId, options)
  }
  const http: Pick<Parameters<typeof createStudioHttpServer>[0], 'cardMedia' | 'cardPng'> = {
    cardMedia: {
      read: async (cardId, kind) => {
        const { card } = await applicationRuntime.getCard({ cardId })
        return readCardMedia(kind, kind === 'avatar' ? card.media?.avatarAssetId : card.media?.coverAssetId)
      },
    },
    cardPng: assets ? {
      export: async cardId => {
        const bundle = await readCardExport(cardId)
        const { avatar } = bundle
        // ponytail: M0 不引入图片转码依赖；非 PNG 头像暂用内置 PNG，接入图像管线后再统一转码。
        return encodeCardBundlePng(avatar.mediaType === 'image/png' && isPng(avatar.bytes) ? avatar.bytes : defaultCardPng, encodeUnifiedCardPackageZip(bundle))
      },
      import: (source, session, options) => importPng(source, session.clientId, options),
      exportBundle: async cardId => encodeUnifiedCardPackageZip(await readCardExport(cardId)),
      importBundle: async (source, session, options) => await importBundleBytes(source, session.clientId, options),
      exportPolyglot: async cardId => {
        const bundle = await readCardExport(cardId)
        const image = bundle.avatar.mediaType === 'image/png' && isPng(bundle.avatar.bytes) ? bundle.avatar.bytes : defaultCardPng
        return createPolyglotCardPng(image, encodeUnifiedCardPackageZip(bundle))
      },
    } : undefined,
  }
  return { prepareUpdateMedia, readCardExport, importCardArchive, importArchiveAndSave, importDownloaded: async (source: Uint8Array, clientId: string) => isPng(source) ? importPng(source, clientId) : importBundleBytes(source, clientId), ...http }
}
