import { resourceDownloadsRouter } from './resource-downloads.js'
import { dashboardRouter } from './dashboard.js'
import { observabilityProcedures } from './application/observability.js'
import { agentsProcedures } from './application/agents.js'
import { cardsProcedures } from './application/cards.js'
import { extensionConnectionProcedures } from './application/extension-connections.js'
import { extensionRecordsProcedures } from './application/extension-records.js'
import { loomScriptsProcedures } from './application/loom-scripts.js'
import { portablePayloadsProcedures } from './application/portable-payloads.js'
import { providersProcedures } from './application/providers.js'
import { userProfilesProcedures } from './application/user-profiles.js'
import { userBackgroundsProcedures } from './application/user-backgrounds.js'
import { statesProcedures } from './application/states.js'
import { searchProcedures } from './application/search.js'
import { textTransformsProcedures } from './application/text-transforms.js'
import { timelineProcedures } from './application/timeline.js'
import { workspacesProcedures } from './application/workspaces.js'
import { safetyNetProcedures } from './application/safety-net.js'
import { t } from './context.js'
import { extensionsRouter, platformRouters } from './kernel.js'
import { aiRouter, logsRouter, officialRouter, settingsRouter } from './services.js'

export const studioTrpcRouter = t.router({
  resourceDownloads: resourceDownloadsRouter,
  dashboard: dashboardRouter,
  ...platformRouters,
  extensions: extensionsRouter,
  official: officialRouter, settings: settingsRouter, logs: logsRouter, ai: aiRouter,
  application: t.router({
    ...observabilityProcedures,
    ...agentsProcedures,
    ...loomScriptsProcedures,
    ...cardsProcedures,
    ...extensionConnectionProcedures,
    ...extensionRecordsProcedures,
    ...portablePayloadsProcedures,
    ...providersProcedures,
    ...userProfilesProcedures,
    ...userBackgroundsProcedures,
    ...statesProcedures,
    ...searchProcedures,
    ...textTransformsProcedures,
    ...timelineProcedures,
    ...workspacesProcedures,
    ...safetyNetProcedures,
  }),
})
export type AppRouter = typeof studioTrpcRouter

export type { NetworkProxyMode } from '@loom-studio/kernel/platform'
export type { BackupEntry, BackupKind, BackupReceipt } from '../../backup/backup-service.js'
