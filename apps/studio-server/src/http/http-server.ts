import type { ApplicationRuntime } from '@loom-studio/application-runtime'
import { handleTrpcRequest } from './trpc-request.js'
import { readLogFailure, type Logger } from '@loom-studio/logging'
import type { StudioEvent } from '@loom-studio/extension-sdk'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AssetStore } from '@loom-studio/kernel/asset-store'
import type { ApplicationSession, ApplicationSessionAuth } from './application-session-auth.js'
import type { StudioRpcServices } from '../rpc/trpc/services-context.js'
import { maxCardPngBytes } from '../codecs/card-png.js'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { serveClientFile } from './client-files.js'
import { packageResourceSummaryKinds, summarizePackageResource } from '@loom-studio/shared'

export function createStudioHttpServer(options: {
  auth: ApplicationSessionAuth
  clientDirectory?: string
  assets?: AssetStore
  canReadCardExtensionAsset?(input: { packageId: string; moduleId: string; cardId: string; assetId: string }): Promise<boolean>
  cardMedia?: {
    read(cardId: string, kind: 'avatar' | 'background'): Promise<{ bytes: Uint8Array; mediaType: string; etag?: string; updatedAt?: string; version?: string | number } | undefined>
  }
  cardPng?: {
    export(cardId: string): Promise<Uint8Array>
    import(source: Uint8Array, session: ApplicationSession, options?: { replaceCardId?: string; replaceByArtifactId?: boolean }): Promise<unknown>
    exportBundle(cardId: string): Promise<Uint8Array>
    importBundle(source: Uint8Array, session: ApplicationSession, options?: { replaceCardId?: string; replaceByArtifactId?: boolean }): Promise<unknown>
    exportPolyglot(cardId: string): Promise<Uint8Array>
  }
  extensionIcons?: {
    read(packageId: string, version: string): Promise<{ bytes: Uint8Array; mediaType: string; etag?: string } | undefined>
  }
  extensionFiles?: {
    read(packageId: string, version: string, path: string, installation?: { cardId: string; archiveDigest: string }): Promise<{ bytes: Uint8Array; mediaType: string }>
  }
  extensionEvents?: {
    subscribe(handler: (event: StudioEvent) => void): { dispose(): void | Promise<void> }
  }
  handleExtensionOAuthCallback?(url: URL): Promise<{ ok: boolean; message: string }>
  logger?: Logger
  trpcServices?: StudioRpcServices
  applicationRuntime?: ApplicationRuntime
}): Server & { shutdown(): Promise<void> } {
  const requests = new Map<AbortController, Promise<void>>()
  let shutdownPromise: Promise<void> | undefined
  const server = createServer((request, response) => {
    if (shutdownPromise) {
      writeJson(response, 503, { error: { code: 'server.closing', message: 'Server is shutting down' } })
      return
    }
    const abort = new AbortController()
    const onClose = () => { if (!response.writableEnded) abort.abort() }
    response.once('close', onClose)
    const work = handleRequest(request, response, abort.signal).catch(error => {
      options.logger?.error('HTTP request failed', {
        event: 'http.request.failed',
        data: readLogFailure(error),
      })
      response.destroy(error instanceof Error ? error : new Error(String(error)))
    }).finally(() => {
      response.off('close', onClose)
      requests.delete(abort)
    })
    requests.set(abort, work)
  })

  return Object.assign(server, {
    shutdown: () => shutdownPromise ??= stopAndDrain(),
  })

  async function stopAndDrain(): Promise<void> {
    const closed = server.listening
      ? new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
      })
      : Promise.resolve()
    for (const abort of requests.keys()) abort.abort()
    server.closeAllConnections()
    // ponytail: Non-cooperative handlers must finish before stores close; add cancellation at their I/O boundary instead of a forced-close timeout.
    await Promise.all([closed, ...requests.values()])
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> {
    if (request.method === 'GET' && request.url === '/health') {
      writeJson(response, 200, { ok: true })
      return
    }

    if (request.method === 'POST' && request.url === '/auth/session') {
      const result = options.auth.bootstrapRequest
        ? options.auth.bootstrapRequest(request, response)
        : (options.auth.bootstrap(request, response)
          ? { ok: true as const }
          : { ok: false as const, failure: { status: 403 as const, code: 'auth.origin_forbidden', message: 'Request origin is not allowed' } })
      if (!result.ok) {
        options.logger?.warn('Application session bootstrap rejected', {
          event: result.failure.code,
          data: {
            origin: request.headers.origin ?? null,
            host: request.headers.host ?? null,
            fetchSite: request.headers['sec-fetch-site'] ?? null,
            userAgent: request.headers['user-agent'] ?? null,
          },
        })
        writeJson(response, result.failure.status, { error: { code: result.failure.code, message: result.failure.message } })
      }
      return
    }

    if (request.method === 'GET' && request.url?.startsWith('/auth/extension-oauth/callback') && options.handleExtensionOAuthCallback) {
      const parsedUrl = new URL(request.url, `http://${request.headers.host ?? '127.0.0.1'}`)
      const outcome = await options.handleExtensionOAuthCallback(parsedUrl).catch(error => ({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }))
      const escaped = outcome.message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      response.writeHead(outcome.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(`<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;background:#111;color:#eee"><h2>${outcome.ok ? 'Connected' : 'Authorization Failed'}</h2><p>${escaped}</p></body></html>`)
      return
    }

    if (options.clientDirectory && await serveClientFile(options.clientDirectory, request, response, signal)) return

    const authResult = options.auth.authenticateRequest
      ? options.auth.authenticateRequest(request)
      : (() => {
        const legacySession = options.auth.authenticate(request)
        return legacySession
          ? { ok: true as const, session: legacySession }
          : { ok: false as const, failure: { status: 401 as const, code: 'auth.unauthorized', message: 'Application session required' } }
      })()
    if (!authResult.ok) {
      writeJson(response, authResult.failure.status, { error: { code: authResult.failure.code, message: authResult.failure.message } })
      return
    }
    const session = authResult.session
    // Native clients and image/navigation requests may omit Origin; an explicit Origin must match.
    if (request.headers.origin !== undefined && !options.auth.hasAllowedOrigin(request)) {
      writeJson(response, 403, { error: { code: 'auth.origin_forbidden', message: 'Request origin is not allowed' } })
      return
    }

    const cardMedia = /^\/cards\/([A-Za-z0-9._-]+)\/media\/(avatar|background)(?:\?[^#]*)?$/.exec(request.url ?? '')
    if ((request.method === 'GET' || request.method === 'HEAD') && cardMedia && options.cardMedia) {
      await handleCardMedia(request, response, options.cardMedia, cardMedia[1]!, cardMedia[2] as 'avatar' | 'background', options.applicationRuntime)
      return
    }

    const cardPngExportId = readCardPngExportId(request.url)
    if (request.method === 'GET' && cardPngExportId && options.cardPng) {
      await handleCardFileExport(response, () => options.cardPng!.export(cardPngExportId), 'image/png', 'loom-card.png')
      return
    }

    const cardBundleExportId = readCardBundleExportId(request.url)
    if (request.method === 'GET' && cardBundleExportId && options.cardPng) {
      await handleCardFileExport(response, () => options.cardPng!.exportBundle(cardBundleExportId), 'application/vnd.loom.card+zip', 'loom-card.loomcard.zip')
      return
    }

    const cardPolyglotExportId = readCardPolyglotExportId(request.url)
    if (request.method === 'GET' && cardPolyglotExportId && options.cardPng) {
      await handleCardFileExport(response, () => options.cardPng!.exportPolyglot(cardPolyglotExportId), 'image/png', 'loom-card.polyglot.png')
      return
    }

    if (request.method === 'POST' && request.url === '/cards/import/png' && options.cardPng) {
      await handleCardPngImport(request, response, options.cardPng, session)
      return
    }

    if (request.method === 'POST' && request.url === '/cards/import/loomcard' && options.cardPng) {
      const importOptions = readCardImportOptions(request)
      await handleCardFileImport(request, response, source => options.cardPng!.importBundle(source, session, importOptions))
      return
    }

    if (request.method === 'GET' && request.url === '/extensions/events' && options.extensionEvents) {
      await handleExtensionEventStream(response, options.extensionEvents)
      return
    }

    const extensionIcon = readExtensionIconRequest(request.url)
    if (request.method === 'GET' && extensionIcon && options.extensionIcons) {
      await handleExtensionIcon(response, options.extensionIcons, extensionIcon)
      return
    }

    const extensionFile = readExtensionFileRequest(request.url)
    if (request.method === 'GET' && extensionFile && options.extensionFiles) {
      await handleExtensionFile(request, response, options.extensionFiles, extensionFile)
      return
    }

    if (options.assets && request.method === 'POST' && request.url === '/assets') {
      await handleAssetUpload(request, response, options.assets, session)
      return
    }

    const assetId = readAssetId(request.url)
    if (options.assets && assetId && (request.method === 'GET' || request.method === 'HEAD')) {
      await handleAssetRead(request, response, options.assets, assetId, signal)
      return
    }

    if (options.assets && request.url?.startsWith('/extension-assets/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const parts = request.url.split('/')
      let identity: { packageId: string; moduleId: string; cardId: string; assetId: string } | undefined
      try {
        if (parts.length === 6) {
          const [packageId, moduleId, cardId, id] = parts.slice(2).map(decodeURIComponent)
          if (packageId && moduleId && cardId && id && readAssetId(`/assets/${id}`)) identity = { packageId, moduleId, cardId, assetId: id }
        }
      } catch {
        // Malformed URL components are not asset identities.
      }
      if (!identity) {
        writeJson(response, 400, { error: { code: 'asset.invalid_scope', message: 'Invalid extension asset URL' } })
        return
      }
      if (!options.canReadCardExtensionAsset || !await options.canReadCardExtensionAsset(identity)) {
        writeJson(response, 403, { error: { code: 'asset.scope_denied', message: 'Asset is not available to this Card installation' } })
        return
      }
      await handleAssetRead(request, response, options.assets, identity.assetId, signal)
      return
    }

    if (request.url?.startsWith('/trpc/') && options.applicationRuntime) {
      if (request.method !== 'POST') {
        writeJson(response, 405, { error: { code: 'rpc.method_not_allowed', message: 'RPC requires POST' } })
        return
      }
      if (readMediaType(request.headers['content-type']) !== 'application/json') {
        writeJson(response, 415, { error: { code: 'rpc.unsupported_media_type', message: 'RPC requires application/json' } })
        return
      }
      await handleTrpcRequest(request, response, options.applicationRuntime, session, signal, options.logger, options.trpcServices)
      return
    }

    writeJson(response, 404, { error: { code: 'not_found', message: 'Not found' } })
  }
}

async function handleCardMedia(
  request: IncomingMessage,
  response: ServerResponse,
  media: NonNullable<Parameters<typeof createStudioHttpServer>[0]['cardMedia']>,
  cardId: string,
  kind: 'avatar' | 'background',
  applicationRuntime?: ApplicationRuntime,
): Promise<void> {
  try {
    const result = await media.read(cardId, kind)
    if (!result) {
      writeJson(response, 404, { error: { code: 'card.media_not_found', message: 'Card media not found' } })
      return
    }
    const versionParam = readCardMediaVersionParam(request.url)
    let isImmutableMatch = false
    if (versionParam) {
      const explicitTokens = [
        result.updatedAt,
        result.version !== undefined ? String(result.version) : undefined,
      ].filter((token): token is string => Boolean(token))
      if (explicitTokens.length > 0) {
        isImmutableMatch = explicitTokens.includes(versionParam)
      } else if (applicationRuntime) {
        const card = await applicationRuntime.getCard({ cardId }).then(loaded => loaded.card, () => undefined)
        if (card) {
          isImmutableMatch = versionParam === card.updatedAt || versionParam === String(card.version)
        }
      }
    }
    const etag = result.etag ?? `"${createHash('sha256').update(result.bytes).digest('hex')}"`
    response.setHeader('content-type', result.mediaType)
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('content-security-policy', "sandbox; script-src 'none'")
    response.setHeader('cache-control', isImmutableMatch ? 'private, max-age=31536000, immutable' : 'no-cache')
    response.setHeader('etag', etag)
    const matches = request.headers['if-none-match']?.split(',').some(value => value.trim().replace(/^W\//, '') === etag || value.trim() === '*')
    if (matches) {
      response.writeHead(304)
      response.end()
      return
    }
    response.writeHead(200, { 'content-length': result.bytes.byteLength })
    response.end(request.method === 'HEAD' ? undefined : result.bytes)
  } catch (error) {
    writeJson(response, 400, { error: { code: 'card.media_invalid', message: error instanceof Error ? error.message : String(error) } })
  }
}

function readCardMediaVersionParam(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined
  try {
    const value = new URL(requestUrl, 'http://localhost').searchParams.get('v')
    return value && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

async function handleCardFileExport(
  response: ServerResponse,
  read: () => Promise<Uint8Array>,
  contentType: string,
  fileName: string,
): Promise<void> {
  try {
    const bytes = await read()
    response.writeHead(200, {
      'content-type': contentType,
      'content-length': bytes.byteLength,
      'content-disposition': `attachment; filename="${fileName}"`,
      'x-content-type-options': 'nosniff',
    })
    response.end(bytes)
  } catch (error) {
    writeCardPngError(response, error)
  }
}

async function handleCardFileImport(
  request: IncomingMessage,
  response: ServerResponse,
  importFile: (source: Uint8Array) => Promise<unknown>,
): Promise<void> {
  try {
    const source = await readBinaryRequestBody(request, 128 * 1024 * 1024, 'Card bundle')
    writeJson(response, 201, await importFile(source))
  } catch (error) {
    writeCardPngError(response, error)
  }
}

function readCardImportOptions(request: IncomingMessage): { replaceCardId?: string; replaceByArtifactId?: boolean } | undefined {
  const replaceCardId = readOptionalHeader(request, 'x-loom-replace-card-id')
  const dedupeRaw = readOptionalHeader(request, 'x-loom-dedupe-artifact')?.toLowerCase()
  const replaceByArtifactId = dedupeRaw === '1' || dedupeRaw === 'true'
  if (!replaceCardId && !replaceByArtifactId) return undefined
  return {
    ...(replaceCardId ? { replaceCardId } : {}),
    ...(replaceByArtifactId ? { replaceByArtifactId: true } : {}),
  }
}

async function handleCardPngImport(
  request: IncomingMessage,
  response: ServerResponse,
  cards: NonNullable<Parameters<typeof createStudioHttpServer>[0]['cardPng']>,
  session: ApplicationSession,
): Promise<void> {
  try {
    const source = await readBinaryRequestBody(request, maxCardPngBytes, 'Card PNG')
    writeJson(response, 201, await cards.import(source, session, readCardImportOptions(request)))
  } catch (error) {
    writeCardPngError(response, error)
  }
}

function readCardPngExportId(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined
  const match = /^\/cards\/([A-Za-z0-9._-]+)\/export\.png$/.exec(requestUrl)
  return match?.[1]
}

function readCardBundleExportId(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined
  return /^\/cards\/([A-Za-z0-9._-]+)\/export\.loomcard$/.exec(requestUrl)?.[1]
}

function readCardPolyglotExportId(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined
  return /^\/cards\/([A-Za-z0-9._-]+)\/export\.polyglot\.png$/.exec(requestUrl)?.[1]
}

function writeCardPngError(response: ServerResponse, error: unknown): void {
  const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : 400
  const code = status === 413 ? 'card.payload_too_large' : 'card.png_invalid'
  if (status === 413 && !response.headersSent) {
    response.setHeader('connection', 'close')
  }
  writeJson(response, status, {
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
    },
  })
}

async function handleExtensionEventStream(
  response: ServerResponse,
  events: NonNullable<Parameters<typeof createStudioHttpServer>[0]['extensionEvents']>,
): Promise<void> {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-content-type-options': 'nosniff',
  })
  // ponytail: Bound each subscriber's queued output; reconnect reloads authoritative data.
  const maximumBufferedBytes = 256 * 1024
  let blockedTimer: ReturnType<typeof setTimeout> | undefined
  const drained = () => {
    clearTimeout(blockedTimer)
    blockedTimer = undefined
  }
  response.on('drain', drained)
  const write = (frame: string) => {
    if (response.destroyed || response.writableEnded) return
    if (response.writableLength + Buffer.byteLength(frame) > maximumBufferedBytes) {
      response.destroy()
      return
    }
    if (!response.write(frame) && !blockedTimer) {
      blockedTimer = setTimeout(() => response.destroy(), 30_000)
      blockedTimer.unref()
    }
  }
  write(': connected\n\n')
  const subscription = events.subscribe(event => {
    write(`event: ${event.name}\nid: ${event.meta.eventId}\ndata: ${JSON.stringify(event)}\n\n`)
  })
  const heartbeat = setInterval(() => {
    write(': heartbeat\n\n')
  }, 15_000)
  heartbeat.unref()

  await new Promise<void>((resolve, reject) => {
    response.once('close', () => {
      clearInterval(heartbeat)
      drained()
      response.off('drain', drained)
      Promise.resolve().then(() => subscription.dispose()).then(resolve, reject)
    })
  })
}

async function handleExtensionIcon(
  response: ServerResponse,
  icons: NonNullable<Parameters<typeof createStudioHttpServer>[0]['extensionIcons']>,
  input: { packageId: string; version: string },
): Promise<void> {
  try {
    const icon = await icons.read(input.packageId, input.version)
    if (!icon) {
      writeJson(response, 404, { error: { code: 'extension.icon_not_found', message: 'Extension icon not found' } })
      return
    }
    response.writeHead(200, {
      'content-type': icon.mediaType,
      'content-length': icon.bytes.byteLength,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; script-src 'none'",
    })
    response.end(icon.bytes)
  } catch (error) {
    writeJson(response, 400, {
      error: {
        code: 'extension.icon_invalid',
        message: error instanceof Error ? error.message : String(error),
      },
    })
  }
}

function readExtensionIconRequest(requestUrl: string | undefined): { packageId: string; version: string } | undefined {
  if (!requestUrl) return undefined
  const match = /^\/extensions\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._+-]+)\/icon$/.exec(requestUrl)
  return match ? { packageId: match[1]!, version: match[2]! } : undefined
}

async function handleExtensionFile(
  request: IncomingMessage,
  response: ServerResponse,
  files: NonNullable<Parameters<typeof createStudioHttpServer>[0]['extensionFiles']>,
  input: { packageId: string; version: string; path: string; installation?: { cardId: string; archiveDigest: string } },
): Promise<void> {
  const params = new URL(request.url!, 'http://localhost').searchParams
  const preview = params.get('preview')
  const summaryKind = packageResourceSummaryKinds.find(kind => kind === params.get('kind'))
  if (preview !== null && (preview !== 'summary' || !summaryKind || params.getAll('preview').length !== 1 || params.getAll('kind').length !== 1)) {
    writeJson(response, 400, { error: { code: 'extension.preview_invalid', message: 'Expected preview=summary and a supported resource kind' } })
    return
  }
  try {
    const file = await files.read(input.packageId, input.version, input.path, input.installation)
    if (preview === 'summary' && summaryKind) {
      try {
        const summary = summarizePackageResource(summaryKind, new TextDecoder('utf-8', { fatal: true }).decode(file.bytes))
        response.setHeader('cache-control', 'no-store')
        writeJson(response, 200, summary)
      } catch (error) {
        writeJson(response, 400, { error: { code: 'extension.preview_invalid', message: error instanceof Error ? error.message : String(error) } })
      }
      return
    }
    const scriptableMedia = /^image\/svg\+xml\b|^text\/html\b|^application\/xhtml\+xml\b|^text\/xml\b|^application\/xml\b/i.test(file.mediaType)
    response.writeHead(200, {
      'content-type': file.mediaType,
      'content-length': file.bytes.byteLength,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(scriptableMedia ? { 'content-security-policy': "sandbox; script-src 'none'" } : {}),
    })
    response.end(file.bytes)
  } catch (error) {
    writeJson(response, 404, {
      error: {
        code: 'extension.file_not_found',
        message: error instanceof Error ? error.message : String(error),
      },
    })
  }
}

function readExtensionFileRequest(requestUrl: string | undefined): { packageId: string; version: string; path: string; installation?: { cardId: string; archiveDigest: string } } | undefined {
  if (!requestUrl) return undefined
  let pathname: string
  try {
    pathname = new URL(requestUrl, 'http://localhost').pathname
  } catch {
    return undefined
  }
  const privateMatch = /^\/card-extensions\/([^/]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._+-]+)\/([a-f0-9]{64})\/files\/(.+)$/.exec(pathname)
  if (privateMatch) {
    try {
      return {
        installation: { cardId: decodeURIComponent(privateMatch[1]!), archiveDigest: privateMatch[4]! },
        packageId: privateMatch[2]!, version: privateMatch[3]!, path: decodeURIComponent(privateMatch[5]!),
      }
    } catch {
      return undefined
    }
  }
  const match = /^\/extensions\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._+-]+)\/files\/(.+)$/.exec(pathname)
  if (!match) return undefined
  try {
    return { packageId: match[1]!, version: match[2]!, path: decodeURIComponent(match[3]!) }
  } catch {
    return undefined
  }
}

async function handleAssetUpload(
  request: IncomingMessage,
  response: ServerResponse,
  assets: AssetStore,
  session: ApplicationSession,
): Promise<void> {
  try {
    const kind = readRequiredHeader(request, 'x-loom-asset-kind')
    const mediaType = readMediaType(request.headers['content-type'])
    const contentLength = readContentLength(request.headers['content-length'])
    const maxBytes = 64 * 1024 * 1024
    if (contentLength !== undefined && contentLength > maxBytes) {
      writeJson(response, 413, { error: { code: 'asset.too_large', message: `Asset exceeds ${maxBytes} bytes` } })
      return
    }
    const result = await assets.createMediaAsset({
      source: request,
      kind,
      label: readOptionalHeader(request, 'x-loom-asset-label'),
      mediaType,
      maxBytes,
      actor: { kind: 'client', id: session.clientId },
      reason: 'assets.http.upload',
    })
    writeJson(response, 201, {
      asset: result.asset,
      url: `/assets/${encodeURIComponent(result.asset.id)}`,
      mutation: { changesetId: result.commit.changesetId },
    })
  } catch (error) {
    writeAssetError(response, error)
  }
}

async function handleAssetRead(
  request: IncomingMessage,
  response: ServerResponse,
  assets: AssetStore,
  assetId: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    const asset = await assets.getMediaAsset(assetId)
    if (!asset) {
      writeJson(response, 404, { error: { code: 'asset.not_found', message: `Media Asset not found: ${assetId}` } })
      return
    }
    response.writeHead(200, {
      'content-type': asset.mediaType ?? 'application/octet-stream',
      'content-length': asset.sizeBytes,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; script-src 'none'",
    })
    if (request.method === 'HEAD') {
      response.end()
      return
    }
    const stream = await assets.openMediaAsset(assetId)
    await pipeline(stream, response, { signal })
  } catch (error) {
    if (!response.headersSent) writeAssetError(response, error)
    else response.destroy(error instanceof Error ? error : new Error(String(error)))
  }
}

function readAssetId(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined
  const match = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(requestUrl)
  return match?.[1]
}

function readRequiredHeader(request: IncomingMessage, name: string): string {
  const value = readOptionalHeader(request, name)
  if (!value) throw Object.assign(new Error(`Missing header: ${name}`), { code: 'asset.invalid_request' })
  return value
}

function readOptionalHeader(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  if (Array.isArray(value)) return value[0]?.trim() || undefined
  return value?.trim() || undefined
}

function readMediaType(value: string | string[] | undefined): string | undefined {
  const source = Array.isArray(value) ? value[0] : value
  return source?.split(';', 1)[0]?.trim().toLowerCase() || undefined
}

function readContentLength(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw Object.assign(new Error('Invalid content-length header'), { code: 'asset.invalid_request' })
  }
  return parsed
}

function writeAssetError(response: ServerResponse, error: unknown): void {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'asset.invalid_request'
  const status = code === 'blob.too_large' || code === 'asset.too_large'
    ? 413
    : code === 'asset.not_found' || code === 'blob.not_found'
      ? 404
      : 400
  writeJson(response, status, {
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
    },
  })
}

function readBinaryRequestBody(request: IncomingMessage, maxBytes: number, label = 'Request body'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = request.headers['content-length']
    const declaredLength = typeof contentLengthHeader === 'string' ? Number(contentLengthHeader) : Number.NaN
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      request.pause()
      reject(Object.assign(new Error(`${label} exceeds ${maxBytes} bytes`), { status: 413 }))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    request.on('data', chunk => {
      if (settled) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.byteLength
      if (size > maxBytes) {
        request.pause()
        fail(Object.assign(new Error(`${label} exceeds ${maxBytes} bytes`), { status: 413 }))
        return
      }
      chunks.push(bytes)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    request.on('aborted', () => fail(new Error(`${label} upload was aborted`)))
    request.on('close', () => {
      if (!settled && !request.complete) fail(new Error(`${label} upload closed before completion`))
    })
    request.on('error', error => fail(error instanceof Error ? error : new Error(String(error))))
  })
}

function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}
