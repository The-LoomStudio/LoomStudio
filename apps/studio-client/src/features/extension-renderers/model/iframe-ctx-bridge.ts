import type { ClientRendererRegistration } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import { isFrameRecord, serveFrameRequests } from '../../../shared/iframe-runtime/frame-channel.js'
import { readClientNotification, readClientNotificationId } from '../../../shared/extension-renderer-runtime/renderer-notifications.js'

export function serveIframeContext(port: MessagePort, notifications: ClientRendererRegistration['frameNotifications'], onInvalidMessage: () => void) {
  return serveFrameRequests(port, {
    onInvalidMessage,
    async handle(method, params) {
      if (method !== 'notifications.show' && method !== 'notifications.dismiss') {
        throw Object.assign(new Error('Unknown iframe method'), { code: 'ctx.unknown_method' })
      }
      if (!notifications) throw Object.assign(new Error('Notification capability is unavailable'), { code: 'capability.denied' })
      notifications.signal.throwIfAborted()
      if (method === 'notifications.show') {
        await notifications.show(readClientNotification(params))
        return null
      }
      if (!isFrameRecord(params) || Object.keys(params).some(key => key !== 'id')) {
        throw Object.assign(new Error('Invalid notification id'), { code: 'ctx.invalid_request' })
      }
      await notifications.dismiss?.(readClientNotificationId(params.id))
      return null
    },
  })
}
