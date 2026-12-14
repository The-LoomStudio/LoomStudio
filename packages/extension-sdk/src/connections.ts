export type ExtensionConnectionCategory =
  | 'model-endpoint'
  | 'resource-platform'
  | 'authorization'
  | 'custom'

export type ExtensionConnectionConfigFieldType = 'text' | 'url' | 'number' | 'boolean' | 'select'
export type ExtensionConnectionSecretFieldType = 'secret' | 'text'

export type ExtensionConnectionConfigField = {
  id: string
  label: string
  description?: string
  type: ExtensionConnectionConfigFieldType
  required?: boolean
  placeholder?: string
  defaultValue?: string | number | boolean
  options?: Array<{ label: string; value: string }>
}

export type ExtensionConnectionSecretField = {
  id: string
  label: string
  description?: string
  type: ExtensionConnectionSecretFieldType
  required?: boolean
  placeholder?: string
}

export type ExtensionConnectionOAuth2Config = {
  authorizationUrl: string
  tokenUrl: string
  clientId?: string
  scopes?: string[]
  usePkce?: boolean
}

export type ExtensionConnectionAuthContribution =
  | { kind: 'none' }
  | { kind: 'fields'; fields: ExtensionConnectionSecretField[] }
  | { kind: 'cookie'; label?: string; placeholder?: string }
  | { kind: 'oauth2'; oauth2: ExtensionConnectionOAuth2Config; extraFields?: ExtensionConnectionSecretField[] }

export type ExtensionConnectionContribution = {
  id: string
  label: string
  description?: string
  category?: ExtensionConnectionCategory
  allowMultiple?: boolean
  configFields?: ExtensionConnectionConfigField[]
  auth: ExtensionConnectionAuthContribution
}

export type ExtensionConnectionProfileSummary = {
  id: string
  packageId: string
  connectionId: string
  displayName: string
  config: Record<string, string | number | boolean>
  credentialConfigured: boolean
  authKind: ExtensionConnectionAuthContribution['kind']
  createdAt: string
  updatedAt: string
}

export type ExtensionConnectionActiveSession = {
  profile: ExtensionConnectionProfileSummary
  credential: Record<string, string>
  updateCredential(values: Record<string, string>): Promise<void>
}
