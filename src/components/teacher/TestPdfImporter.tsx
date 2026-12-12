'use client'

import { useState } from 'react'
import BrewingLoader from '@/components/shared/BrewingLoader'
import { subjectsForYear } from '@/lib/subjectsByCycle'

interface Props {
  onClose: () => void
  onSave: (content: unknown) => void
}

type RawQuestion = Record<string, unknown>
type RawGroup = { label?: string; questions?: RawQuestion[] }
type RawTest = Record<string, unknown> & { groups?: RawGroup[]; title?: string; topic?: string; totalPoints?: number }
type FigBox = { page: number; box: [number, number, number, number] }

const TYPE_LABEL: Record<string, string> = {
  multiple_choice: 'Escolha múltipla', true_false: 'V / F', short_answer: 'Resposta curta',
  long_answer: 'Resposta longa', fill_blank: 'Completar', matching: 'Associação',
  image_label: 'Legendar imagem', grid: 'Grelha / tabela',
}

// Renderiza cada página do PDF num canvas (escala 2× — bom para OCR e para recortar figuras).
async function renderPdf(file: File): Promise<HTMLCanvasElement[]> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
  const data = await file.arrayBuffer()
  const pdf = await pdfjs.getDocument({ data }).promise
  const canvases: HTMLCanvasElement[] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) continue
    await page.render({ canvas, canvasContext: ctx, viewport }).promise
    canvases.push(canvas)
  }
  return canvases
}

// Recorta a caixa [ymin,xmin,ymax,xmax] (0..1000) da página e devolve um data-URI PNG.
function cropBox(canvas: HTMLCanvasElement, box: [number, number, number, number]): string | null {
  const [ymin, xmin, ymax, xmax] = box
  const sx = (xmin / 1000) * canvas.width
  const sy = (ymin / 1000) * canvas.height
  const sw = ((xmax - xmin) / 1000) * canvas.width
  const sh = ((ymax - ymin) / 1000) * canvas.height
  if (sw < 8 || sh < 8) return null
  const out = document.createElement('canvas')
  out.width = Math.round(sw); out.height = Math.round(sh)
  const ctx = out.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height)
  return out.toDataURL('image/png')
}

export default function TestPdfImporter({ onClose, onSave }: Props) {
  const [step, setStep] = useState<'form' | 'reading' | 'preview'>('form')
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<RawTest | null>(null)
  const [subject, setSubject] = useState('Ciências Naturais')
  const [yearLevel, setYearLevel] = useState(6)
  const [file, setFile] = useState<File | null>(null)
  const [croppedCount, setCroppedCount] = useState(0)

  async function handleImport() {
    if (!file) { setError('Escolhe um PDF.'); return }
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('O ficheiro tem de ser PDF. Se é Word, exporta-o para PDF primeiro (Ficheiro → Guardar como → PDF).'); return
    }
    if (file.size > 15 * 1024 * 1024) { setError('PDF demasiado grande (máx. 15 MB).'); return }
    setError(null); setStep('reading'); setCroppedCount(0)
    try {
      const canvases = await renderPdf(file)
      if (!canvases.length) throw new Error('Não foi possível ler as páginas do PDF.')
      if (canvases.length > 12) throw new Error('PDF com demasiadas páginas (máx. 12).')
      const images = canvases.map(c => c.toDataURL('image/jpeg', 0.85))

      const res = await fetch('/api/ai/import-pdf', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images, subject, yearLevel }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Erro ao importar.')
      const content = data.content as RawTest

      // Recorta as figuras indicadas pelo modelo e anexa-as às questões.
      let cropped = 0
      for (const g of content.groups ?? []) {
        for (const q of g.questions ?? []) {
          const fb = q._figureBox as FigBox | undefined
          if (fb) {
            // Grelha e associação têm representação própria — não se lhes anexa imagem do original.
            const wants = q.type === 'image_label' || ['short_answer', 'long_answer', 'fill_blank', 'multiple_choice', 'true_false'].includes(String(q.type))
            const canvas = canvases[fb.page - 1]
            const src = wants && canvas ? cropBox(canvas, fb.box) : null
            if (src) {
              if (q.type === 'image_label') q.image = { src, markers: [], mode: 'write' }
              else q.illustration = src
              cropped++
            }
            delete q._figureBox
          }
        }
      }
      setCroppedCount(cropped)
      setResult(content)
      setStep('preview')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro desconhecido'); setStep('form')
    }
  }

  const questions: RawQuestion[] = result ? (result.groups ?? []).flatMap(g => g.questions ?? []) : []
  const typeCounts = questions.reduce<Record<string, number>>((m, q) => {
    const t = String(q.type ?? '?'); m[t] = (m[t] ?? 0) + 1; return m
  }, {})
  const needsImage = questions.filter(q => q.type === 'image_label' && !((q.image as { src?: string })?.src)).length
  const needsGabarito = questions.filter(q =>
    (q.type === 'grid' && !((q.grid as { correct?: unknown[] })?.correct?.length)) ||
    ((q.type === 'multiple_choice' || q.type === 'true_false') && !String(q.correctAnswer ?? '').trim())
  ).length

  const thumbOf = (q: RawQuestion): string | undefined =>
    ((q.image as { src?: string })?.src) || (q.illustration as string | undefined) || undefined

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: '#0D1B2A90' }}>
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl shadow-2xl" style={{ background: '#F7F3EE' }}>

        <div className="flex items-center justify-between p-6 border-b" style={{ borderColor: '#0D1B2A15' }}>
          <div>
            <h2 className="text-xl font-bold" style={{ fontFamily: 'Playfair Display, serif', color: '#0D1B2A' }}>
              📄 Importar teste de PDF
            </h2>
            <p className="text-xs mt-0.5" style={{ color: '#6B7280' }}>
              {step === 'form' ? 'Carrega um teste em PDF — fica um rascunho para reveres' : step === 'reading' ? 'A ler o PDF e a recortar figuras…' : 'Revê o que foi importado'}
            </p>
          </div>
          <button onClick={onClose} className="text-xl" style={{ color: '#6B7280' }}>✕</button>
        </div>

        {step === 'form' && (
          <div className="p-6 space-y-5">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1" style={{ color: '#0D1B2A' }}>Disciplina</label>
                <select value={subject} onChange={e => setSubject(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border text-sm" style={{ borderColor: '#0D1B2A30' }}>
                  {subjectsForYear(yearLevel).map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1" style={{ color: '#0D1B2A' }}>Ano de escolaridade</label>
                <select value={yearLevel} onChange={e => {
                  const y = Number(e.target.value)
                  const avail = subjectsForYear(y)
                  setYearLevel(y); if (!avail.includes(subject)) setSubject(avail[0])
                }} className="w-full px-3 py-2 rounded-lg border text-sm" style={{ borderColor: '#0D1B2A30' }}>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}.º ano</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: '#0D1B2A' }}>Ficheiro PDF</label>
              <label className="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 cursor-pointer text-center"
                style={{ borderColor: file ? '#00B4D8' : '#0D1B2A30', background: file ? '#e0f7fc' : 'white' }}>
                <span className="text-2xl">{file ? '✅' : '⬆️'}</span>
                <span className="text-sm font-medium" style={{ color: '#0D1B2A' }}>
                  {file ? file.name : 'Clica para escolher um PDF'}
                </span>
                <span className="text-xs" style={{ color: '#9CA3AF' }}>Máx. 15 MB</span>
                <input type="file" accept="application/pdf,.pdf" className="hidden"
                  onChange={e => { setFile(e.target.files?.[0] ?? null); setError(null) }} />
              </label>
            </div>

            <div className="rounded-lg px-3 py-2.5 text-xs space-y-1" style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}>
              <p><strong>Como funciona:</strong> a IA lê o PDF e cria um rascunho — escolha múltipla, V/F, respostas abertas, associações, grelhas de X e legendagem — e <strong>recorta as figuras</strong> do original.</p>
              <p>Depois <strong>revês tudo</strong> no editor: define o gabarito das grelhas/escolhas e confirma as figuras. Nada é lançado sem a tua revisão.</p>
              <p><strong>Word?</strong> Exporta-o para PDF primeiro (Ficheiro → Guardar como → PDF).</p>
            </div>

            {error && <p className="text-sm p-3 rounded-lg" style={{ background: '#fee2e2', color: '#dc2626' }}>{error}</p>}

            <button onClick={handleImport} disabled={!file}
              className="w-full py-3 rounded-xl font-semibold text-white transition-opacity disabled:opacity-50"
              style={{ background: '#00B4D8' }}>
              📄 Ler PDF e criar rascunho
            </button>
          </div>
        )}

        {step === 'reading' && (
          <div className="p-12">
            <BrewingLoader subject="PDF" topic={file?.name ?? ''} />
          </div>
        )}

        {step === 'preview' && result && (
          <div className="p-6 space-y-4">
            <div className="p-4 rounded-xl" style={{ background: '#0D1B2A08' }}>
              <h3 className="font-bold text-lg" style={{ color: '#0D1B2A' }}>{result.title}</h3>
              <div className="flex flex-wrap gap-4 mt-1 text-xs" style={{ color: '#6B7280' }}>
                <span>📚 {subject}</span>
                <span>🎓 {yearLevel}.º ano</span>
                <span>📝 {questions.length} questões</span>
                <span>⭐ {result.totalPoints as number} pontos</span>
                {croppedCount > 0 && <span>🖼️ {croppedCount} figura(s) recortada(s)</span>}
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {Object.entries(typeCounts).map(([t, n]) => (
                  <span key={t} className="text-xs px-2 py-0.5 rounded-md" style={{ background: '#e0f7fc', color: '#0369a1' }}>
                    {(TYPE_LABEL[t] ?? t)} ×{n}
                  </span>
                ))}
              </div>
            </div>

            {(needsImage > 0 || needsGabarito > 0) && (
              <div className="px-3 py-2.5 rounded-lg text-xs space-y-1" style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}>
                <p><strong>A rever no editor:</strong></p>
                {needsGabarito > 0 && <p>• {needsGabarito} questão(ões) sem gabarito (grelhas/escolhas) — define a resposta correcta.</p>}
                {needsImage > 0 && <p>• {needsImage} questão(ões) de legendar imagem sem figura — carrega a figura do original.</p>}
              </div>
            )}

            <div className="space-y-3 max-h-[50vh] overflow-y-auto pr-1">
              {questions.map((q, i) => {
                const grid = q.grid as { rows?: string[]; columns?: string[]; mode?: string } | undefined
                const thumb = thumbOf(q)
                return (
                  <div key={i} className="p-4 rounded-xl bg-white border" style={{ borderColor: '#0D1B2A10' }}>
                    <div className="flex items-start gap-3">
                      <span className="text-xs font-bold px-2 py-0.5 rounded shrink-0" style={{ background: '#00B4D820', color: '#00B4D8' }}>{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: '#f1f5f9', color: '#64748b' }}>{TYPE_LABEL[String(q.type)] ?? String(q.type)}</span>
                        </div>
                        <p className="text-sm font-medium" style={{ color: '#0D1B2A' }}>{q.text as string}</p>
                        {thumb && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={thumb} alt="" className="mt-2 rounded-lg border" style={{ maxHeight: 120, borderColor: '#e2e8f0' }} />
                        )}
                        {Array.isArray(q.options) && (
                          <ul className="mt-1.5 space-y-0.5">
                            {(q.options as string[]).map((opt, j) => <li key={j} className="text-xs" style={{ color: '#6B7280' }}>{opt}</li>)}
                          </ul>
                        )}
                        {grid?.rows && grid.columns && (
                          <p className="text-xs mt-1.5" style={{ color: '#6B7280' }}>
                            Grelha {grid.rows.length}×{grid.columns.length} — {grid.columns.join(', ')}
                          </p>
                        )}
                      </div>
                      <span className="text-xs font-medium shrink-0" style={{ color: '#C8A84B' }}>{q.points as number}pt</span>
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="flex gap-3 pt-2">
              <button onClick={() => setStep('form')} className="flex-1 py-2.5 rounded-xl border text-sm font-medium" style={{ borderColor: '#0D1B2A30', color: '#0D1B2A' }}>
                ← Escolher outro PDF
              </button>
              <button onClick={() => onSave(result)} className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white" style={{ background: '#00B4D8' }}>
                💾 Abrir no editor para rever
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
