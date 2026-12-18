import { create } from 'zustand'

export type ComposerDraftState = {
  narrativeInput: string
  agentInput: string
  setNarrativeInput: (value: string) => void
  setAgentInput: (value: string) => void
}

export const useComposerDraftStore = create<ComposerDraftState>(set => ({
  narrativeInput: '',
  agentInput: '',
  setNarrativeInput: narrativeInput => set({ narrativeInput }),
  setAgentInput: agentInput => set({ agentInput }),
}))

export const composerDraftStore = useComposerDraftStore
