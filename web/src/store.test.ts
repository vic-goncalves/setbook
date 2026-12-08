import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mutation, MutationResult } from './api'

/** A tiny stand-in for the sync API: revisions, mutation-ID replay, and a switch to lose responses. */
const server = vi.hoisted(() => ({
  records: new Map<string, { revision: number; deleted: boolean; body: unknown }>(),
  replays: new Map<string, MutationResult>(),
  loseNextResponse: false,
  pushes: [] as Mutation[],
}))

vi.mock('./persist', () => ({ persist: { get: async () => undefined, set: async () => undefined, remove: async () => undefined } }))
vi.mock('./api', () => ({
  currentUser: () => ({ id: 'user' }),
  api: async (method: string, path: string, body: { mutations: Mutation[] }) => {
    if (method === 'GET') return { changes: [], cursor: 0, hasMore: false }
    const m = body.mutations[0]!
    server.pushes.push(m)
    let result = server.replays.get(m.mutationId)
    if (!result) {
      const key = `${m.entity}/${m.id}`
      const current = server.records.get(key) ?? null
      if ((current?.revision ?? 0) !== m.baseRevision) {
        result = { mutationId: m.mutationId, status: 'conflict', reason: 'stale', current }
      } else {
        const revision = (current?.revision ?? 0) + 1
        server.records.set(key, { revision, deleted: m.deleted, body: m.body ?? null })
        result = { mutationId: m.mutationId, status: 'applied', revision }
        server.replays.set(m.mutationId, result)
      }
    }
    if (server.loseNextResponse) {
      server.loseNextResponse = false
      throw new TypeError('Load failed')
    }
    return { results: [result] }
  },
}))

const { store } = await import('./store')

const session = (sets: number) => ({ id: 'S1', name: 'Workout', state: 'active', startedAt: '2026-12-07T15:00:00Z', sets }) as never

async function settle() {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(20_000)
}

describe('store sync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    server.records.clear()
    server.replays.clear()
    server.pushes.length = 0
    server.loseNextResponse = false
  })
  afterEach(() => vi.useRealTimers())

  it('does not report its own write as a conflict when a push response is lost', async () => {
    store.save('session', session(1))
    await settle()
    expect(server.records.get('session/S1')?.revision).toBe(1)

    // The phone locks mid-push: the server applies the write but the response never arrives.
    server.loseNextResponse = true
    store.save('session', session(2))
    await settle()

    // An edit made after reconnecting must land too.
    store.save('session', session(3))
    await settle()

    const snapshot = store.getSnapshot()
    expect(snapshot.conflicts).toEqual([])
    expect(snapshot.pending).toBe(0)
    expect(server.records.get('session/S1')).toMatchObject({ revision: 3, body: { sets: 3 } })
  })

  it('still reports a real change from another device', async () => {
    store.save('session', session(10))
    await settle()
    server.records.set('session/S1', { revision: 2, deleted: false, body: { other: true } })
    store.save('session', session(11))
    await settle()
    expect(store.getSnapshot().conflicts).toHaveLength(1)
  })

  it('"Keep this one" overwrites the server copy even if it moved again', async () => {
    store.save('session', session(20))
    await settle()
    server.records.set('session/S1', { revision: 2, deleted: false, body: { other: 1 } })
    store.save('session', session(21))
    await settle()
    const [conflict] = store.getSnapshot().conflicts
    expect(conflict).toBeDefined()

    // Another device writes again after the alert was shown.
    server.records.set('session/S1', { revision: 5, deleted: false, body: { other: 2 } })
    store.resolve(conflict!, true)
    await settle()

    expect(store.getSnapshot().conflicts).toEqual([])
    expect(store.getSnapshot().pending).toBe(0)
    expect(server.records.get('session/S1')).toMatchObject({ revision: 6, body: { sets: 21 } })

    // Later edits are ordinary writes again, not forced.
    server.records.set('session/S1', { revision: 7, deleted: false, body: { other: 3 } })
    store.save('session', session(22))
    await settle()
    expect(store.getSnapshot().conflicts).toHaveLength(1)
  })
})
