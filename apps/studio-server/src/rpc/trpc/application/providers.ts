import type {
  ApplicationRuntime
} from '@loom-studio/application-runtime'
import type { JsonValue } from '@loom-studio/shared'
import {
  readOptionalNumber,
  readOptionalObject,
  readOptionalString,
  readOptionalStringArray,
  readOptionalStringRecord,
  readRequiredStringRecord,
  readString,
} from '../../rpc-params.js'
import { jsonInput, procedure } from '../context.js'

export const providersProcedures = {
  'createProviderProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['createProviderProfile']>[0] => {
    return {
      providerExtensionId: readString(params, 'providerExtensionId'),
      displayName: readString(params, 'displayName'),
      config: readOptionalObject(params, 'config'),
      enabledModelIds: readOptionalStringArray(params, 'enabledModelIds'),
      modelConfigs: readModelConfigs(params),
      credential: readOptionalStringRecord(params, 'credential'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.createProviderProfile(input, ctx.request)),
  'getProviderProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['getProviderProfile']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
    }
  })).query(({ ctx, input }) => ctx.runtime.getProviderProfile(input)),
  'listProviderProfiles': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['listProviderProfiles']>[0] => {
    return {
      cursor: readOptionalString(params, 'cursor'),
      limit: readOptionalNumber(params, 'limit'),
    }
  })).query(({ ctx, input }) => ctx.runtime.listProviderProfiles(input)),
  'updateProviderProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['updateProviderProfile']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
      displayName: readOptionalString(params, 'displayName'),
      config: readOptionalObject(params, 'config'),
      enabledModelIds: readOptionalStringArray(params, 'enabledModelIds'),
      tokenMultipliers: readTokenMultipliers(params),
      modelConfigs: readModelConfigs(params),
      credential: readOptionalStringRecord(params, 'credential'),
      expectedVersion: readOptionalNumber(params, 'expectedVersion'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.updateProviderProfile(input, ctx.request)),
  'replaceProviderCredential': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['replaceProviderCredential']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
      credential: readRequiredStringRecord(params, 'credential'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.replaceProviderCredential(input, ctx.request)),
  'clearProviderCredential': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['clearProviderCredential']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.clearProviderCredential(input, ctx.request)),
  'deleteProviderProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['deleteProviderProfile']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.deleteProviderProfile(input, ctx.request)),
  'createAiCapabilityProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['createAiCapabilityProfile']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
      capabilityId: readString(params, 'capabilityId'),
      displayName: readString(params, 'displayName'),
      config: readOptionalObject(params, 'config'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.createAiCapabilityProfile(input, ctx.request)),
  'getAiCapabilityProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['getAiCapabilityProfile']>[0] => {
    return {
      profileId: readString(params, 'profileId'),
    }
  })).query(({ ctx, input }) => ctx.runtime.getAiCapabilityProfile(input)),
  'listAiCapabilityProfiles': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['listAiCapabilityProfiles']>[0] => {
    return {
      providerProfileId: readOptionalString(params, 'providerProfileId'),
      capabilityId: readOptionalString(params, 'capabilityId'),
      cursor: readOptionalString(params, 'cursor'),
      limit: readOptionalNumber(params, 'limit'),
    }
  })).query(({ ctx, input }) => ctx.runtime.listAiCapabilityProfiles(input)),
  'updateAiCapabilityProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['updateAiCapabilityProfile']>[0] => {
    return {
      profileId: readString(params, 'profileId'),
      providerProfileId: readOptionalString(params, 'providerProfileId'),
      displayName: readOptionalString(params, 'displayName'),
      config: readOptionalObject(params, 'config'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.updateAiCapabilityProfile(input, ctx.request)),
  'deleteAiCapabilityProfile': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['deleteAiCapabilityProfile']>[0] => {
    return {
      profileId: readString(params, 'profileId'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.deleteAiCapabilityProfile(input, ctx.request)),
  'listProviderModels': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['listProviderModels']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
    }
  })).query(({ ctx, input }) => ctx.runtime.listProviderModels(input, ctx.request)),
  'pingProviderModel': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['pingProviderModel']>[0] => {
    return {
      providerProfileId: readString(params, 'providerProfileId'),
      modelId: readString(params, 'modelId'),
      text: readOptionalString(params, 'text'),
    }
  })).mutation(({ ctx, input }) => ctx.runtime.pingProviderModel(input, ctx.request)),
  'getDefaultModel': procedure.query(({ ctx }) => ctx.runtime.getDefaultModel()),
  'setDefaultModel': procedure.input(jsonInput((params: JsonValue | undefined): Parameters<ApplicationRuntime['setDefaultModel']>[0] => {
    const raw = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, JsonValue>).model : undefined
    if (raw === null || raw === undefined) return { model: null }
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected model object or null')
    const record = raw as Record<string, JsonValue>
    if (typeof record.providerProfileId !== 'string' || typeof record.modelId !== 'string') {
      throw new Error('Expected providerProfileId and modelId strings')
    }
    return { model: { providerProfileId: record.providerProfileId, modelId: record.modelId } }
  })).mutation(({ ctx, input }) => ctx.runtime.setDefaultModel(input, ctx.request)),
}

function readTokenMultipliers(params: JsonValue | undefined): Record<string, number> | undefined {
  const value = readOptionalObject(params, 'tokenMultipliers')
  if (value === undefined) return undefined
  for (const [key, multiplier] of Object.entries(value)) {
    if (!key.trim() || typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0) {
      throw new Error('Expected positive tokenMultipliers number record')
    }
  }
  return value as Record<string, number>
}

function readModelConfigs(params: JsonValue | undefined): Parameters<ApplicationRuntime['updateProviderProfile']>[0]['modelConfigs'] {
  const value = readOptionalObject(params, 'modelConfigs')
  if (value === undefined) return undefined
  for (const [key, entry] of Object.entries(value)) {
    if (!key.trim() || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Expected modelConfigs object record')
    }
  }
  return value as Parameters<ApplicationRuntime['updateProviderProfile']>[0]['modelConfigs']
}
