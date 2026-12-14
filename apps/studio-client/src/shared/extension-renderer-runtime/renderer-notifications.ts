import type { ClientNotification } from '@loom-studio/extension-sdk'
import { isFrameRecord } from '../iframe-runtime/frame-channel.js'

const allowedNotificationLevels = ['info', 'success', 'warning', 'error', 'loading'] as const
const allowedNotificationKeys = new Set(['id', 'message', 'description', 'level', 'persistent'])

export function readClientNotificationId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) {
    throw Object.assign(new Error('Invalid notification id'), { code: 'ctx.invalid_request' })
  }
  return value
}

export function readClientNotification(value: unknown): ClientNotification {
  if (!isFrameRecord(value)
    || typeof value.message !== 'string'
    || !value.message.trim()
    || value.message.length > 1000
    || (value.id !== undefined && (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 128))
    || (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 2000))
    || (value.level !== undefined && (typeof value.level !== 'string' || !allowedNotificationLevels.includes(value.level as (typeof allowedNotificationLevels)[number])))
    || (value.persistent !== undefined && typeof value.persistent !== 'boolean')
    || Object.keys(value).some(key => !allowedNotificationKeys.has(key))) {
    throw Object.assign(new Error('Invalid plain-text notification'), { code: 'ctx.invalid_request' })
  }
  return {
    ...(value.id !== undefined ? { id: value.id } : {}),
    message: value.message,
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.level !== undefined ? { level: value.level as ClientNotification['level'] } : {}),
    ...(value.persistent !== undefined ? { persistent: value.persistent } : {}),
  }
}

export function createRendererNotifications(
  show: (owner: string, input: ClientNotification) => void,
  dismiss?: (id: string) => void,
) {
  const windows = new Map<string, number[]>()
  const activeIds = new Map<string, Set<string>>()
  const persistentIds = new Map<string, Set<string>>()

  function consumeQuota(owner: string): void {
    const now = Date.now()
    for (const [key, times] of windows) {
      if (times.at(-1)! <= now - 10_000) windows.delete(key)
    }
    const recent = (windows.get(owner) ?? []).filter(time => time > now - 10_000)
    if (recent.length >= 3) throw Object.assign(new Error('Notification rate limit exceeded'), { code: 'ctx.rate_limited' })
    recent.push(now)
    windows.set(owner, recent)
  }

  return {
    show(owner: string, input: unknown): void {
      const notification = readClientNotification(input)
      const scopedId = notification.id !== undefined ? `${owner}:${notification.id}` : undefined
      const ownerActive = activeIds.get(owner)
      const isUpdate = scopedId !== undefined && ownerActive?.has(scopedId) === true
      if (!isUpdate) {
        consumeQuota(owner)
      }
      if (scopedId !== undefined) {
        if (ownerActive) ownerActive.add(scopedId)
        else activeIds.set(owner, new Set([scopedId]))

        if (notification.persistent === true || notification.level === 'loading') {
          const ownerPersistent = persistentIds.get(owner)
          if (ownerPersistent) ownerPersistent.add(scopedId)
          else persistentIds.set(owner, new Set([scopedId]))
        } else {
          persistentIds.get(owner)?.delete(scopedId)
        }
      }
      show(owner, scopedId !== undefined ? { ...notification, id: scopedId } : notification)
    },
    dismiss(owner: string, id: unknown): void {
      const validId = readClientNotificationId(id)
      const scopedId = `${owner}:${validId}`
      activeIds.get(owner)?.delete(scopedId)
      persistentIds.get(owner)?.delete(scopedId)
      dismiss?.(scopedId)
    },
    clearOwner(owner: string): void {
      const ownerPersistent = persistentIds.get(owner)
      if (ownerPersistent) {
        for (const scopedId of ownerPersistent) dismiss?.(scopedId)
        persistentIds.delete(owner)
      }
      activeIds.delete(owner)
    },
  }
}
