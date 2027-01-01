import type { Translator } from '../../shared/i18n/index.js'
import type { SettingsCategory } from './settings-panel.js'

export type AppearanceSubTab = 'general' | 'background' | 'material'

export type SettingsSearchEntry = {
  id: string
  category: SettingsCategory
  subTab?: AppearanceSubTab
  expandAdvanced?: boolean
  titleKey: Parameters<Translator>[0]
  descriptionKey?: Parameters<Translator>[0]
  keywords?: readonly string[]
  requiresShortcuts?: boolean
  requiresMobileSendShortcut?: boolean
  requiresDataTools?: boolean
}

export type SettingsSearchMatch = {
  entry: SettingsSearchEntry
  title: string
}

export type SettingsSearchCategoryGroup = {
  category: SettingsCategory
  categoryLabel: string
  categoryMatched: boolean
  items: SettingsSearchMatch[]
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  // General
  {
    id: 'locale',
    category: 'general',
    titleKey: 'app.localeLabel',
    keywords: ['language', 'locale', 'i18n', '语言', '中文', 'english', '日本語', '한국어'],
  },
  {
    id: 'defaultModel',
    category: 'general',
    titleKey: 'settings.defaultModel',
    descriptionKey: 'settings.defaultModelHelp',
    keywords: ['model', 'llm', 'provider', 'default', '模型', '默认模型', '供应商'],
  },
  {
    id: 'sendShortcut',
    category: 'general',
    titleKey: 'settings.sendShortcut',
    descriptionKey: 'settings.sendShortcutHelp',
    keywords: ['enter', 'send', 'shortcut', '发送', '回车', '换行'],
    requiresMobileSendShortcut: true,
  },
  {
    id: 'focusComposerOnStartup',
    category: 'general',
    titleKey: 'settings.focusComposerOnStartup',
    descriptionKey: 'settings.focusComposerOnStartupHelp',
    keywords: ['focus', 'composer', 'startup', 'input', '聚焦', '输入框', '启动'],
  },
  {
    id: 'tokenMultiplier',
    category: 'general',
    titleKey: 'tokens.displayMultiplier',
    descriptionKey: 'tokens.displayMultiplierHelp',
    keywords: ['token', 'multiplier', 'count', '倍率', '计数', '估算'],
  },

  // Appearance - General (Theme & Typography)
  {
    id: 'themes',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.themes',
    keywords: ['theme', 'style', 'dark', 'light', 'color', '主题', '样式', '配色'],
  },
  {
    id: 'fileTreeIcons',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.fileTreeIcons',
    keywords: ['icon', 'tree', 'folder', '图标', '文件树', '目录'],
  },
  {
    id: 'loreRootCharacterAvatar',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.loreRootCharacterAvatar',
    descriptionKey: 'settings.loreRootCharacterAvatarDesc',
    keywords: ['avatar', 'lore', 'worldbook', '头像', '世界书'],
  },
  {
    id: 'themeEnhancements',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.themeEnhancements',
    keywords: ['enhancement', 'css', 'js', '样式增强', '插件主题'],
  },
  {
    id: 'themeReset',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.themeReset',
    descriptionKey: 'settings.themeRecoveryHint',
    keywords: ['reset', 'recovery', '重置', '恢复默认'],
  },
  {
    id: 'narrativeFontSize',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.narrativeFontSize',
    keywords: ['font', 'size', 'typography', 'text', '字号', '字体', '排版', '正文'],
  },
  {
    id: 'narrativeLineHeight',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.narrativeLineHeight',
    keywords: ['line', 'height', 'spacing', 'typography', '行高', '行距', '排版'],
  },
  {
    id: 'uiScale',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.uiScale',
    keywords: ['scale', 'zoom', 'dpi', '缩放', '界面大小'],
  },
  {
    id: 'canvasWidth',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.canvasWidth',
    descriptionKey: 'settings.canvasWidthDesc',
    keywords: ['width', 'canvas', 'column', '版心', '宽度', '正文宽度'],
  },
  {
    id: 'motion',
    category: 'appearance',
    subTab: 'general',
    titleKey: 'settings.motion',
    descriptionKey: 'settings.motionDesc',
    keywords: ['motion', 'animation', 'reduce', '动画', '动效', '减弱'],
  },
  {
    id: 'narrativeOverscan',
    category: 'appearance',
    subTab: 'general',
    expandAdvanced: true,
    titleKey: 'settings.narrativeOverscan',
    descriptionKey: 'settings.narrativeOverscanHelp',
    keywords: ['overscan', 'buffer', 'virtual', 'scroll', '缓冲', '虚拟列表', '滚动', '性能'],
  },
  {
    id: 'customCss',
    category: 'appearance',
    subTab: 'general',
    expandAdvanced: true,
    titleKey: 'settings.customCss',
    descriptionKey: 'settings.customCssPlaceholder',
    keywords: ['css', 'custom', 'override', 'variable', '自定义', '样式覆盖'],
  },

  // Appearance - Background
  {
    id: 'followScene',
    category: 'appearance',
    subTab: 'background',
    titleKey: 'appearance.followScene',
    descriptionKey: 'appearance.followSceneDesc',
    keywords: ['background', 'scene', 'wallpaper', 'ai', '背景', '场景', '壁纸'],
  },

  // Appearance - Material
  {
    id: 'surfaceMode',
    category: 'appearance',
    subTab: 'material',
    titleKey: 'appearance.surfaceMode',
    keywords: ['material', 'solid', 'translucent', 'glass', '材质', '毛玻璃', '半透明', '实色'],
  },
  {
    id: 'glassPanels',
    category: 'appearance',
    subTab: 'material',
    titleKey: 'appearance.glassPanels',
    descriptionKey: 'appearance.glassPanelsDesc',
    keywords: ['glass', 'frosted', 'panel', '毛玻璃', '磨砂', '悬浮面板'],
  },
  {
    id: 'blur',
    category: 'appearance',
    subTab: 'material',
    titleKey: 'appearance.blur',
    keywords: ['blur', 'glass', '模糊', '毛玻璃'],
  },
  {
    id: 'opacity',
    category: 'appearance',
    subTab: 'material',
    titleKey: 'appearance.opacity',
    keywords: ['opacity', 'alpha', 'transparent', '不透明度', '透明'],
  },

  // Shortcuts
  {
    id: 'shortcutsSendMode',
    category: 'shortcuts',
    titleKey: 'shortcuts.sendModeTitle',
    keywords: ['send', 'enter', 'hotkey', 'keybinding', '快捷键', '按键', '发送'],
    requiresShortcuts: true,
  },
  {
    id: 'shortcutsResetAll',
    category: 'shortcuts',
    titleKey: 'shortcuts.resetAllTitle',
    descriptionKey: 'shortcuts.resetAllDescription',
    keywords: ['shortcut', 'reset', 'hotkey', 'keybinding', '快捷键', '恢复默认'],
    requiresShortcuts: true,
  },

  // Network
  {
    id: 'proxyMode',
    category: 'network',
    titleKey: 'settings.proxyMode',
    keywords: ['proxy', 'network', 'http', 'socks', 'vpn', '代理', '网络', '直连'],
  },
  {
    id: 'proxyUrl',
    category: 'network',
    titleKey: 'settings.proxyUrl',
    keywords: ['proxy', 'url', 'address', '7890', '代理地址', '端口'],
  },

  // Data & Maintenance
  {
    id: 'autoBackupEnabled',
    category: 'data',
    titleKey: 'settings.autoBackupEnabled',
    descriptionKey: 'settings.autoBackupEnabledDesc',
    keywords: ['backup', 'cold', 'sqlite', 'auto', 'daily', '自动冷备', '冷备', '备份', '数据库'],
    requiresDataTools: true,
  },
  {
    id: 'autoBackupRetention',
    category: 'data',
    titleKey: 'settings.autoBackupRetention',
    descriptionKey: 'settings.autoBackupRetentionDesc',
    keywords: ['retention', 'days', 'backup', '保留天数', '清理', '备份'],
    requiresDataTools: true,
  },
  {
    id: 'autoBackupDirectory',
    category: 'data',
    titleKey: 'settings.autoBackupDirectory',
    keywords: ['directory', 'folder', 'path', 'backup', '目录', '路径', '备份'],
    requiresDataTools: true,
  },
  {
    id: 'backupDatabase',
    category: 'data',
    titleKey: 'settings.backupDatabase',
    descriptionKey: 'settings.backupDatabaseDesc',
    keywords: ['backup', 'snapshot', 'sqlite', 'db', '备份数据库', '快照'],
    requiresDataTools: true,
  },
  {
    id: 'openLogsReport',
    category: 'data',
    titleKey: 'settings.openLogsReport',
    descriptionKey: 'settings.openLogsReportDesc',
    keywords: ['log', 'diagnostic', 'report', 'error', '日志', '故障报告', '排错', '诊断'],
    requiresDataTools: true,
  },
  {
    id: 'rerunOnboarding',
    category: 'data',
    titleKey: 'settings.rerunOnboarding',
    descriptionKey: 'settings.rerunOnboardingDesc',
    keywords: ['onboarding', 'setup', 'guide', 'wizard', '新手引导', '向导'],
    requiresDataTools: true,
  },

  // Developer
  {
    id: 'creatorDebugTools',
    category: 'developer',
    titleKey: 'settings.creatorDebugTools',
    descriptionKey: 'settings.creatorDebugToolsDesc',
    keywords: ['debug', 'creator', 'prompt', 'inspector', 'macro', '调试', '创作者', '提示词预览'],
  },
  {
    id: 'devBridgeEnabled',
    category: 'developer',
    titleKey: 'settings.devBridgeEnabled',
    descriptionKey: 'settings.devBridgeEnabledDesc',
    keywords: ['cli', 'bridge', 'token', 'bearer', 'agent', 'authoring', '开发者', '外部工具', '令牌', 'LOOM_DEV_TOKEN'],
  },

  // About
  {
    id: 'aboutVersion',
    category: 'about',
    titleKey: 'settings.about',
    keywords: ['about', 'version', 'github', 'docs', 'website', '关于', '版本', '官网', '文档'],
  },
]

export function searchSettings(
  query: string,
  categories: ReadonlyArray<{ id: SettingsCategory; label: string }>,
  t: Translator,
  options: {
    shortcutsEnabled: boolean
    hasDataTools: boolean
  },
): SettingsSearchCategoryGroup[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return []
  const tokens = normalized.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []

  const categoryIds = new Set(categories.map(item => item.id))
  const groups: SettingsSearchCategoryGroup[] = []

  for (const cat of categories) {
    const catLabelLower = cat.label.toLocaleLowerCase()
    const categoryMatched = tokens.every(token => catLabelLower.includes(token))
    const matchedItems: SettingsSearchMatch[] = []

    for (const entry of SETTINGS_SEARCH_ENTRIES) {
      if (entry.category !== cat.id || !categoryIds.has(entry.category)) continue
      if (entry.requiresShortcuts && !options.shortcutsEnabled) continue
      if (entry.requiresMobileSendShortcut && options.shortcutsEnabled) continue
      if (entry.requiresDataTools && !options.hasDataTools) continue

      const title = t(entry.titleKey)
      const desc = entry.descriptionKey ? t(entry.descriptionKey) : ''
      const haystack = `${title} ${desc} ${(entry.keywords ?? []).join(' ')} ${cat.label}`.toLocaleLowerCase()
      if (tokens.every(token => haystack.includes(token))) {
        matchedItems.push({ entry, title })
      }
    }

    if (categoryMatched || matchedItems.length > 0) {
      groups.push({
        category: cat.id,
        categoryLabel: cat.label,
        categoryMatched,
        items: matchedItems,
      })
    }
  }

  return groups
}
