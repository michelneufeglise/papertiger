import type { Quant } from './hardware'

/** One GGUF file on Hugging Face. The URL is `fileUrl(file)`. */
export interface ModelFile {
  name: string
  repo: string
  sha256: string
  size: number
}

export function fileUrl(f: ModelFile): string {
  return `https://huggingface.co/${f.repo}/resolve/main/${f.name}`
}

const round1 = (n: number) => Math.round(n * 10) / 10
const gbOf = (files: ModelFile[]) => round1(files.reduce((n, f) => n + f.size, 0) / 1e9)

export interface OcrModel {
  quant: Quant
  label: string
  /** model file first, then the vision projector. */
  files: ModelFile[]
  downloadGb: number
  residentGb: number
  blurb: string
}

const OCR_REPO = 'sabafallah/Unlimited-OCR-GGUF'
const OCR_MMPROJ: ModelFile = {
  name: 'mmproj-unlimited-ocr-q8_0.gguf',
  repo: OCR_REPO,
  size: 461226464,
  sha256: '04c7060ff02aa6c97589fb5a1a7a26b1127a8ae1e4e548d3425666fe5fc56e4b',
}
const OCR_Q4_FILES: ModelFile[] = [
  {
    name: 'unlimited-ocr-Q4_K_M.gguf',
    repo: OCR_REPO,
    size: 1950326592,
    sha256: '9953a7b064f3bec4edb7b8934db7d27b854774471a60c350067f11c4e58189fe',
  },
  OCR_MMPROJ,
]
const OCR_Q8_FILES: ModelFile[] = [
  {
    name: 'unlimited-ocr-q8_0.gguf',
    repo: OCR_REPO,
    size: 3126139712,
    sha256: 'dc7848fcd03807dfd382462a58a8ea3659b2e4426f92ef9b7d8e2205153da29f',
  },
  OCR_MMPROJ,
]

export const OCR_MODELS: Record<Quant, OcrModel> = {
  q8: {
    quant: 'q8',
    label: 'Unlimited-OCR · 8-bit',
    files: OCR_Q8_FILES,
    downloadGb: gbOf(OCR_Q8_FILES),
    residentGb: 5.0,
    blurb: 'Full quality. Best on Apple Silicon with 16 GB or more.',
  },
  q4: {
    quant: 'q4',
    label: 'Unlimited-OCR · 4-bit',
    files: OCR_Q4_FILES,
    downloadGb: gbOf(OCR_Q4_FILES),
    residentGb: 4.0,
    blurb: 'Same text accuracy, 1 GB less memory. Right for 8 GB Macs and Intel.',
  },
}

export const OCR_NUM_CTX = 8192

// --- Writer catalog ---------------------------------------------------

export type WriterFamily = 'qwen' | 'gemma' | 'deepseek'

export interface WriterModel {
  id: string // e.g. 'qwen-4b-q4'
  family: WriterFamily
  label: string // e.g. 'Qwen3 4B · Q4'
  params: string // '4B' | '8B' | '12B' | '1.5B'
  quant: 'q4' | 'q8'
  /** The single GGUF file this variant is run from. */
  files: ModelFile[]
  downloadGb: number
  residentGb: number // downloadGb + ~1.2 GB KV/overhead at 8K context, rounded to 1 decimal
  thinking: boolean // model can think; we send `enable_thinking: false`
  stripThink: boolean // distill models emit <think>…</think> inline; strip it
  quality: number // 1..10 ordering for recommendation
}

export const WRITER_FAMILIES: Record<WriterFamily, { name: string; blurb: string }> = {
  qwen: { name: 'Qwen 3', blurb: 'Best all-round academic writer. Strong grammar, multilingual.' },
  gemma: { name: 'Gemma 3', blurb: 'Clear, concise prose. Light on memory.' },
  deepseek: { name: 'DeepSeek-R1', blurb: 'Reasons before it writes. Slower, stronger on argument structure.' },
}

type WriterSpec = Omit<WriterModel, 'files' | 'downloadGb' | 'residentGb'> & {
  repo: string
  file: string
  size: number
  sha256: string
}

function writer(spec: WriterSpec): WriterModel {
  const { repo, file, size, sha256, ...rest } = spec
  const files: ModelFile[] = [{ name: file, repo, size, sha256 }]
  const downloadGb = gbOf(files)
  return { ...rest, files, downloadGb, residentGb: round1(downloadGb + 1.2) }
}

export const WRITER_MODELS: WriterModel[] = [
  // Qwen 3 (1.7B and 8B are hybrid thinking models, instruct 2507 for 4B → enable_thinking:false)
  writer({ id: 'qwen-1.7b-q4', family: 'qwen', label: 'Qwen3 1.7B · Q4', params: '1.7B', quant: 'q4', thinking: true, stripThink: true, quality: 3, repo: 'unsloth/Qwen3-1.7B-GGUF', file: 'Qwen3-1.7B-Q4_K_M.gguf', size: 1107409472, sha256: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897' }),
  writer({ id: 'qwen-1.7b-q8', family: 'qwen', label: 'Qwen3 1.7B · Q8', params: '1.7B', quant: 'q8', thinking: true, stripThink: true, quality: 4, repo: 'unsloth/Qwen3-1.7B-GGUF', file: 'Qwen3-1.7B-Q8_0.gguf', size: 1834426944, sha256: '0becaa825564295d82e9af4d008bca5f8b7f5f73bf1c6a0b58f7c53ef26b47fd' }),
  writer({ id: 'qwen-4b-q4', family: 'qwen', label: 'Qwen3 4B · Q4', params: '4B', quant: 'q4', thinking: false, stripThink: false, quality: 5, repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF', file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', size: 2497281120, sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597' }),
  writer({ id: 'qwen-4b-q8', family: 'qwen', label: 'Qwen3 4B · Q8', params: '4B', quant: 'q8', thinking: false, stripThink: false, quality: 6, repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF', file: 'Qwen3-4B-Instruct-2507-Q8_0.gguf', size: 4280405600, sha256: '391c1e410fd9f4cf2de2b510273b56a84c19ce18f4fa3bfb3774031dac4ef068' }),
  writer({ id: 'qwen-8b-q4', family: 'qwen', label: 'Qwen3 8B · Q4', params: '8B', quant: 'q4', thinking: true, stripThink: true, quality: 7, repo: 'Qwen/Qwen3-8B-GGUF', file: 'Qwen3-8B-Q4_K_M.gguf', size: 5027783488, sha256: 'd98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785' }),
  writer({ id: 'qwen-8b-q8', family: 'qwen', label: 'Qwen3 8B · Q8', params: '8B', quant: 'q8', thinking: true, stripThink: true, quality: 8, repo: 'Qwen/Qwen3-8B-GGUF', file: 'Qwen3-8B-Q8_0.gguf', size: 8709518112, sha256: '408b955510e196121c1c375201744783b5c9a43c7956d73fc78df54c66e883d6' }),
  // Gemma 3
  writer({ id: 'gemma-4b-q4', family: 'gemma', label: 'Gemma3 4B · Q4', params: '4B', quant: 'q4', thinking: false, stripThink: false, quality: 4, repo: 'ggml-org/gemma-3-4b-it-GGUF', file: 'gemma-3-4b-it-Q4_K_M.gguf', size: 2489757856, sha256: '882e8d2db44dc554fb0ea5077cb7e4bc49e7342a1f0da57901c0802ea21a0863' }),
  writer({ id: 'gemma-4b-q8', family: 'gemma', label: 'Gemma3 4B · Q8', params: '4B', quant: 'q8', thinking: false, stripThink: false, quality: 5, repo: 'ggml-org/gemma-3-4b-it-GGUF', file: 'gemma-3-4b-it-Q8_0.gguf', size: 4130226336, sha256: '97b06383df48336e7d2f9b56b6ce545e0fa476407a62c0bd081b53447a58e644' }),
  writer({ id: 'gemma-12b-q4', family: 'gemma', label: 'Gemma3 12B · Q4', params: '12B', quant: 'q4', thinking: false, stripThink: false, quality: 7, repo: 'ggml-org/gemma-3-12b-it-GGUF', file: 'gemma-3-12b-it-Q4_K_M.gguf', size: 7300574976, sha256: '7bb69bff3f48a7b642355d64a90e481182a7794707b3133890646b1efa778ff5' }),
  writer({ id: 'gemma-12b-q8', family: 'gemma', label: 'Gemma3 12B · Q8', params: '12B', quant: 'q8', thinking: false, stripThink: false, quality: 8, repo: 'ggml-org/gemma-3-12b-it-GGUF', file: 'gemma-3-12b-it-Q8_0.gguf', size: 12509949696, sha256: '0fb3edf649e9e268700467c02d11513a7e401e7c2ff95d4e1420dfe96da73990' }),
  // DeepSeek-R1 (1.5B distill: no think toggle, strips <think>; 8B-0528 supports enable_thinking:false)
  writer({ id: 'deepseek-1.5b-q4', family: 'deepseek', label: 'DeepSeek-R1 Distill Qwen 1.5B · Q4', params: '1.5B', quant: 'q4', thinking: false, stripThink: true, quality: 2, repo: 'unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF', file: 'DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf', size: 1117321312, sha256: 'f3bdf9cf31dee4b57ae4e455a1cb0d01b5c2c1b50d72d3112141c195506c2840' }),
  writer({ id: 'deepseek-1.5b-q8', family: 'deepseek', label: 'DeepSeek-R1 Distill Qwen 1.5B · Q8', params: '1.5B', quant: 'q8', thinking: false, stripThink: true, quality: 3, repo: 'unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF', file: 'DeepSeek-R1-Distill-Qwen-1.5B-Q8_0.gguf', size: 1894532416, sha256: '068a721e47419ccfc94b6420118f772478544e1a0d4fad7118212774b3f9ba9e' }),
  writer({ id: 'deepseek-8b-q4', family: 'deepseek', label: 'DeepSeek-R1 8B · Q4', params: '8B', quant: 'q4', thinking: true, stripThink: true, quality: 6, repo: 'unsloth/DeepSeek-R1-0528-Qwen3-8B-GGUF', file: 'DeepSeek-R1-0528-Qwen3-8B-Q4_K_M.gguf', size: 5027785216, sha256: 'a86349a4180c4e6bb43f874c29c404fa2be3f90b15509bd6d86f697dba724ec1' }),
  writer({ id: 'deepseek-8b-q8', family: 'deepseek', label: 'DeepSeek-R1 8B · Q8', params: '8B', quant: 'q8', thinking: true, stripThink: true, quality: 7, repo: 'unsloth/DeepSeek-R1-0528-Qwen3-8B-GGUF', file: 'DeepSeek-R1-0528-Qwen3-8B-Q8_0.gguf', size: 8709519872, sha256: '8d6f3bdd8853aa5af98412f2d001c4cc4d33e1ffb85a8361963e79b5573f4856' }),
]

export const WRITER_NUM_CTX = 8192

export function writerById(id: string): WriterModel | undefined {
  return WRITER_MODELS.find(m => m.id === id)
}
