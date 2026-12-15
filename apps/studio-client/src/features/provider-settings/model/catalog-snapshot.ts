const STORAGE_KEY = 'loom.providerCatalogSnapshot.v1'

type SnapshotRecord = Record<string, { ids: string[]; syncedAt: number }>

function readSnapshots(): SnapshotRecord {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as SnapshotRecord
  } catch {
    return {}
  }
}

function writeSnapshots(record: SnapshotRecord): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(record))
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function diffAndSaveCatalogSnapshot(
  accountId: string,
  modelIds: string[],
): { newIds: Set<string>; hadPrevious: boolean } {
  const snapshots = readSnapshots()
  const previous = snapshots[accountId]
  const hadPrevious = Boolean(previous && Array.isArray(previous.ids))
  const prevSet = hadPrevious ? new Set(previous.ids) : undefined
  const newIds = prevSet
    ? new Set(modelIds.filter(id => !prevSet.has(id)))
    : new Set<string>()
  snapshots[accountId] = { ids: modelIds, syncedAt: Date.now() }
  writeSnapshots(snapshots)
  return { newIds, hadPrevious }
}

export function clearCatalogSnapshot(accountId: string): void {
  const snapshots = readSnapshots()
  if (!(accountId in snapshots)) return
  delete snapshots[accountId]
  writeSnapshots(snapshots)
}
