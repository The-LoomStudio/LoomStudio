import { createApplicationRuntime } from '@loom-studio/application-runtime'
import {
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
  return { engine, documents, promptResources, narratives, agents, runtime, now }
}

describe('Stage C: Narrative decoupling, zero-cost fork, on-demand CoW, and secondary session notices', () => {
  it('migrates application.narrative v9 to v10 losslessly and decouples narrative_node_projection from agent_transcript_entries', async () => {
    const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: () => '2026-12-17T10:00:00.000Z' })
    try {
      // Initialize agent schema first so agent_transcript_entries exists.
      createAgentStore({ engine })
      // Seed a legacy v9 narrative schema without body_format/body_raw columns.
      engine.database.exec(`
        CREATE TABLE narrative_timelines (
          id TEXT PRIMARY KEY,
          title TEXT,
          created_from_card_id TEXT,
          created_from_card_version INTEGER,
          prompt_resource_ids_json TEXT NOT NULL,
          active_branch_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          tombstoned INTEGER NOT NULL DEFAULT 0,
          deleted_at TEXT,
          deleted_by_json TEXT,
          delete_reason TEXT,
          opening_json TEXT,
          CHECK (created_from_card_version IS NULL OR created_from_card_version > 0),
          FOREIGN KEY(id, active_branch_id)
            REFERENCES narrative_branches(timeline_id, id)
            DEFERRABLE INITIALLY DEFERRED
        );
        CREATE TABLE narrative_branches (
          id TEXT PRIMARY KEY,
          timeline_id TEXT NOT NULL REFERENCES narrative_timelines(id),
          title TEXT,
          head_node_id TEXT,
          parent_branch_id TEXT,
          forked_from_node_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          state_head_revision_id TEXT,
          workspace_head_revision_id TEXT,
          head_entry_id TEXT REFERENCES agent_transcript_entries(id),
          UNIQUE(timeline_id, id),
          FOREIGN KEY(timeline_id, head_node_id) REFERENCES narrative_nodes(timeline_id, id),
          FOREIGN KEY(timeline_id, parent_branch_id) REFERENCES narrative_branches(timeline_id, id),
          FOREIGN KEY(timeline_id, forked_from_node_id) REFERENCES narrative_nodes(timeline_id, id)
        );
        CREATE TABLE narrative_nodes (
          id TEXT PRIMARY KEY,
          timeline_id TEXT NOT NULL REFERENCES narrative_timelines(id),
          parent_node_id TEXT,
          source_agent_session_id TEXT,
          source_agent_message_id TEXT,
          source_run_id TEXT,
          source_changeset_id TEXT,
          created_at TEXT NOT NULL,
          state_revision_id TEXT,
          floor INTEGER,
          workspace_revision_id TEXT,
          kind TEXT NOT NULL DEFAULT 'narrative' CHECK (kind IN ('user-input', 'narrative')),
          entry_id TEXT REFERENCES agent_transcript_entries(id),
          UNIQUE(timeline_id, id),
          FOREIGN KEY(timeline_id, parent_node_id) REFERENCES narrative_nodes(timeline_id, id)
        );
        CREATE TABLE narrative_recovery_points (
          branch_id TEXT NOT NULL REFERENCES narrative_branches(id),
          node_id TEXT NOT NULL REFERENCES narrative_nodes(id),
          state_revision_id TEXT NOT NULL,
          workspace_revision_id TEXT NOT NULL,
          head_entry_id TEXT REFERENCES agent_transcript_entries(id),
          PRIMARY KEY(branch_id, node_id)
        );
        CREATE VIEW narrative_node_projection AS
          SELECT n.*, 'loom-markdown.v1' AS body_format, json_extract(e.entry_json, '$.content') AS body_raw
          FROM narrative_nodes n JOIN agent_transcript_entries e ON e.id = n.entry_id;
        INSERT INTO schema_migrations (namespace, version)
          VALUES ('application.narrative', 9);
      `)

      // Seed one v9 timeline, branch, agent entry, and narrative node.
      engine.database.exec(`
        BEGIN;
        PRAGMA defer_foreign_keys = ON;
        INSERT INTO agent_sessions (id, kind, timeline_id, entry_count, created_at, updated_at)
          VALUES ('tl_legacy', 'timeline', 'tl_legacy', 1, '2026-12-17T09:00:00.000Z', '2026-12-17T09:00:00.000Z');
        INSERT INTO agent_transcript_entries (id, agent_session_id, sequence, entry_json, created_at)
          VALUES ('entry_1', 'tl_legacy', 1, '{"kind":"message","role":"assistant","content":"Legacy opening text","purpose":"narrative","narrativeId":"node_1"}', '2026-12-17T09:00:00.000Z');
        INSERT INTO narrative_timelines (id, title, prompt_resource_ids_json, active_branch_id, created_at, updated_at, tombstoned)
          VALUES ('tl_legacy', 'Legacy Story', '[]', 'br_1', '2026-12-17T09:00:00.000Z', '2026-12-17T09:00:00.000Z', 0);
        INSERT INTO narrative_nodes (id, timeline_id, state_revision_id, workspace_revision_id, floor, kind, entry_id, created_at)
          VALUES ('node_1', 'tl_legacy', 'sr_1', 'ws_1', 1, 'narrative', 'entry_1', '2026-12-17T09:00:00.000Z');
        INSERT INTO narrative_branches (id, timeline_id, head_node_id, state_head_revision_id, workspace_head_revision_id, head_entry_id, created_at, updated_at)
          VALUES ('br_1', 'tl_legacy', 'node_1', 'sr_1', 'ws_1', 'entry_1', '2026-12-17T09:00:00.000Z', '2026-12-17T09:00:00.000Z');
        COMMIT;
      `)

      // Opening createNarrativeStore triggers v9 -> v11 migration (drops narrative_recovery_points and adds attachments_json).
      const narratives = createNarrativeStore({ engine })
      expect(engine.readSchemaVersion('application.narrative')).toBe(11)

      const loaded = await narratives.getNode('node_1')
      expect(loaded?.body).toEqual({ format: 'loom-markdown.v1', raw: 'Legacy opening text' })

      // Verify narrative_recovery_points table is removed and projection view no longer joins agent_transcript_entries.
      const recoveryTable = engine.database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'narrative_recovery_points'").get()
      expect(recoveryTable).toBeUndefined()
      const viewRow = engine.database.prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'narrative_node_projection'").get() as { sql: string }
      expect(viewRow.sql).not.toContain('agent_transcript_entries')
    } finally {
      await engine.close()
    }
  })

  it('performs in-place edit when unshared, zero-cost fork, and branch-only CoW vs all-branches in-place edit when shared', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()

      const card = await h.runtime.createCard({ name: 'Elena', opening: 'Floor 1 opening' })
      const created = await h.runtime.createNarrativeTimeline({ cardId: card.card.id, title: 'Branch Test' })
      const timelineId = created.timeline.id
      const mainBranchId = created.branch.id
      const node1Id = created.nodes[0]!.id

      const input2 = await h.runtime.appendNarrativeInput({
        timelineId,
        branchId: mainBranchId,
        nodeId: createId('node'),
        expectedHeadNodeId: node1Id,
        content: 'Floor 2 user action',
      })
      const node2Id = input2.node.id

      // 1. Unshared edit -> in-place update preserves node ID
      const unsharedEdit = await h.runtime.editNarrativeNode({
        timelineId,
        branchId: mainBranchId,
        nodeId: node2Id,
        expectedHeadNodeId: node2Id,
        expectedRaw: 'Floor 2 user action',
        raw: 'Floor 2 user action (edited in-place)',
      })
      expect(unsharedEdit.mode).toBe('in-place')
      expect(unsharedEdit.sharedBranchCount).toBe(1)
      expect(unsharedEdit.branch.headNodeId).toBe(node2Id)
      expect(unsharedEdit.replacements).toHaveLength(1)
      expect(unsharedEdit.replacements[0]?.node.id).toBe(node2Id)
      expect(unsharedEdit.replacements[0]?.node.body.raw).toBe('Floor 2 user action (edited in-place)')

      // 2. Zero-cost fork from node2 -> recovery point computed directly from node/branch without a separate table
      const forked = await h.runtime.forkNarrativeBranch({
        timelineId,
        fromBranchId: mainBranchId,
        fromNodeId: node2Id,
        title: 'Alt Branch',
      })
      const altBranchId = forked.branch.id
      const recoveryPoint = await h.narratives.getRecoveryPoint(altBranchId, node2Id)
      expect(recoveryPoint.nodeId).toBe(node2Id)
      expect(recoveryPoint.branchId).toBe(altBranchId)

      // 3. Shared node inspection reports both branches
      const sharedInfo = await h.runtime.inspectNarrativeNodeBranches({ timelineId, nodeId: node1Id })
      expect(sharedInfo.sharedBranchCount).toBe(2)
      expect(sharedInfo.branches.map(b => b.id).sort()).toEqual([mainBranchId, altBranchId].sort())

      // 4. Shared edit with editScope: 'all-branches' -> in-place update visible on both branches
      const allBranchesEdit = await h.runtime.editNarrativeNode({
        timelineId,
        branchId: mainBranchId,
        nodeId: node1Id,
        expectedHeadNodeId: node2Id,
        expectedRaw: 'Floor 1 opening',
        raw: 'Floor 1 opening (shared update)',
        editScope: 'all-branches',
      })
      expect(allBranchesEdit.mode).toBe('in-place')
      expect(allBranchesEdit.sharedBranchCount).toBe(2)
      const altPageAfterAllEdit = await h.runtime.getNarrativePage({ timelineId, branchId: altBranchId })
      expect(altPageAfterAllEdit.nodes[0]?.id).toBe(node1Id)
      expect(altPageAfterAllEdit.nodes[0]?.body.raw).toBe('Floor 1 opening (shared update)')

      // 5. Shared edit with default editScope ('branch-only') -> CoW isolates mainBranchId only
      const cowEdit = await h.runtime.editNarrativeNode({
        timelineId,
        branchId: mainBranchId,
        nodeId: node1Id,
        expectedHeadNodeId: node2Id,
        expectedRaw: 'Floor 1 opening (shared update)',
        raw: 'Floor 1 opening (main branch only)',
        editScope: 'branch-only',
      })
      expect(cowEdit.mode).toBe('copy-on-write')
      expect(cowEdit.sharedBranchCount).toBe(2)
      expect(cowEdit.replacements).toHaveLength(2)

      const mainPage = await h.runtime.getNarrativePage({ timelineId, branchId: mainBranchId })
      const altPage = await h.runtime.getNarrativePage({ timelineId, branchId: altBranchId })
      expect(mainPage.nodes[0]?.body.raw).toBe('Floor 1 opening (main branch only)')
      expect(mainPage.nodes[0]?.id).not.toBe(node1Id)
      expect(altPage.nodes[0]?.body.raw).toBe('Floor 1 opening (shared update)')
      expect(altPage.nodes[0]?.id).toBe(node1Id)
    } finally {
      await h.engine.close()
    }
  })

  it('appends lightweight timeline-notice anchors to secondary sessions without rolling back their transcript on branch switch and node deletion', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()

      const card = await h.runtime.createCard({ name: 'Orion', opening: 'Opening scene' })
      const preset = await h.runtime.createAgentPreset({ name: 'Companion Preset' })
      const created = await h.runtime.createNarrativeTimeline({
        cardId: card.card.id,
        title: 'Notice Test',
        agentPresetId: preset.agentPreset.id,
      })
      const timelineId = created.timeline.id
      const mainBranchId = created.branch.id
      const node1Id = created.nodes[0]!.id

      const node2 = await h.runtime.appendNarrativeInput({
        timelineId,
        branchId: mainBranchId,
        nodeId: createId('node'),
        expectedHeadNodeId: node1Id,
        content: 'Second floor',
      })

      // Create a secondary session attached to this timeline and add a prior message
      const secondary = await h.runtime.createAgentSession({
        agentPresetId: preset.agentPreset.id,
        timelineId,
        title: 'Meta Chat',
      })
      await h.runtime.appendAgentTranscriptEntries({
        agentSessionId: secondary.session.id,
        expectedEntryCount: 0,
        entries: [{ entry: { kind: 'message', role: 'user', content: 'Keep this discussion intact!' } }],
      })

      // Fork and switch branch -> secondary session receives branch-switched notice without losing prior message
      const forked = await h.runtime.forkNarrativeBranch({
        timelineId,
        fromBranchId: mainBranchId,
        fromNodeId: node1Id,
        title: 'Side Quest',
      })
      await h.runtime.switchNarrativeBranch({
        timelineId,
        branchId: forked.branch.id,
        expectedActiveBranchId: mainBranchId,
      })

      const entriesAfterSwitch = await h.agents.listEntries(secondary.session.id)
      expect(entriesAfterSwitch).toHaveLength(2)
      expect(entriesAfterSwitch[0]?.entry.kind).toBe('message')
      expect(entriesAfterSwitch[1]?.entry.kind).toBe('timeline-notice')
      if (entriesAfterSwitch[1]?.entry.kind === 'timeline-notice') {
        expect(entriesAfterSwitch[1].entry.event).toBe('branch-switched')
        expect(entriesAfterSwitch[1].entry.branchId).toBe(forked.branch.id)
        expect(entriesAfterSwitch[1].entry.branchTitle).toBe('Side Quest')
      }

      // Switch back to mainBranchId and delete node2 -> secondary session receives node-deleted notice
      await h.runtime.switchNarrativeBranch({
        timelineId,
        branchId: mainBranchId,
        expectedActiveBranchId: forked.branch.id,
      })
      await h.runtime.deleteNarrativeNode({
        timelineId,
        branchId: mainBranchId,
        nodeId: node2.node.id,
        expectedHeadNodeId: node2.node.id,
      })

      const entriesAfterDelete = await h.agents.listEntries(secondary.session.id)
      expect(entriesAfterDelete).toHaveLength(4)
      expect(entriesAfterDelete[0]?.entry.kind).toBe('message')
      const deleteNotice = entriesAfterDelete[3]?.entry
      expect(deleteNotice?.kind).toBe('timeline-notice')
      if (deleteNotice?.kind === 'timeline-notice') {
        expect(deleteNotice.event).toBe('node-deleted')
        expect(deleteNotice.branchId).toBe(mainBranchId)
        expect(deleteNotice.floor).toBe(1)
        expect(deleteNotice.nodeId).toBe(node1Id)
      }
    } finally {
      await h.engine.close()
    }
  })
})
