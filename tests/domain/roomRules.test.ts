import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRoomsCsv,
  calculateFloorFromRoomNumber,
  calculateRoomPriority,
  canTransitionRoomStatus,
  computeShiftMetrics,
  generateBulkRooms,
  isValidEmail,
  normalizeEmail,
  sanitizeCsvCell,
  validatePasswordStrength,
  validateRoomNumber,
} from '@/domain/roomRules'
import type { Room, Staff } from '@/domain/types'

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'r1',
    number: '101',
    floor: 1,
    type: 'standard',
    status: 'checkout',
    priority: 11,
    assignedTo: null,
    notes: '',
    lastUpdated: '2026-08-06T12:00:00.000Z',
    checkinTime: null,
    guestName: null,
    beds: 1,
    ...overrides,
  }
}

describe('Domain: Email and Password Value Object rules', () => {
  it('normalizes email trimming whitespace and lowercasing', () => {
    assert.equal(normalizeEmail('  Admin@Home2Franklin.COM '), 'admin@home2franklin.com')
  })

  it('rejects malformed email addresses and accepts valid ones', () => {
    assert.equal(isValidEmail('invalid-email'), false)
    assert.equal(isValidEmail('user@domain'), false)
    assert.equal(isValidEmail('anne@home2franklin.com'), true)
  })

  it('rejects passwords shorter than 8 characters or missing letters/numbers', () => {
    assert.equal(validatePasswordStrength('Abc123').valid, false)
    assert.equal(validatePasswordStrength('abcdefgh').valid, false)
    assert.equal(validatePasswordStrength('12345678').valid, false)
    assert.equal(validatePasswordStrength('Home2026!').valid, true)
  })
})

describe('Domain: Room numbering, floor, and priority invariants', () => {
  it('rejects empty, invalid-character, and duplicate room numbers', () => {
    const existing = [makeRoom({ number: '301' })]
    assert.equal(validateRoomNumber('', existing).valid, false)
    assert.equal(validateRoomNumber('301!', existing).valid, false)
    assert.equal(validateRoomNumber('301', existing).valid, false)
    assert.equal(validateRoomNumber(' 302 ', existing).valid, true)
  })

  it('calculates floor from room number with safe bounds', () => {
    assert.equal(calculateFloorFromRoomNumber('305'), 3)
    assert.equal(calculateFloorFromRoomNumber('1204'), 12)
    assert.equal(calculateFloorFromRoomNumber('42'), 1)
    assert.equal(calculateFloorFromRoomNumber('PH-1'), 1)
  })

  it('assigns higher urgency (lower number) to checkout than vacant_dirty and clean', () => {
    const pCheckout = calculateRoomPriority('checkout', 2)
    const pVacant = calculateRoomPriority('vacant_dirty', 2)
    const pClean = calculateRoomPriority('clean', 2)
    assert.ok(pCheckout < pVacant)
    assert.ok(pVacant < pClean)
  })
})

describe('Domain: Role-based status transition invariants', () => {
  it('allows housekeepers to mark pending rooms as clean', () => {
    assert.equal(canTransitionRoomStatus('housekeeper', 'checkout', 'clean').valid, true)
    assert.equal(canTransitionRoomStatus('housekeeper', 'vacant_dirty', 'clean').valid, true)
  })

  it('allows housekeepers to mark DND only when room is occupied_dirty', () => {
    assert.equal(canTransitionRoomStatus('housekeeper', 'occupied_dirty', 'dnd').valid, true)
    assert.equal(canTransitionRoomStatus('housekeeper', 'checkout', 'dnd').valid, false)
    assert.equal(canTransitionRoomStatus('housekeeper', 'vacant_dirty', 'dnd').valid, false)
  })

  it('blocks housekeepers from modifying clean, inspected, or out_of_order rooms', () => {
    assert.equal(canTransitionRoomStatus('housekeeper', 'clean', 'inspected').valid, false)
    assert.equal(canTransitionRoomStatus('housekeeper', 'inspected', 'vacant_dirty').valid, false)
    assert.equal(canTransitionRoomStatus('housekeeper', 'out_of_order', 'clean').valid, false)
  })

  it('allows supervisors and admins to execute any room status transition', () => {
    assert.equal(canTransitionRoomStatus('supervisor', 'clean', 'inspected').valid, true)
    assert.equal(canTransitionRoomStatus('admin', 'out_of_order', 'vacant_dirty').valid, true)
  })
})

describe('Domain: Bulk room generation', () => {
  it('generates rooms with zero-padded numbers, proper bed counts, and no duplicates across overlapping configs', () => {
    let seq = 0
    const rooms = generateBulkRooms(
      [
        { floor: 2, startRoom: 1, count: 3, type: 'deluxe', status: 'vacant_dirty' },
        { floor: 2, startRoom: 3, count: 2, type: 'suite', status: 'checkout' },
      ],
      () => `id-${++seq}`,
      '2026-08-06T12:00:00.000Z',
    )

    assert.deepEqual(rooms.map((r) => r.number), ['201', '202', '203', '204'])
    assert.equal(rooms[0].beds, 2)
    assert.equal(rooms[0].assignedTo, null)
  })
})

describe('Domain: Shift KPI metrics & safe CSV export', () => {
  it('computes accurate completion rate, unassigned count, and per-housekeeper workload', () => {
    const staff: Staff[] = [
      { id: 'hk1', name: 'Marcia', role: 'housekeeper' },
      { id: 'hk2', name: 'Rodrigo', role: 'housekeeper' },
      { id: 'sup1', name: 'Anne', role: 'supervisor' },
    ]
    const rooms: Room[] = [
      makeRoom({ id: '1', number: '101', floor: 1, status: 'inspected', assignedTo: 'hk1' }),
      makeRoom({ id: '2', number: '102', floor: 1, status: 'clean', assignedTo: 'hk1' }),
      makeRoom({ id: '3', number: '103', floor: 1, status: 'checkout', assignedTo: 'hk2' }),
      makeRoom({ id: '4', number: '201', floor: 2, status: 'vacant_dirty', assignedTo: null }),
      makeRoom({ id: '5', number: '202', floor: 2, status: 'out_of_order', assignedTo: null }),
    ]

    const metrics = computeShiftMetrics(rooms, staff)
    assert.equal(metrics.totalRooms, 5)
    assert.equal(metrics.pendingRooms, 2)
    assert.equal(metrics.unassignedPendingRooms, 1)
    assert.equal(metrics.completionRate, 50) // 2 completed out of 4 actionable
    assert.equal(metrics.inspectionRate, 25) // 1 inspected out of 4 actionable
    assert.equal(metrics.byHousekeeper.length, 2)
    assert.equal(metrics.byHousekeeper[0].name, 'Rodrigo') // sorted by pending desc
    assert.equal(metrics.byHousekeeper[1].completionRate, 100)
  })

  it('neutralizes CSV formula injection payloads and includes UTF-8 BOM', () => {
    assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`)
    assert.equal(sanitizeCsvCell('+1+1'), `'+1+1`)
    assert.equal(sanitizeCsvCell('Normal text'), 'Normal text')

    const csv = buildRoomsCsv(
      [makeRoom({ number: '101', guestName: '=HYPERLINK("http://evil")', notes: 'Line, with comma' })],
      [],
    )
    assert.ok(csv.startsWith('\uFEFFRoom,Floor,'))
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`))
    assert.ok(csv.includes('"Line, with comma"'))
  })
})
