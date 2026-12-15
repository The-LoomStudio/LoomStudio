import { create } from 'zustand'

export const useProviderConnectionStatus = create<{
  hasError: boolean
  lastError?: string
  markError(message?: string): void
  clearError(): void
}>(set => ({
  hasError: false,
  lastError: undefined,
  markError: message => set({ hasError: true, lastError: message }),
  clearError: () => set({ hasError: false, lastError: undefined }),
}))
