import { messages as extensionsFlow } from './ko-kr/extensions-flow.js'
import { messages as extensionReview } from './ko-kr/extension-review.js'
import { messages as observation } from './ko-kr/observation.js'
import { messages as userProfile } from './ko-kr/user-profile.js'
import { messages as common } from './ko-kr/common.js'
import { messages as sessions } from './ko-kr/sessions.js'
import { messages as agent } from './ko-kr/agent.js'
import { messages as resources } from './ko-kr/resources.js'
import { messages as characters } from './ko-kr/characters.js'
import { messages as state } from './ko-kr/state.js'
import { messages as prompt } from './ko-kr/prompt.js'
import { messages as extensions } from './ko-kr/extensions.js'
import { messages as settings } from './ko-kr/settings.js'
import { messages as textTransforms } from './ko-kr/textTransforms.js'
import { messages as logs } from './ko-kr/logs.js'
import { messages as notifications } from './ko-kr/notifications.js'
import { messages as search } from './ko-kr/search.js'
import type { zhCN } from './zh-cn.js'
import { messages as dashboard } from './ko-kr/dashboard.js'
import { messages as preset } from './ko-kr/preset.js'
import { messages as downloads } from './ko-kr/downloads.js'
import { messages as scripts } from './ko-kr/scripts.js'
import { messages as misc } from './ko-kr/misc.js'
import { messages as workspace } from './ko-kr/workspace.js'
import { messages as narrative } from './ko-kr/narrative.js'

export const koKR = {
  ...common,
  ...observation,
  ...userProfile,
  ...sessions,
  ...agent,
  ...resources,
  ...characters,
  ...state,
  ...prompt,
  ...extensions,
  ...extensionsFlow,
  ...extensionReview,
  ...settings,
  ...textTransforms,
  ...logs,
  ...notifications,
  ...search,
  ...narrative,
  ...workspace,
  ...misc,
  ...scripts,
  ...downloads,
  ...preset,
  ...dashboard,
} satisfies Record<keyof typeof zhCN, string>
