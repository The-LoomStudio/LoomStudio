import { z } from 'zod'
import { procedure } from '../context.js'

const trashEntityKindSchema = z.enum(['card', 'preset', 'lore', 'timeline'])

const trashTargetSchema = z.union([
  z.object({ id: z.string().min(1).max(256) }),
  z.object({ entityKind: trashEntityKindSchema, entityId: z.string().min(1).max(256) }),
])

export const safetyNetProcedures = {
  'trash.list': procedure
    .input(z.object({
      entityKind: trashEntityKindSchema.optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }).optional())
    .query(({ ctx, input }) => ctx.runtime.listTrash(input)),

  'trash.restore': procedure
    .input(trashTargetSchema)
    .mutation(({ ctx, input }) => ctx.runtime.restoreTrashItem(input, ctx.request)),

  'trash.delete': procedure
    .input(trashTargetSchema)
    .mutation(({ ctx, input }) => ctx.runtime.deleteTrashItem(input, ctx.request)),

  'trash.empty': procedure
    .mutation(({ ctx }) => ctx.runtime.emptyTrash(ctx.request)),

  'agentCheckpoints.list': procedure
    .input(z.object({
      sessionId: z.string().min(1).max(256),
      limit: z.number().int().min(1).max(100).optional(),
    }))
    .query(({ ctx, input }) => ctx.runtime.listAgentRunCheckpoints(input)),

  'agentCheckpoints.previewRestore': procedure
    .input(z.object({ runId: z.string().min(1).max(256) }))
    .query(({ ctx, input }) => ctx.runtime.previewAgentRunCheckpointRestore(input)),

  'agentCheckpoints.restore': procedure
    .input(z.object({
      runId: z.string().min(1).max(256),
      forceOverwriteUserEdits: z.boolean().optional(),
    }))
    .mutation(({ ctx, input }) => ctx.runtime.restoreAgentRunCheckpoint(input, ctx.request)),
}
