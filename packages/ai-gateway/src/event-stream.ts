import type { AiGatewayEvent, AiGatewayResult } from './types.js'

const DEFAULT_MAX_EVENTS = 2_000

export class GatewayEventStream<Result = AiGatewayResult> implements AsyncIterable<AiGatewayEvent<Result>> {
  private readonly values: AiGatewayEvent<Result>[] = []
  private readonly waiters: Array<() => void> = []
  private readonly maxEvents: number
  private baseIndex = 0
  private closed = false

  constructor(maxEvents = DEFAULT_MAX_EVENTS) {
    if (!Number.isSafeInteger(maxEvents) || maxEvents <= 0) throw new Error('Gateway event stream capacity must be a positive integer')
    this.maxEvents = maxEvents
  }

  push(event: AiGatewayEvent<Result>): void {
    if (this.closed) return
    this.values.push(event)
    if (this.values.length > this.maxEvents) {
      const overflow = this.values.length - this.maxEvents
      this.values.splice(0, overflow)
      this.baseIndex += overflow
    }
    this.waiters.splice(0).forEach(resolve => resolve())
  }

  close(): void {
    this.closed = true
    this.waiters.splice(0).forEach(resolve => resolve())
  }

  readEvents(cursor = 0): { events: AiGatewayEvent<Result>[]; nextCursor: number; done: boolean } {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Gateway event cursor must be a non-negative integer')
    const start = Math.max(cursor, this.baseIndex)
    return {
      events: this.values.slice(start - this.baseIndex),
      nextCursor: this.baseIndex + this.values.length,
      done: this.closed,
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AiGatewayEvent<Result>> {
    let index = this.baseIndex
    while (true) {
      if (index < this.baseIndex) index = this.baseIndex
      if (index < this.baseIndex + this.values.length) yield this.values[index++ - this.baseIndex]!
      else if (this.closed) return
      else await new Promise<void>(resolve => this.waiters.push(resolve))
    }
  }
}
