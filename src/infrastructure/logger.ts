type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'

interface StructuredLogEntry {
  timestamp: string
  level: LogLevel
  service: string
  event: string
  correlationId: string
  durationMs?: number
  context?: Record<string, unknown>
}

interface OperationMetric {
  count: number
  errors: number
  totalDurationMs: number
  maxDurationMs: number
}

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'apikey',
  'authorization',
  'secret',
])

function redact(context?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!context) return undefined
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(context)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      clean[key] = '[REDACTED]'
    } else if (value instanceof Error) {
      clean[key] = value.message
    } else {
      clean[key] = value
    }
  }
  return clean
}

function newCorrelationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

const metrics = new Map<string, OperationMetric>()

function recordMetric(operation: string, durationMs: number, failed: boolean) {
  const existing = metrics.get(operation) ?? { count: 0, errors: 0, totalDurationMs: 0, maxDurationMs: 0 }
  existing.count += 1
  if (failed) existing.errors += 1
  existing.totalDurationMs += durationMs
  existing.maxDurationMs = Math.max(existing.maxDurationMs, durationMs)
  metrics.set(operation, existing)
}

function emit(level: LogLevel, event: string, context?: Record<string, unknown>, durationMs?: number) {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: 'housekeeper-pro-web',
    event,
    correlationId: newCorrelationId(),
    ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
    ...(context ? { context: redact(context) } : {}),
  }

  const line = JSON.stringify(entry)
  if (level === 'ERROR') {
    console.error(line)
  } else if (level === 'WARN') {
    console.warn(line)
  } else if (import.meta.env?.DEV) {
    console.info(line)
  }
}

export const logger = {
  info: (event: string, context?: Record<string, unknown>) => emit('INFO', event, context),
  warn: (event: string, context?: Record<string, unknown>) => emit('WARN', event, context),
  error: (event: string, context?: Record<string, unknown>) => emit('ERROR', event, context),

  async trace<T>(
    operation: string,
    fn: () => Promise<T>,
    context?: Record<string, unknown>,
  ): Promise<T> {
    const start = performance.now()
    try {
      const result = await fn()
      const durationMs = performance.now() - start
      recordMetric(operation, durationMs, false)
      emit('INFO', `${operation}.ok`, context, durationMs)
      return result
    } catch (err) {
      const durationMs = performance.now() - start
      recordMetric(operation, durationMs, true)
      emit('ERROR', `${operation}.error`, { ...context, error: err instanceof Error ? err.message : String(err) }, durationMs)
      throw err
    }
  },

  getMetricsSnapshot(): Record<string, OperationMetric & { avgDurationMs: number; errorRate: number }> {
    const snapshot: Record<string, OperationMetric & { avgDurationMs: number; errorRate: number }> = {}
    for (const [op, m] of metrics.entries()) {
      snapshot[op] = {
        ...m,
        avgDurationMs: m.count > 0 ? Math.round(m.totalDurationMs / m.count) : 0,
        errorRate: m.count > 0 ? Number((m.errors / m.count).toFixed(3)) : 0,
      }
    }
    return snapshot
  },
}
