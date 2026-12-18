import type { SqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createId, nowIso } from '@loom-studio/shared'

export type CheckpointEntityKind = 'state' | 'preset' | 'lore'
export type CheckpointOperation = 'update' | 'delete' | 'create'

export type AgentRunCheckpointRecord = {
  id: string
  sessionId: string
  runId: string
  entityKind: CheckpointEntityKind
  entityId: string
  entityName: string
  operation: CheckpointOperation
  beforeSnapshotJson: string | null
  beforeUpdatedAt: string | null
  afterUpdatedAt: string | null
  createdAt: string
}

export type AgentRunCheckpointEntitySummary = {
  id: string
  entityKind: CheckpointEntityKind
  entityId: string
  entityName: string
  operation: CheckpointOperation
  beforeUpdatedAt: string | null
  afterUpdatedAt: string | null
  createdAt: string
}

export type AgentRunCheckpointGroup = {
  runId: string
  sessionId: string
  createdAt: string
  entities: AgentRunCheckpointEntitySummary[]
}

export const MAX_AGENT_CHECKPOINT_RUNS = 50
export const MAX_AGENT_CHECKPOINT_AGE_DAYS = 14
const CHECKPOINT_ACTOR = { kind: 'kernel' as const, id: 'application.agent-checkpoints' }
const MS_PER_DAY = 24 * 60 * 60 * 1000

type CheckpointRow = {
  id: string
  session_id: string
  run_id: string
  entity_kind: string
  entity_id: string
  entity_name: string
  operation: string
  before_snapshot_json: string | null
  before_updated_at: string | null
  after_updated_at: string | null
  created_at: string
}

function toRecord(row: CheckpointRow): AgentRunCheckpointRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    entityKind: row.entity_kind as CheckpointEntityKind,
    entityId: row.entity_id,
    entityName: row.entity_name,
    operation: row.operation as CheckpointOperation,
    beforeSnapshotJson: row.before_snapshot_json,
    beforeUpdatedAt: row.before_updated_at,
    afterUpdatedAt: row.after_updated_at,
    createdAt: row.created_at,
  }
}

export function createAgentCheckpointStore(options: {
  engine: SqliteDataEngine
  createId?: (prefix: string) => string
  now?: () => string
  maxRuns?: number
  maxAgeDays?: number
}) {
  const { engine } = options
  const nextId = options.createId ?? createId
  const now = options.now ?? nowIso
  const maxRuns = Math.max(1, Math.floor(options.maxRuns ?? MAX_AGENT_CHECKPOINT_RUNS))
  const maxAgeDays = Math.max(1, Math.floor(options.maxAgeDays ?? MAX_AGENT_CHECKPOINT_AGE_DAYS))

  engine.initializeSchema({
    namespace: 'application.agent-checkpoints',
    version: 1,
    initialize(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_run_checkpoints (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          entity_kind TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          entity_name TEXT NOT NULL,
          operation TEXT NOT NULL,
          before_snapshot_json TEXT,
          before_updated_at TEXT,
          after_updated_at TEXT,
          created_at TEXT NOT NULL,
          UNIQUE(run_id, entity_kind, entity_id)
        );
        CREATE INDEX IF NOT EXISTS agent_run_checkpoints_run_idx ON agent_run_checkpoints(run_id, created_at);
        CREATE INDEX IF NOT EXISTS agent_run_checkpoints_session_idx ON agent_run_checkpoints(session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS agent_run_checkpoints_created_idx ON agent_run_checkpoints(created_at DESC);
      `)
    },
  })

  async function prune(): Promise<number> {
    const nowMs = Date.parse(now())
    const cutoff = new Date((Number.isNaN(nowMs) ? Date.now() : nowMs) - maxAgeDays * MS_PER_DAY).toISOString()

    const toDeleteRunIds = await engine.read(db => {
      const oldRuns = db.prepare(`
        SELECT DISTINCT run_id FROM agent_run_checkpoints WHERE created_at < ?
      `).all(cutoff) as Array<{ run_id: string }>
      const excessRuns = db.prepare(`
        SELECT run_id FROM (
          SELECT run_id, MAX(created_at) AS latest_at
          FROM agent_run_checkpoints
          WHERE created_at >= ?
          GROUP BY run_id
          ORDER BY latest_at DESC
          LIMIT -1 OFFSET ?
        )
      `).all(cutoff, maxRuns) as Array<{ run_id: string }>
      return [...new Set([...oldRuns.map(r => r.run_id), ...excessRuns.map(r => r.run_id)])]
    })

    if (toDeleteRunIds.length === 0) return 0
    let removed = 0
    await engine.transact({ actor: CHECKPOINT_ACTOR, reason: 'agentCheckpoints.prune' }, async tx => {
      const stmt = tx.database.prepare('DELETE FROM agent_run_checkpoints WHERE run_id = ?')
      for (const runId of toDeleteRunIds) {
        const result = stmt.run(runId)
        removed += Number(result.changes)
      }
      if (removed > 0) {
        tx.recordOperations([{ store: 'agent-checkpoints', kind: 'delete', entityId: 'prune', entityType: 'agent.checkpoint' }])
      }
    })
    return removed
  }

  return {
    async recordBeforeMutation(input: {
      sessionId: string
      runId: string
      entityKind: CheckpointEntityKind
      entityId: string
      entityName: string
      operation: CheckpointOperation
      beforeSnapshotJson: string | null
      beforeUpdatedAt: string | null
    }): Promise<{ recorded: boolean }> {
      const existing = await engine.read(db =>
        db.prepare('SELECT 1 FROM agent_run_checkpoints WHERE run_id = ? AND entity_kind = ? AND entity_id = ?')
          .get(input.runId, input.entityKind, input.entityId),
      )
      if (existing) return { recorded: false }

      const id = nextId('agent-cp')
      const createdAt = now()
      let inserted = false
      await engine.transact({ actor: CHECKPOINT_ACTOR, reason: 'agentCheckpoints.recordBeforeMutation' }, async tx => {
        const result = tx.database.prepare(`
          INSERT OR IGNORE INTO agent_run_checkpoints (
            id, session_id, run_id, entity_kind, entity_id, entity_name,
            operation, before_snapshot_json, before_updated_at, after_updated_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        `).run(
          id, input.sessionId, input.runId, input.entityKind, input.entityId, input.entityName,
          input.operation, input.beforeSnapshotJson, input.beforeUpdatedAt, createdAt,
        )
        if (Number(result.changes) > 0) {
          inserted = true
          tx.recordOperations([{ store: 'agent-checkpoints', kind: 'create', entityId: id, entityType: 'agent.checkpoint' }])
        }
      })

      if (inserted) {
        void prune().catch(() => {})
      }
      return { recorded: inserted }
    },

    async markAfterMutation(input: {
      runId: string
      entityKind: CheckpointEntityKind
      entityId: string
      afterUpdatedAt: string
    }): Promise<void> {
      const existing = await engine.read(db =>
        db.prepare('SELECT id FROM agent_run_checkpoints WHERE run_id = ? AND entity_kind = ? AND entity_id = ?')
          .get(input.runId, input.entityKind, input.entityId) as { id: string } | undefined,
      )
      if (!existing) return
      await engine.transact({ actor: CHECKPOINT_ACTOR, reason: 'agentCheckpoints.markAfterMutation' }, async tx => {
        tx.database.prepare(`
          UPDATE agent_run_checkpoints SET after_updated_at = ? WHERE id = ?
        `).run(input.afterUpdatedAt, existing.id)
        tx.recordOperations([{ store: 'agent-checkpoints', kind: 'update', entityId: existing.id, entityType: 'agent.checkpoint' }])
      })
    },

    async listBySession(input: { sessionId: string; limit?: number }): Promise<AgentRunCheckpointGroup[]> {
      const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 50)))
      return engine.read(db => {
        const runRows = db.prepare(`
          SELECT run_id, MAX(created_at) AS latest_at
          FROM agent_run_checkpoints
          WHERE session_id = ?
          GROUP BY run_id
          ORDER BY latest_at DESC
          LIMIT ?
        `).all(input.sessionId, limit) as Array<{ run_id: string; latest_at: string }>

        return runRows.map(runRow => {
          const rows = db.prepare(`
            SELECT id, session_id, run_id, entity_kind, entity_id, entity_name,
                   operation, before_updated_at, after_updated_at, created_at
            FROM agent_run_checkpoints
            WHERE run_id = ?
            ORDER BY created_at ASC, id ASC
          `).all(runRow.run_id) as Omit<CheckpointRow, 'before_snapshot_json'>[]
          return {
            runId: runRow.run_id,
            sessionId: input.sessionId,
            createdAt: runRow.latest_at,
            entities: rows.map(row => ({
              id: row.id,
              entityKind: row.entity_kind as CheckpointEntityKind,
              entityId: row.entity_id,
              entityName: row.entity_name,
              operation: row.operation as CheckpointOperation,
              beforeUpdatedAt: row.before_updated_at,
              afterUpdatedAt: row.after_updated_at,
              createdAt: row.created_at,
            })),
          }
        })
      })
    },

    async listByRun(runId: string): Promise<AgentRunCheckpointRecord[]> {
      return engine.read(db => {
        const rows = db.prepare(`
          SELECT id, session_id, run_id, entity_kind, entity_id, entity_name,
                 operation, before_snapshot_json, before_updated_at, after_updated_at, created_at
          FROM agent_run_checkpoints
          WHERE run_id = ?
          ORDER BY created_at ASC, id ASC
        `).all(runId) as CheckpointRow[]
        return rows.map(toRecord)
      })
    },

    prune,
  }
}

export type AgentCheckpointStore = ReturnType<typeof createAgentCheckpointStore>
