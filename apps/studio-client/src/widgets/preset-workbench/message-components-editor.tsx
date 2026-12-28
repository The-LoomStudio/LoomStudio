import { ArrowDown, ArrowUp, Brain, Database, Plus, Puzzle, Trash2, Wrench } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import {
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  TextInput,
  Textarea,
} from '@loom-studio/ui'
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type { AgentToolDefinition, ContextAssetNode } from '../../entities/index.js'
import { HelpPopover } from '../../shared/ui/help-popover/index.js'
import styles from './message-components-editor.module.scss'

type MessageComponentItem = {
  id: string
  type: string
  enabled: boolean
  data: JsonObject
}

type MessageComponentsEditorProps = {
  node: ContextAssetNode
  tools: AgentToolDefinition[]
  onChangeNode(id: string, partial: Partial<ContextAssetNode>): void
  onCommitNode(id: string, partial: Partial<ContextAssetNode>): void
}

type ComponentMeta = {
  title: string
  icon: ReactNode
  helpTitle: string
  helpBody: ReactNode
}

function getComponentMeta(type: string): ComponentMeta {
  if (type === 'loom.reasoning_content') {
    return {
      title: '思维链预填',
      icon: <Brain size={14} aria-hidden="true" />,
      helpTitle: '思维链预填（reasoning_content）',
      helpBody: (
        <>
          对应请求中的 <code>reasoning_content</code> 字段，适用于 <strong>DeepSeek</strong> 及支持明文思维链回传的 OpenAI 兼容模型，可在首轮预设里模拟历史思考过程（支持宏变量替换）。若目标协议仅支持加密签名思维链，编译时会自动忽略并写入诊断。
        </>
      ),
    }
  }
  if (type === 'loom.tool_exchange') {
    return {
      title: '伪造工具调用对',
      icon: <Wrench size={14} aria-hidden="true" />,
      helpTitle: '伪造工具调用对（tool_exchange）',
      helpBody: (
        <>
          在本条 <code>assistant</code> 消息上挂载 <code>tool_calls</code>，并自动紧跟一条配对的 <code>role: tool</code> 返回消息，常用于 DeepSeek 等模型的 Turn-1 预设示范。若目标模型不支持原生工具调用，可选择跳过整条消息或仅降级组件。
        </>
      ),
    }
  }
  if (type === 'loom.cache_control') {
    return {
      title: '显式缓存断点',
      icon: <Database size={14} aria-hidden="true" />,
      helpTitle: '显式缓存断点（cache_control）',
      helpBody: (
        <>
          在此消息末尾插入显式 Prompt Cache 断点（支持 5 分钟或 1 小时 <code>ephemeral</code>），适用于 Anthropic 等支持手动断点的协议；不支持的提供商在编译时会自动忽略。
        </>
      ),
    }
  }
  return {
    title: type,
    icon: <Puzzle size={14} aria-hidden="true" />,
    helpTitle: `自定义组件（${type}）`,
    helpBody: '由外部扩展或协议自定义的原始消息组件，编译时将透传给对应提供商处理器。',
  }
}

function readComponents(extra: JsonObject | undefined): MessageComponentItem[] {
  const raw = extra?.components
  if (!Array.isArray(raw)) return []
  const items: MessageComponentItem[] = []
  for (const [index, entry] of raw.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    if (typeof rec.type !== 'string' || !rec.type.trim()) continue
    const data = rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
      ? (rec.data as JsonObject)
      : {}
    items.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `comp_${index + 1}`,
      type: rec.type.trim(),
      enabled: rec.enabled !== false,
      data,
    })
  }
  return items
}

function createComponentId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`
}

export function MessageComponentsEditor(props: MessageComponentsEditorProps) {
  const role = props.node.capabilities?.roleHint ?? 'system'
  const isAssistant = role === 'assistant'
  const components = useMemo(() => readComponents(props.node.extra), [props.node.extra])

  function buildNextExtra(nextComponents: MessageComponentItem[]): JsonObject {
    const base: JsonObject = { ...(props.node.extra ?? {}) }
    if (nextComponents.length === 0) {
      delete base.components
    } else {
      base.components = nextComponents.map(item => ({
        id: item.id,
        type: item.type,
        enabled: item.enabled,
        data: item.data,
      })) as unknown as JsonValue
    }
    return base
  }

  function updateComponents(next: MessageComponentItem[], commit: boolean) {
    const extra = buildNextExtra(next)
    props.onChangeNode(props.node.id, { extra })
    if (commit) props.onCommitNode(props.node.id, { extra })
  }

  function addReasoningComponent() {
    updateComponents([
      ...components,
      {
        id: createComponentId('reasoning'),
        type: 'loom.reasoning_content',
        enabled: true,
        data: { text: '' },
      },
    ], true)
  }

  function addToolExchangeComponent() {
    const defaultTool = props.tools[0]
    updateComponents([
      ...components,
      {
        id: createComponentId('tool'),
        type: 'loom.tool_exchange',
        enabled: true,
        data: {
          ...(defaultTool ? { toolId: defaultTool.id } : {}),
          toolName: defaultTool?.name ?? '',
          callId: '',
          arguments: '{}',
          resultContent: '',
        },
      },
    ], true)
  }

  function addCacheControlComponent() {
    updateComponents([
      ...components,
      {
        id: createComponentId('cache'),
        type: 'loom.cache_control',
        enabled: true,
        data: { scope: 'ephemeral', ttl: '5m' },
      },
    ], true)
  }

  function patchComponent(index: number, updater: (item: MessageComponentItem) => MessageComponentItem, commit: boolean) {
    updateComponents(components.map((item, i) => i === index ? updater(item) : item), commit)
  }

  function moveComponent(index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= components.length) return
    const next = [...components]
    const [moved] = next.splice(index, 1)
    if (!moved) return
    next.splice(target, 0, moved)
    updateComponents(next, true)
  }

  function removeComponent(index: number) {
    updateComponents(components.filter((_, i) => i !== index), true)
  }

  return (
    <section className={styles.section} aria-label="消息结构化组件">
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h3 className={styles.title}>
            <span>消息组件</span>
            <span className={styles.count}>{components.length}</span>
          </h3>
          <HelpPopover label="消息组件说明" title="消息组件">
            给当前消息节点附加结构化协议字段（如 DeepSeek <code>reasoning_content</code> 思维链预填、成对工具调用或缓存断点）。切换为 <code>assistant</code> 角色后可添加思维链预填与伪造工具调用对。
          </HelpPopover>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={styles.addTrigger}>
              <Plus size={14} aria-hidden="true" />
              <span>添加组件</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="bottom">
            {isAssistant ? (
              <>
                <DropdownMenuItem
                  icon={<Brain size={14} aria-hidden="true" />}
                  onSelect={addReasoningComponent}
                >
                  思维链预填
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<Wrench size={14} aria-hidden="true" />}
                  onSelect={addToolExchangeComponent}
                >
                  伪造工具调用对
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem
              icon={<Database size={14} aria-hidden="true" />}
              onSelect={addCacheControlComponent}
            >
              显式缓存断点
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {components.length > 0 ? (
        <div className={styles.list}>
          {components.map((component, index) => {
            const meta = getComponentMeta(component.type)

            return (
              <div
                key={component.id}
                className={styles.item}
                data-disabled={component.enabled ? 'false' : 'true'}
              >
                <div className={styles.itemHeader}>
                  <div className={styles.itemTitleGroup}>
                    <label className={styles.itemLabel}>
                      <Checkbox
                        checked={component.enabled}
                        onChange={e => patchComponent(index, item => ({ ...item, enabled: e.target.checked }), true)}
                      />
                      {meta.icon}
                      <span>{meta.title}</span>
                      {meta.title !== component.type ? (
                        <code className={styles.itemKey}>{component.type}</code>
                      ) : null}
                    </label>
                    <HelpPopover label={`${meta.title}说明`} title={meta.helpTitle}>
                      {meta.helpBody}
                    </HelpPopover>
                  </div>
                  <div className={styles.itemActions}>
                    <IconButton size="small" aria-label="上移组件" disabled={index === 0} onClick={() => moveComponent(index, -1)}>
                      <ArrowUp size={13} aria-hidden="true" />
                    </IconButton>
                    <IconButton size="small" aria-label="下移组件" disabled={index === components.length - 1} onClick={() => moveComponent(index, 1)}>
                      <ArrowDown size={13} aria-hidden="true" />
                    </IconButton>
                    <IconButton size="small" variant="danger" aria-label="删除组件" onClick={() => removeComponent(index)}>
                      <Trash2 size={13} aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>

                <div className={styles.itemBody}>
                  {component.type === 'loom.reasoning_content' ? (
                    <Textarea
                      rows={3}
                      placeholder="填写预填的思维链内容（支持宏变量替换，如 DeepSeek Turn-1 思考过程）..."
                      value={typeof component.data.text === 'string' ? component.data.text : ''}
                      onChange={e => patchComponent(index, item => ({ ...item, data: { ...item.data, text: e.target.value } }), false)}
                      onBlur={() => updateComponents(components, true)}
                    />
                  ) : component.type === 'loom.tool_exchange' ? (
                    <>
                      <div className={styles.grid2}>
                        <label className={styles.field}>
                          <span>已注册工具（可选）</span>
                          <select
                            className={styles.select}
                            value={typeof component.data.toolId === 'string' ? component.data.toolId : ''}
                            onChange={e => {
                              const selected = props.tools.find(t => t.id === e.target.value)
                              patchComponent(index, item => ({
                                ...item,
                                data: {
                                  ...item.data,
                                  ...(selected ? { toolId: selected.id, toolName: selected.name } : { toolId: '' }),
                                },
                              }), true)
                            }}
                          >
                            <option value="">自定义工具名</option>
                            {props.tools.map(tool => (
                              <option key={tool.id} value={tool.id}>{tool.name} ({tool.id})</option>
                            ))}
                          </select>
                        </label>
                        <label className={styles.field}>
                          <span>工具名称</span>
                          <TextInput
                            placeholder="例如 stage_check"
                            value={typeof component.data.toolName === 'string' ? component.data.toolName : ''}
                            onChange={e => patchComponent(index, item => ({ ...item, data: { ...item.data, toolName: e.target.value } }), false)}
                            onBlur={() => updateComponents(components, true)}
                          />
                        </label>
                      </div>
                      <label className={styles.field}>
                        <span>调用 ID（留空自动生成确定性 ID）</span>
                        <TextInput
                          placeholder="如 call_stage_1"
                          value={typeof component.data.callId === 'string' ? component.data.callId : ''}
                          onChange={e => patchComponent(index, item => ({ ...item, data: { ...item.data, callId: e.target.value } }), false)}
                          onBlur={() => updateComponents(components, true)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>调用参数 JSON</span>
                        <Textarea
                          className={styles.monoArea}
                          rows={2}
                          spellCheck={false}
                          placeholder='{"query": "..."}'
                          value={typeof component.data.arguments === 'string'
                            ? component.data.arguments
                            : component.data.arguments ? JSON.stringify(component.data.arguments, null, 2) : '{}'}
                          onChange={e => patchComponent(index, item => ({ ...item, data: { ...item.data, arguments: e.target.value } }), false)}
                          onBlur={() => updateComponents(components, true)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>成对返回结果（自动紧跟工具消息）</span>
                        <Textarea
                          rows={2}
                          placeholder="填写模拟返回给模型的工具执行结果..."
                          value={typeof component.data.resultContent === 'string' ? component.data.resultContent : ''}
                          onChange={e => patchComponent(index, item => ({ ...item, data: { ...item.data, resultContent: e.target.value } }), false)}
                          onBlur={() => updateComponents(components, true)}
                        />
                      </label>
                      <label className={styles.checkboxField}>
                        <Checkbox
                          checked={component.data.dropMessageIfUnsupported === true}
                          onChange={e => patchComponent(index, item => ({
                            ...item,
                            data: { ...item.data, dropMessageIfUnsupported: e.target.checked },
                          }), true)}
                        />
                        <span>目标模型不支持原生工具时跳过整条消息</span>
                      </label>
                    </>
                  ) : component.type === 'loom.cache_control' ? (
                    <label className={styles.inlineField}>
                      <span>缓存有效期</span>
                      <select
                        className={styles.select}
                        value={component.data.ttl === '1h' ? '1h' : '5m'}
                        onChange={e => patchComponent(index, item => ({ ...item, data: { scope: 'ephemeral', ttl: e.target.value } }), true)}
                      >
                        <option value="5m">ephemeral · 5 分钟</option>
                        <option value="1h">ephemeral · 1 小时</option>
                      </select>
                    </label>
                  ) : (
                    <pre className={styles.rawPreview}>
                      {JSON.stringify(component.data, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
