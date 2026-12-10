import type { Room, RoomFilters } from './types'

export function filterAndSortRooms(
  rooms: readonly Room[],
  filters: RoomFilters,
): Room[] {
  return rooms
    .filter((r) => {
      if (filters.floor !== null && r.floor !== filters.floor) return false
      if (filters.status !== null && r.status !== filters.status) return false
      if (filters.type !== null && r.type !== filters.type) return false
      if (filters.assignedTo !== null) {
        if (filters.assignedTo === '__unassigned__') {
          if (r.assignedTo !== null) return false
        } else if (r.assignedTo !== filters.assignedTo) {
          return false
        }
      }
      if (filters.search) {
        const q = filters.search.trim().toLowerCase()
        if (
          !r.number.toLowerCase().includes(q) &&
          !(r.guestName?.toLowerCase().includes(q) ?? false) &&
          !r.notes.toLowerCase().includes(q)
        ) {
          return false
        }
      }
      return true
    })
    .sort((a, b) => a.priority - b.priority || a.number.localeCompare(b.number))
}

export function getHousekeeperRooms(
  rooms: readonly Room[],
  staffId: string,
): Room[] {
  return rooms
    .filter((r) => r.assignedTo === staffId)
    .sort((a, b) => a.priority - b.priority || a.number.localeCompare(b.number))
}
