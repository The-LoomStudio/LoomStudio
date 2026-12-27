import { useEffect } from 'react'
import { useShortcutCapability } from './use-shortcut-capability.js'

/**
 * Mounted once at app root. On pure touch mobile devices, shortcutsEnabled stays false
 * so shortcuts-engine.js is never fetched and zero global keydown listeners are attached.
 */
export function ShortcutsRuntimeHost() {
  const shortcutsEnabled = useShortcutCapability()

  useEffect(() => {
    if (!shortcutsEnabled) return
    let disposed = false
    let cleanup: (() => void) | undefined

    void import('./shortcuts-engine.js').then(module => {
      if (disposed) return
      cleanup = module.mountShortcutsEngine()
    })

    return () => {
      disposed = true
      cleanup?.()
    }
  }, [shortcutsEnabled])

  return null
}
