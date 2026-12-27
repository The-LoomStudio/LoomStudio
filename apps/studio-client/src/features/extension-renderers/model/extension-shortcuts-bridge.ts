import type {
  ClientCommandShortcutTrigger,
  ClientShortcutSnapshot,
  ExtensionInstallationTarget,
} from '@loom-studio/extension-sdk'
import type { ManagedExtensionPackage } from '../../../entities/index.js'
import {
  extensionShortcutCommandId,
  formatKeyBindingParts,
  formatKeyBindingText,
  getAllCommandDefinitions,
  isMacPlatform,
  registerCommandHandler,
  registerDynamicCommand,
  resolveBinding,
  subscribeCommandRegistry,
  useKeymapStore,
} from '../../../shared/shortcuts/index.js'
import { clientCommandKey } from './client-actions.js'
import type { ClientExtensionHost } from './client-extension-host.js'

export type ClientExtensionShortcutsBridge = {
  getSnapshot(commandKey: string, commandId: string): ClientShortcutSnapshot | null
  subscribe(listener: () => void): () => void
}

export function readExtensionShortcutSnapshot(commandKey: string, commandId: string): ClientShortcutSnapshot {
  const isMac = isMacPlatform()
  const shortcutId = extensionShortcutCommandId(commandKey)
  const binding = resolveBinding(shortcutId, useKeymapStore.getState().overrides)
  return {
    commandId,
    binding: binding ? { ...binding } : null,
    parts: binding ? formatKeyBindingParts(binding, isMac) : [],
    displayText: binding ? formatKeyBindingText(binding, isMac) : '',
    platform: isMac ? 'mac' : 'other',
  }
}

export function listExtensionModuleShortcutSnapshots(
  packageId: string,
  moduleId: string,
  target?: ExtensionInstallationTarget,
): ClientShortcutSnapshot[] {
  const snapshots: ClientShortcutSnapshot[] = []
  for (const def of getAllCommandDefinitions()) {
    if (
      def.source?.kind === 'extension' &&
      def.source.packageId === packageId &&
      def.source.moduleId === moduleId
    ) {
      const expectedKey = clientCommandKey(packageId, moduleId, def.source.commandId, target)
      if (def.id === extensionShortcutCommandId(expectedKey)) {
        snapshots.push(readExtensionShortcutSnapshot(expectedKey, def.source.commandId))
      }
    }
  }
  return snapshots
}

export function subscribeExtensionShortcutChanges(listener: () => void): () => void {
  const unsubStore = useKeymapStore.subscribe(listener)
  const unsubRegistry = subscribeCommandRegistry(listener)
  return () => {
    unsubStore()
    unsubRegistry()
  }
}

export function createExtensionShortcutsBridge(): ClientExtensionShortcutsBridge {
  return {
    getSnapshot: (commandKey, commandId) => readExtensionShortcutSnapshot(commandKey, commandId),
    subscribe: subscribeExtensionShortcutChanges,
  }
}

/**
 * Registers all declared commands from enabled client extension modules into the shared
 * shortcut registry and command bus, returning a disposer that cleans up all registrations.
 */
export function syncExtensionShortcutCommands(input: {
  packages: readonly ManagedExtensionPackage[]
  host: Pick<ClientExtensionHost, 'isPackageAvailable' | 'executeCommand'>
  onExecutionFailure?: (title: string, message: string) => void
}): () => void {
  const disposers: Array<() => void> = []

  for (const extensionPackage of input.packages) {
    for (const module of extensionPackage.modules) {
      if (module.runtimeKind !== 'client' || !module.desired.enabled) continue
      for (const command of module.contributions.commands ?? []) {
        const key = clientCommandKey(extensionPackage.packageId, module.moduleId, command.id, extensionPackage.target)
        const shortcutId = extensionShortcutCommandId(key)
        const scope = command.shortcut?.when ?? 'global'
        const target = extensionPackage.target ? structuredClone(extensionPackage.target) : undefined

        disposers.push(
          registerDynamicCommand({
            id: shortcutId,
            category: 'extensions',
            scope,
            label: command.title,
            groupLabel: extensionPackage.displayName,
            defaultBinding: command.shortcut?.default ?? null,
            allowInInput: command.shortcut?.allowInInput ?? false,
            allowInModal: false,
            when: () => input.host.isPackageAvailable(extensionPackage),
            source: {
              kind: 'extension',
              packageId: extensionPackage.packageId,
              moduleId: module.moduleId,
              commandId: command.id,
              displayName: extensionPackage.displayName,
            },
          }),
        )

        disposers.push(
          registerCommandHandler(shortcutId, event => {
            if (!input.host.isPackageAvailable(extensionPackage)) return false
            const snapshot = readExtensionShortcutSnapshot(key, command.id)
            const trigger: ClientCommandShortcutTrigger | undefined = snapshot.binding
              ? {
                  binding: snapshot.binding,
                  displayText: snapshot.displayText,
                  scope,
                  repeat: event.repeat,
                }
              : undefined
            void input.host.executeCommand({
              packageId: extensionPackage.packageId,
              moduleId: module.moduleId,
              commandId: command.id,
              ...(target ? { target } : {}),
              sourceSurface: 'shortcut',
              ...(trigger ? { shortcut: trigger } : {}),
            }).then(result => {
              if (result.status === 'failed') {
                input.onExecutionFailure?.(command.title, result.message)
              }
            })
            return true
          }),
        )
      }
    }
  }

  return () => {
    for (const dispose of disposers) dispose()
  }
}
