import { createApplicationRuntime } from '@loom-studio/application-runtime'
import {
  createAgentCheckpointStore,
  createAgentStore,
  createNarrativeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createId } from '@loom-studio/shared'
import { describe, expect, it } from 'vitest'

function createHarness(initialIso = '2026-12-17T10:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const now = () => new Date(currentMs).toISOString()
  const advanceMs = (ms: number) => {
    currentMs += ms
  }
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const documents = createSqliteDocumentStore({ engine })
  const promptResources = createPromptResourceStore({ engine })
  const narratives = createNarrativeStore({ engine })
  const agents = createAgentStore({ engine })
  const runtime = createApplicationRuntime({
    dataEngine: engine,
    documents,
    promptResources,
    narratives,
    agents,
    clock: { now: () => new Date(currentMs) },
  })
  return { engine, documents, promptResources, narratives, agents, runtime, advanceMs, now }
}

describe('Safety Net: 30-day Trash for high-value creative entities', () => {
  it('captures deleted Card, Preset, Lore, and Timeline into trash and restores them cleanly', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()

      // 1. Card delete -> trash -> restore
      const createdCard = await h.runtime.createCard({
        name: 'Lyra',
        description: 'Star navigator',
        opening: 'Hello from the bridge.',
      })
      await h.runtime.deleteCard({ cardId: createdCard.card.id })

      const afterCardDelete = await h.runtime.listTrash({ entityKind: 'card' })
      expect(afterCardDelete.items).toHaveLength(1)
      expect(afterCardDelete.items[0]?.displayName).toBe('Lyra')

      const restoredCard = await h.runtime.restoreTrashItem({ id: afterCardDelete.items[0]!.id })
      expect(restoredCard.restored).toBe(true)
      expect(restoredCard.restoredEntityId).toBe(createdCard.card.id)
      expect((await h.runtime.getCard({ cardId: restoredCard.restoredEntityId })).card.name).toBe('Lyra')
      expect((await h.runtime.listTrash({ entityKind: 'card' })).items).toHaveLength(0)

      // 2. Preset & Lore delete -> trash -> restore
      const createdPreset = await h.runtime.createPromptResource({ resourceKind: 'preset', name: 'Main Preset' })
      const createdLore = await h.runtime.createPromptResource({ resourceKind: 'lore', name: 'World Lore' })
      await h.runtime.deletePromptResource({ resourceId: createdPreset.resource.id })
      await h.runtime.deletePromptResource({ resourceId: createdLore.resource.id })

      const promptTrash = await h.runtime.listTrash()
      expect(promptTrash.items.map(i => i.entityKind).sort()).toEqual(['lore', 'preset'])
      for (const item of promptTrash.items) {
        const res = await h.runtime.restoreTrashItem({ id: item.id })
        expect(res.restoredEntityId).toBe(item.entityId)
        const loaded = await h.runtime.getPromptResource({ resourceId: res.restoredEntityId })
        expect(loaded.resource.rootNode.label).toBe(item.displayName)
      }
      expect((await h.runtime.listTrash()).items).toHaveLength(0)

      // 3. Narrative Timeline delete -> trash -> restore
      const cardForStory = await h.runtime.createCard({ name: 'Atlas', opening: 'Chapter 1' })
      const timeline = await h.runtime.createNarrativeTimeline({
        cardId: cardForStory.card.id,
        title: 'Voyage Log',
      })
      await h.runtime.deleteNarrativeTimeline({ timelineId: timeline.timeline.id })

      const timelineTrash = await h.runtime.listTrash({ entityKind: 'timeline' })
      expect(timelineTrash.items).toHaveLength(1)
      expect(timelineTrash.items[0]?.displayName).toBe('Voyage Log')

      const restoredTimeline = await h.runtime.restoreTrashItem({ id: timelineTrash.items[0]!.id })
      expect(restoredTimeline.restoredEntityId).toBe(timeline.timeline.id)
      const loadedTimeline = await h.runtime.getNarrativeTimeline({ timelineId: restoredTimeline.restoredEntityId })
      expect(loadedTimeline.timeline.title).toBe('Voyage Log')
      expect((await h.runtime.listTrash({ entityKind: 'timeline' })).items).toHaveLength(0)
    } finally {
      await h.engine.close()
    }
  })

  it('skips trash when permanent: true and purges expired trash items after 30 days', async () => {
    const h = createHarness('2026-12-01T00:00:00.000Z')
    try {
      await h.runtime.initialize()

      const permanentLore = await h.runtime.createPromptResource({ resourceKind: 'lore', name: 'Scratch Lore' })
      await h.runtime.deletePromptResource({ resourceId: permanentLore.resource.id, permanent: true })
      expect((await h.runtime.listTrash()).items).toHaveLength(0)

      const expiringLore = await h.runtime.createPromptResource({ resourceKind: 'lore', name: 'Old Lore' })
      await h.runtime.deletePromptResource({ resourceId: expiringLore.resource.id })
      expect((await h.runtime.listTrash()).items).toHaveLength(1)

      // Advance 31 days -> purgeExpiredTrash removes it permanently from DB
      h.advanceMs(31 * 24 * 60 * 60 * 1000)
      const purged = await h.runtime.purgeExpiredTrash()
      expect(purged.deletedCount).toBe(1)
      expect((await h.runtime.listTrash()).items).toHaveLength(0)

      const remainingRows = await h.engine.read(db => ({
        permanent: db.prepare('SELECT COUNT(*) AS n FROM prompt_resources WHERE id = ?').get(permanentLore.resource.id) as { n: number },
        expired: db.prepare('SELECT COUNT(*) AS n FROM prompt_resources WHERE id = ?').get(expiringLore.resource.id) as { n: number },
      }))
      expect(remainingRows.permanent.n).toBe(0)
      expect(remainingRows.expired.n).toBe(0)
    } finally {
      await h.engine.close()
    }
  })

  it('restores cascade-deleted timelines and prompt resources with their card using structured trash target', async () => {
    const h = createHarness('2026-12-18T10:00:00.000Z')
    try {
      await h.runtime.initialize()
      const lore = await h.runtime.createPromptResource({ resourceKind: 'lore', name: 'Card Bound Lore' })
      const createdCard = await h.runtime.createCard({
        name: 'Seraph',
        opening: 'Greetings.',
      })
      await h.runtime.updateCardPromptResources({
        cardId: createdCard.card.id,
        promptResourceIds: [lore.resource.id],
      })
      const timeline = await h.runtime.createNarrativeTimeline({
        cardId: createdCard.card.id,
        title: 'Seraph Story',
      })

      await h.runtime.deleteCards({
        cardIds: [createdCard.card.id],
        includePlayData: true,
        includePromptResources: true,
      })

      expect((await h.runtime.listTrash()).items).toHaveLength(3)

      const restored = await h.runtime.restoreTrashItem({
        entityKind: 'card',
        entityId: createdCard.card.id,
      })
      expect(restored.restored).toBe(true)
      expect((await h.runtime.listTrash()).items).toHaveLength(0)
      expect((await h.runtime.getCard({ cardId: createdCard.card.id })).card.name).toBe('Seraph')
      expect((await h.runtime.getNarrativeTimeline({ timelineId: timeline.timeline.id })).timeline.title).toBe('Seraph Story')
      expect((await h.runtime.getPromptResource({ resourceId: lore.resource.id })).resource.rootNode.label).toBe('Card Bound Lore')
    } finally {
      await h.engine.close()
    }
  })
})

describe('Safety Net: Agent Write-Before Checkpoints', () => {
  it('captures and restores State checkpoints with revision-based conflict detection', async () => {
    const h = createHarness('2026-12-18T12:00:00.000Z')
    try {
      await h.runtime.initialize()
      const { snapshot: initialState } = await h.runtime.getStateSnapshot({ target: { scope: 'global' } })
      const checkpoints = createAgentCheckpointStore({ engine: h.engine, now: h.now })

      await checkpoints.recordBeforeMutation({
        runId: 'run-state-1',
        sessionId: 'sess-state-1',
        entityKind: 'state',
        entityId: 'global',
        entityName: '全局 State',
        operation: 'update',
        beforeSnapshotJson: JSON.stringify({
          target: { scope: 'global' },
          revisionId: initialState.revisionId,
          value: initialState.value,
        }),
        beforeUpdatedAt: initialState.revisionId,
      })

      const agentMut = await h.runtime.applyStateMutation({
        target: { scope: 'global' },
        expectedRevisionId: initialState.revisionId,
        operations: [{ op: 'set', path: '/mood', value: 'curious' }],
      })
      await checkpoints.markAfterMutation({
        runId: 'run-state-1',
        entityKind: 'state',
        entityId: 'global',
        afterUpdatedAt: agentMut.snapshot.revisionId,
      })

      const preview = await h.runtime.previewAgentRunCheckpointRestore({ runId: 'run-state-1' })
      expect(preview.hasUserEditsSince).toBe(false)
      expect(preview.items[0]?.entityKind).toBe('state')

      // Manual user edit after Agent run triggers conflict confirmation
      await h.runtime.applyStateMutation({
        target: { scope: 'global' },
        expectedRevisionId: agentMut.snapshot.revisionId,
        operations: [{ op: 'set', path: '/mood', value: 'focused' }],
      })

      const blocked = await h.runtime.restoreAgentRunCheckpoint({ runId: 'run-state-1' })
      expect(blocked.restored).toBe(false)
      expect(blocked.requiresConfirmation).toBe(true)

      const forced = await h.runtime.restoreAgentRunCheckpoint({
        runId: 'run-state-1',
        forceOverwriteUserEdits: true,
      })
      expect(forced.restored).toBe(true)
      const { snapshot: restoredState } = await h.runtime.getStateSnapshot({ target: { scope: 'global' } })
      expect(restoredState.value).toEqual(initialState.value)
    } finally {
      await h.engine.close()
    }
  })

  it('captures original before-image once per run, detects post-run user edits, and restores cleanly', async () => {
    const h = createHarness('2026-12-17T10:00:00.000Z')
    try {
      await h.runtime.initialize()

      const lore = await h.runtime.createPromptResource({ resourceKind: 'lore', name: 'Magic Rules' })
      const withEntry = await h.runtime.createPromptResourceAsset({
        resourceId: lore.resource.id,
        targetAssetId: lore.resource.rootNode.id,
        position: 'inside',
        asset: { id: 'rule-1', kind: 'entry', label: 'First Law', body: 'Original body', enabled: true },
      })
      const beforeSnapshot = JSON.stringify(withEntry.resource)

      // Simulate Agent run recording before-image on first mutation and ignoring second mutation's before-image
      const checkpoints = createAgentCheckpointStore({ engine: h.engine, now: h.now })
      await checkpoints.recordBeforeMutation({
        runId: 'run-1',
        sessionId: 'sess-1',
        entityKind: 'lore',
        entityId: lore.resource.id,
        entityName: 'Magic Rules',
        operation: 'update',
        beforeSnapshotJson: beforeSnapshot,
        beforeUpdatedAt: withEntry.resource.updatedAt,
      })

      h.advanceMs(1000)
      const agentEdit1 = await h.runtime.updatePromptResourceAsset({
        resourceId: lore.resource.id,
        assetId: 'rule-1',
        body: 'Agent edit v1',
      })
      await checkpoints.markAfterMutation({
        runId: 'run-1',
        entityKind: 'lore',
        entityId: lore.resource.id,
        afterUpdatedAt: agentEdit1.resource.updatedAt,
      })

      // Second mutation in same run must NOT overwrite original before-image
      await checkpoints.recordBeforeMutation({
        runId: 'run-1',
        sessionId: 'sess-1',
        entityKind: 'lore',
        entityId: lore.resource.id,
        entityName: 'Magic Rules',
        operation: 'update',
        beforeSnapshotJson: JSON.stringify(agentEdit1.resource),
        beforeUpdatedAt: agentEdit1.resource.updatedAt,
      })
      h.advanceMs(1000)
      const agentEdit2 = await h.runtime.updatePromptResourceAsset({
        resourceId: lore.resource.id,
        assetId: 'rule-1',
        body: 'Agent edit v2',
      })
      await checkpoints.markAfterMutation({
        runId: 'run-1',
        entityKind: 'lore',
        entityId: lore.resource.id,
        afterUpdatedAt: agentEdit2.resource.updatedAt,
      })

      // List & preview should show 1 run, 1 item, no user edits yet
      const listed = await h.runtime.listAgentRunCheckpoints({ sessionId: 'sess-1' })
      expect(listed.runs).toHaveLength(1)
      expect(listed.runs[0]?.entities).toHaveLength(1)

      const previewClean = await h.runtime.previewAgentRunCheckpointRestore({ runId: 'run-1' })
      expect(previewClean.hasUserEditsSince).toBe(false)

      // Now simulate user editing the lore AFTER the Agent run
      h.advanceMs(5000)
      await h.runtime.updatePromptResourceAsset({
        resourceId: lore.resource.id,
        assetId: 'rule-1',
        body: 'User manual tweak',
      })

      const previewConflict = await h.runtime.previewAgentRunCheckpointRestore({ runId: 'run-1' })
      expect(previewConflict.hasUserEditsSince).toBe(true)

      // Restore without forceOverwriteUserEdits -> requiresConfirmation
      const blocked = await h.runtime.restoreAgentRunCheckpoint({ runId: 'run-1' })
      expect(blocked.restored).toBe(false)
      expect(blocked.requiresConfirmation).toBe(true)

      // Restore with forceOverwriteUserEdits: true -> restores to original before-image
      const forced = await h.runtime.restoreAgentRunCheckpoint({
        runId: 'run-1',
        forceOverwriteUserEdits: true,
      })
      expect(forced.restored).toBe(true)
      const finalLore = await h.runtime.getPromptResource({ resourceId: lore.resource.id })
      expect(finalLore.resource.rootNode.children?.[0]?.body).toBe('Original body')
    } finally {
      await h.engine.close()
    }
  })
})
