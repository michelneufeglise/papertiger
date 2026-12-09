/**
 * WizardContext: shared state and navigation for the setup wizard steps.
 *
 * Steps call `useWizard()` and may use:
 *
 * Navigation
 *   step, stepIndex     current StepId and its 0-based index in STEPS
 *   next() / back()     move one step forward / back (persisted, guide reset)
 *   goTo(id, {returnToDone?})   jump to any step (e.g. a "Change" link on Done passes
 *                       returnToDone: true)
 *   returnToDone        "return mode": on while a targeted edit is in progress (Done's Change
 *                       buttons, or ?step=<id>&from=settings). next() then goes ocr/writer ->
 *                       download -> done, skipping the rest. Cleared on reaching Done / finish().
 *                       Steps relabel their Continue button "Back to summary" while it is on.
 *   finish(dest?)       mark setup done, clear saved step, navigate to dest
 *                       (default: /settings when opened from Settings, else /references)
 *   fromSettings        true when opened with ?from=settings
 *   fromMissing         true when opened with ?from=missing (launch found model files missing);
 *                       behaves like return mode: download -> Done
 *
 * Guide (the speech bubble + pose above the step)
 *   useGuide(stepId, {tiger?, line?} | null)   hook: override pose/line for this step;
 *                                              reverts automatically when the step changes
 *   setGuide(stepId, {tiger?, line?} | null)   imperative form of the same
 *
 * Footer
 *   <WizardActions>...</WizardActions> (from ./parts) portals buttons into the
 *   footer, bottom-left, always visible. <Heading> (./parts) is auto-focused.
 *
 * Machine / engine
 *   hw                  HardwareInfo | null (null while reading)
 *   engine              EngineInfo | null (built-in llama.cpp: version, arch, metal)
 *
 * OCR model
 *   recommendation      recommendQuant(hw) or null
 *   effectiveQuant      chosen quant, else recommended, else 'q4'; effectiveModel is its OCR_MODELS entry
 *   selectQuant(q)      choose + persist; confirmOcr() persists and goes next
 *
 * Writer
 *   writerRecommendation, effectiveWriterVariantId, setSelectedWriterVariantId(id)
 *   writerDecision      {id, skipped} as saved; writerModel is its catalog entry
 *   useThisWriter() / skipWriter()   persist + go next
 *
 * Download
 *   downloadRows        one row per model file (OCR model + projector, writer file)
 *   rowStatus, rowProgress, downloadError, allRowsReady, anyRowBusy, anyRowError
 *   retryDownload()     resumes after an error; cancelDownload() aborts and goes back to the writer step
 *
 * Preferences (pdfTextLayer, voice tunings, theme) are NOT here: use readSettings /
 * updateSettings, useVoice / setTuning, useTheme directly.
 */
import React from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import type { TigerState } from '../../lib/tiger'
import { getHardwareInfo, recommendQuant, recommendWriter, type HardwareInfo, type Quant } from '../../lib/hardware'
import { OCR_MODELS, writerById, type OcrModel, type WriterModel } from '../../lib/models'
import {
  diskFree,
  downloadFile,
  engineInfo,
  filesFor,
  filesStatus,
  invalidateEngine,
  type EngineInfo,
} from '../../lib/engine'
import type { ModelFile } from '../../lib/models'
import { readSettings, updateSettings } from '../../lib/settings'
import { STEP_IDS, isStepId, type StepId } from './steps'

/**
 * have: already in the models folder. reuse: a byte-identical Ollama file is on this Mac and will
 * be cloned (no download). ready: fetched or cloned during this run.
 */
export type RowStatus = 'pending' | 'checking' | 'have' | 'reuse' | 'downloading' | 'verifying' | 'ready' | 'error'

export interface DownloadRow {
  /** File name; unique. */
  key: string
  group: 'ocr' | 'writer'
  /** The model this file belongs to, e.g. 'Unlimited-OCR · 4-bit'. */
  label: string
  /** 'Model' or 'Vision projector' for OCR; 'Model' for writers. */
  part: string
  file: ModelFile
}

export interface RowProgress {
  received: number
  total: number
}

export interface DownloadPlan {
  needed: number
  free: number | null
}

export interface WriterDecision {
  id: string | null
  skipped: boolean
}

export interface GuideOverride {
  tiger?: TigerState
  line?: string
}

const STEP_KEY = 'papertiger.setupStep'

function readSavedStep(): StepId | null {
  try {
    const v = window.localStorage.getItem(STEP_KEY)
    return isStepId(v) ? v : null
  } catch {
    return null
  }
}
function saveStep(id: StepId) {
  try {
    window.localStorage.setItem(STEP_KEY, id)
  } catch {
    /* ignore */
  }
}
function clearSavedStep() {
  try {
    window.localStorage.removeItem(STEP_KEY)
  } catch {
    /* ignore */
  }
}

export interface WizardValue {
  step: StepId
  stepIndex: number
  next: () => void
  back: () => void
  goTo: (id: StepId, opts?: { returnToDone?: boolean }) => void
  finish: (dest?: string) => void
  fromSettings: boolean
  fromMissing: boolean
  returnToDone: boolean

  guideOverride: GuideOverride | null
  setGuide: (id: StepId, g: GuideOverride | null) => void

  footerEl: HTMLElement | null
  setFooterEl: (el: HTMLElement | null) => void

  hw: HardwareInfo | null
  engine: EngineInfo | null

  recommendation: ReturnType<typeof recommendQuant> | null
  effectiveQuant: Quant
  effectiveModel: OcrModel
  selectQuant: (q: Quant) => void
  confirmOcr: () => void

  writerRecommendation: ReturnType<typeof recommendWriter> | null
  effectiveWriterVariantId: string | null
  setSelectedWriterVariantId: (id: string | null) => void
  writerDecision: WriterDecision
  writerModel: WriterModel | undefined
  useThisWriter: () => void
  skipWriter: () => void

  downloadRows: DownloadRow[]
  rowStatus: Record<string, RowStatus>
  rowProgress: Record<string, RowProgress | null>
  downloadError: string | null
  /** Bytes still to fetch and free disk space (null when unknown); null until checked. */
  downloadPlan: DownloadPlan | null
  allRowsReady: boolean
  anyRowBusy: boolean
  anyRowError: boolean
  retryDownload: () => void
  cancelDownload: () => void
}

const WizardCtx = React.createContext<WizardValue | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export function useWizard(): WizardValue {
  const v = React.useContext(WizardCtx)
  if (!v) throw new Error('useWizard must be used inside <WizardProvider>')
  return v
}

/** Override the guide pose/line while this step is mounted. Pass null for no override. */
// eslint-disable-next-line react-refresh/only-export-components
export function useGuide(id: StepId, g: GuideOverride | null): void {
  const { setGuide } = useWizard()
  const tiger = g?.tiger
  const line = g?.line
  const active = g !== null
  React.useEffect(() => {
    setGuide(id, active ? { tiger, line } : null)
  }, [setGuide, id, active, tiger, line])
}

export const WizardProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const fromSettings = searchParams.get('from') === 'settings'
  const fromMissing = searchParams.get('from') === 'missing'

  const [step, setStep] = React.useState<StepId>(() => {
    const param = searchParams.get('step')
    if (isStepId(param)) return param
    if (fromMissing) return 'download'
    if (fromSettings) return 'welcome'
    return readSavedStep() ?? 'welcome'
  })
  const stepIndex = STEP_IDS.indexOf(step)

  const [guides, setGuides] = React.useState<Partial<Record<StepId, GuideOverride>>>({})
  const [footerEl, setFooterEl] = React.useState<HTMLElement | null>(null)

  React.useEffect(() => {
    saveStep(step)
  }, [step])

  const [returnToDone, setReturnToDone] = React.useState<boolean>(
    () => (fromSettings || fromMissing) && isStepId(searchParams.get('step')) && searchParams.get('step') !== 'done',
  )
  const returnRef = React.useRef(returnToDone)
  const setReturn = React.useCallback((on: boolean) => {
    returnRef.current = on
    setReturnToDone(on)
  }, [])

  const stepRef = React.useRef(step)
  React.useEffect(() => {
    stepRef.current = step
  }, [step])

  const goTo = React.useCallback(
    (id: StepId, opts?: { returnToDone?: boolean }) => {
      if (opts?.returnToDone !== undefined) setReturn(opts.returnToDone)
      setGuides({})
      setStep(id)
    },
    [setReturn],
  )
  const next = React.useCallback(() => {
    setGuides({})
    const s = stepRef.current
    let target: StepId
    if (returnRef.current) {
      target = s === 'ocr' || s === 'writer' ? 'download' : 'done'
      if (target === 'done') setReturn(false) // reaching Done ends return mode
    } else {
      target = STEP_IDS[Math.min(STEP_IDS.length - 1, STEP_IDS.indexOf(s) + 1)]
    }
    stepRef.current = target
    setStep(target)
  }, [setReturn])
  const back = React.useCallback(() => {
    setGuides({})
    setStep((s) => STEP_IDS[Math.max(0, STEP_IDS.indexOf(s) - 1)])
  }, [])
  const setGuide = React.useCallback((id: StepId, g: GuideOverride | null) => {
    setGuides((prev) => {
      if (g === null) {
        if (!(id in prev)) return prev
        const rest = { ...prev }
        delete rest[id]
        return rest
      }
      const cur = prev[id]
      if (cur && cur.tiger === g.tiger && cur.line === g.line) return prev
      return { ...prev, [id]: g }
    })
  }, [])

  const [hw, setHw] = React.useState<HardwareInfo | null>(null)
  const [engine, setEngine] = React.useState<EngineInfo | null>(null)

  const [selectedQuant, setSelectedQuant] = React.useState<Quant | null>(() => readSettings().ocrQuant)
  const [selectedWriterVariantId, setSelectedWriterVariantId] = React.useState<string | null>(() => readSettings().writerId)
  const [writerDecision, setWriterDecision] = React.useState<WriterDecision>(() => {
    const s = readSettings()
    return { id: s.writerId, skipped: s.writerSkipped }
  })

  const [rowStatus, setRowStatus] = React.useState<Record<string, RowStatus>>({})
  const [rowProgress, setRowProgress] = React.useState<Record<string, RowProgress | null>>({})
  const [downloadError, setDownloadError] = React.useState<string | null>(null)
  const [downloadPlan, setDownloadPlan] = React.useState<DownloadPlan | null>(null)
  const [downloadRun, setDownloadRun] = React.useState(0)
  const abortControllerRef = React.useRef<AbortController | null>(null)

  const recommendation = hw ? recommendQuant(hw) : null
  const effectiveQuant: Quant = selectedQuant ?? recommendation?.quant ?? 'q4'
  const effectiveModel = OCR_MODELS[effectiveQuant]

  const writerRecommendation = hw ? recommendWriter(hw) : null
  const effectiveWriterVariantId = selectedWriterVariantId ?? writerRecommendation?.id ?? null
  const writerModel = writerDecision.id ? writerById(writerDecision.id) : undefined

  // Hardware + engine info once, as soon as the wizard mounts (steps can be entered directly).
  React.useEffect(() => {
    let cancelled = false
    getHardwareInfo().then((info) => {
      if (!cancelled) setHw(info)
    })
    engineInfo()
      .then((info) => {
        if (!cancelled) setEngine(info)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const selectQuant = (quant: Quant) => {
    setSelectedQuant(quant)
    updateSettings({ ocrQuant: quant })
  }

  const confirmOcr = () => {
    updateSettings({ ocrQuant: effectiveQuant })
    next()
  }

  const useThisWriter = () => {
    if (!effectiveWriterVariantId) return
    const model = writerById(effectiveWriterVariantId)
    if (!model) return
    updateSettings({ writerId: model.id, writerSkipped: false })
    setWriterDecision({ id: model.id, skipped: false })
    next()
  }

  const skipWriter = () => {
    updateSettings({ writerId: null, writerSkipped: true })
    setWriterDecision({ id: null, skipped: true })
    next()
  }

  const downloadRows = React.useMemo<DownloadRow[]>(() => {
    const rows: DownloadRow[] = effectiveModel.files.map((file, i) => ({
      key: file.name,
      group: 'ocr',
      label: effectiveModel.label,
      part: i === 0 ? 'Model' : 'Vision projector',
      file,
    }))
    if (writerModel && !writerDecision.skipped) {
      for (const file of filesFor({ ocrQuant: null, writerId: writerModel.id })) {
        rows.push({ key: file.name, group: 'writer', label: writerModel.label, part: 'Model', file })
      }
    }
    return rows
  }, [effectiveModel, writerModel, writerDecision.skipped])

  // Download step: check what is on disk, check free space, then fetch the rest one file at a time.
  const downloading = step === 'download'
  React.useEffect(() => {
    if (!downloading) return
    let cancelled = false
    const controller = new AbortController()
    abortControllerRef.current = controller
    const setStatus = (key: string, status: RowStatus) => setRowStatus((s) => ({ ...s, [key]: status }))

    async function run() {
      setDownloadError(null)
      for (const row of downloadRows) setStatus(row.key, 'checking')

      let states: Awaited<ReturnType<typeof filesStatus>>
      try {
        states = await filesStatus(downloadRows.map((r) => r.file))
      } catch (e) {
        if (cancelled) return
        for (const row of downloadRows) setStatus(row.key, 'error')
        setDownloadError(e instanceof Error ? e.message : String(e))
        return
      }
      if (cancelled) return
      const stateOf = new Map(states.map((s) => [s.name, s]))

      // Bytes still to fetch: missing files in full, partial files for the remainder; clones are free.
      let needed = 0
      for (const row of downloadRows) {
        const st = stateOf.get(row.key)
        if (st?.state === 'missing' || !st) needed += row.file.size
        else if (st.state === 'partial') needed += Math.max(0, row.file.size - st.bytes)
      }
      for (const row of downloadRows) {
        const st = stateOf.get(row.key)?.state
        setStatus(row.key, st === 'present' ? 'have' : st === 'ollama' ? 'reuse' : 'pending')
      }
      let free: number | null = null
      try {
        free = await diskFree()
      } catch {
        // Free space unknown: try anyway.
      }
      if (cancelled) return
      setDownloadPlan({ needed, free })
      if (needed > 0 && free !== null && free < needed) {
        const first = downloadRows.find((r) => stateOf.get(r.key)?.state !== 'present')
        if (first) setStatus(first.key, 'error')
        setDownloadError(`Needs ${(needed / 1e9).toFixed(1)} GB of free space, but only ${(free / 1e9).toFixed(1)} GB is free.`)
        return
      }

      for (const row of downloadRows) {
        const st = stateOf.get(row.key)?.state
        if (st === 'present') continue
        if (cancelled) return
        setStatus(row.key, st === 'ollama' ? 'reuse' : 'downloading')
        setRowProgress((p) => ({ ...p, [row.key]: null }))
        try {
          await downloadFile(
            row.file,
            (ev) => {
              if (cancelled) return
              if (ev.phase === 'downloading') setStatus(row.key, 'downloading')
              else if (ev.phase === 'verifying') setStatus(row.key, 'verifying')
              setRowProgress((p) => ({ ...p, [row.key]: { received: ev.received, total: ev.total } }))
            },
            controller.signal,
          )
          if (cancelled) return
          setStatus(row.key, 'ready')
        } catch (e) {
          if (cancelled) return
          if (e instanceof DOMException && e.name === 'AbortError') return
          setStatus(row.key, 'error')
          setDownloadError(e instanceof Error ? e.message : String(e))
          return
        }
      }
      // New files are on disk: let the engine pick up the preset on next use.
      invalidateEngine()
    }

    void run()
    return () => {
      cancelled = true
      controller.abort()
    }
    // downloadRows is memoized and only changes through explicit choices on earlier steps.
  }, [downloading, downloadRows, downloadRun])

  const retryDownload = () => setDownloadRun((n) => n + 1)

  const cancelDownload = () => {
    abortControllerRef.current?.abort()
    goTo('writer')
  }

  const finish = (dest?: string) => {
    updateSettings({ setupDone: true, ocrQuant: effectiveQuant })
    clearSavedStep()
    setReturn(false)
    navigate(dest ?? (fromSettings ? '/settings' : '/references'))
  }

  const allRowsReady = downloadRows.every((r) => {
    const s = rowStatus[r.key]
    return s === 'have' || s === 'ready'
  })
  const anyRowError = downloadRows.some((r) => rowStatus[r.key] === 'error')
  const anyRowBusy = downloadRows.some((r) => {
    const s = rowStatus[r.key]
    return s === 'downloading' || s === 'verifying' || (s === 'reuse' && !anyRowError)
  })

  const value: WizardValue = {
    step,
    stepIndex,
    next,
    back,
    goTo,
    finish,
    fromSettings,
    fromMissing,
    returnToDone,
    guideOverride: guides[step] ?? null,
    setGuide,
    footerEl,
    setFooterEl,
    hw,
    engine,
    recommendation,
    effectiveQuant,
    effectiveModel,
    selectQuant,
    confirmOcr,
    writerRecommendation,
    effectiveWriterVariantId,
    setSelectedWriterVariantId,
    writerDecision,
    writerModel,
    useThisWriter,
    skipWriter,
    downloadRows,
    rowStatus,
    rowProgress,
    downloadError,
    downloadPlan,
    allRowsReady,
    anyRowBusy,
    anyRowError,
    retryDownload,
    cancelDownload,
  }

  return <WizardCtx.Provider value={value}>{children}</WizardCtx.Provider>
}

