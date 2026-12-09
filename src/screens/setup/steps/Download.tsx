import React from 'react'
import { motion } from 'framer-motion'
import { CheckCircle2, RefreshCw, X } from 'lucide-react'
import { GlassCard, GlassButton, Chip } from '../../../components/ui'
import { useGuide, useWizard, type DownloadRow, type RowStatus } from '../WizardContext'
import { Heading, WizardActions } from '../parts'

const fmtGb = (n: number) => (n / 1e9).toFixed(1)
const fmtFree = (n: number) => (n >= 10e9 ? Math.round(n / 1e9).toString() : fmtGb(n))

const MISSING_LINE = 'Your models moved into papertiger itself. Let me fetch them once.'

export const Download: React.FC = () => {
  const {
    downloadRows,
    rowStatus,
    rowProgress,
    downloadError,
    downloadPlan,
    fromMissing,
    allRowsReady,
    anyRowBusy,
    anyRowError,
    effectiveModel,
    writerModel,
    retryDownload,
    cancelDownload,
    goTo,
    next,
    returnToDone,
  } = useWizard()

  const statusOf = (row: DownloadRow): RowStatus => rowStatus[row.key] ?? 'pending'
  const anyVerifying = downloadRows.some((r) => statusOf(r) === 'verifying')

  const intro = fromMissing ? MISSING_LINE : undefined
  useGuide(
    'download',
    anyRowError
      ? { tiger: 'erasing-mistake', line: 'Oops, that did not work. Fix the problem below, then try again. I keep what I already fetched.' }
      : allRowsReady
        ? { tiger: 'finished-page', line: 'All your models are ready!' }
        : anyVerifying
          ? { tiger: 'focused-reading', line: 'Checking that every file arrived intact.' }
          : anyRowBusy
            ? { tiger: 'busy', line: intro }
            : intro
              ? { line: intro }
              : null,
  )

  const groups = (['ocr', 'writer'] as const)
    .map((g) => ({ group: g, rows: downloadRows.filter((r) => r.group === g) }))
    .filter((g) => g.rows.length > 0)

  return (
    <div>
      <Heading className="mb-2">Setting up your models</Heading>
      <p className="text-sm text-fg-muted mb-5">
        {writerModel ? `${effectiveModel.label}, then ${writerModel.label}.` : effectiveModel.label}
      </p>
      {downloadPlan && (
        <p className="font-mono text-[12px] text-fg-faint -mt-3 mb-5">
          {downloadPlan.needed > 0 ? `${fmtGb(downloadPlan.needed)} GB to download` : 'Nothing to download'}
          {downloadPlan.free !== null && ` · ${fmtFree(downloadPlan.free)} GB free`}
        </p>
      )}

      <div className="space-y-4">
        {groups.map(({ group, rows }) => {
          const statuses = rows.map(statusOf)
          const done = statuses.every((s) => s === 'have' || s === 'ready')
          const chip = statuses.every((s) => s === 'have') ? 'Already downloaded' : 'Ready'
          return (
            <GlassCard key={group} className="p-6">
              <div className="flex items-center justify-between gap-3 mb-3">
                <p className="font-display text-[22px] leading-tight text-fg">{rows[0].label}</p>
                {done ? (
                  <Chip tone="mint" mono>
                    {chip}
                  </Chip>
                ) : null}
              </div>

              <div className="space-y-4">
                {rows.map((row) => {
                  const status = statusOf(row)
                  const progress = rowProgress[row.key] ?? null
                  const received = progress?.received ?? 0
                  const total = progress?.total || row.file.size
                  const percent = Math.min(100, Math.max(0, total ? (received / total) * 100 : 0))
                  return (
                    <div key={row.key}>
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="font-mono text-[11px] text-fg-faint uppercase tracking-[0.08em] truncate">
                          {row.part} · {row.file.name}
                        </p>
                        <p className="font-mono text-[11px] text-fg-faint shrink-0">{fmtGb(row.file.size)} GB</p>
                      </div>

                      {(status === 'pending' || status === 'checking') && (
                        <p className="font-mono text-sm text-fg-faint mt-1">Checking what is already on this Mac…</p>
                      )}
                      {status === 'have' && <p className="font-mono text-sm text-fg mt-1">Already downloaded</p>}
                      {status === 'reuse' && (
                        <>
                          <p className="font-mono text-sm text-fg mt-1">Found on this Mac</p>
                          <p className="font-mono text-[11px] text-fg-faint">copied from Ollama, no download</p>
                        </>
                      )}
                      {status === 'ready' && <p className="font-mono text-sm text-fg mt-1">Ready</p>}

                      {(status === 'downloading' || status === 'verifying') && (
                        <div className="mt-2">
                          <div className="h-4 wobble border-2 border-[var(--line)] bg-panel-2 overflow-hidden mb-2">
                            <motion.div
                              className="hatch hatch-animate h-full border-r-2 border-[var(--line)] bg-tiger"
                              animate={{ width: `${status === 'verifying' ? 100 : percent}%` }}
                              transition={{ duration: 0.2 }}
                            />
                          </div>
                          <p className="font-mono text-sm text-fg">
                            {status === 'verifying'
                              ? 'Checking the file…'
                              : `${fmtGb(received)} of ${fmtGb(total)} GB · ${Math.round(percent)}%`}
                          </p>
                        </div>
                      )}

                      {status === 'error' && <p className="font-mono text-sm text-danger mt-1">Stopped</p>}
                    </div>
                  )
                })}
              </div>
            </GlassCard>
          )
        })}

        {anyRowError && downloadError && (
          <GlassCard className="p-5">
            <p className="font-display text-[18px] text-danger mb-1">Something went wrong.</p>
            <p className="font-mono text-[12px] text-fg-muted break-words">{downloadError}</p>
            <p className="text-sm text-fg-muted mt-2">Try again picks up where it stopped.</p>
          </GlassCard>
        )}
      </div>

      <WizardActions>
        {anyRowBusy && (
          <GlassButton variant="ghost" size="lg" icon={<X size={16} />} onClick={cancelDownload}>
            Cancel
          </GlassButton>
        )}
        {allRowsReady && (
          <GlassButton variant="primary" size="lg" icon={<CheckCircle2 size={16} />} onClick={next}>
            {returnToDone ? 'Back to summary' : 'Continue'}
          </GlassButton>
        )}
        {anyRowError && (
          <>
            <GlassButton variant="primary" size="lg" icon={<RefreshCw size={16} />} onClick={retryDownload}>
              Try again
            </GlassButton>
            <GlassButton variant="secondary" size="lg" onClick={() => goTo('writer')}>
              Choose again
            </GlassButton>
          </>
        )}
      </WizardActions>
    </div>
  )
}
