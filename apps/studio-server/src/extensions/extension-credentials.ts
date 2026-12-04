import type { ExtensionInstallationTarget, ExtensionStorageScope } from '@loom-studio/extension-sdk'
import { extensionInstallationId, extensionStorageScopeKey, extensionStorageTokenPattern } from '@loom-studio/extension-sdk'
import type { DocumentStore } from '@loom-studio/kernel/document-store'
import type { SecretRef, SecretStore } from '@loom-studio/kernel/secret-store'
import type { JsonObject } from '@loom-studio/shared'

export type ExtensionCredentialInput = {
  packageId: string
  target: ExtensionInstallationTarget
  scope: ExtensionStorageScope
  key: string
}

export type ExtensionCredentialStatus = {
  configured: boolean
  updatedAt?: string
}

type CredentialDocument = {
  packageId: string
  target: ExtensionInstallationTarget
  scope: ExtensionStorageScope
  key: string
  secretRef: SecretRef
  createdAt: string
  updatedAt: string
}

const documentType = 'airp.extensionCredential'
const purpose = 'extension.credentials'

export function createExtensionCredentialStore(options: {
  documents: DocumentStore
  secrets?: SecretStore
  createId(prefix: string): string
  now(): string
  validateScope(input: ExtensionCredentialInput): Promise<void>
}) {
  function secretOwner(input: Pick<ExtensionCredentialInput, 'packageId' | 'target'>) {
    return { type: 'extension-credential', id: extensionInstallationId(input.packageId, input.target) }
  }

  function documentId(input: ExtensionCredentialInput) {
    const owner = input.target.kind === 'global' ? input.packageId : extensionInstallationId(input.packageId, input.target)
    return `extension-credential:${encodeURIComponent(owner)}:${encodeURIComponent(extensionStorageScopeKey(input.scope))}:${encodeURIComponent(input.key)}`
  }

  function assertInput(input: ExtensionCredentialInput): void {
    if (!input.packageId.trim()) throw new Error('Extension credential packageId is required')
    if (!extensionStorageTokenPattern.test(input.key)) throw new Error(`Extension credential key is invalid: ${input.key}`)
    if (input.target.kind === 'card' && !input.target.cardId.trim()) throw new Error('Extension credential cardId is required')
  }

  function requireSecrets() {
    if (!options.secrets) throw new Error('Secure credential storage is unavailable')
    return options.secrets
  }

  async function read(input: ExtensionCredentialInput) {
    const document = await options.documents.get(documentId(input), { includeTombstone: true })
    if (!document || document.type !== documentType || document.meta.tombstone) return undefined
    return document as typeof document & { content: CredentialDocument }
  }

  return {
    async status(input: ExtensionCredentialInput): Promise<ExtensionCredentialStatus> {
      assertInput(input)
      await options.validateScope(input)
      const document = await read(input)
      return document
        ? { configured: true, updatedAt: document.content.updatedAt }
        : { configured: false }
    },

    async set(input: ExtensionCredentialInput, value: string): Promise<ExtensionCredentialStatus> {
      assertInput(input)
      if (typeof value !== 'string' || !value.trim()) throw new Error('Extension credential value is required')
      await options.validateScope(input)
      const existing = await read(input)
      const timestamp = options.now()
      const owner = secretOwner(input)
      const secrets = requireSecrets()
      const created = await secrets.create({
        actor: { kind: 'extension', id: input.packageId },
        reason: 'extension.credentials.create',
        owner,
        purpose,
        label: `${input.packageId}:${input.key}`,
        plaintext: { values: { value } },
      })
      try {
        const next: CredentialDocument = {
          packageId: input.packageId,
          target: structuredClone(input.target),
          scope: structuredClone(input.scope),
          key: input.key,
          secretRef: created.metadata.ref,
          createdAt: existing?.content.createdAt ?? timestamp,
          updatedAt: timestamp,
        }
        await options.documents.write({
          id: documentId(input),
          type: documentType,
          content: next as unknown as JsonObject,
          expectedVersion: existing ? existing.version : 'new',
          actor: { kind: 'extension', id: input.packageId },
          reason: 'extension.credentials.store',
          meta: {
            ownerExtensionId: input.packageId,
            ...(input.target.kind === 'card' ? { ownerInstallationId: extensionInstallationId(input.packageId, input.target) } : {}),
          },
        })
        if (existing) {
          await secrets.delete({
            ref: existing.content.secretRef,
            owner,
            actor: { kind: 'extension', id: input.packageId },
            reason: 'extension.credentials.replace.cleanup',
          }).catch(() => undefined)
        }
      } catch (error) {
        await secrets.delete({
          ref: created.metadata.ref,
          owner,
          actor: { kind: 'extension', id: input.packageId },
          reason: 'extension.credentials.create.rollback',
        }).catch(() => undefined)
        throw error
      }
      return { configured: true, updatedAt: timestamp }
    },

    async remove(input: ExtensionCredentialInput): Promise<ExtensionCredentialStatus> {
      assertInput(input)
      await options.validateScope(input)
      const existing = await read(input)
      if (!existing) return { configured: false }
      await options.documents.delete({
        id: existing.id,
        expectedVersion: existing.version,
        actor: { kind: 'extension', id: input.packageId },
        reason: 'extension.credentials.remove',
      })
      await requireSecrets().delete({
        ref: existing.content.secretRef,
        owner: secretOwner(input),
        actor: { kind: 'extension', id: input.packageId },
        reason: 'extension.credentials.remove.cleanup',
      })
      return { configured: false }
    },

    async use<T>(input: ExtensionCredentialInput, signal: AbortSignal, operation: (value: string) => Promise<T>): Promise<T> {
      assertInput(input)
      await options.validateScope(input)
      signal.throwIfAborted()
      const existing = await read(input)
      if (!existing) throw new Error('Extension credential is not configured')
      signal.throwIfAborted()
      const result = await requireSecrets().withSecret(existing.content.secretRef, {
        caller: 'extension-credential',
        owner: secretOwner(input),
        purpose,
      }, async plaintext => {
        signal.throwIfAborted()
        const value = plaintext.values.value
        if (typeof value !== 'string') throw new Error('Extension credential value is unavailable')
        return await operation(value)
      })
      signal.throwIfAborted()
      return result
    },
  }
}

export type ExtensionCredentialStore = ReturnType<typeof createExtensionCredentialStore>
