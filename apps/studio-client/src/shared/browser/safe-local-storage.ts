export const safeLocalStorage = {
  getItem(name: string): string | null {
    try {
      return globalThis.localStorage?.getItem(name) ?? null
    } catch {
      return null
    }
  },
  removeItem(name: string): void {
    try {
      globalThis.localStorage?.removeItem(name)
    } catch {
      // Browser storage is optional.
    }
  },
  setItem(name: string, value: string): void {
    try {
      globalThis.localStorage?.setItem(name, value)
    } catch {
      // Browser storage is optional.
    }
  },
  removeMatching(predicate: (key: string) => boolean): void {
    try {
      const storage = globalThis.localStorage
      if (!storage) return
      const keysToRemove: string[] = []
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i)
        if (key && predicate(key)) keysToRemove.push(key)
      }
      for (const key of keysToRemove) storage.removeItem(key)
    } catch {
      // Browser storage is optional.
    }
  },
}
