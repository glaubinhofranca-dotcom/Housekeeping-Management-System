import { Download, BarChart3, AlertTriangle, CheckCircle2, Clock } from 'lucide-react'
import { Modal } from './ui/Modal'
import { Button } from './ui/Button'
import { useRoomStore } from '@/application/store/useRoomStore'
import { useAppStore } from '@/application/store/useAppStore'
import { useTranslation } from '@/application/i18n/LanguageContext'
import { buildRoomsCsv, computeShiftMetrics } from '@/domain/roomRules'

interface ShiftAnalyticsModalProps {
  open: boolean
  onClose: () => void
}

export function ShiftAnalyticsModal({ open, onClose }: ShiftAnalyticsModalProps) {
  const { rooms, staff } = useRoomStore()
  const { notify } = useAppStore()
  const { t } = useTranslation()

  const metrics = computeShiftMetrics(rooms, staff)

  function handleExportCsv() {
    const csv = buildRoomsCsv(rooms, staff)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    const dateStamp = new Date().toISOString().slice(0, 10)
    link.href = url
    link.download = `housekeeping-shift-${dateStamp}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    notify('success', t('analytics.exportSuccess'))
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('analytics.title')}
      size="lg"
      footer={
        <div className="flex items-center justify-between w-full">
          <Button
            variant="secondary"
            size="sm"
            icon={<Download size={14} />}
            onClick={handleExportCsv}
            disabled={rooms.length === 0}
          >
            {t('analytics.exportCsv')}
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            {t('action.cancel')}
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Top KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <KpiCard
            icon={<CheckCircle2 size={16} className="text-green-600" />}
            label={t('analytics.completionRate')}
            value={`${metrics.completionRate}%`}
            sub={`${metrics.cleanRooms + metrics.inspectedRooms} / ${metrics.totalRooms - metrics.outOfOrderRooms - metrics.dndRooms}`}
          />
          <KpiCard
            icon={<BarChart3 size={16} className="text-teal-600" />}
            label={t('analytics.inspectionRate')}
            value={`${metrics.inspectionRate}%`}
            sub={`${metrics.inspectedRooms} ${t('stats.inspected')}`}
          />
          <KpiCard
            icon={<Clock size={16} className="text-amber-600" />}
            label={t('analytics.pending')}
            value={String(metrics.pendingRooms)}
            sub={`${metrics.totalRooms} ${t('stats.total')}`}
          />
          <KpiCard
            icon={<AlertTriangle size={16} className={metrics.unassignedPendingRooms > 0 ? 'text-red-500' : 'text-slate-400'} />}
            label={t('analytics.unassignedPending')}
            value={String(metrics.unassignedPendingRooms)}
            highlight={metrics.unassignedPendingRooms > 0}
          />
        </div>

        {/* Housekeeper workload */}
        <section>
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
            {t('analytics.byHousekeeper')}
          </h3>
          {metrics.byHousekeeper.length === 0 ? (
            <p className="text-sm text-slate-400 py-3">{t('staff.noHousekeepers')}</p>
          ) : (
            <div className="space-y-2.5">
              {metrics.byHousekeeper.map((hk) => (
                <div key={hk.staffId} className="bg-slate-50 rounded-xl p-3 border border-slate-200/80">
                  <div className="flex items-center justify-between text-sm mb-1.5">
                    <span className="font-semibold text-slate-700">{hk.name}</span>
                    <span className="text-xs text-slate-500">
                      {hk.completed}/{hk.total} ({hk.completionRate}%) · {hk.pending} {t('analytics.pending').toLowerCase()}
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#1e3a5f] rounded-full transition-all duration-300"
                      style={{ width: `${hk.completionRate}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Progress by floor */}
        <section>
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
            {t('analytics.byFloor')}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {metrics.byFloor.map((fl) => (
              <div key={fl.floor} className="bg-white rounded-xl p-3 border border-slate-200">
                <div className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1.5">
                  <span>{t('room.floor')} {fl.floor}</span>
                  <span>{fl.completed}/{fl.total - fl.outOfOrder} ({fl.completionRate}%)</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-green-500 rounded-full transition-all duration-300"
                    style={{ width: `${fl.completionRate}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  )
}

function KpiCard({
  icon,
  label,
  value,
  sub,
  highlight = false,
}: {
  icon: React.ReactNode
  label: string
  value: string
  sub?: string
  highlight?: boolean
}) {
  return (
    <div
      className={`rounded-xl p-3 border ${
        highlight ? 'bg-red-50/70 border-red-200' : 'bg-slate-50 border-slate-200/80'
      }`}
    >
      <div className="flex items-center gap-1.5 mb-1">
        {icon}
        <span className="text-xs font-medium text-slate-500 truncate">{label}</span>
      </div>
      <p className={`text-xl font-bold ${highlight ? 'text-red-700' : 'text-slate-800'}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400 mt-0.5 truncate">{sub}</p>}
    </div>
  )
}
