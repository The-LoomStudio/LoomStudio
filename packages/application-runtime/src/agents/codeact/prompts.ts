export const codeActToolIds = new Set(['official/codeact', 'official/codeact_json'])

export type CodeActTutorialOptions = {
  transport?: 'content' | 'native-function'
  hasNarrative?: boolean
  hasState?: boolean
  hasWorkspace?: boolean
}

function renderTransportRule(transport?: 'content' | 'native-function'): string {
  if (transport === 'content') {
    return '调用方式：在回复正文中输出 `<loom_tool name="codeact"><metadata>{}</metadata><content>原始 JavaScript</content></loom_tool>`（可选在 `<metadata>` 中附带 `{"intent": "简短步骤意图"}`）。'
  }
  if (transport === 'native-function') {
    return '调用方式：通过原生工具调用 `codeact_json`，参数为 `{"code": "JavaScript 源码"}`（可选附带 `"intent": "简短步骤意图"`）。'
  }
  return '调用方式：`codeact` 使用 `<loom_tool name="codeact"><metadata>{}</metadata><content>原始 JavaScript</content></loom_tool>`（可选 `{"intent": "简短步骤意图"}`）；`codeact_json` 使用原生工具参数 `{"code": "JavaScript 源码"}`（可选附带 `"intent"`）。'
}

export function renderCodeActTutorial(options: CodeActTutorialOptions = {}): string {
  const hasNarrative = options.hasNarrative !== false
  const hasState = options.hasState !== false
  const hasWorkspace = options.hasWorkspace !== false

  const roots = [
    '`/resources/` 已挂载预设与世界书源码（保留宏）',
    '`/context/` 本轮已投喂的只读投影视图（不可写回）',
    '`/attachments/` 当前预设挂载的只读脚本附件',
    ...(hasWorkspace ? ['`/workspace/` 当前时间线共享工作区（含 `MEMORY.md`，可读写文本）'] : []),
    ...(hasState ? ['`/state/data/.../@value.yaml` 状态属性子树（优先用 `readValue` 读写）；`/state/current.yaml` 完整只读快照'] : []),
    ...(hasNarrative ? ['`/narrative/<floor>.md` 当前分支固定楼层正文'] : []),
  ]

  const sections: string[] = [
    '## CodeAct',
    renderTransportRule(options.transport),
    '在隔离 JS 环境中组合已授权的 `ctx` 异步方法（支持顶层 `await`、无 `fs`/`process`/`fetch`，变量不跨调用保留）。用 `print(value)` 输出精炼摘要，独立批量读取用 `Promise.allSettled`，有依赖的读写按顺序 `await`。路径从 `ls`/`search` 原样复用，不做 URL 编解码；引用内容时直接写 VFS 路径与行范围，不拼内部 ID。',
    `### 虚拟目录\n${roots.map(item => `- ${item}`).join('\n')}`,
    `### 探索与读取
- \`await ctx.ls(path = "/", { offset = 0, limit = 50, format = "text" | "json" })\`：列出一层目录（不递归）；\`format: "json"\` 返回 \`{ entries: [{ path, kind, state? }], total, hasMore, nextOffset? }\`。
- \`await ctx.search({ path = "/", terms, match = "all" | "any", limit = 5 })\`：字面关键词检索（1–8 个词），返回路径、行范围与命中片段。
- \`await ctx.read(path, { startLine?, endLine? })\`：读取纯文本（单次上限 16384 字符）；修改前须完整读取同一路径以建立基线。`,
    ...(hasState ? [`### 状态读写
- \`await ctx.readValue(path)\`：直接读取 \`/state/data/.../@value.yaml\` 或 \`/state/current.yaml\` 为 JS/JSON 值并建立写入基线（上限 16384 字符）。改完字段后直接 \`await ctx.write(path, value)\`，不要 stringify，也不要手工重建父对象。`] : []),
    ...(hasNarrative ? [`### 剧情读写
- \`await ctx.readNarrative({ selection, maxNodes?, maxCharacters?, view?: "raw" | "prompt" })\`：按楼层采样当前分支正文。\`selection\` 支持 \`{ kind: "tail", count, throughFloor? }\`、\`{ kind: "floors", from, through }\`、\`{ kind: "range", afterFloor?, throughFloor? }\`。若 \`complete === false\`，用 \`nextBeforeFloor\` 作为下次 \`throughFloor\` 续读。读已总结的历史正文会触发单次授权。
- \`await ctx.appendNarrative({ content })\`：向当前绑定分支追加非空 Markdown 剧情，返回 \`{ path }\`。仅在用户明确要求创作并写入剧情时调用，绝不用 \`ctx.write\` 改世界书冒充剧情。`] : []),
    `### 受控修改与作者模式
- \`await ctx.write(path, value, { mode: "replace", allowTypeChange?: false })\`：替换已完整读取的文件、资源正文、状态属性或剧情楼层，返回含新版本与 \`modified\` 的对象。写入立即生效，不自动回滚；修改状态对象/数组类型须显式 \`allowTypeChange: true\`。
- \`await ctx.patch(path, unifiedDiff)\`：对已读取的 Workspace 文本或资源正文做单文件 unified diff 局部修改（不支持 State 与 Narrative）。
- \`await ctx.create(parentPath, spec)\` / \`await ctx.move(src, dst, orderIndex?)\` / \`await ctx.copy(src, dst, { name? })\` / \`await ctx.delete(path)\`：Workspace 直接按路径操作；Prompt Resource 需先开启作者模式并先读取对应节点或父目录的 \`@meta.yaml\` / \`.meta.yaml\`。
- \`await ctx.setAuthorMode(true | false, "global"?)\`：默认游玩视图隐藏 disabled 节点与元数据且禁止改设定；传 \`true\` 申请当前挂载资源作者视图，传 \`(true, "global")\` 申请全角色 Preset/Lore 作者视图，均需用户审批，完成后传 \`false\` 退出。`,
    `### 极简范例
\`\`\`js
const { entries } = await ctx.ls("/resources", { format: "json" });
const hits = await Promise.allSettled(entries.slice(0, 5).map(e => ctx.read(e.path)));
print(hits.map((r, i) => r.status === "fulfilled" ? { path: entries[i].path, preview: r.value.slice(0, 200) } : { path: entries[i].path, error: String(r.reason) }));
\`\`\``,
  ]

  return sections.join('\n\n')
}

export const defaultCodeActTutorial = renderCodeActTutorial()
