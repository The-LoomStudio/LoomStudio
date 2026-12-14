import { createHash, randomBytes } from 'node:crypto'
import type {
  ExtensionConnectionActiveSession,
  ExtensionConnectionContribution,
  ExtensionConnectionProfileSummary,
  ExtensionInstallationTarget,
} from '@loom-studio/extension-sdk'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import type { DocumentRecord, DocumentStore } from '@loom-studio/kernel/document-store'
import type { SecretRef, SecretStore } from '@loom-studio/kernel/secret-store'
import type { JsonObject } from '@loom-studio/shared'

const documentType = 'airp.extensionConnectionProfile'
const secretPurpose = 'extension.connections'
const oauthSessionTtlMs = 10 * 60 * 1_000

type StoredConnectionProfile = {
  packageId: string
  target: ExtensionInstallationTarget
  connectionId: string
  displayName: string
  config: Record<string, string | number | boolean>
  authKind: ExtensionConnectionContribution['auth']['kind']
  secretRef?: SecretRef
  createdAt: string
  updatedAt: string
}

export type ExtensionConnectionContributionEntry = {
  packageId: string
  packageDisplayName: string
  target: ExtensionInstallationTarget
  connection: ExtensionConnectionContribution
}

type PendingOAuthSession = {
  state: string
  packageId: string
  target: ExtensionInstallationTarget
  connectionId: string
  profileId?: string
  displayName: string
  config: Record<string, string | number | boolean>
  tokenUrl: string
  clientId?: string
  redirectUri: string
  codeVerifier?: string
  expiresAt: number
}

export function createExtensionConnectionService(options: {
  documents: DocumentStore
  secrets?: SecretStore
  createId(prefix: string): string
  now(): string
  listPackages(): Array<{ packageId: string; displayName: string; target: ExtensionInstallationTarget; connections: ExtensionConnectionContribution[] }>
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>
}) {
  const oauthSessions = new Map<string, PendingOAuthSession>()

  function pruneExpiredOAuth(): void {
    const now = Date.now()
    for (const [state, session] of oauthSessions) {
      if (session.expiresAt <= now) oauthSessions.delete(state)
    }
  }

  function requireSecrets(): SecretStore {
    if (!options.secrets) throw new Error('Secure credential storage is unavailable')
    return options.secrets
  }

  function sameTarget(left: ExtensionInstallationTarget, right: ExtensionInstallationTarget): boolean {
    if (left.kind !== right.kind) return false
    return left.kind === 'global' || (right.kind === 'card' && left.cardId === right.cardId)
  }

  function listContributions(packageId?: string): ExtensionConnectionContributionEntry[] {
    const seen = new Set<string>()
    const entries: ExtensionConnectionContributionEntry[] = []
    for (const pkg of options.listPackages()) {
      if (packageId && pkg.packageId !== packageId) continue
      const connections = pkg.connections
      if (!connections?.length) continue
      const targetKey = pkg.target.kind === 'global' ? 'global' : `card:${pkg.target.cardId}`
      for (const connection of connections) {
        const key = `${pkg.packageId}@${targetKey}:${connection.id}`
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({
          packageId: pkg.packageId,
          packageDisplayName: pkg.displayName,
          target: structuredClone(pkg.target),
          connection: structuredClone(connection),
        })
      }
    }
    return entries
  }

  function findContribution(
    packageId: string,
    target: ExtensionInstallationTarget,
    connectionId: string,
  ): ExtensionConnectionContributionEntry | undefined {
    const all = listContributions(packageId)
    return all.find(item => item.connection.id === connectionId && sameTarget(item.target, target))
      ?? all.find(item => item.connection.id === connectionId)
  }

  async function listProfileDocs(packageId?: string): Promise<Array<DocumentRecord<StoredConnectionProfile>>> {
    const docs: Array<DocumentRecord<StoredConnectionProfile>> = []
    let cursor: string | undefined
    do {
      const page = await options.documents.list({
        type: documentType,
        ...(packageId ? { ownerExtensionId: packageId } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 100,
      })
      for (const doc of page.items) {
        if (!doc.meta.tombstone && doc.type === documentType) {
          docs.push(doc as DocumentRecord<StoredConnectionProfile>)
        }
      }
      cursor = page.nextCursor
    } while (cursor)
    return docs
  }

  function toSummary(doc: DocumentRecord<StoredConnectionProfile>): ExtensionConnectionProfileSummary {
    return {
      id: doc.id,
      packageId: doc.content.packageId,
      connectionId: doc.content.connectionId,
      displayName: doc.content.displayName,
      config: structuredClone(doc.content.config),
      credentialConfigured: Boolean(doc.content.secretRef),
      authKind: doc.content.authKind,
      createdAt: doc.content.createdAt,
      updatedAt: doc.content.updatedAt,
    }
  }

  function normalizeConfig(value: Record<string, string | number | boolean> | undefined): Record<string, string | number | boolean> {
    const clean: Record<string, string | number | boolean> = {}
    if (!value) return clean
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
        clean[key] = item
      }
    }
    return clean
  }

  function normalizeCredential(value: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!value) return undefined
    const clean: Record<string, string> = {}
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && item.trim()) clean[key] = item
    }
    return Object.keys(clean).length ? clean : undefined
  }

  async function saveProfile(input: {
    profileId?: string
    packageId: string
    target?: ExtensionInstallationTarget
    connectionId: string
    displayName: string
    config?: Record<string, string | number | boolean>
    credential?: Record<string, string>
  }): Promise<{ profile: ExtensionConnectionProfileSummary }> {
    const packageId = input.packageId.trim()
    const connectionId = input.connectionId.trim()
    const displayName = input.displayName.trim()
    if (!packageId || !connectionId || !displayName) {
      throw new Error('Extension connection profile requires packageId, connectionId, and displayName')
    }
    const target: ExtensionInstallationTarget = input.target ?? { kind: 'global' }
    const contribution = findContribution(packageId, target, connectionId)
    const existing = input.profileId
      ? await options.documents.get(input.profileId) as DocumentRecord<StoredConnectionProfile> | null
      : null
    if (input.profileId && (!existing || existing.type !== documentType || existing.meta.tombstone)) {
      throw new Error(`Extension connection profile not found: ${input.profileId}`)
    }
    if (existing && (existing.content.packageId !== packageId || existing.content.connectionId !== connectionId)) {
      throw new Error('Extension connection profile identity cannot be changed')
    }
    const profileId = existing?.id ?? options.createId('ext-conn')
    const owner = { type: 'extension-connection', id: profileId }
    const normalizedCredential = normalizeCredential(input.credential)
    let createdSecretRef: SecretRef | undefined
    if (normalizedCredential) {
      const created = await requireSecrets().create({
        actor: { kind: 'extension', id: packageId },
        reason: 'extension.connections.save',
        owner,
        purpose: secretPurpose,
        label: `${packageId}:${connectionId}:${displayName}`,
        plaintext: { values: normalizedCredential },
      })
      createdSecretRef = created.metadata.ref
    }
    const timestamp = options.now()
    const next: StoredConnectionProfile = {
      packageId,
      target: structuredClone(existing?.content.target ?? target),
      connectionId,
      displayName,
      config: normalizeConfig(input.config ?? existing?.content.config),
      authKind: contribution?.connection.auth.kind ?? existing?.content.authKind ?? (normalizedCredential ? 'fields' : 'none'),
      ...(createdSecretRef ?? existing?.content.secretRef ? { secretRef: createdSecretRef ?? existing?.content.secretRef } : {}),
      createdAt: existing?.content.createdAt ?? timestamp,
      updatedAt: timestamp,
    }
    try {
      const result = await options.documents.write({
        id: profileId,
        type: documentType,
        content: next as unknown as JsonObject,
        expectedVersion: existing ? existing.version : 'new',
        actor: { kind: 'extension', id: packageId },
        reason: 'extension.connections.save',
        meta: {
          ownerExtensionId: packageId,
          ...(next.target.kind === 'card' ? { ownerInstallationId: extensionInstallationId(packageId, next.target) } : {}),
        },
      })
      if (createdSecretRef && existing?.content.secretRef) {
        await requireSecrets().delete({
          ref: existing.content.secretRef,
          owner,
          actor: { kind: 'extension', id: packageId },
          reason: 'extension.connections.replace.cleanup',
        }).catch(() => undefined)
      }
      return { profile: toSummary(result.documents[0] as DocumentRecord<StoredConnectionProfile>) }
    } catch (error) {
      if (createdSecretRef) {
        await requireSecrets().delete({
          ref: createdSecretRef,
          owner,
          actor: { kind: 'extension', id: packageId },
          reason: 'extension.connections.save.rollback',
        }).catch(() => undefined)
      }
      throw error
    }
  }

  async function deleteProfile(profileId: string): Promise<{ deletedId: string }> {
    const existing = await options.documents.get(profileId) as DocumentRecord<StoredConnectionProfile> | null
    if (!existing || existing.type !== documentType || existing.meta.tombstone) {
      throw new Error(`Extension connection profile not found: ${profileId}`)
    }
    await options.documents.delete({
      id: existing.id,
      expectedVersion: existing.version,
      actor: { kind: 'extension', id: existing.content.packageId },
      reason: 'extension.connections.delete',
    })
    if (existing.content.secretRef && options.secrets) {
      await options.secrets.delete({
        ref: existing.content.secretRef,
        owner: { type: 'extension-connection', id: existing.id },
        actor: { kind: 'extension', id: existing.content.packageId },
        reason: 'extension.connections.delete.cleanup',
      }).catch(() => undefined)
    }
    return { deletedId: existing.id }
  }

  return {
    async listConnections(packageId?: string): Promise<{
      contributions: ExtensionConnectionContributionEntry[]
      profiles: ExtensionConnectionProfileSummary[]
    }> {
      const [contributions, docs] = [listContributions(packageId), await listProfileDocs(packageId)]
      return { contributions, profiles: docs.map(toSummary) }
    },

    saveProfile,
    deleteProfile,

    async listForExtension(
      packageId: string,
      target: ExtensionInstallationTarget,
      connectionId?: string,
    ): Promise<ExtensionConnectionProfileSummary[]> {
      const docs = await listProfileDocs(packageId)
      return docs
        .filter(doc => sameTarget(doc.content.target, target) && (!connectionId || doc.content.connectionId === connectionId))
        .map(toSummary)
    },

    async use<T>(
      input: { packageId: string; target: ExtensionInstallationTarget; connectionId: string; profileId?: string },
      signal: AbortSignal,
      operation: (session: ExtensionConnectionActiveSession) => Promise<T>,
    ): Promise<T> {
      signal.throwIfAborted()
      const docs = (await listProfileDocs(input.packageId))
        .filter(doc => sameTarget(doc.content.target, input.target) && doc.content.connectionId === input.connectionId)
      const doc = input.profileId
        ? docs.find(item => item.id === input.profileId)
        : docs[0]
      if (!doc) throw new Error(`Extension connection is not configured: ${input.connectionId}`)
      const summary = toSummary(doc)
      const updateCredential = async (values: Record<string, string>) => {
        await saveProfile({
          profileId: doc.id,
          packageId: doc.content.packageId,
          target: doc.content.target,
          connectionId: doc.content.connectionId,
          displayName: doc.content.displayName,
          config: doc.content.config,
          credential: values,
        })
      }
      if (!doc.content.secretRef) {
        return await operation({ profile: summary, credential: {}, updateCredential })
      }
      return await requireSecrets().withSecret(doc.content.secretRef, {
        caller: 'extension-connection',
        owner: { type: 'extension-connection', id: doc.id },
        purpose: secretPurpose,
      }, async plaintext => {
        signal.throwIfAborted()
        return await operation({
          profile: summary,
          credential: { ...plaintext.values },
          updateCredential,
        })
      })
    },

    async startOAuth(input: {
      packageId: string
      target?: ExtensionInstallationTarget
      connectionId: string
      profileId?: string
      displayName?: string
      config?: Record<string, string | number | boolean>
      callbackOrigin: string
    }): Promise<{ authorizationUrl: string; state: string }> {
      pruneExpiredOAuth()
      const target: ExtensionInstallationTarget = input.target ?? { kind: 'global' }
      const entry = findContribution(input.packageId, target, input.connectionId)
      if (!entry || entry.connection.auth.kind !== 'oauth2') {
        throw new Error(`Extension connection does not declare OAuth 2.0 auth: ${input.connectionId}`)
      }
      const oauth = entry.connection.auth.oauth2
      const state = randomBytes(24).toString('base64url')
      const redirectUri = `${input.callbackOrigin.replace(/\/+$/, '')}/auth/extension-oauth/callback`
      const usePkce = oauth.usePkce !== false
      const codeVerifier = usePkce ? randomBytes(32).toString('base64url') : undefined
      const authUrl = new URL(oauth.authorizationUrl)
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('redirect_uri', redirectUri)
      authUrl.searchParams.set('state', state)
      if (oauth.clientId) authUrl.searchParams.set('client_id', oauth.clientId)
      if (oauth.scopes?.length) authUrl.searchParams.set('scope', oauth.scopes.join(' '))
      if (codeVerifier) {
        const challenge = createHash('sha256').update(codeVerifier).digest('base64url')
        authUrl.searchParams.set('code_challenge', challenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')
      }
      oauthSessions.set(state, {
        state,
        packageId: input.packageId,
        target,
        connectionId: input.connectionId,
        profileId: input.profileId,
        displayName: input.displayName?.trim() || entry.connection.label,
        config: normalizeConfig(input.config),
        tokenUrl: oauth.tokenUrl,
        clientId: oauth.clientId,
        redirectUri,
        codeVerifier,
        expiresAt: Date.now() + oauthSessionTtlMs,
      })
      return { authorizationUrl: authUrl.toString(), state }
    },

    async handleOAuthCallback(requestUrl: URL): Promise<{ ok: boolean; message: string }> {
      pruneExpiredOAuth()
      const state = requestUrl.searchParams.get('state') ?? ''
      const errorParam = requestUrl.searchParams.get('error')
      const session = oauthSessions.get(state)
      if (!session) return { ok: false, message: 'OAuth session is invalid or expired.' }
      oauthSessions.delete(state)
      if (errorParam) {
        return { ok: false, message: `Authorization declined: ${errorParam}` }
      }
      const code = requestUrl.searchParams.get('code')
      if (!code) return { ok: false, message: 'Missing authorization code.' }
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: session.redirectUri,
      })
      if (session.clientId) form.set('client_id', session.clientId)
      if (session.codeVerifier) form.set('code_verifier', session.codeVerifier)
      const tokenResponse = await options.fetch(session.tokenUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(20_000),
      })
      if (!tokenResponse.ok) {
        return { ok: false, message: `Token exchange failed with HTTP ${tokenResponse.status}.` }
      }
      const payload = await tokenResponse.json() as Record<string, unknown>
      const credential: Record<string, string> = {}
      if (typeof payload.access_token === 'string' && payload.access_token) credential.accessToken = payload.access_token
      if (typeof payload.refresh_token === 'string' && payload.refresh_token) credential.refreshToken = payload.refresh_token
      if (typeof payload.token_type === 'string' && payload.token_type) credential.tokenType = payload.token_type
      if (typeof payload.scope === 'string' && payload.scope) credential.scope = payload.scope
      if (typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in)) {
        credential.expiresAt = new Date(Date.now() + payload.expires_in * 1_000).toISOString()
      }
      if (!credential.accessToken) {
        return { ok: false, message: 'Token response did not include an access_token.' }
      }
      await saveProfile({
        profileId: session.profileId,
        packageId: session.packageId,
        target: session.target,
        connectionId: session.connectionId,
        displayName: session.displayName,
        config: session.config,
        credential,
      })
      return { ok: true, message: 'Authorization succeeded. You may close this window and return to Loom Studio.' }
    },
  }
}

export type ExtensionConnectionService = ReturnType<typeof createExtensionConnectionService>
