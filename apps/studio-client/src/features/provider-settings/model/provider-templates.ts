export type ProviderTemplate = {
  id: string
  displayName: string
  baseUrl: string
  apiKeyOptional?: boolean
}

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
  { id: 'deepseek', displayName: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openrouter', displayName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'openai', displayName: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'gemini', displayName: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'ollama', displayName: 'Ollama', baseUrl: 'http://localhost:11434/v1', apiKeyOptional: true },
] as const
