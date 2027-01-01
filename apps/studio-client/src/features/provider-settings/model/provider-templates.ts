export type ProviderTemplate = {
  id: string
  providerExtensionId: string
  displayName: string
  baseUrl: string
  apiKeyOptional?: boolean
}

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
  { id: 'deepseek', providerExtensionId: 'official.deepseek', displayName: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openrouter', providerExtensionId: 'official.openrouter', displayName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'openai', providerExtensionId: 'official.openai', displayName: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', providerExtensionId: 'official.anthropic', displayName: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'gemini', providerExtensionId: 'official.google', displayName: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'ollama', providerExtensionId: 'official.openai-compatible', displayName: 'Ollama', baseUrl: 'http://localhost:11434/v1', apiKeyOptional: true },
] as const
