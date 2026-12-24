import type { StudioRpcInputs, StudioRpcOutputs } from '../shared/api/trpc-client.js'

export type ObservationListInput = Exclude<StudioRpcInputs['application']['observations.list'], void | undefined>
export type ObservationListResult = StudioRpcOutputs['application']['observations.list']
export type ObservationSummary = ObservationListResult['records'][number]
export type ObservationDetail = NonNullable<StudioRpcOutputs['application']['observations.get']>
export type ObservationEntry = NonNullable<StudioRpcOutputs['application']['observations.getRequest']>
export type ObservationBuild = NonNullable<ObservationEntry['build']>
export type ObservationSource = NonNullable<ObservationBuild['sources']>[number]
export type ObservationVariable = NonNullable<ObservationBuild['variables']>[number]
export type PreviewAgentTurnResult = StudioRpcOutputs['application']['previewAgentTurn']
export type EnvironmentSnapshotResult = StudioRpcOutputs['application']['observations.getEnvironmentSnapshot']
export type EnvironmentSnapshotFile = EnvironmentSnapshotResult['files'][number]
export type EnvironmentSnapshotScript = EnvironmentSnapshotResult['scripts'][number]
