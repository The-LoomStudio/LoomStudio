import { createId } from '@loom-studio/shared'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'

export function createScriptTemplate(t: Translator = defaultT): string {
  return [
    '// ==LoomScript==',
    '// @format 1',
    `// @id script.${createId('script')}`,
    `// @name ${t('scripts.template.newScript')}`,
    '// @version 1.0.0',
    '// @runtime client',
    '// @tag utility',
    `// @setting ${JSON.stringify({ key: 'message', label: t('scripts.template.settingMessageLabel'), description: t('scripts.template.settingMessageDescription'), type: 'string', default: t('scripts.template.settingMessageDefault') })}`,
    '// ==/LoomScript==',
    '',
    'export function activate(ctx) {',
    '  ctx.logger.info(ctx.scriptSettings.message)',
    '}',
    '',
  ].join('\n')
}

export function createTextRuleScriptTemplate(t: Translator = defaultT): string {
  return [
    '---', `id: rule.${createId('rule')}`, `name: ${t('scripts.template.newTextRule')}`, 'version: 1.0.0', 'tags: [text]',
    `regex: '${t('scripts.template.replaceText').replaceAll("'", "''")}'`, 'regex_flags: g', 'phases: [display]', 'roles: [assistant]', 'order: 0', 'streaming: false', '---',
    t('scripts.template.replacement'),
  ].join('\n')
}
