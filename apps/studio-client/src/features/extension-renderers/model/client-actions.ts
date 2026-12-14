import type {
  ClientActionPlacement,
  ClientActionSurface,
  ClientCommandDeclaration,
  ClientCommandInvocationContext,
  ExtensionInstallationTarget,
} from '@loom-studio/extension-sdk'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import type { ManagedExtensionPackage } from '../../../entities/index.js'

export type ResolvedClientAction = {
  target?: ExtensionInstallationTarget
  key: string
  packageId: string
  moduleId: string
  command: ClientCommandDeclaration
  placement: ClientActionPlacement
}

export function clientModuleKey(packageId: string, moduleId: string, target?: ExtensionInstallationTarget): string {
  return target?.kind === 'card'
    ? JSON.stringify([extensionInstallationId(packageId, target), moduleId])
    : `${packageId}/${moduleId}`
}

export function clientCommandKey(packageId: string, moduleId: string, commandId: string, target?: ExtensionInstallationTarget): string {
  return `${clientModuleKey(packageId, moduleId, target)}/${commandId}`
}

export function listClientActions(input: {
  packages: readonly ManagedExtensionPackage[]
  surface: ClientActionSurface
  context: ClientCommandInvocationContext
  isAvailable?(extensionPackage: ManagedExtensionPackage): boolean
}): ResolvedClientAction[] {
  const actions: ResolvedClientAction[] = []
  for (const extensionPackage of input.packages) {
    if (input.isAvailable && !input.isAvailable(extensionPackage)) continue
    if (extensionPackage.target?.kind === 'card' && extensionPackage.target.cardId !== input.context.cardId) continue
    for (const module of extensionPackage.modules) {
      if (module.runtimeKind !== 'client' || !module.desired.enabled) continue
      const commands = new Map((module.contributions.commands ?? []).map(command => [command.id, command]))
      for (const placement of module.contributions.actions ?? []) {
        if (placement.surface !== input.surface || !matchesClientActionCondition(placement, input.context)) continue
        const command = commands.get(placement.commandId)
        if (!command) continue
        actions.push({
          key: `${clientCommandKey(extensionPackage.packageId, module.moduleId, command.id, extensionPackage.target)}@${placement.surface}@${placement.group ?? ''}`,
          packageId: extensionPackage.packageId,
          ...(extensionPackage.target ? { target: structuredClone(extensionPackage.target) } : {}),
          moduleId: module.moduleId,
          command,
          placement,
        })
      }
    }
  }
  return actions.sort((left, right) => {
    const group = (left.placement.group ?? '').localeCompare(right.placement.group ?? '')
    if (group) return group
    const suggested = (left.placement.suggestedOrder ?? 0) - (right.placement.suggestedOrder ?? 0)
    return suggested || left.key.localeCompare(right.key)
  })
}

export function matchesClientActionCondition(
  placement: ClientActionPlacement,
  context: ClientCommandInvocationContext,
): boolean {
  if (placement.when?.active === 'timeline' && !context.timelineId) return false
  if (placement.when?.active === 'agent-session' && !context.agentSessionId) return false
  if (placement.when?.messageRole && context.messageRole && placement.when.messageRole !== context.messageRole) return false
  return true
}
