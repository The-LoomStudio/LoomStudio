import { describe, expect, it } from 'vitest'
import { callRpc, withStudioServer } from './helpers.js'

describe('Extension credential RPC', () => {
  it('stores write-only plugin credentials without returning plaintext', async () => {
    await withStudioServer(async port => {
      const input = {
        packageId: 'revnovel.narrative-rewriter',
        target: { kind: 'global' },
        scope: { kind: 'global' },
        key: 'apiKey',
      }
      await expect(callRpc(port, 'application.getExtensionCredentialStatus', input)).resolves.toEqual({ configured: false })
      const set = await callRpc<{ configured: boolean; updatedAt?: string }>(port, 'application.setExtensionCredential', {
        ...input, value: 'sk-rw-secret-value',
      })
      expect(set).toMatchObject({ configured: true })
      expect(JSON.stringify(set)).not.toContain('sk-rw-secret-value')
      await expect(callRpc(port, 'application.getExtensionCredentialStatus', input)).resolves.toEqual({
        configured: true, updatedAt: expect.any(String),
      })
      await expect(callRpc(port, 'application.getExtensionCredentialStatus', {
        ...input,
        scope: { kind: 'card', cardId: 'missing-card' },
      })).rejects.toThrow()
      await expect(callRpc(port, 'application.deleteExtensionCredential', input)).resolves.toEqual({ configured: false })
      await expect(callRpc(port, 'application.getExtensionCredentialStatus', input)).resolves.toEqual({ configured: false })
    })
  })
})
