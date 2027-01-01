import type { ProviderAccount } from '../../../entities/index.js'

export function hasCompleteProviderAccount(accounts: ProviderAccount[]): boolean {
  return accounts.some(account => {
    if (account.providerExtensionId !== 'official.openai-compatible') {
      return true
    }

    const hasBaseUrl = typeof account.config.baseUrl === 'string'
      && account.config.baseUrl.trim().length > 0
    if (!hasBaseUrl) return false
    if (account.config.authMode === 'none') return true
    return account.credential.configured
  })
}
