import type { ExtensionStorageScope } from '@loom-studio/extension-sdk'
import type { JsonValue } from '@loom-studio/shared'
import {
  isRecord,
  readOptionalInstallationTarget,
  readString,
} from '../../rpc-params.js'
import { jsonInput, serviceProcedure, type StudioTrpcContext } from '../context.js'

type ServiceCtx = StudioTrpcContext & { services: NonNullable<StudioTrpcContext['services']> }

function requireCredentialStore(ctx: ServiceCtx) {
  if (!ctx.services.extensionCredentials) throw new Error('Extension credential store is unavailable')
  return ctx.services.extensionCredentials
}

function readInput(params: JsonValue | undefined) {
  return {
    target: readOptionalInstallationTarget(params) ?? { kind: 'global' as const },
    packageId: readString(params, 'packageId'),
    scope: readRequiredScope(params, 'scope'),
    key: readString(params, 'key'),
  }
}

export const extensionCredentialProcedures = {
  'getExtensionCredentialStatus': serviceProcedure.input(jsonInput(readInput))
    .query(({ ctx, input }) => requireCredentialStore(ctx).status(input)),

  'setExtensionCredential': serviceProcedure.input(jsonInput((params: JsonValue | undefined) => ({
    ...readInput(params),
    value: readString(params, 'value'),
  }))).mutation(({ ctx, input }) => {
    const { value, ...credential } = input
    return requireCredentialStore(ctx).set(credential, value)
  }),

  'deleteExtensionCredential': serviceProcedure.input(jsonInput(readInput))
    .mutation(({ ctx, input }) => requireCredentialStore(ctx).remove(input)),
}

function readRequiredScope(value: JsonValue | undefined, key: string): ExtensionStorageScope {
  if (!isRecord(value) || !isRecord(value[key])) throw new Error(`Expected Extension Storage scope: ${key}`)
  const scope = value[key]
  if (scope.kind === 'global') return { kind: 'global' }
  if (scope.kind === 'card' && typeof scope.cardId === 'string' && scope.cardId) return { kind: 'card', cardId: scope.cardId }
  if (scope.kind === 'timeline' && typeof scope.timelineId === 'string' && scope.timelineId) return { kind: 'timeline', timelineId: scope.timelineId }
  if (scope.kind === 'agent-session' && typeof scope.agentSessionId === 'string' && scope.agentSessionId)
    return { kind: 'agent-session', agentSessionId: scope.agentSessionId }
  throw new Error(`Expected Extension Storage scope: ${key}`)
}
