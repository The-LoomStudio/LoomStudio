import type { JsonValue } from '@loom-studio/shared'
import {
  isRecord,
  readOptionalInstallationTarget,
  readOptionalString,
  readString,
} from '../../rpc-params.js'
import { jsonInput, serviceProcedure, type StudioTrpcContext } from '../context.js'

type ServiceCtx = StudioTrpcContext & { services: NonNullable<StudioTrpcContext['services']> }

function requireConnectionService(ctx: ServiceCtx) {
  if (!ctx.services.extensionConnections) throw new Error('Extension connection service is unavailable')
  return ctx.services.extensionConnections
}

function readOptionalConfig(value: JsonValue | undefined): Record<string, string | number | boolean> | undefined {
  if (!isRecord(value) || value.config === undefined) return undefined
  if (!isRecord(value.config)) throw new Error('Expected connection config object')
  const config: Record<string, string | number | boolean> = {}
  for (const [key, item] of Object.entries(value.config)) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') config[key] = item
  }
  return config
}

function readOptionalCredential(value: JsonValue | undefined): Record<string, string> | undefined {
  if (!isRecord(value) || value.credential === undefined) return undefined
  if (!isRecord(value.credential)) throw new Error('Expected connection credential object')
  const credential: Record<string, string> = {}
  for (const [key, item] of Object.entries(value.credential)) {
    if (typeof item === 'string') credential[key] = item
  }
  return credential
}

export const extensionConnectionProcedures = {
  'listExtensionConnections': serviceProcedure.input(jsonInput((params: JsonValue | undefined) => ({
    packageId: readOptionalString(params, 'packageId'),
  }))).query(({ ctx, input }) => requireConnectionService(ctx).listConnections(input.packageId)),

  'saveExtensionConnectionProfile': serviceProcedure.input(jsonInput((params: JsonValue | undefined) => ({
    profileId: readOptionalString(params, 'profileId'),
    packageId: readString(params, 'packageId'),
    target: readOptionalInstallationTarget(params),
    connectionId: readString(params, 'connectionId'),
    displayName: readString(params, 'displayName'),
    config: readOptionalConfig(params),
    credential: readOptionalCredential(params),
  }))).mutation(({ ctx, input }) => requireConnectionService(ctx).saveProfile(input)),

  'deleteExtensionConnectionProfile': serviceProcedure.input(jsonInput((params: JsonValue | undefined) => ({
    profileId: readString(params, 'profileId'),
  }))).mutation(({ ctx, input }) => requireConnectionService(ctx).deleteProfile(input.profileId)),

  'startExtensionConnectionOAuth': serviceProcedure.input(jsonInput((params: JsonValue | undefined) => ({
    packageId: readString(params, 'packageId'),
    target: readOptionalInstallationTarget(params),
    connectionId: readString(params, 'connectionId'),
    profileId: readOptionalString(params, 'profileId'),
    displayName: readOptionalString(params, 'displayName'),
    config: readOptionalConfig(params),
  }))).mutation(({ ctx, input }) => {
    const callbackOrigin = ctx.services.serverOrigin?.() ?? 'http://127.0.0.1:18010'
    return requireConnectionService(ctx).startOAuth({ ...input, callbackOrigin })
  }),
}
