import { afterEach, describe, expect, it } from 'vitest'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createMemorySecretBackend, createSecretStore } from '@loom-studio/kernel/secret-store'
import { createExtensionCredentialStore } from '../../../apps/studio-server/src/extensions/extension-credentials.js'

const engines: Array<ReturnType<typeof createSqliteDataEngine>> = []
afterEach(() => {
  for (const engine of engines.splice(0)) engine.close()
})

function fixture() {
  let sequence = 0
  const engine = createSqliteDataEngine({ filename: ':memory:', createId: prefix => `${prefix}-${++sequence}`, now: () => '2026-12-04T00:00:00.000Z' })
  engines.push(engine)
  const documents = createSqliteDocumentStore({ engine })
  const secrets = createSecretStore({
    engine,
    backend: createMemorySecretBackend(),
    createId: prefix => `${prefix}-${++sequence}`,
    now: () => '2026-12-04T00:00:00.000Z',
    authorizeUse: (_metadata, context) => context.caller === 'extension-credential',
  })
  const store = createExtensionCredentialStore({
    documents,
    secrets,
    createId: prefix => `${prefix}-${++sequence}`,
    now: () => '2026-12-04T00:00:00.000Z',
    validateScope: async () => undefined,
  })
  return { engine, documents, store }
}

const input = {
  packageId: 'revnovel.narrative-rewriter',
  target: { kind: 'global' as const },
  scope: { kind: 'global' as const },
  key: 'apiKey',
}

describe('Extension credential store', () => {
  it('stores only a SecretStore reference and returns plaintext only through use()', async () => {
    const { documents, store } = fixture()
    await expect(store.status(input)).resolves.toEqual({ configured: false })
    await expect(store.set(input, 'sk-rw-secret')).resolves.toMatchObject({ configured: true })
    await expect(store.status(input)).resolves.toMatchObject({ configured: true })
    const document = await documents.get('extension-credential:revnovel.narrative-rewriter:global:apiKey')
    expect(document?.content).toMatchObject({ packageId: input.packageId, key: 'apiKey' })
    expect(JSON.stringify(document?.content)).not.toContain('sk-rw-secret')
    await expect(store.use(input, new AbortController().signal, async value => value.toUpperCase())).resolves.toBe('SK-RW-SECRET')
  })

  it('replaces and removes the plugin-owned secret', async () => {
    const { documents, store } = fixture()
    await store.set(input, 'first')
    await store.set(input, 'second')
    await expect(store.use(input, new AbortController().signal, async value => value)).resolves.toBe('second')
    await expect(store.remove(input)).resolves.toEqual({ configured: false })
    await expect(store.status(input)).resolves.toEqual({ configured: false })
    await expect(store.use(input, new AbortController().signal, async value => value)).rejects.toThrow('not configured')
    const document = await documents.get('extension-credential:revnovel.narrative-rewriter:global:apiKey', { includeTombstone: true })
    expect(document?.meta.tombstone).toBeTruthy()
  })

  it('validates scope before touching credentials', async () => {
    const { engine, documents } = fixture()
    const store = createExtensionCredentialStore({
      documents,
      secrets: createSecretStore({
        engine,
        backend: createMemorySecretBackend(),
        createId: prefix => `${prefix}-extra`,
        now: () => '2026-12-04T00:00:00.000Z',
        authorizeUse: () => false,
      }),
      createId: prefix => `${prefix}-extra`,
      now: () => '2026-12-04T00:00:00.000Z',
      validateScope: async () => { throw new Error('outside scope') },
    })
    await expect(store.status(input)).rejects.toThrow('outside scope')
    await expect(store.set(input, 'secret')).rejects.toThrow('outside scope')
  })
})
