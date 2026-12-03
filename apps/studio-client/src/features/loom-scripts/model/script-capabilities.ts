import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'

export function scriptCapabilityLabel(capability: string, t: Translator = defaultT): string {
  if (capability === 'runtime.client') return t('scripts.capability.runtime.client')
  if (capability === 'runtime.client-worker') return t('scripts.capability.runtime.clientWorker')
  if (capability === 'runtime.server') return t('scripts.capability.runtime.server')
  if (capability === 'configs.read') return t('scripts.capability.configs.read')
  if (capability === 'configs.write') return t('scripts.capability.configs.write')
  return capability
}
