import { create } from 'zustand'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { nanoid } from '@/infrastructure/nanoid'
import { supabase, rowToRoom, roomToRow, rowToProfile } from '@/infrastructure/supabase'
import type { RoomRow, ProfileRow } from '@/infrastructure/supabase'
import { logger } from '@/infrastructure/logger'
import { useAppStore } from '@/application/store/useAppStore'
import { useAuthStore } from '@/application/store/useAuthStore'
import type { Room, Staff, RoomStatus, RoomFilters, FloorConfig } from '@/domain/types'
import { DEFAULT_ROOMS } from '@/domain/constants'
import {
  calculateRoomPriority,
  canTransitionRoomStatus,
  generateBulkRooms,
  normalizeRoomNumber,
  validateRoomNumber,
} from '@/domain/roomRules'
import { filterAndSortRooms, getHousekeeperRooms } from '@/domain/roomSelectors'

export interface RoomHistoryEntry {
  id: string
  roomId: string
  changedBy: string | null
  oldStatus: string | null
  newStatus: string | null
  oldAssignedTo: string | null
  newAssignedTo: string | null
  notes: string | null
  createdAt: string
}

interface RoomStore {
  rooms: Room[]
  staff: Staff[]
  filters: RoomFilters
  initialized: boolean
  loading: boolean
  error: string | null

  // Lifecycle
  init: () => Promise<void>
  reset: () => void

  // Room mutations (optimistic update + rollback on failure)
  addRoom: (data: Omit<Room, 'lastUpdated'>) => void
  updateRoom: (id: string, updates: Partial<Omit<Room, 'id'>>) => void
  deleteRoom: (id: string) => void
  updateRoomStatus: (id: string, status: RoomStatus) => void
  assignRoom: (roomId: string, staffId: string | null) => void
  movePriority: (id: string, direction: 'up' | 'down') => void
  bulkGenerateRooms: (floors: FloorConfig[], replace: boolean) => void
  resetAllRooms: () => void
  fetchRoomHistory: (roomId: string) => Promise<RoomHistoryEntry[]>

  // Filter mutations (local only)
  setFilters: (partial: Partial<RoomFilters>) => void
  clearFilters: () => void
}

const DEFAULT_FILTERS: RoomFilters = {
  floor: null,
  status: null,
  type: null,
  assignedTo: null,
  search: '',
}

let activeChannels: RealtimeChannel[] = []

function clearRealtimeChannels() {
  for (const ch of activeChannels) {
    supabase.removeChannel(ch)
  }
  activeChannels = []
}

function ts() {
  return new Date().toISOString()
}

function notifyError(message: string) {
  useAppStore.getState().notify('error', message)
}

function notifySuccess(message: string) {
  useAppStore.getState().notify('success', message)
}

export const useRoomStore = create<RoomStore>((set, get) => ({
  rooms: [],
  staff: [],
  filters: DEFAULT_FILTERS,
  initialized: false,
  loading: false,
  error: null,

  // ── Initialization & Cleanup ───────────────────────────────────────────────

  init: async () => {
    if (get().initialized || get().loading) return
    set({ loading: true, error: null })

    try {
      await logger.trace('rooms.init', async () => {
        const { data: roomRows, error: roomErr } = await supabase
          .from('rooms')
          .select('*')
          .order('priority')

        if (roomErr) throw new Error(roomErr.message)

        let rooms: Room[]
        if (roomRows && roomRows.length > 0) {
          rooms = (roomRows as RoomRow[]).map(rowToRoom)
        } else {
          rooms = DEFAULT_ROOMS.map((r) => ({ ...r, assignedTo: null, lastUpdated: ts() }))
          const role = useAuthStore.getState().profile?.role
          if (role === 'admin' || role === 'supervisor') {
            const { error: seedErr } = await supabase.from('rooms').upsert(rooms.map(roomToRow))
            if (seedErr) {
              logger.warn('rooms.seed.skipped', { reason: seedErr.message })
            }
          }
        }

        const { data: profileRows, error: profileErr } = await supabase
          .from('profiles')
          .select('*')
          .order('name')

        if (profileErr) throw new Error(profileErr.message)

        const staff: Staff[] = ((profileRows as ProfileRow[]) ?? [])
          .map(rowToProfile)
          .map((p) => ({ id: p.id, name: p.name, role: p.role }))

        set({ rooms, staff, initialized: true, loading: false, error: null })

        // ── Realtime subscriptions (clean previous channels first) ───────────
        clearRealtimeChannels()

        const roomsChannel = supabase
          .channel('rooms-changes')
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'rooms' },
            (payload) => {
              if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                const updated = rowToRoom(payload.new as RoomRow)
                set((state) => {
                  const exists = state.rooms.some((r) => r.id === updated.id)
                  return {
                    rooms: exists
                      ? state.rooms.map((r) => (r.id === updated.id ? updated : r))
                      : [...state.rooms, updated],
                  }
                })
              }
              if (payload.eventType === 'DELETE') {
                const id = (payload.old as RoomRow).id
                set((state) => ({ rooms: state.rooms.filter((r) => r.id !== id) }))
              }
            },
          )
          .subscribe()

        const profilesChannel = supabase
          .channel('profiles-changes')
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profiles' },
            (payload) => {
              if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                const p = rowToProfile(payload.new as ProfileRow)
                const updated: Staff = { id: p.id, name: p.name, role: p.role }
                set((state) => {
                  const exists = state.staff.some((s) => s.id === updated.id)
                  return {
                    staff: exists
                      ? state.staff.map((s) => (s.id === updated.id ? updated : s))
                      : [...state.staff, updated],
                  }
                })
              }
              if (payload.eventType === 'DELETE') {
                const id = (payload.old as ProfileRow).id
                set((state) => ({ staff: state.staff.filter((s) => s.id !== id) }))
              }
            },
          )
          .subscribe()

        activeChannels = [roomsChannel, profilesChannel]
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to connect to database'
      set({ error: message, initialized: false, loading: false })
    }
  },

  reset: () => {
    clearRealtimeChannels()
    set({
      rooms: [],
      staff: [],
      filters: DEFAULT_FILTERS,
      initialized: false,
      loading: false,
      error: null,
    })
  },

  // ── Room mutations (optimistic + rollback) ─────────────────────────────────

  addRoom: (data) => {
    const validation = validateRoomNumber(data.number, get().rooms)
    if (!validation.valid) {
      notifyError(validation.reason ?? 'Invalid room number.')
      return
    }

    const previous = get().rooms
    const room: Room = {
      ...data,
      number: normalizeRoomNumber(data.number),
      priority: calculateRoomPriority(data.status, data.floor),
      lastUpdated: ts(),
    }
    set((state) => ({ rooms: [...state.rooms, room] }))

    logger
      .trace('rooms.add', async () => {
        const { error } = await supabase.from('rooms').insert(roomToRow(room))
        if (error) throw new Error(error.message)
      }, { roomNumber: room.number })
      .then(() => notifySuccess(`Room ${room.number} added.`))
      .catch(() => {
        set({ rooms: previous })
        notifyError(`Could not save room ${room.number}. Check your permissions or connection.`)
      })
  },

  updateRoom: (id, updates) => {
    const previous = get().rooms
    const target = previous.find((r) => r.id === id)
    if (!target) return

    const now = ts()
    const nextStatus = updates.status ?? target.status
    const nextFloor = updates.floor ?? target.floor
    const priority =
      updates.status !== undefined && updates.priority === undefined
        ? calculateRoomPriority(nextStatus, nextFloor)
        : (updates.priority ?? target.priority)

    const updatedRoom: Room = { ...target, ...updates, priority, lastUpdated: now }

    set((state) => ({
      rooms: state.rooms.map((r) => (r.id === id ? updatedRoom : r)),
    }))

    logger
      .trace('rooms.update', async () => {
        const { error } = await supabase.from('rooms').update(roomToRow(updatedRoom)).eq('id', id)
        if (error) throw new Error(error.message)
      }, { roomId: id, status: updatedRoom.status })
      .then(() => notifySuccess(`Room ${updatedRoom.number} updated.`))
      .catch(() => {
        set({ rooms: previous })
        notifyError(`Failed to update room ${target.number}. Changes were reverted.`)
      })
  },

  deleteRoom: (id) => {
    const previous = get().rooms
    const target = previous.find((r) => r.id === id)
    set((state) => ({ rooms: state.rooms.filter((r) => r.id !== id) }))

    logger
      .trace('rooms.delete', async () => {
        const { error } = await supabase.from('rooms').delete().eq('id', id)
        if (error) throw new Error(error.message)
      }, { roomId: id })
      .then(() => notifySuccess(`Room ${target?.number ?? ''} deleted.`))
      .catch(() => {
        set({ rooms: previous })
        notifyError('Failed to delete room. Changes were reverted.')
      })
  },

  updateRoomStatus: (id, status) => {
    const previous = get().rooms
    const target = previous.find((r) => r.id === id)
    if (!target) return

    const role = useAuthStore.getState().profile?.role ?? 'housekeeper'
    const check = canTransitionRoomStatus(role, target.status, status)
    if (!check.valid) {
      notifyError(check.reason ?? 'Status transition not allowed.')
      return
    }

    const now = ts()
    const nextPriority = calculateRoomPriority(status, target.floor)

    set((state) => ({
      rooms: state.rooms.map((r) =>
        r.id === id ? { ...r, status, priority: nextPriority, lastUpdated: now } : r,
      ),
    }))

    logger
      .trace('rooms.updateStatus', async () => {
        const { error } = await supabase
          .from('rooms')
          .update({ status, priority: nextPriority, last_updated: now })
          .eq('id', id)
        if (error) throw new Error(error.message)
      }, { roomId: id, from: target.status, to: status })
      .catch(() => {
        set({ rooms: previous })
        notifyError(`Failed to update status for room ${target.number}.`)
      })
  },

  assignRoom: (roomId, staffId) => {
    const previous = get().rooms
    const now = ts()
    set((state) => ({
      rooms: state.rooms.map((r) =>
        r.id === roomId ? { ...r, assignedTo: staffId, lastUpdated: now } : r,
      ),
    }))

    logger
      .trace('rooms.assign', async () => {
        const { error } = await supabase
          .from('rooms')
          .update({ assigned_to: staffId, last_updated: now })
          .eq('id', roomId)
        if (error) throw new Error(error.message)
      }, { roomId, staffId })
      .catch(() => {
        set({ rooms: previous })
        notifyError('Failed to assign housekeeper. Changes were reverted.')
      })
  },

  movePriority: (id, direction) => {
    const previous = get().rooms
    const sorted = [...previous].sort((a, b) => a.priority - b.priority || a.number.localeCompare(b.number))
    const sortedIdx = sorted.findIndex((r) => r.id === id)

    const swapIdx = direction === 'up' ? sortedIdx - 1 : sortedIdx + 1
    if (sortedIdx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return

    const a = sorted[sortedIdx]
    const b = sorted[swapIdx]
    // Ensure distinct priorities even when two rooms share the same initial priority
    const nextAPriority = a.priority === b.priority ? (direction === 'up' ? Math.max(0, b.priority - 1) : b.priority + 1) : b.priority
    const nextBPriority = a.priority

    set((state) => ({
      rooms: state.rooms.map((r) => {
        if (r.id === a.id) return { ...r, priority: nextAPriority }
        if (r.id === b.id) return { ...r, priority: nextBPriority }
        return r
      }),
    }))

    logger
      .trace('rooms.movePriority', async () => {
        const [resA, resB] = await Promise.all([
          supabase.from('rooms').update({ priority: nextAPriority }).eq('id', a.id),
          supabase.from('rooms').update({ priority: nextBPriority }).eq('id', b.id),
        ])
        if (resA.error) throw new Error(resA.error.message)
        if (resB.error) throw new Error(resB.error.message)
      }, { roomId: a.id, direction })
      .catch(() => {
        set({ rooms: previous })
        notifyError('Failed to reorder room priority.')
      })
  },

  bulkGenerateRooms: (floors, replace) => {
    const previous = get().rooms
    const generated = generateBulkRooms(floors, nanoid, ts())
    const existing = replace ? [] : previous
    const existingNumbers = new Set(existing.map((r) => normalizeRoomNumber(r.number)))
    const nonDuplicateGenerated = generated.filter((r) => !existingNumbers.has(normalizeRoomNumber(r.number)))

    const rooms = [...existing, ...nonDuplicateGenerated]
    set({ rooms })

    logger
      .trace('rooms.bulkGenerate', async () => {
        if (replace) {
          const { error: delErr } = await supabase.from('rooms').delete().neq('id', '')
          if (delErr) throw new Error(delErr.message)
        }
        if (nonDuplicateGenerated.length > 0) {
          const { error: upErr } = await supabase.from('rooms').upsert(nonDuplicateGenerated.map(roomToRow))
          if (upErr) throw new Error(upErr.message)
        }
      }, { count: nonDuplicateGenerated.length, replace })
      .then(() => notifySuccess(`${nonDuplicateGenerated.length} rooms generated.`))
      .catch(() => {
        set({ rooms: previous })
        notifyError('Failed to generate rooms. Changes were reverted.')
      })
  },

  resetAllRooms: () => {
    const previous = get().rooms
    const rooms = DEFAULT_ROOMS.map((r) => ({ ...r, assignedTo: null, lastUpdated: ts() }))
    set({ rooms })

    logger
      .trace('rooms.resetAll', async () => {
        const { error } = await supabase.from('rooms').upsert(rooms.map(roomToRow))
        if (error) throw new Error(error.message)
      })
      .catch(() => {
        set({ rooms: previous })
        notifyError('Failed to reset rooms.')
      })
  },

  fetchRoomHistory: async (roomId) => {
    return logger.trace('rooms.history', async () => {
      const { data, error } = await supabase
        .from('room_history')
        .select('*')
        .eq('room_id', roomId)
        .order('created_at', { ascending: false })
        .limit(20)

      if (error) throw new Error(error.message)

      return (data ?? []).map((row) => ({
        id: row.id as string,
        roomId: row.room_id as string,
        changedBy: (row.changed_by as string | null) ?? null,
        oldStatus: (row.old_status as string | null) ?? null,
        newStatus: (row.new_status as string | null) ?? null,
        oldAssignedTo: (row.old_assigned_to as string | null) ?? null,
        newAssignedTo: (row.new_assigned_to as string | null) ?? null,
        notes: (row.notes as string | null) ?? null,
        createdAt: row.created_at as string,
      }))
    }, { roomId })
  },

  // ── Filters ────────────────────────────────────────────────────────────────

  setFilters: (partial) => set((state) => ({ filters: { ...state.filters, ...partial } })),
  clearFilters: () => set({ filters: DEFAULT_FILTERS }),
}))

// ── Selectors (pure, delegated to domain) ─────────────────────────────────────

export function selectFilteredRooms(store: Pick<RoomStore, 'rooms' | 'filters'>): Room[] {
  return filterAndSortRooms(store.rooms, store.filters)
}

export function selectHousekeeperRooms(store: Pick<RoomStore, 'rooms'>, staffId: string): Room[] {
  return getHousekeeperRooms(store.rooms, staffId)
}
