import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { filterAndSortRooms, getHousekeeperRooms } from '@/domain/roomSelectors'
import type { Room, RoomFilters } from '@/domain/types'

const BASE_FILTERS: RoomFilters = {
  floor: null,
  status: null,
  type: null,
  assignedTo: null,
  search: '',
}

const ROOMS: Room[] = [
  {
    id: '1', number: '205', floor: 2, type: 'deluxe', status: 'vacant_dirty',
    priority: 42, assignedTo: 'hk1', notes: 'Extra pillows', guestName: null,
    checkinTime: null, beds: 2, lastUpdated: '2026-08-06T12:00:00Z',
  },
  {
    id: '2', number: '101', floor: 1, type: 'standard', status: 'checkout',
    priority: 11, assignedTo: 'hk1', notes: '', guestName: 'Alice Smith',
    checkinTime: null, beds: 1, lastUpdated: '2026-08-06T12:00:00Z',
  },
  {
    id: '3', number: '301', floor: 3, type: 'suite', status: 'checkin_pending',
    priority: 23, assignedTo: null, notes: 'VIP arrival', guestName: 'Bob Jones',
    checkinTime: '14:00', beds: 2, lastUpdated: '2026-08-06T12:00:00Z',
  },
]

describe('Domain: Room selectors and filtering', () => {
  it('sorts rooms by ascending priority and then by room number', () => {
    const result = filterAndSortRooms(ROOMS, BASE_FILTERS)
    assert.deepEqual(result.map((r) => r.number), ['101', '301', '205'])
  })

  it('filters unassigned rooms using __unassigned__ sentinel', () => {
    const result = filterAndSortRooms(ROOMS, { ...BASE_FILTERS, assignedTo: '__unassigned__' })
    assert.deepEqual(result.map((r) => r.number), ['301'])
  })

  it('searches across room number, guest name, and notes case-insensitively', () => {
    assert.deepEqual(
      filterAndSortRooms(ROOMS, { ...BASE_FILTERS, search: 'alice' }).map((r) => r.number),
      ['101'],
    )
    assert.deepEqual(
      filterAndSortRooms(ROOMS, { ...BASE_FILTERS, search: 'pillows' }).map((r) => r.number),
      ['205'],
    )
  })

  it('returns only rooms assigned to a specific housekeeper ordered by priority', () => {
    const result = getHousekeeperRooms(ROOMS, 'hk1')
    assert.deepEqual(result.map((r) => r.number), ['101', '205'])
  })
})
