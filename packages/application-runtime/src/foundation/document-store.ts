import type { DocumentRecord, DocumentTransaction, WriteDocumentInput } from '@loom-studio/kernel/document-store'
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import { isObject } from './json.js'
import { collectPages } from './pagination.js'

export async function readDocument<T extends JsonValue>(documents: DocumentTransaction, id: string, type: string): Promise<DocumentRecord<T>> {
  const document = await documents.get(id)
  if (!document) throw new Error(`Document not found: ${id}`)
  if (document.type !== type) throw new Error(`Unexpected document type for ${id}: ${document.type}`)
  return document as DocumentRecord<T>
}

export async function listDocuments<T extends JsonValue>(documents: DocumentTransaction, type: string): Promise<Array<DocumentRecord<T>>> {
  return await collectPages(cursor => documents.list({ type, cursor, limit: 100 })) as Array<DocumentRecord<T>>
}

export async function writeDocument<T extends JsonValue>(
  documents: DocumentTransaction,
  input: Pick<WriteDocumentInput, 'actor' | 'reason' | 'correlationId' | 'callId' | 'parentCallId'> & {
    id: string
    type: string
    content: T
    ifNotExists?: boolean
    /** @deprecated Optimistic-lock version checks are retired; use `ifNotExists: true` for create guards. */
    expectedVersion?: number | 'new'
  },
): Promise<DocumentRecord<T>> {
  const result = await documents.write({
    ...input,
  })
  const document = result.documents[0]
  if (!document) throw new Error(`Document write returned no document: ${input.id}`)
  return document as DocumentRecord<T>
}

export function toVersioned<T extends JsonValue>(document: DocumentRecord<T>): T & { id: string; version: number } {
  if (!isObject(document.content)) {
    throw new Error(`Document content must be an object: ${document.id}`)
  }

  const content = document.content as JsonObject

  return {
    ...content,
    id: document.id,
    version: document.version,
  } as T & { id: string; version: number }
}
