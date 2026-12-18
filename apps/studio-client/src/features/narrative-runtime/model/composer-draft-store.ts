import { useEffect, useRef, useState } from 'react'
import { createStore } from 'zustand/vanilla'

export type ComposerDraftState = {
  narrativeInput: string
  agentInput: string
  setNarrativeInput: (value: string) => void
  setAgentInput: (value: string) => void
}

export const composerDraftStore = createStore<ComposerDraftState>(set => ({
  narrativeInput: '',
  agentInput: '',
  setNarrativeInput: narrativeInput => set({ narrativeInput }),
  setAgentInput: agentInput => set({ agentInput }),
}))

export function useComposerDraftStore<T>(selector: (state: ComposerDraftState) => T): T {
  const selectorRef = useRef(selector)
  selectorRef.current = selector
  const [slice, setSlice] = useState(() => selector(composerDraftStore.getState()))
  useEffect(() => {
    const sync = () => {
      const next = selectorRef.current(composerDraftStore.getState())
      setSlice(current => (Object.is(current, next) ? current : next))
    }
    sync()
    return composerDraftStore.subscribe(sync)
  }, [])
  return slice
}

useComposerDraftStore.getState = composerDraftStore.getState
useComposerDraftStore.setState = composerDraftStore.setState
useComposerDraftStore.subscribe = composerDraftStore.subscribe
