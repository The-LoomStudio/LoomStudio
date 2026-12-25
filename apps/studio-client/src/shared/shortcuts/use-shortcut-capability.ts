import { useEffect, useState } from 'react'
import { hasDesktopPointerCapability, subscribeShortcutCapability } from './platform.js'

let cachedCapability: boolean | undefined

export function useShortcutCapability(): boolean {
  const [enabled, setEnabled] = useState(() => {
    if (cachedCapability !== undefined) return cachedCapability
    const initial = hasDesktopPointerCapability()
    if (initial) cachedCapability = true
    return initial
  })

  useEffect(() => {
    if (cachedCapability === true) {
      setEnabled(true)
      return
    }
    return subscribeShortcutCapability(next => {
      if (next) cachedCapability = true
      setEnabled(next)
    })
  }, [])

  return enabled
}
