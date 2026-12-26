import { executeCodeAct } from '../codeact/execute.js'
import { defaultCodeActTutorial } from '../codeact/prompts.js'
import type { ToolDefinition, ToolRuntimeRegistration } from '../tool-registry.js'

export const officialCodeActTool: ToolDefinition = {
  id: 'official/codeact',
  owner: { namespace: 'official' },
  name: 'codeact',
  description: 'Run JavaScript in an isolated sandbox with authorized ctx methods for batch reads, filtering, and guarded edits. Emit raw JavaScript inside <loom_tool name="codeact"><metadata>{}</metadata><content>...</content></loom_tool> in assistant content (optional {"intent": "..."} in <metadata>).',
  input: { kind: 'freeform', mediaType: 'application/javascript' },
  prompt: { guidance: defaultCodeActTutorial, content: { targetAnchorId: '@chat.tools' } },
}

export const officialCodeActJsonTool: ToolDefinition = {
  id: 'official/codeact_json',
  owner: { namespace: 'official' },
  name: 'codeact_json',
  description: 'Run JavaScript in an isolated sandbox with authorized ctx methods for batch reads, filtering, and guarded edits. Pass source code via {"code": "..."} (optional "intent" field).',
  input: {
    kind: 'structured',
    schema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'JavaScript source using ctx methods; await all async calls and print concise results.', minLength: 1, maxLength: 40960 } },
      required: ['code'],
      additionalProperties: false,
    },
  },
  prompt: { guidance: defaultCodeActTutorial },
}

export const officialCodeActRegistration: ToolRuntimeRegistration = {
  toolId: officialCodeActTool.id,
  execute: executeCodeAct,
  approve: context => context.action
    ? context.requestHistoryApproval?.(context.action, context.signal)
      ?? { decision: 'deny', reason: 'Narrative history approval is unavailable in this host.' }
    : { decision: 'allow' },
}

export const officialCodeActJsonRegistration: ToolRuntimeRegistration = {
  toolId: officialCodeActJsonTool.id,
  execute: executeCodeAct,
  approve: officialCodeActRegistration.approve,
}
