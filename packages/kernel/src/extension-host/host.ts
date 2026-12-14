import { createId } from '@loom-studio/shared'
import { extensionInstallationId, type ExtensionInstallationTarget, type ExtensionManifest } from '@loom-studio/extension-sdk'
import {
  type ExtensionHost,
  type ExtensionHostOptions,
  type ExtensionInstance,
  type ExtensionModuleRecord,
  type ExtensionModuleSummary,
  type ExtensionServiceRegistry,
} from './types.js'
import { parseExtensionManifest, readManifest, serverModules, contributionCounts } from './manifest.js'
import { assertScopeActive, moduleKey } from './storage.js'
import {
  createContext,
  createExtensionScope,
  disposeFailedActivation,
  hasContributionMismatch,
  isLiveInstance,
  loadServerModule,
  reportDiagnostic,
  stopInstance,
  toSummary,
} from './instance.js'

export function createExtensionHost(options: ExtensionHostOptions): ExtensionHost & Required<Pick<ExtensionHost, 'registerModule'>> {
  const records = new Map<string, ExtensionModuleRecord>()
  const services = createExtensionServiceRegistry()

  return {
    registerModule: input => {
      const manifest = parseExtensionManifest(structuredClone(input.manifest))
      const moduleManifest = serverModules(manifest).find(module => module.id === input.moduleId)
      if (!moduleManifest) throw new Error(`Server module not found: ${input.moduleId}`)
      const target: ExtensionInstallationTarget = structuredClone(input.target ?? { kind: 'global' as const })
      const key = installedModuleKey(manifest.id, moduleManifest.id, target)
      const previous = records.get(key)
      if (previous?.instance && isLiveInstance(previous.instance.state)) {
        throw new Error(`Cannot replace active extension module: ${key}`)
      }
      const record: ExtensionModuleRecord = {
        kind: input.kind ?? 'extension',
        target,
        directory: '',
        packageManifest: manifest,
        moduleManifest,
        state: 'manifestValidated',
        load: input.load,
        grantCapabilities: input.grantCapabilities ? {
          ...(input.grantCapabilities.events !== undefined ? { events: [...input.grantCapabilities.events] } : {}),
          ...(input.grantCapabilities.assets !== undefined ? { assets: [...input.grantCapabilities.assets] } : {}),
        } : undefined,
        transformContext: input.transformContext,
      }
      records.set(key, record)
      return toSummary(record)
    },
    discover: async (directory, target = { kind: 'global' }) => {
      const manifest = readManifest(directory)
      const summaries: ExtensionModuleSummary[] = []
      for (const moduleManifest of serverModules(manifest)) {
        const key = installedModuleKey(manifest.id, moduleManifest.id, target)
        const previous = records.get(key)
        // Invariant: Re-discovering an active extension module is forbidden to prevent tearing live runtime states.
        if (previous?.instance && isLiveInstance(previous.instance.state)) {
          throw new Error(`Cannot rediscover active extension module: ${key}`)
        }
        const record: ExtensionModuleRecord = {
          kind: 'extension',
          target: structuredClone(target),
          directory,
          packageManifest: manifest,
          moduleManifest,
          state: 'manifestValidated',
          instance: previous?.instance,
        }
        records.set(key, record)
        summaries.push(toSummary(record))
      }
      options.logger?.info(`${manifest.id} discovered`, {
        event: 'extension.discovered',
        extension: { packageId: manifest.id, runtime: 'server', ...(target.kind === 'card' ? { installationId: extensionInstallationId(manifest.id, target) } : {}) },
        data: {
          packageId: manifest.id,
          version: manifest.version,
          serverModuleCount: summaries.length,
          outcome: 'completed',
          detail: `v${manifest.version} · ${summaries.length} server modules`,
        },
      })
      return summaries
    },

    activate: (packageId, moduleId, target = { kind: 'global' }) => activateRecord(packageId, moduleId, records, options, target, services),

    activateAll: async () => {
      const summaries: ExtensionModuleSummary[] = []
      for (const record of sortRecordsTopologically(records.values())) {
        summaries.push(await activateRecord(record.packageManifest.id, record.moduleManifest.id, records, options, record.target, services))
      }
      return summaries
    },

    reload: async (packageId, moduleId, target = { kind: 'global' }) => {
      const record = records.get(installedModuleKey(packageId, moduleId, target))
      if (!record) throw new Error(`Extension module not found: ${moduleKey(packageId, moduleId)}`)
      await stopInstance(record, options)
      return activateRecord(packageId, moduleId, records, options, target, services)
    },

    dispose: async (packageId, moduleId, target = { kind: 'global' }) => {
      const key = moduleKey(packageId, moduleId)
      const record = records.get(installedModuleKey(packageId, moduleId, target))
      if (!record) return
      try {
        await stopInstance(record, options)
      } finally {
        record.state = 'disabled'
        options.logger?.info(`${key} disposed`, {
          event: 'extension.disposed',
          extension: {
            packageId,
            moduleId,
            runtime: 'server',
            ...(target.kind === 'card' ? { installationId: extensionInstallationId(packageId, target) } : {}),
            ...(record.instance ? { instanceId: record.instance.instanceId } : {}),
          },
          data: {
            packageId,
            moduleId,
            ...(record.instance ? { instanceId: record.instance.instanceId } : {}),
            state: record.instance?.state ?? record.state,
            outcome: record.instance?.state === 'dispose_failed' ? 'failed' : 'completed',
            detail: `state ${record.instance?.state ?? record.state}`,
          },
        })
      }
    },

    forget: async (packageId, moduleId, target = { kind: 'global' }) => {
      await stopAndForgetRecord(packageId, moduleId, records, options, target)
    },

    // Invariant: Disposes active extensions in reverse topological dependency order; aggregates all teardown errors.
    disposeAll: async () => {
      const errors: unknown[] = []
      for (const record of sortRecordsTopologically(records.values()).reverse()) {
        if (!record.instance || !isLiveInstance(record.instance.state)) continue
        try {
          await stopInstance(record, options)
        } catch (error) {
          errors.push(error)
        }
        record.state = 'disabled'
      }
      if (errors.length > 0) throw new AggregateError(errors, 'One or more extensions failed to dispose')
    },

    list: listOptions => [...records.values()]
      .filter(record => listOptions?.includeScripts === true || (record.kind ?? 'extension') !== 'script')
      .map(toSummary),
    diagnostics: (packageId, moduleId) => options.diagnostics.list({ packageId, moduleId }),
  }
}

async function stopAndForgetRecord(
  packageId: string,
  moduleId: string,
  records: Map<string, ExtensionModuleRecord>,
  options: ExtensionHostOptions,
  target: ExtensionInstallationTarget,
): Promise<void> {
  const key = installedModuleKey(packageId, moduleId, target)
  const record = records.get(key)
  if (!record) return
  try {
    await stopInstance(record, options)
  } finally {
    records.delete(key)
  }
}

/**
 * Activates an extension module inside an isolated AsyncLocalStorage scope.
 * Failure semantics: On activation error, triggers disposeFailedActivation immediately to eliminate orphaned resources.
 */
async function activateRecord(
  packageId: string,
  moduleId: string,
  records: Map<string, ExtensionModuleRecord>,
  options: ExtensionHostOptions,
  target: ExtensionInstallationTarget,
  services: ExtensionServiceRegistry,
): Promise<ExtensionModuleSummary> {
  const key = moduleKey(packageId, moduleId)
  const record = records.get(installedModuleKey(packageId, moduleId, target))
  if (!record) throw new Error(`Extension module not found: ${key}`)
  if (record.instance && isLiveInstance(record.instance.state)) {
    throw new Error(`Extension module already active: ${key}`)
  }

  const startedAt = performance.now()
  const instanceId = createId('extinst')
  const extension = { packageId, moduleId, instanceId, runtime: 'server' as const,
    ...(target.kind === 'card' ? { installationId: extensionInstallationId(packageId, target) } : {}) }
  const instance: ExtensionInstance = {
    instanceId,
    state: 'created',
    scope: createExtensionScope(instanceId),
    registeredRpcNames: new Set(),
    registeredEventNames: new Set(),
    registeredAiProviderIds: new Set(),
    registeredAgentToolIds: new Set(),
    grantedEventCapabilities: [...new Set(
      record.grantCapabilities
        ? (record.grantCapabilities.events ?? [])
        : (options.grantEventCapabilities?.(record.packageManifest, record.moduleManifest, structuredClone(record.target)) ?? []),
    )],
    grantedAssetCapabilities: [...new Set(
      record.grantCapabilities
        ? (record.grantCapabilities.assets ?? [])
        : (options.grantAssetCapabilities?.(record.packageManifest, record.moduleManifest, structuredClone(record.target)) ?? []),
    )],
  }
  record.instance = instance
  record.state = 'activating'
  instance.state = 'activating'
  options.logger?.info(`${key} activation started`, {
    event: 'extension.activation.started',
    extension,
    data: {
      packageId,
      moduleId,
      instanceId,
      version: record.packageManifest.version,
      state: instance.state,
      outcome: 'running',
      detail: `v${record.packageManifest.version}`,
    },
  })

  try {
    const module = await loadServerModule(record, instanceId, options)
    record.state = 'loaded'
    await instance.scope.run(() => {
      const baseContext = createContext(record, instance, options, services)
      const activationContext = record.transformContext ? record.transformContext(baseContext) : baseContext
      return module.activate(activationContext)
    })
    // Boundary: Compares runtime contribution registrations against manifest; degrades state on discrepancy.
    const mismatched = hasContributionMismatch(record, instance, options)
    instance.state = mismatched ? 'degraded' : 'active'
    record.state = instance.state
    const durationMs = elapsedMs(startedAt)
    options.logger?.info(`${key} activation completed`, {
      event: 'extension.activation.completed',
      extension,
      data: {
        packageId,
        moduleId,
        instanceId,
        version: record.packageManifest.version,
        state: instance.state,
        durationMs,
        contributions: contributionCounts(record.moduleManifest),
        outcome: 'completed',
        detail: `state ${record.state}`,
      },
    })
  } catch (error) {
    instance.state = 'activation_failed'
    record.state = 'disabled'
    reportDiagnostic(options.diagnostics, record, instanceId, {
      severity: 'error',
      code: 'extension.activation_failed',
      message: error instanceof Error ? error.message : String(error),
      source: 'extension-host',
    })
    await disposeFailedActivation(record, options)
    const durationMs = elapsedMs(startedAt)
    options.logger?.error(`${key} activation failed`, {
      event: 'extension.activation.failed',
      extension,
      data: {
        packageId,
        moduleId,
        instanceId,
        version: record.packageManifest.version,
        state: instance.state,
        durationMs,
        outcome: 'failed',
        detail: `state ${instance.state}`,
        failureType: readSafeFailureType(error),
      },
    })
  }

  return toSummary(record)
}

function elapsedMs(startedAt: number): number {
  return Number((performance.now() - startedAt).toFixed(2))
}

const safeFailureTypes = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'])

function readSafeFailureType(error: unknown): string {
  return error instanceof Error && safeFailureTypes.has(error.name) ? error.name : 'Error'
}

function createExtensionServiceRegistry(): ExtensionServiceRegistry {
  const entries = new Map<string, { token: symbol; implementation: unknown }>()
  const scopeKey = (target: ExtensionInstallationTarget): string =>
    target.kind === 'global' ? 'global' : `card:${target.cardId}`

  const registry: ExtensionServiceRegistry = {
    provide: (record, instance, serviceId, implementation) => {
      assertScopeActive(instance)
      const packageId = record.packageManifest.id
      if (typeof serviceId !== 'string' || !serviceId.startsWith(`${packageId}/`)) {
        throw new Error(`Extension service ID must use package namespace "${packageId}/": ${String(serviceId)}`)
      }
      const localName = serviceId.slice(packageId.length + 1)
      if (!localName || localName !== localName.trim()) {
        throw new Error(`Extension service ID must specify a non-empty service name: ${serviceId}`)
      }
      if (implementation === undefined) {
        throw new Error(`Extension service implementation cannot be undefined: ${serviceId}`)
      }
      const key = `${scopeKey(record.target)}::${serviceId}`
      if (entries.has(key)) {
        throw new Error(`Extension service is already registered: ${serviceId}`)
      }
      const token = Symbol(serviceId)
      entries.set(key, { token, implementation })
      const handle = {
        dispose: () => {
          if (entries.get(key)?.token === token) entries.delete(key)
        },
      }
      instance.scope.track(`service:${serviceId}`, handle)
      return handle
    },
    get: <TService = unknown>(record: ExtensionModuleRecord, instance: ExtensionInstance, serviceId: string): TService | undefined => {
      assertScopeActive(instance)
      const slashIndex = typeof serviceId === 'string' ? serviceId.indexOf('/') : -1
      if (slashIndex <= 0 || slashIndex === serviceId.length - 1) {
        throw new Error(`Extension service ID must use "<packageId>/<name>" format: ${String(serviceId)}`)
      }
      const providerPackageId = serviceId.slice(0, slashIndex)
      const consumerPackageId = record.packageManifest.id
      if (providerPackageId === consumerPackageId) {
        return entries.get(`${scopeKey(record.target)}::${serviceId}`)?.implementation as TService | undefined
      }
      const dependency = record.packageManifest.dependencies?.find(item => item.id === providerPackageId)
      if (!dependency) {
        throw new Error(`Extension ${consumerPackageId} must declare a dependency on ${providerPackageId} to access service ${serviceId}`)
      }
      if (record.target.kind === 'global') {
        if (dependency.target === 'card') return undefined
        return entries.get(`global::${serviceId}`)?.implementation as TService | undefined
      }
      const cardKey = `${scopeKey(record.target)}::${serviceId}`
      const globalKey = `global::${serviceId}`
      if (dependency.target === 'card') return entries.get(cardKey)?.implementation as TService | undefined
      if (dependency.target === 'global') return entries.get(globalKey)?.implementation as TService | undefined
      return (entries.get(cardKey) ?? entries.get(globalKey))?.implementation as TService | undefined
    },
    require: <TService = unknown>(record: ExtensionModuleRecord, instance: ExtensionInstance, serviceId: string): TService => {
      const implementation = registry.get<TService>(record, instance, serviceId)
      if (implementation === undefined) {
        throw new Error(`Required extension service is not available: ${serviceId}`)
      }
      return implementation
    },
  }

  return registry
}

/**
 * Orders items topologically by manifest `dependencies` (dependencies before dependents)
 * while preserving deterministic lexicographic ordering among independent packages and safely breaking cycles.
 */
export function sortByManifestDependencies<T>(
  items: Iterable<T>,
  select: (item: T) => {
    packageId: string
    target?: ExtensionInstallationTarget
    dependencies?: ExtensionManifest['dependencies']
    sortKey?: string
  },
): T[] {
  type Group = {
    installKey: string
    target: ExtensionInstallationTarget
    dependencies?: ExtensionManifest['dependencies']
    groupSortKey: string
    entries: Array<{ item: T; sortKey: string }>
  }
  const groupMap = new Map<string, Group>()
  for (const item of items) {
    const info = select(item)
    const target = info.target ?? { kind: 'global' as const }
    const installKey = extensionInstallationId(info.packageId, target)
    const sortKey = info.sortKey ?? installKey
    const existing = groupMap.get(installKey)
    if (existing) {
      existing.entries.push({ item, sortKey })
      if (!existing.dependencies && info.dependencies) existing.dependencies = info.dependencies
    } else {
      groupMap.set(installKey, {
        installKey,
        target,
        dependencies: info.dependencies,
        groupSortKey: sortKey,
        entries: [{ item, sortKey }],
      })
    }
  }
  const groups = [...groupMap.values()]
  for (const group of groups) {
    group.entries.sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    group.groupSortKey = group.entries[0]!.sortKey
  }
  groups.sort((left, right) => left.groupSortKey.localeCompare(right.groupSortKey))

  const indexByInstallKey = new Map<string, number>()
  groups.forEach((group, index) => indexByInstallKey.set(group.installKey, index))

  const inDegree = new Int32Array(groups.length)
  const dependents: number[][] = Array.from({ length: groups.length }, () => [])

  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!
    const seen = new Set<number>()
    for (const dependency of group.dependencies ?? []) {
      const candidateKeys = group.target.kind === 'global'
        ? (dependency.target === 'card' ? [] : [extensionInstallationId(dependency.id, { kind: 'global' })])
        : dependency.target === 'card'
          ? [extensionInstallationId(dependency.id, group.target)]
          : dependency.target === 'global'
            ? [extensionInstallationId(dependency.id, { kind: 'global' })]
            : [extensionInstallationId(dependency.id, { kind: 'global' }), extensionInstallationId(dependency.id, group.target)]
      for (const candidateKey of candidateKeys) {
        const depIndex = indexByInstallKey.get(candidateKey)
        if (depIndex === undefined || depIndex === index || seen.has(depIndex)) continue
        seen.add(depIndex)
        dependents[depIndex]!.push(index)
        inDegree[index] += 1
      }
    }
  }

  const visited = new Uint8Array(groups.length)
  const ordered: T[] = []
  for (let step = 0; step < groups.length; step += 1) {
    let picked = -1
    for (let index = 0; index < groups.length; index += 1) {
      if (!visited[index] && inDegree[index] === 0) {
        picked = index
        break
      }
    }
    if (picked === -1) {
      for (let index = 0; index < groups.length; index += 1) {
        if (!visited[index]) {
          picked = index
          break
        }
      }
    }
    visited[picked] = 1
    for (const entry of groups[picked]!.entries) ordered.push(entry.item)
    for (const dependentIndex of dependents[picked]!) inDegree[dependentIndex] -= 1
  }
  return ordered
}

function sortRecordsTopologically(records: Iterable<ExtensionModuleRecord>): ExtensionModuleRecord[] {
  return sortByManifestDependencies(records, record => ({
    packageId: record.packageManifest.id,
    target: record.target,
    dependencies: record.packageManifest.dependencies,
    sortKey: installedModuleKey(record.packageManifest.id, record.moduleManifest.id, record.target),
  }))
}

function installedModuleKey(packageId: string, moduleId: string, target: ExtensionInstallationTarget): string {
  return JSON.stringify([extensionInstallationId(packageId, target), moduleId])
}
