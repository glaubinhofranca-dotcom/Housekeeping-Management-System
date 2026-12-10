import type { FloorConfig, Room, RoomStatus, RoomType, Staff, UserRole } from './types'
import { PRIORITY_DEFAULTS, ROOM_TYPE_CONFIG } from './constants'

// ── Domain Constants & Invariants ─────────────────────────────────────────────

export const HOUSEKEEPER_WORK_STATUSES: ReadonlySet<RoomStatus> = new Set([
  'checkout',
  'checkin_pending',
  'occupied_dirty',
  'vacant_dirty',
])

export const DND_ELIGIBLE_STATUSES: ReadonlySet<RoomStatus> = new Set([
  'occupied_dirty',
])

export const COMPLETED_STATUSES: ReadonlySet<RoomStatus> = new Set([
  'clean',
  'inspected',
])

export const MIN_FLOOR = 1
export const MAX_FLOOR = 99
export const MIN_BULK_COUNT = 1
export const MAX_BULK_COUNT = 99
export const MIN_PASSWORD_LENGTH = 8

// ── Value Object Validators & Normalizers ─────────────────────────────────────

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw)
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export interface ValidationResult {
  valid: boolean
  reason?: string
}

export function validatePasswordStrength(password: string): ValidationResult {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long and contain both letters and numbers.`,
    }
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long and contain both letters and numbers.`,
    }
  }
  return { valid: true }
}

export function normalizeRoomNumber(raw: string): string {
  return raw.trim().toUpperCase()
}

export function validateRoomNumber(raw: string, existingRooms: readonly Room[] = []): ValidationResult {
  const normalized = normalizeRoomNumber(raw)
  if (!normalized) {
    return { valid: false, reason: 'Room number is required.' }
  }
  if (normalized.length > 10 || !/^[A-Z0-9-]+$/.test(normalized)) {
    return { valid: false, reason: 'Room number must contain only letters, digits, or hyphens (max 10 chars).' }
  }
  const duplicate = existingRooms.some((r) => normalizeRoomNumber(r.number) === normalized)
  if (duplicate) {
    return { valid: false, reason: `Room ${normalized} already exists.` }
  }
  return { valid: true }
}

export function calculateFloorFromRoomNumber(roomNumber: string): number {
  const numeric = parseInt(roomNumber.trim(), 10)
  if (Number.isNaN(numeric) || numeric < 100) return 1
  const computed = Math.floor(numeric / 100)
  return Math.min(Math.max(computed, MIN_FLOOR), MAX_FLOOR)
}

export function calculateRoomPriority(status: RoomStatus, floor: number): number {
  const safeFloor = Math.min(Math.max(Math.trunc(floor) || 1, MIN_FLOOR), MAX_FLOOR)
  return PRIORITY_DEFAULTS[status] + safeFloor
}

// ── State Transition Invariants ───────────────────────────────────────────────

export function canTransitionRoomStatus(
  role: UserRole,
  currentStatus: RoomStatus,
  nextStatus: RoomStatus,
): ValidationResult {
  if (role === 'admin' || role === 'supervisor') {
    return { valid: true }
  }

  // Housekeeper invariants: can only act on pending rooms
  if (!HOUSEKEEPER_WORK_STATUSES.has(currentStatus)) {
    return {
      valid: false,
      reason: 'Only supervisors or admins can change the status of a completed or locked room.',
    }
  }

  if (nextStatus === 'clean') {
    return { valid: true }
  }

  if (nextStatus === 'dnd' && DND_ELIGIBLE_STATUSES.has(currentStatus)) {
    return { valid: true }
  }

  return {
    valid: false,
    reason: 'Housekeepers can only mark pending rooms as Ready for Inspection (or DND for occupied rooms).',
  }
}

// ── Bulk Room Generation (Pure) ───────────────────────────────────────────────

export function generateBulkRooms(
  floors: readonly FloorConfig[],
  idFactory: () => string,
  timestamp: string,
): Room[] {
  const seenNumbers = new Set<string>()
  const generated: Room[] = []

  for (const floorCfg of floors) {
    const floor = Math.min(Math.max(Math.trunc(floorCfg.floor), MIN_FLOOR), MAX_FLOOR)
    const count = Math.min(Math.max(Math.trunc(floorCfg.count), MIN_BULK_COUNT), MAX_BULK_COUNT)
    const startRoom = Math.max(Math.trunc(floorCfg.startRoom), 1)
    const beds = ROOM_TYPE_CONFIG[floorCfg.type].beds

    for (let i = 0; i < count; i++) {
      const roomNum = startRoom + i
      const number = String(floor * 100 + roomNum).padStart(3, '0')
      if (seenNumbers.has(number)) continue
      seenNumbers.add(number)

      generated.push({
        id: idFactory(),
        number,
        floor,
        type: floorCfg.type,
        status: floorCfg.status,
        priority: calculateRoomPriority(floorCfg.status, floor),
        assignedTo: null,
        notes: '',
        guestName: null,
        checkinTime: null,
        beds,
        lastUpdated: timestamp,
      })
    }
  }

  return generated
}

// ── Shift Analytics & KPIs (BI / Data Practices) ──────────────────────────────

export interface HousekeeperWorkload {
  staffId: string
  name: string
  total: number
  pending: number
  completed: number
  completionRate: number
}

export interface FloorSummary {
  floor: number
  total: number
  pending: number
  completed: number
  outOfOrder: number
  completionRate: number
}

export interface ShiftMetrics {
  totalRooms: number
  pendingRooms: number
  cleanRooms: number
  inspectedRooms: number
  outOfOrderRooms: number
  dndRooms: number
  unassignedPendingRooms: number
  completionRate: number
  inspectionRate: number
  byHousekeeper: HousekeeperWorkload[]
  byFloor: FloorSummary[]
}

export function computeShiftMetrics(
  rooms: readonly Room[],
  staff: readonly Staff[],
): ShiftMetrics {
  const totalRooms = rooms.length
  let pendingRooms = 0
  let cleanRooms = 0
  let inspectedRooms = 0
  let outOfOrderRooms = 0
  let dndRooms = 0
  let unassignedPendingRooms = 0

  const floorMap = new Map<number, { total: number; pending: number; completed: number; outOfOrder: number }>()
  const staffRoomMap = new Map<string, { total: number; pending: number; completed: number }>()

  for (const room of rooms) {
    const isPending = HOUSEKEEPER_WORK_STATUSES.has(room.status)
    const isCompleted = COMPLETED_STATUSES.has(room.status)

    if (isPending) {
      pendingRooms++
      if (!room.assignedTo) unassignedPendingRooms++
    }
    if (room.status === 'clean') cleanRooms++
    if (room.status === 'inspected') inspectedRooms++
    if (room.status === 'out_of_order') outOfOrderRooms++
    if (room.status === 'dnd') dndRooms++

    const floorEntry = floorMap.get(room.floor) ?? { total: 0, pending: 0, completed: 0, outOfOrder: 0 }
    floorEntry.total++
    if (isPending) floorEntry.pending++
    if (isCompleted) floorEntry.completed++
    if (room.status === 'out_of_order') floorEntry.outOfOrder++
    floorMap.set(room.floor, floorEntry)

    if (room.assignedTo) {
      const staffEntry = staffRoomMap.get(room.assignedTo) ?? { total: 0, pending: 0, completed: 0 }
      staffEntry.total++
      if (isPending) staffEntry.pending++
      if (isCompleted) staffEntry.completed++
      staffRoomMap.set(room.assignedTo, staffEntry)
    }
  }

  const actionableRooms = totalRooms - outOfOrderRooms - dndRooms
  const completedRooms = cleanRooms + inspectedRooms
  const completionRate = actionableRooms > 0 ? Math.round((completedRooms / actionableRooms) * 100) : 0
  const inspectionRate = actionableRooms > 0 ? Math.round((inspectedRooms / actionableRooms) * 100) : 0

  const byHousekeeper: HousekeeperWorkload[] = staff
    .filter((s) => s.role === 'housekeeper')
    .map((hk) => {
      const stats = staffRoomMap.get(hk.id) ?? { total: 0, pending: 0, completed: 0 }
      const rate = stats.total > 0 ? Math.round((stats.completed / stats.total) * 100) : 0
      return {
        staffId: hk.id,
        name: hk.name,
        total: stats.total,
        pending: stats.pending,
        completed: stats.completed,
        completionRate: rate,
      }
    })
    .sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name))

  const byFloor: FloorSummary[] = [...floorMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([floor, stats]) => {
      const floorActionable = stats.total - stats.outOfOrder
      return {
        floor,
        ...stats,
        completionRate: floorActionable > 0 ? Math.round((stats.completed / floorActionable) * 100) : 0,
      }
    })

  return {
    totalRooms,
    pendingRooms,
    cleanRooms,
    inspectedRooms,
    outOfOrderRooms,
    dndRooms,
    unassignedPendingRooms,
    completionRate,
    inspectionRate,
    byHousekeeper,
    byFloor,
  }
}

// ── Safe CSV Export (Excel / Power BI Ready + Formula Injection Protection) ───

export function sanitizeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value)
  // Prevent CSV/Excel formula injection (OWASP / Information Security)
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

export function buildRoomsCsv(rooms: readonly Room[], staff: readonly Staff[]): string {
  const staffById = new Map(staff.map((s) => [s.id, s.name]))
  const headers = [
    'Room',
    'Floor',
    'Type',
    'Beds',
    'Status',
    'Priority',
    'Assigned To',
    'Guest Name',
    'Check-in Time',
    'Notes',
    'Last Updated',
  ]

  const rows = [...rooms]
    .sort((a, b) => a.floor - b.floor || a.number.localeCompare(b.number))
    .map((r) => [
      r.number,
      r.floor,
      r.type as RoomType,
      r.beds,
      r.status,
      r.priority,
      r.assignedTo ? (staffById.get(r.assignedTo) ?? r.assignedTo) : 'Unassigned',
      r.guestName ?? '',
      r.checkinTime ?? '',
      r.notes,
      r.lastUpdated,
    ].map(sanitizeCsvCell).join(','))

  // UTF-8 BOM for proper accent rendering in Microsoft Excel
  return '\uFEFF' + [headers.join(','), ...rows].join('\n')
}
