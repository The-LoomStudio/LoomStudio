import { messages as extensionsFlow } from './ja-jp/extensions-flow.js'
import { messages as extensionReview } from './ja-jp/extension-review.js'
import { messages as observation } from './ja-jp/observation.js'
import { messages as userProfile } from './ja-jp/user-profile.js'
import { messages as common } from './ja-jp/common.js'
import { messages as sessions } from './ja-jp/sessions.js'
import { messages as agent } from './ja-jp/agent.js'
import { messages as resources } from './ja-jp/resources.js'
import { messages as characters } from './ja-jp/characters.js'
import { messages as state } from './ja-jp/state.js'
import { messages as prompt } from './ja-jp/prompt.js'
import { messages as extensions } from './ja-jp/extensions.js'
import { messages as settings } from './ja-jp/settings.js'
import { messages as textTransforms } from './ja-jp/textTransforms.js'
import { messages as logs } from './ja-jp/logs.js'
import { messages as notifications } from './ja-jp/notifications.js'
import { messages as search } from './ja-jp/search.js'
import type { zhCN } from './zh-cn.js'
import { messages as dashboard } from './ja-jp/dashboard.js'
import { messages as preset } from './ja-jp/preset.js'
import { messages as downloads } from './ja-jp/downloads.js'
import { messages as scripts } from './ja-jp/scripts.js'
import { messages as misc } from './ja-jp/misc.js'
import { messages as workspace } from './ja-jp/workspace.js'
import { messages as narrative } from './ja-jp/narrative.js'

export const jaJP = {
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
