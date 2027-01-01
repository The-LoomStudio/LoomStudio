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
    '`/context/` 本轮触发投影（只读）：`[injected]` 已在本轮上下文中，**无需重复读取**；仅在需要补查 `[not-triggered]` 或 `[agent-only]` 条目时读取',
    '`/resources/` 预设与世界书源码树（保留宏）：`mounted/` 为当前生效资源；开启全局作者模式后展开 `library/presets/`、`library/lore/`（独立公共库）与 `cards/<角色>/`（角色卡绑定资源）',
    '`/session/macros.yaml` 当前时间线的宏选中状态（作者模式可见可写，与预设模板解耦）',
    '`/attachments/` 当前预设挂载的只读脚本附件',
    ...(hasWorkspace ? ['`/workspace/` 当前时间线共享工作区（含 `MEMORY.md`，可读写文本）'] : []),
    ...(hasState ? ['`/state/@schema.yaml` 状态契约与 ECS 实体/组件可写路径索引（只读，含类型/范围/正则等硬约束与语义说明）；`/state/data/.../@value.yaml` 状态属性子树；`/state/current.yaml` 完整只读快照（绑定剧情时间线且有权限时同步提供 `/state/global/` 全局状态树）'] : []),
    ...(hasNarrative ? ['`/narrative/<floor>.md` 当前分支固定楼层正文'] : []),
  ]

  const sections: string[] = [
    '## CodeAct',
    renderTransportRule(options.transport),
    '在隔离 JS 环境中组合已授权的 `ctx` 异步方法（支持顶层 `await`、无 `fs`/`process`/`fetch`，变量不跨调用保留）。用 `print(value)` 输出精炼摘要，独立批量读取用 `Promise.allSettled`，有依赖的读写按顺序 `await`。路径从 `ls`/`search` 原样复用，不做 URL 编解码；引用内容时直接写 VFS 路径与行范围，不拼内部 ID。',
    `### 虚拟目录\n${roots.map(item => `- ${item}`).join('\n')}`,
    `### 探索与读取
- \`await ctx.ls(path = "/", { offset = 0, limit = 50, format = "text" | "json" })\`：列出一层目录（不递归），头部附带实时视图状态或触发计数；\`format: "json"\` 返回 \`{ entries, total, hasMore, nextOffset?, status? }\`。
- \`await ctx.search({ path = "/", terms, match = "all" | "any", limit = 5 })\`：字面关键词检索（1–8 个词），返回路径、行范围与命中片段。
- \`await ctx.read(path, { startLine?, endLine? })\`：读取纯文本（单次上限 16384 字符）；修改前须完整读取同一路径以建立基线。`,
    ...(hasState ? [`### 状态读写
- 修改状态前优先读取 \`/state/@schema.yaml\`（或 \`/state/global/@schema.yaml\`）直接定位精确写入路径与字段约束，无需逐层 \`ls\`。
- \`await ctx.readValue(path)\`：直接读取 \`/state/data/.../@value.yaml\` 或 \`/state/current.yaml\` 为 JS/JSON 值并建立写入基线（上限 16384 字符）。改完字段后直接 \`await ctx.write(path, value)\`，不要 stringify，也不要手工重建父对象；违反 Schema 的写入会在弹出用户审批前直接拦截报错。
- 新增或删除单个状态键：先读取父级 \`@value.yaml\`（顶层则读 \`current.yaml\`）后调用 \`await ctx.create(parentDir, { key, value })\`；先读取目标 \`@value.yaml\` 后调用 \`await ctx.delete(path)\`。`] : []),
    ...(hasNarrative ? [`### 剧情读写
- \`await ctx.readNarrative({ selection, maxNodes?, maxCharacters?, view?: "raw" | "prompt" })\`：按楼层采样当前分支正文。\`selection\` 支持 \`{ kind: "tail", count, throughFloor? }\`、\`{ kind: "floors", from, through }\`、\`{ kind: "range", afterFloor?, throughFloor? }\`。若 \`complete === false\`，用 \`nextBeforeFloor\` 作为下次 \`throughFloor\` 续读。读已总结的历史正文会触发单次授权。
- \`await ctx.appendNarrative({ content })\`：向当前绑定分支追加非空 Markdown 剧情，返回 \`{ path }\`。仅在用户明确要求创作并写入剧情时调用，绝不用 \`ctx.write\` 改世界书冒充剧情。`] : []),
    `### 受控修改与作者模式
- \`await ctx.setAuthorMode(true | false, "global"?)\`：默认游玩视图仅见 \`/resources/mounted/\` 启用正文且禁止改设定；传 \`true\` 申请已挂载资源作者视图，传 \`(true, "global")\` 申请含 \`library/\` 与 \`cards/\` 的全局作者视图，均需用户审批，完成后传 \`false\` 退出。
- 作者模式下每个资源根目录提供 \`@meta.yaml\`（根节点属性）与 \`@resource.yaml\`（资源顶层开关、宏定义与可选项、\`loreMounts\`；其中 \`toolMounts\` 为只读字段不可修改）。
- \`await ctx.write(path, value, { mode: "replace", allowTypeChange?: false })\`：替换已完整读取的文件、资源正文、\`@meta.yaml\`、\`@resource.yaml\`、\`/session/macros.yaml\`、状态属性或剧情楼层。修改预设会自动校验核心锚点完整性。
- \`await ctx.patch(path, unifiedDiff)\`：对已读取的 Workspace 文本或资源正文做单文件 unified diff 局部修改。
- \`await ctx.create(parentPath, spec)\` / \`await ctx.move(src, dst, orderIndex?)\` / \`await ctx.copy(src, dst, { name? })\` / \`await ctx.delete(path)\`：
  - Workspace 按路径操作；Prompt Resource 节点操作需先开启作者模式并读取对应 \`@meta.yaml\` / \`.meta.yaml\`。
  - 在 \`/resources/library/presets\` 或 \`/resources/library/lore\` 下调用 \`ctx.create(dir, { label })\` 可新建空预设或空世界书；整本克隆可调用 \`ctx.copy(resourceRoot, "/resources/library/presets" | "/resources/library/lore", { name? })\`（禁止删除整本资源）。
  - 支持**同类型跨资源** \`copy\`（预设到预设、世界书到世界书）与单事务原子 \`move\`；跨类型搬运会被拒绝。`,
    `### 极简范例
\`\`\`js
const { entries } = await ctx.ls("/resources/mounted", { format: "json" });
const hits = await Promise.allSettled(entries.slice(0, 5).map(e => ctx.ls(e.path, { format: "json" })));
print(hits.map((r, i) => r.status === "fulfilled" ? { path: entries[i].path, count: r.value.total } : { path: entries[i].path, error: String(r.reason) }));
\`\`\``,
  ]

  return sections.join('\n\n')
}

export const defaultCodeActTutorial = renderCodeActTutorial()
