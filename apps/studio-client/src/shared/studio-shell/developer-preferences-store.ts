import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeLocalStorage } from '../browser/safe-local-storage.js'

export type DeveloperPreferencesState = {
  creatorDebugToolsEnabled: boolean
  setCreatorDebugToolsEnabled(enabled: boolean): void
}

const DEFAULT_CREATOR_DEBUG_TOOLS_ENABLED = Boolean(
  (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV,
)

export const useDeveloperPreferencesStore = create<DeveloperPreferencesState>()(
  persist(
    set => ({
      creatorDebugToolsEnabled: DEFAULT_CREATOR_DEBUG_TOOLS_ENABLED,
      setCreatorDebugToolsEnabled: creatorDebugToolsEnabled => set({ creatorDebugToolsEnabled }),
    }),
    {
      name: 'loom-studio-developer-preferences',
      storage: createJSONStorage(() => safeLocalStorage),
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== 'object' || Array.isArray(persisted)) return current
        const saved = persisted as Record<string, unknown>
        return {
          ...current,
          creatorDebugToolsEnabled: typeof saved.creatorDebugToolsEnabled === 'boolean'
            ? saved.creatorDebugToolsEnabled
            : current.creatorDebugToolsEnabled,
        }
      },
      partialize: state => ({
        creatorDebugToolsEnabled: state.creatorDebugToolsEnabled,
      }),
    },
  ),
)
