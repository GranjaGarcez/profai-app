'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { useParams } from 'next/navigation'
import { QRCodeSVG } from 'qrcode.react'
import type { CalcEntry, ExamSession, Question, TestSnapshot } from '@/lib/exam/types'
import { getAllQuestions } from '@/lib/exam/types'
import { INTEGRITY_KEY } from '@/lib/exam/integrity'
import { useExamIntegrity } from '@/lib/exam/useExamIntegrity'
import { TRANSLATION_LANGS } from '@/lib/exam/languages'
import { speak, ttsAvailable, dictationAvailable, startDictation } from '@/lib/a11y/speech'
import Calculator from '@/components/exam/Calculator'
import MathFigure from '@/components/math/MathFigure'

type Phase = 'loading' | 'error' | 'identify' | 'exam' | 'submitted'

const TYPE_LABEL: Record<string, string> = {
  multiple_choice: 'Escolha múltipla',
  true_false:      'Verdadeiro / Falso',
  short_answer:    'Resposta curta',
  long_answer:     'Resposta longa',
  fill_blank:      'Completar espaços',
  matching:        'Associação',
  image_label:     'Legendar imagem',
  grid:            'Grelha / tabela',
}

const LETTERS = ['A', 'B', 'C', 'D', 'E']

// ── Símbolos matemáticos ───────────────────────────────────────────────────────
const MATH_SYMBOLS = [
  {
    cat: 'Operadores',
    items: [
      { label: '×', insert: '×' },
      { label: '÷', insert: '÷' },
      { label: '±', insert: '±' },
      { label: '·', insert: '·' },
      { label: '%', insert: '%' },
      { label: '∞', insert: '∞' },
      { label: '( )', insert: '()' },
    ],
  },
  {
    cat: 'Potências',
    items: [
      { label: 'x²', insert: '²' },
      { label: 'x³', insert: '³' },
      { label: 'x⁴', insert: '⁴' },
      { label: 'xⁿ', insert: '^' },
      { label: '√', insert: '√' },
      { label: '∛', insert: '∛' },
      { label: '∜', insert: '∜' },
    ],
  },
  {
    cat: 'Frações',
    items: [
      { label: '½', insert: '½' },
      { label: '⅓', insert: '⅓' },
      { label: '⅔', insert: '⅔' },
      { label: '¼', insert: '¼' },
      { label: '¾', insert: '¾' },
      { label: '⅕', insert: '⅕' },
      { label: '⅖', insert: '⅖' },
      { label: '⅗', insert: '⅗' },
      { label: '⅘', insert: '⅘' },
      { label: '⅛', insert: '⅛' },
      { label: '⅜', insert: '⅜' },
      { label: '⅝', insert: '⅝' },
    ],
    hasFractionBuilder: true,
  },
  {
    cat: 'Relações',
    items: [
      { label: '≠', insert: '≠' },
      { label: '≤', insert: '≤' },
      { label: '≥', insert: '≥' },
      { label: '≈', insert: '≈' },
      { label: '∝', insert: '∝' },
      { label: '~', insert: '~' },
      { label: '⇒', insert: '⇒' },
      { label: '⟺', insert: '⟺' },
    ],
  },
  {
    cat: 'Gregas',
    items: [
      { label: 'π', insert: 'π' },
      { label: 'α', insert: 'α' },
      { label: 'β', insert: 'β' },
      { label: 'γ', insert: 'γ' },
      { label: 'θ', insert: 'θ' },
      { label: 'λ', insert: 'λ' },
      { label: 'μ', insert: 'μ' },
      { label: 'σ', insert: 'σ' },
      { label: 'φ', insert: 'φ' },
      { label: 'ω', insert: 'ω' },
      { label: 'Σ', insert: 'Σ' },
      { label: 'Δ', insert: 'Δ' },
      { label: 'Ω', insert: 'Ω' },
    ],
  },
  {
    cat: 'Geometria',
    items: [
      { label: '°', insert: '°' },
      { label: '∠', insert: '∠' },
      { label: '⊥', insert: '⊥' },
      { label: '∥', insert: '∥' },
      { label: '△', insert: '△' },
      { label: '□', insert: '□' },
      { label: '⊙', insert: '⊙' },
      { label: '→', insert: '→' },
      { label: '↔', insert: '↔' },
      { label: 'π', insert: 'π' },
    ],
  },
  {
    cat: 'Conjuntos',
    items: [
      { label: '∈', insert: '∈' },
      { label: '∉', insert: '∉' },
      { label: '⊂', insert: '⊂' },
      { label: '⊃', insert: '⊃' },
      { label: '∩', insert: '∩' },
      { label: '∪', insert: '∪' },
      { label: '∅', insert: '∅' },
      { label: 'ℕ', insert: 'ℕ' },
      { label: 'ℤ', insert: 'ℤ' },
      { label: 'ℚ', insert: 'ℚ' },
      { label: 'ℝ', insert: 'ℝ' },
      { label: 'ℂ', insert: 'ℂ' },
    ],
  },
]

// ── Componente principal ───────────────────────────────────────────────────────
export default function ExamPage() {
  const { code } = useParams<{ code: string }>()
  const [phase, setPhase]     = useState<Phase>('loading')
  const [session, setSession] = useState<ExamSession | null>(null)
  const [errorMsg, setError]  = useState('')

  const [studentName,   setStudentName]   = useState('')
  const [studentNumber, setStudentNumber] = useState('')
  const [studentClass,  setStudentClass]  = useState('')
  const [studentYear,   setStudentYear]   = useState('')
  const [studentEmail,  setStudentEmail]  = useState('')
  const [resultId,      setResultId]      = useState<string | null>(null)

  const [answers, setAnswers]             = useState<Record<string, string>>({})
  const [calcHistories, setCalcHistories] = useState<Record<string, CalcEntry[]>>({})
  const [submitting, setSubmitting]       = useState(false)
  const [timeLeft, setTimeLeft]           = useState<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ── Gravação local do progresso (para retomar após sair/actualizar/adormecer) ──
  const deadlineRef = useRef<number | null>(null)   // instante-limite (epoch ms) p/ o temporizador resistir a sleep/refresh
  interface Draft {
    name: string; number: string; class: string; year: string; email: string
    answers: Record<string, string>; calc: Record<string, CalcEntry[]>; deadline: number | null
  }
  const [draft, setDraft] = useState<Draft | null>(null)   // rascunho encontrado neste dispositivo
  const storageKey = `profai_exam_${code}`
  const serverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [recovering, setRecovering] = useState(false)
  const [recoverMsg, setRecoverMsg] = useState<string | null>(null)

  // Sinais ao vivo de integridade (só registar; o professor é que vê e decide).
  const integ = useExamIntegrity(phase === 'exam')

  // Acessibilidade: tamanho da letra (1 = normal, 1.25 = grande, 1.5 = muito grande).
  // Guardado no dispositivo; aplica-se ao enunciado, opções e campo de resposta.
  const [fontScale, setFontScale] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('profai_fontscale')); return v >= 1 && v <= 1.5 ? v : 1 } catch { return 1 }
  })
  function changeFontScale(v: number) {
    setFontScale(v)
    try { localStorage.setItem('profai_fontscale', String(v)) } catch { /* noop */ }
  }
  // Modo "letra mais legível" (espaçamento maior — ajuda dislexia/baixa visão).
  const [legible, setLegible] = useState<boolean>(() => {
    try { return localStorage.getItem('profai_legible') === '1' } catch { return false }
  })
  function toggleLegible() {
    setLegible(v => { const nv = !v; try { localStorage.setItem('profai_legible', nv ? '1' : '0') } catch { /* noop */ } return nv })
  }

  // Tradução (LPNM) — só visualização; o professor tem de ter ligado no exame.
  const [lang, setLang] = useState('')   // '' = português original
  const [translations, setTranslations] = useState<Record<string, { text: string; options?: string[] }>>({})
  const [translating, setTranslating] = useState(false)
  const [transErr, setTransErr] = useState<string | null>(null)
  const allowTranslation = !!(session?.test_snapshot as TestSnapshot | undefined)?._allowTranslation
  // Ajudas de voz (ouvir / ditar) — só se o professor as ligou. Tamanho da letra e
  // legibilidade estão sempre disponíveis, independentemente disto.
  const allowAids = !!(session?.test_snapshot as TestSnapshot | undefined)?._allowAids

  async function applyLang(code: string) {
    setTransErr(null)
    if (!code) { setLang(''); setTranslations({}); return }
    setTranslating(true)
    try {
      const res = await fetch('/api/exam/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session!.id, lang: code }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Falha na tradução.')
      setTranslations((d.questions ?? {}) as Record<string, { text: string; options?: string[] }>)
      setLang(code)
    } catch (e) { setTransErr(e instanceof Error ? e.message : 'Erro.'); setLang('') }
    finally { setTranslating(false) }
  }

  // Grava o rascunho no SERVIDOR (para retomar noutro dispositivo). Best-effort:
  // se falhar (offline ou migração por aplicar), o localStorage continua a cobrir.
  function saveDraftServer() {
    fetch('/api/exam/draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code, name: studentName, number: studentNumber, studentClass, year: studentYear,
        answers, calc: calcHistories, deadline: deadlineRef.current,
      }),
    }).catch(() => { /* ignora */ })
  }

  // Recupera do servidor um rascunho começado noutro dispositivo, pela identidade.
  async function recoverFromServer() {
    setRecovering(true); setRecoverMsg(null)
    try {
      const res = await fetch('/api/exam/draft/find', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, name: studentName, number: studentNumber, studentClass, year: studentYear }),
      })
      const d = await res.json()
      if (d.draft) {
        setAnswers((d.draft.answers ?? {}) as Record<string, string>)
        setCalcHistories((d.draft.calc ?? {}) as Record<string, CalcEntry[]>)
        deadlineRef.current = typeof d.draft.deadline === 'number' ? d.draft.deadline : null
        setDraft(null)
        setPhase('exam')
      } else {
        setRecoverMsg('Não encontrámos uma prova começada com estes dados. Confirma o nome, o ano e a turma.')
      }
    } catch { setRecoverMsg('Não foi possível recuperar agora. Tenta outra vez.') }
    finally { setRecovering(false) }
  }

  function saveDraft(patch: Partial<Draft>) {
    try {
      // Funde com o que já está gravado (fonte de verdade), não com o estado —
      // durante o exame o estado `draft` é null, mas o nome/prazo estão no storage.
      const raw = localStorage.getItem(storageKey)
      const prev: Draft = raw ? JSON.parse(raw) : { name: '', number: '', class: '', year: '', email: '', answers: {}, calc: {}, deadline: null }
      localStorage.setItem(storageKey, JSON.stringify({ ...prev, ...patch }))
    } catch { /* localStorage indisponível (modo privado) — segue sem gravar */ }
  }
  function clearDraft() { try { localStorage.removeItem(storageKey) } catch { /* noop */ } }

  useEffect(() => {
    fetch(`/api/exam/session/${code}`)
      .then(r => r.json())
      .then(data => {
        if (data.error) { setError(data.error); setPhase('error'); return }
        setSession(data.session as ExamSession)
        if (data.session.duration_minutes) setTimeLeft(data.session.duration_minutes * 60)
        // Pré-preenche o ano com o ano do teste (o aluno confirma).
        const ty = data.session?.test_snapshot?.yearLevel
        if (ty) setStudentYear(String(ty))
        // Há prova por terminar neste dispositivo? Guarda-a para oferecer "retomar".
        try {
          const raw = localStorage.getItem(`profai_exam_${code}`)
          if (raw) {
            const d = JSON.parse(raw) as Draft
            if (d && (Object.keys(d.answers ?? {}).length > 0 || d.name)) setDraft(d)
          }
        } catch { /* localStorage indisponível */ }
        setPhase('identify')
      })
      .catch(() => { setError('Não foi possível carregar o exame.'); setPhase('error') })
  }, [code])

  // Temporizador baseado no PRAZO (deadlineRef): recalcula o tempo restante a cada
  // segundo a partir do instante-limite — resiste a actualizar a página e a o
  // telemóvel adormecer, e já não dá tempo a mais a quem recarrega.
  useEffect(() => {
    if (phase !== 'exam' || deadlineRef.current == null) return
    const tick = () => {
      const left = Math.max(0, Math.round((deadlineRef.current! - Date.now()) / 1000))
      setTimeLeft(left)
      if (left <= 0) { if (timerRef.current) clearInterval(timerRef.current); handleSubmit() }
    }
    tick()
    timerRef.current = setInterval(tick, 1000)
    return () => { if (timerRef.current) clearInterval(timerRef.current) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  // Grava o progresso localmente (imediato) e no servidor (com atraso ~4 s, para
  // não martelar) sempre que as respostas mudam, durante o exame.
  useEffect(() => {
    if (phase !== 'exam') return
    saveDraft({ answers, calc: calcHistories })
    if (serverTimerRef.current) clearTimeout(serverTimerRef.current)
    serverTimerRef.current = setTimeout(() => saveDraftServer(), 4000)
    return () => { if (serverTimerRef.current) clearTimeout(serverTimerRef.current) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers, calcHistories, phase])

  // Avisa antes de sair/fechar com uma prova em curso (evita saídas acidentais).
  useEffect(() => {
    if (phase !== 'exam') return
    const warn = (e: BeforeUnloadEvent) => {
      // Gravação de última hora que sobrevive ao fecho da página.
      try {
        const payload = JSON.stringify({
          code, name: studentName, number: studentNumber, studentClass, year: studentYear,
          answers, calc: calcHistories, deadline: deadlineRef.current,
        })
        navigator.sendBeacon?.('/api/exam/draft', new Blob([payload], { type: 'application/json' }))
      } catch { /* noop */ }
      e.preventDefault(); e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, answers, calcHistories])

  // Começar a prova: fixa o prazo, grava o rascunho inicial e entra no exame.
  function startExam() {
    const dur = session?.duration_minutes ?? null
    deadlineRef.current = dur ? Date.now() + dur * 60 * 1000 : null
    saveDraft({
      name: studentName, number: studentNumber, class: studentClass,
      year: studentYear, email: studentEmail, answers, calc: calcHistories,
      deadline: deadlineRef.current,
    })
    saveDraftServer()   // regista logo no servidor (p/ recuperar noutro dispositivo)
    setPhase('exam')
  }

  // Retomar a prova guardada neste dispositivo.
  function resumeDraft() {
    if (!draft) return
    setStudentName(draft.name); setStudentNumber(draft.number)
    setStudentClass(draft.class); setStudentYear(draft.year); setStudentEmail(draft.email)
    setAnswers(draft.answers ?? {}); setCalcHistories(draft.calc ?? {})
    deadlineRef.current = draft.deadline ?? null
    setDraft(null)
    setPhase('exam')
  }

  const questions: Question[] = session ? getAllQuestions(session.test_snapshot as TestSnapshot) : []
  const answered = Object.keys(answers).filter(k => answers[k].trim()).length
  const progress = questions.length > 0 ? (answered / questions.length) * 100 : 0

  async function handleSubmit() {
    if (submitting) return
    setSubmitting(true)
    if (timerRef.current) clearInterval(timerRef.current)
    try {
      const answersWithCalc: Record<string, string> = { ...answers }
      for (const [qIdx, entries] of Object.entries(calcHistories)) {
        if (entries.length > 0) {
          answersWithCalc[`calc_${qIdx}`] = entries
            .map((e, i) => `${i + 1}. ${e.expr} = ${e.result}`)
            .join(' | ')
        }
      }
      // Anexa o registo de integridade (saídas/colagens/suspensão), se houver.
      const integRec = integ.payload()
      if (integRec) answersWithCalc[INTEGRITY_KEY] = JSON.stringify(integRec)
      const res = await fetch('/api/exam/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session!.id, studentName: studentName.trim(),
          studentNumber: studentNumber.trim(), studentClass: studentClass.trim(),
          studentYear: studentYear.trim() ? Number(studentYear) : null,
          studentEmail: studentEmail.trim() || null,
          answers: answersWithCalc,
        }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error); setPhase('error'); return }
      setResultId(data.submissionId ?? null)
      clearDraft()   // entregue com sucesso → já não há rascunho a retomar
      setPhase('submitted')
    } catch {
      setError('Erro ao submeter. Verifica a tua ligação.')
      setSubmitting(false)
    }
  }

  function formatTime(s: number) {
    const m = Math.floor(s / 60), sec = s % 60
    const urgent = s < 120
    return { text: `${m}:${String(sec).padStart(2, '0')}`, urgent }
  }

  // ── Ecrãs de estado ────────────────────────────────────────────────────────
  if (phase === 'loading') return (
    <div className="flex flex-col items-center justify-center py-24 gap-4">
      <div className="w-10 h-10 border-4 border-t-transparent rounded-full animate-spin"
        style={{ borderColor: '#0D1B2A', borderTopColor: 'transparent' }} />
      <p className="text-sm font-medium" style={{ color: '#6B7280' }}>A carregar exame...</p>
    </div>
  )

  if (phase === 'error') return (
    <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
      <div className="w-16 h-16 rounded-full flex items-center justify-center text-3xl"
        style={{ background: '#fef2f2', border: '2px solid #fecaca' }}>
        ✕
      </div>
      <div>
        <p className="text-lg font-bold mb-1" style={{ color: '#0D1B2A' }}>{errorMsg}</p>
        <p className="text-sm" style={{ color: '#6B7280' }}>Confirma o código com o teu professor.</p>
      </div>
    </div>
  )

  if (phase === 'submitted') return (
    <div className="flex flex-col items-center justify-center py-20 gap-6 text-center px-4">
      <div className="w-20 h-20 rounded-full flex items-center justify-center text-4xl"
        style={{ background: '#f0fdf4', border: '2px solid #bbf7d0', boxShadow: '0 0 0 8px #dcfce7' }}>
        ✓
      </div>
      <div>
        <h2 className="text-2xl font-black mb-2" style={{ color: '#0D1B2A', fontFamily: 'Georgia, serif' }}>
          Exame submetido!
        </h2>
        <p className="text-sm" style={{ color: '#6B7280' }}>
          A tua resposta foi entregue com sucesso.
        </p>
      </div>
      <div className="w-full max-w-sm p-5 rounded-2xl"
        style={{ background: '#f8fafc', border: '1px solid #e2e8f0' }}>
        <div className="flex justify-between items-center mb-3">
          <span className="text-sm font-medium" style={{ color: '#6B7280' }}>Questões respondidas</span>
          <span className="text-lg font-black" style={{ color: '#0D1B2A' }}>
            {answered}<span style={{ color: '#9CA3AF' }}>/{questions.length}</span>
          </span>
        </div>
        <div className="h-2 rounded-full overflow-hidden" style={{ background: '#e2e8f0' }}>
          <div className="h-full rounded-full transition-all"
            style={{ width: `${Math.round((answered / questions.length) * 100)}%`, background: '#059669' }} />
        </div>
      </div>
      {resultId && (
        <div className="w-full max-w-sm p-5 rounded-2xl flex flex-col items-center gap-3"
          style={{ background: 'white', border: '1px solid #e2e8f0' }}>
          <p className="text-sm font-semibold text-center" style={{ color: '#0D1B2A' }}>
            Guarda este acesso para veres a tua correcção
          </p>
          <div className="p-3 rounded-xl bg-white" style={{ border: '1px solid #e2e8f0' }}>
            <QRCodeSVG value={`${typeof window !== 'undefined' ? window.location.origin : ''}/exam/resultado/${resultId}`} size={150} level="M" marginSize={0} />
          </div>
          <a href={`/exam/resultado/${resultId}`}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg"
            style={{ background: '#e0f7fc', color: '#0369a1' }}>
            Abrir a minha correcção →
          </a>
          <p className="text-xs text-center" style={{ color: '#9CA3AF' }}>
            Fica disponível quando o professor divulgar{studentEmail.trim() ? '; também te será enviada por email' : ''}.
          </p>
        </div>
      )}
      {!resultId && (
        <p className="text-xs" style={{ color: '#9CA3AF' }}>
          O professor irá divulgar os resultados em breve.
        </p>
      )}
    </div>
  )

  // ── Ecrã de identificação ──────────────────────────────────────────────────
  if (phase === 'identify') return (
    <div className="space-y-5 max-w-lg mx-auto">
      {/* Retomar prova por terminar neste dispositivo */}
      {draft && (
        <div className="rounded-2xl p-4 flex flex-col gap-3"
          style={{ background: '#f0f9ff', border: '1.5px solid #7dd3fc' }}>
          <p className="text-sm font-semibold" style={{ color: '#075985' }}>
            ↩️ Tens uma prova por terminar neste dispositivo{draft.name ? ` (${draft.name})` : ''}.
          </p>
          <div className="flex gap-2">
            <button onClick={resumeDraft}
              className="flex-1 py-2.5 rounded-xl font-bold text-white text-sm"
              style={{ background: '#0369a1' }}>
              Retomar onde ia
            </button>
            <button onClick={() => { clearDraft(); setDraft(null) }}
              className="flex-1 py-2.5 rounded-xl font-medium text-sm border"
              style={{ borderColor: '#0D1B2A20', color: '#6B7280' }}>
              Começar de novo
            </button>
          </div>
        </div>
      )}

      {/* Banner do exame */}
      <div className="rounded-2xl overflow-hidden"
        style={{ border: '1px solid #e2e8f0', boxShadow: '0 2px 12px rgba(13,27,42,0.08)' }}>
        <div className="p-1" style={{ background: 'linear-gradient(90deg, #0D1B2A 0%, #0D1B2A 65%, #00B4D8 100%)' }} />
        <div className="px-6 py-5" style={{ background: 'white' }}>
          <h1 className="text-xl font-black mb-1" style={{ fontFamily: 'Georgia, serif', color: '#0D1B2A' }}>
            {session!.title}
          </h1>
          <div className="flex flex-wrap gap-3 mt-2">
            <span className="text-xs px-2.5 py-1 rounded-full font-medium"
              style={{ background: '#f1f5f9', color: '#374151' }}>
              Código: <strong>{session!.access_code}</strong>
            </span>
            {session!.duration_minutes && (
              <span className="text-xs px-2.5 py-1 rounded-full font-medium"
                style={{ background: '#f1f5f9', color: '#374151' }}>
                ⏱ {session!.duration_minutes} min
              </span>
            )}
            <span className="text-xs px-2.5 py-1 rounded-full font-medium"
              style={{ background: '#f1f5f9', color: '#374151' }}>
              {questions.length} questões
            </span>
            {questions.some(q => q.allowCalculator) && (
              <span className="text-xs px-2.5 py-1 rounded-full font-medium"
                style={{ background: '#e0f7fc', color: '#0369a1' }}>
                🧮 Calculadora disponível
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Formulário de identificação */}
      <div className="bg-white rounded-2xl p-6 space-y-4"
        style={{ border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(13,27,42,0.06)' }}>
        <h2 className="text-base font-bold" style={{ color: '#0D1B2A' }}>Identificação</h2>

        <div>
          <label className="block text-xs font-bold mb-1.5 uppercase tracking-wider" style={{ color: '#6B7280', fontSize: 10, letterSpacing: '0.08em' }}>
            Nome completo *
          </label>
          <input type="text" value={studentName} onChange={e => setStudentName(e.target.value)}
            placeholder="Ex: Maria Silva"
            className="w-full px-3.5 py-2.5 rounded-xl text-sm transition-all"
            style={{ border: '1.5px solid #e2e8f0', outline: 'none', color: '#0D1B2A' }}
            onFocus={e => (e.target.style.borderColor = '#00B4D8')}
            onBlur={e => (e.target.style.borderColor = '#e2e8f0')}
          />
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold mb-1.5 uppercase tracking-wider" style={{ color: '#6B7280', fontSize: 10, letterSpacing: '0.08em' }}>
              Ano *
            </label>
            <input type="number" min={1} max={12} value={studentYear} onChange={e => setStudentYear(e.target.value)}
              placeholder="Ex: 6"
              className="w-full px-3.5 py-2.5 rounded-xl text-sm transition-all"
              style={{ border: '1.5px solid #e2e8f0', outline: 'none', color: '#0D1B2A' }}
              onFocus={e => (e.target.style.borderColor = '#00B4D8')}
              onBlur={e => (e.target.style.borderColor = '#e2e8f0')}
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5 uppercase tracking-wider" style={{ color: '#6B7280', fontSize: 10, letterSpacing: '0.08em' }}>
              Número
            </label>
            <input type="text" value={studentNumber} onChange={e => setStudentNumber(e.target.value)}
              placeholder="Ex: 12"
              className="w-full px-3.5 py-2.5 rounded-xl text-sm transition-all"
              style={{ border: '1.5px solid #e2e8f0', outline: 'none', color: '#0D1B2A' }}
              onFocus={e => (e.target.style.borderColor = '#00B4D8')}
              onBlur={e => (e.target.style.borderColor = '#e2e8f0')}
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5 uppercase tracking-wider" style={{ color: '#6B7280', fontSize: 10, letterSpacing: '0.08em' }}>
              Turma *
            </label>
            <input type="text" value={studentClass} onChange={e => setStudentClass(e.target.value)}
              placeholder="Ex: A"
              className="w-full px-3.5 py-2.5 rounded-xl text-sm transition-all"
              style={{ border: '1.5px solid #e2e8f0', outline: 'none', color: '#0D1B2A' }}
              onFocus={e => (e.target.style.borderColor = '#00B4D8')}
              onBlur={e => (e.target.style.borderColor = '#e2e8f0')}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold mb-1.5 uppercase tracking-wider" style={{ color: '#6B7280', fontSize: 10, letterSpacing: '0.08em' }}>
            Email <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>(opcional — para receberes a correcção)</span>
          </label>
          <input type="email" value={studentEmail} onChange={e => setStudentEmail(e.target.value)}
            placeholder="Ex: maria@exemplo.pt" inputMode="email" autoComplete="email"
            className="w-full px-3.5 py-2.5 rounded-xl text-sm transition-all"
            style={{ border: '1.5px solid #e2e8f0', outline: 'none', color: '#0D1B2A' }}
            onFocus={e => (e.target.style.borderColor = '#00B4D8')}
            onBlur={e => (e.target.style.borderColor = '#e2e8f0')}
          />
        </div>

        <p className="text-xs px-3 py-2 rounded-xl" style={{ background: '#f8fafc', color: '#6B7280', border: '1px solid #e2e8f0', lineHeight: 1.5 }}>
          🛡️ Durante a prova, <strong>sair do ecrã do teste</strong> (trocar de app/aba) e <strong>colar texto</strong> ficam registados e ficam visíveis para o teu professor.
        </p>

        <button disabled={!studentName.trim() || !studentClass.trim() || !studentYear.trim()} onClick={startExam}
          className="w-full py-3.5 rounded-xl font-bold text-white text-sm transition-all disabled:opacity-40"
          style={{ background: 'linear-gradient(135deg, #00B4D8, #0096b7)', boxShadow: studentName.trim() ? '0 4px 14px rgba(0,180,216,0.4)' : 'none' }}>
          Iniciar exame →
        </button>

        {/* Já comecei esta prova noutro dispositivo? Recuperar pela identidade. */}
        <button
          disabled={recovering || !studentName.trim() || !studentClass.trim() || !studentYear.trim()}
          onClick={recoverFromServer}
          className="w-full py-2.5 rounded-xl text-sm font-medium border disabled:opacity-40"
          style={{ borderColor: '#0D1B2A20', color: '#0369a1' }}>
          {recovering ? 'A recuperar…' : '↻ Já comecei noutro dispositivo — recuperar'}
        </button>
        {recoverMsg && <p className="text-xs text-center" style={{ color: '#92400e' }}>{recoverMsg}</p>}
      </div>
    </div>
  )

  // ── Fase exame ─────────────────────────────────────────────────────────────
  const timeInfo = timeLeft !== null ? formatTime(timeLeft) : null

  return (
    <div className="space-y-5 pb-8">
      {/* Cabeçalho fixo */}
      <div className="sticky top-0 z-20 rounded-2xl overflow-hidden"
        style={{ boxShadow: '0 4px 16px rgba(13,27,42,0.2)' }}>
        <div className="px-4 py-3 flex items-center justify-between gap-3"
          style={{ background: '#0D1B2A', color: '#F7F3EE' }}>
          <div className="min-w-0">
            <p className="text-xs font-bold truncate" style={{ color: '#F7F3EE' }}>{session!.title}</p>
            <p className="text-xs truncate" style={{ color: '#94a3b8' }}>{studentName}</p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {/* Contador */}
            <div className="text-center">
              <p className="text-xs font-black tabular-nums" style={{ color: '#F7F3EE' }}>
                {answered}<span style={{ color: '#475569' }}>/{questions.length}</span>
              </p>
              <p className="text-xs" style={{ color: '#64748b', fontSize: 9 }}>respostas</p>
            </div>
            {/* Temporizador */}
            {timeInfo && (
              <span className="font-mono font-black text-base px-3 py-1.5 rounded-lg"
                style={{
                  background: timeInfo.urgent ? '#dc2626' : '#1e3a5f',
                  color: timeInfo.urgent ? 'white' : '#00B4D8',
                  boxShadow: timeInfo.urgent ? '0 0 12px rgba(220,38,38,0.5)' : 'none',
                }}>
                {timeInfo.text}
              </span>
            )}
          </div>
        </div>
        {/* Barra de progresso */}
        <div style={{ height: 3, background: '#1e3a5f' }}>
          <div className="h-full transition-all duration-500"
            style={{ width: `${progress}%`, background: progress === 100 ? '#059669' : '#00B4D8' }} />
        </div>
      </div>

      {/* Acessibilidade: tamanho da letra */}
      <div className="px-4 py-2 rounded-2xl flex items-center gap-2 flex-wrap"
        style={{ background: '#f8fafc', border: '1px solid #e2e8f0' }}>
        <span className="text-sm" style={{ color: '#6B7280' }}>Tamanho da letra:</span>
        {[{ s: 1, l: 'A', fs: 13 }, { s: 1.25, l: 'A+', fs: 16 }, { s: 1.5, l: 'A++', fs: 19 }].map(o => (
          <button key={o.s} onClick={() => changeFontScale(o.s)}
            className="px-2.5 py-1 rounded-lg font-bold border"
            style={{
              fontSize: o.fs,
              lineHeight: 1,
              borderColor: fontScale === o.s ? '#0369a1' : '#e2e8f0',
              background: fontScale === o.s ? '#e0f7fc' : 'white',
              color: '#0D1B2A',
            }}>
            {o.l}
          </button>
        ))}
        <button onClick={toggleLegible}
          className="px-2.5 py-1 rounded-lg text-sm font-semibold border"
          style={{ borderColor: legible ? '#0369a1' : '#e2e8f0', background: legible ? '#e0f7fc' : 'white', color: '#0D1B2A', letterSpacing: legible ? '0.06em' : undefined }}
          title="Mais espaço entre letras e linhas (ajuda a leitura)">
          Aa {legible ? 'Legível ✓' : 'Mais legível'}
        </button>
        {allowAids && ttsAvailable() && <span className="text-xs ml-1" style={{ color: '#9CA3AF' }}>🔊 Toca em “Ouvir” numa questão para a ouvir</span>}
      </div>

      {/* Tradução (LPNM) — só visualização; não muda a tua resposta */}
      {allowTranslation && (
        <div className="px-4 py-2.5 rounded-2xl flex items-center gap-2 flex-wrap"
          style={{ background: '#e0f7fc', border: '1px solid #bae6fd' }}>
          <span className="text-sm" style={{ color: '#0369a1' }}>🌐 Ver o enunciado em:</span>
          <select value={lang} disabled={translating}
            onChange={e => applyLang(e.target.value)}
            className="px-2 py-1 rounded-lg text-sm border" style={{ borderColor: '#bae6fd', color: '#0D1B2A', background: 'white' }}>
            <option value="">Português (original)</option>
            {TRANSLATION_LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
          {translating && <span className="text-xs" style={{ color: '#0369a1' }}>a traduzir…</span>}
          {lang && !translating && <span className="text-xs" style={{ color: '#0369a1' }}>Respondes na mesma; a tradução é só para perceberes.</span>}
          {transErr && <span className="text-xs" style={{ color: '#dc2626' }}>{transErr}</span>}
        </div>
      )}

      {/* Instruções */}
      {session!.test_snapshot.instructions && (
        <div className="px-4 py-3.5 rounded-2xl text-sm"
          style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a', lineHeight: 1.6 }}>
          <strong className="block mb-0.5 text-xs uppercase tracking-wider" style={{ fontSize: 10, letterSpacing: '0.08em' }}>
            Instruções
          </strong>
          {session!.test_snapshot.instructions}
        </div>
      )}

      {/* Questões */}
      {questions.map((q, i) => (
        <QuestionCard
          key={q.index} q={q} n={i + 1} total={questions.length}
          tText={translations[String(q.index)]?.text}
          tOptions={translations[String(q.index)]?.options}
          fontScale={fontScale}
          legible={legible}
          allowAids={allowAids}
          answer={answers[String(q.index)] ?? ''}
          onChange={v => setAnswers(a => ({ ...a, [String(q.index)]: v }))}
          onCalcEntry={(entry: CalcEntry) => setCalcHistories(h => ({
            ...h,
            [String(q.index)]: [...(h[String(q.index)] ?? []), entry],
          }))}
        />
      ))}

      {/* Submeter */}
      <div className="bg-white rounded-2xl p-6 space-y-4"
        style={{ border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(13,27,42,0.06)' }}>

        {/* Resumo de respostas */}
        <div className="flex items-center justify-between text-sm">
          <span style={{ color: '#6B7280' }}>Progresso</span>
          <span className="font-bold" style={{ color: answered === questions.length ? '#059669' : '#0D1B2A' }}>
            {answered} / {questions.length} respondidas
          </span>
        </div>
        <div className="h-2 rounded-full overflow-hidden" style={{ background: '#f1f5f9' }}>
          <div className="h-full rounded-full transition-all duration-500"
            style={{ width: `${progress}%`, background: progress === 100 ? '#059669' : '#00B4D8' }} />
        </div>

        {answered < questions.length && (
          <p className="text-xs text-center py-2 px-3 rounded-xl"
            style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}>
            Tens ainda <strong>{questions.length - answered}</strong> questão(ões) por responder.
          </p>
        )}

        <button onClick={handleSubmit} disabled={submitting}
          className="w-full py-4 rounded-xl font-black text-white text-base transition-all disabled:opacity-50"
          style={{
            background: 'linear-gradient(135deg, #0D1B2A, #1e3a5f)',
            boxShadow: '0 4px 14px rgba(13,27,42,0.3)',
            letterSpacing: '0.01em',
          }}>
          {submitting ? 'A submeter...' : 'Submeter exame'}
        </button>
        <p className="text-center text-xs" style={{ color: '#9CA3AF' }}>
          Após submeter não podes alterar as tuas respostas.
        </p>
      </div>
    </div>
  )
}

// ── Alíneas (resposta aberta estruturada a) b) c)) ─────────────────────────────
// Uma questão de resposta aberta pode ter o enunciado dividido em alíneas "a) … b) …".
// Nesse caso mostramos um campo por alínea, mas guardamos UMA só resposta no formato
// "a) … b) … c) …" (igual ao da resposta-modelo e dos critérios), para não mexer na
// submissão nem na correcção por IA.

// Lê do enunciado as alíneas no início de linha (a), b), c)…), aceitando só a sequência
// consecutiva a partir de "a)". Devolve [] se não houver pelo menos duas.
function parseAlineaKeys(text: string): string[] {
  const found = new Set<string>()
  const re = /(?:^|\n)[ \t]*([a-z])\)[ \t]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(String(text ?? ''))) !== null) found.add(m[1].toLowerCase())
  const keys: string[] = []
  for (let i = 0; i < 12; i++) {
    const k = String.fromCharCode(97 + i) // a, b, c…
    if (found.has(k)) keys.push(k); else break
  }
  return keys.length >= 2 ? keys : []
}

// Reparte a resposta guardada ("a) … b) …") pelos campos das alíneas. Sem rótulos
// (resposta antiga ou ainda em branco) → tudo na 1.ª alínea; nunca perde texto.
function parseAlineaAnswer(answer: string, keys: string[]): Record<string, string> {
  if (keys.length === 0) return { _: String(answer ?? '') }
  const out: Record<string, string> = {}
  keys.forEach(k => { out[k] = '' })
  const a = String(answer ?? '')
  if (!a.trim()) return out
  const marks: Array<{ key: string; start: number; after: number }> = []
  let from = 0
  for (const k of keys) {
    const re = new RegExp(`(?:^|\\n)[ \\t]*${k}\\)[ \\t]?`, 'i')
    const m = a.slice(from).match(re)
    if (!m || m.index == null) { marks.length = 0; break }
    const start = from + m.index
    const after = from + m.index + m[0].length
    marks.push({ key: k, start, after })
    from = after
  }
  if (marks.length !== keys.length) { out[keys[0]] = a.trim(); return out }
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1].start : a.length
    out[marks[i].key] = a.slice(marks[i].after, end).trim()
  }
  return out
}

// Junta os campos numa só resposta "a) … b) … c) …". Tudo vazio → "" (não respondida).
function serializeAlineas(subs: Record<string, string>, keys: string[]): string {
  if (keys.length === 0) return subs._ ?? ''
  if (!keys.some(k => (subs[k] ?? '').trim())) return ''
  return keys.map(k => `${k}) ${(subs[k] ?? '').trim()}`).join('\n')
}

// ── Cartão de questão ──────────────────────────────────────────────────────────
function QuestionCard({
  q, n, total, answer, onChange, onCalcEntry, tText, tOptions, fontScale = 1, legible = false, allowAids = false,
}: {
  q: Question; n: number; total: number; answer: string
  onChange: (v: string) => void
  onCalcEntry: (entry: CalcEntry) => void
  tText?: string
  tOptions?: string[]
  fontScale?: number
  legible?: boolean
  allowAids?: boolean
}) {
  // Tradução (LPNM) — só o que se MOSTRA muda; as opções continuam a valer pela
  // posição/letra, por isso a resposta guardada não depende da língua.
  const displayText = tText ?? q.text
  const displayOptions = tOptions && tOptions.length === (q.options?.length ?? 0) ? tOptions : q.options
  // Acessibilidade: escala da letra + modo legível (espaçamento maior).
  const fz = (base: number) => Math.round(base * fontScale)
  const legibleStyle = legible ? { letterSpacing: '0.04em', wordSpacing: '0.08em', lineHeight: 2 } : null
  const [speaking, setSpeaking] = useState(false)
  function readAloud() {
    const parts = [displayText]
    if (displayOptions && displayOptions.length) parts.push(...displayOptions)
    const ok = speak(parts.join('. '))
    if (ok) { setSpeaking(true); setTimeout(() => setSpeaking(false), 1500) }
  }
  // Alíneas: um campo por alínea (só resposta aberta curta/longa com a) b) … no enunciado).
  const alineaKeys = (q.type === 'short_answer' || q.type === 'long_answer') ? parseAlineaKeys(q.text) : []
  const hasAlineas = alineaKeys.length >= 2
  const [subs, setSubs] = useState<Record<string, string>>(() => parseAlineaAnswer(answer, hasAlineas ? alineaKeys : []))
  const subsRef = useRef(subs); subsRef.current = subs
  const lastSerializedRef = useRef<string>(answer)
  const alineaFieldRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const activeFieldRef = useRef<string>(alineaKeys[0] ?? '')

  // Resposta mudou por fora (retoma de rascunho, troca de língua) → re-reparte pelos campos.
  useEffect(() => {
    if (!hasAlineas) return
    if (answer !== lastSerializedRef.current) {
      setSubs(parseAlineaAnswer(answer, alineaKeys))
      lastSerializedRef.current = answer
    }
  }, [answer, hasAlineas]) // eslint-disable-line react-hooks/exhaustive-deps

  const applySubs = useCallback((next: Record<string, string>) => {
    setSubs(next)
    const s = serializeAlineas(next, alineaKeys)
    lastSerializedRef.current = s
    onChange(s)
  }, [alineaKeys, onChange]) // eslint-disable-line react-hooks/exhaustive-deps

  const insertIntoActiveAlinea = useCallback((sym: string) => {
    const k = activeFieldRef.current || alineaKeys[0]
    const ta = alineaFieldRefs.current[k]
    const cur = subsRef.current[k] ?? ''
    if (!ta) { applySubs({ ...subsRef.current, [k]: cur + sym }); return }
    const start = ta.selectionStart, end = ta.selectionEnd
    const nv = cur.slice(0, start) + sym + cur.slice(end)
    applySubs({ ...subsRef.current, [k]: nv })
    const pos = start + sym.length
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(pos, pos) })
  }, [alineaKeys, applySubs])

  // Ditado por voz (speech-to-text) — acrescenta o texto reconhecido à resposta
  // (à alínea activa, quando há alíneas).
  const [listening, setListening] = useState(false)
  const stopDictRef = useRef<(() => void) | null>(null)
  function toggleDictation() {
    if (listening) { stopDictRef.current?.(); setListening(false); return }
    const stop = startDictation(
      (t) => {
        if (hasAlineas) {
          const k = activeFieldRef.current || alineaKeys[0]
          const cur = subsRef.current[k] ?? ''
          applySubs({ ...subsRef.current, [k]: (cur.trim() ? cur.trim() + ' ' : '') + t })
        } else {
          onChange((answer.trim() ? answer.trim() + ' ' : '') + t)
        }
      },
      () => { setListening(false); stopDictRef.current = null },
    )
    if (stop) { stopDictRef.current = stop; setListening(true) }
  }
  const KNOWN_TYPES = ['multiple_choice', 'true_false', 'short_answer', 'long_answer', 'fill_blank', 'matching', 'image_label', 'grid']
  const isTextOnly = (q.type as string) === 'text' || !KNOWN_TYPES.includes(q.type as string) || q.points === 0
  const isMulti = q.type === 'multiple_choice'
  const isTF    = q.type === 'true_false'
  const isMatch = q.type === 'matching'
  const isImageLabel = q.type === 'image_label'
  const isGrid  = q.type === 'grid'
  const isOpen  = !isMulti && !isTF && !isMatch && !isImageLabel && !isGrid && !isTextOnly

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const [showCalc, setShowCalc]         = useState(false)
  const [activeCategory, setActiveCategory] = useState(0)
  const [fracNum, setFracNum] = useState('1')
  const [fracDen, setFracDen] = useState('2')

  const hasAnswer = answer.trim().length > 0

  const insertSymbol = useCallback((sym: string) => {
    if (hasAlineas) { insertIntoActiveAlinea(sym); return }
    const ta = textareaRef.current
    if (!ta) { onChange(answer + sym); return }
    const start = ta.selectionStart, end = ta.selectionEnd
    const newValue = answer.slice(0, start) + sym + answer.slice(end)
    onChange(newValue)
    const newPos = start + sym.length
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(newPos, newPos) })
  }, [answer, onChange, hasAlineas, insertIntoActiveAlinea])

  const insertFraction = useCallback(() => {
    insertSymbol(`(${fracNum.trim() || '1'}/${fracDen.trim() || '2'})`)
  }, [fracNum, fracDen, insertSymbol])

  const cat = MATH_SYMBOLS[activeCategory]

  // Questão inválida (type='text' ou points=0) — bloco de leitura apenas
  if (isTextOnly) {
    return (
      <div className="bg-white rounded-2xl overflow-hidden"
        style={{ border: '1.5px solid #e2e8f0', boxShadow: '0 1px 4px rgba(13,27,42,0.04)' }}>
        <div className="px-5 py-3.5 flex items-center gap-2" style={{ borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
          <span className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-black shrink-0"
            style={{ background: '#64748b', color: 'white' }}>{n}</span>
          <span className="text-xs px-2.5 py-1 rounded-full font-medium" style={{ background: '#f1f5f9', color: '#64748b' }}>Texto</span>
        </div>
        <div className="px-5 py-4">
          <p className="leading-relaxed whitespace-pre-wrap" style={{ color: '#0D1B2A', lineHeight: 1.75, fontSize: fz(14), ...(legibleStyle ?? {}) }}>{displayText}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-2xl overflow-hidden transition-all"
      style={{
        border: `1.5px solid ${hasAnswer ? '#bbf7d0' : '#e2e8f0'}`,
        boxShadow: hasAnswer ? '0 0 0 3px rgba(5,150,105,0.08)' : '0 1px 4px rgba(13,27,42,0.06)',
      }}>

      {/* Cabeçalho da questão */}
      <div className="px-5 py-3.5 flex items-center gap-2.5 flex-wrap"
        style={{ borderBottom: '1px solid #f1f5f9', background: '#fafbfc' }}>
        {/* Número */}
        <span className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-black shrink-0"
          style={{ background: '#0D1B2A', color: '#F7F3EE' }}>
          {n}
        </span>
        {/* Tipo */}
        <span className="text-xs px-2.5 py-1 rounded-full font-medium"
          style={{ background: '#f1f5f9', color: '#64748b' }}>
          {TYPE_LABEL[q.type] ?? q.type}
        </span>
        {/* Ouvir (leitura por voz) — só se o professor ligou as ajudas */}
        {allowAids && ttsAvailable() && (
          <button onClick={readAloud}
            className="text-xs px-2.5 py-1 rounded-full font-medium transition-all"
            style={{ background: speaking ? '#0D1B2A' : '#e0f7fc', color: speaking ? '#00B4D8' : '#0369a1', border: '1px solid #bae6fd' }}
            title="Ouvir a leitura desta pergunta">
            🔊 Ouvir
          </button>
        )}
        {/* Calculadora */}
        {q.allowCalculator && (
          <button onClick={() => setShowCalc(c => !c)}
            className="text-xs px-2.5 py-1 rounded-full font-medium transition-all"
            style={{
              background: showCalc ? '#0D1B2A' : '#e0f7fc',
              color: showCalc ? '#00B4D8' : '#0369a1',
              border: `1px solid ${showCalc ? '#1e3a5f' : '#bae6fd'}`,
            }}>
            🧮 {showCalc ? 'fechar' : 'calculadora'}
          </button>
        )}
        {/* Progresso e pontos */}
        <div className="ml-auto flex items-center gap-2.5">
          {hasAnswer && (
            <span className="text-xs font-semibold" style={{ color: '#059669' }}>✓</span>
          )}
          <span className="text-xs font-black tabular-nums"
            style={{ color: '#C8A84B' }}>
            {q.points} {q.points === 1 ? 'pt' : 'pts'}
          </span>
          <span className="text-xs" style={{ color: '#d1d5db' }}>{n}/{total}</span>
        </div>
      </div>

      {/* Corpo da questão */}
      <div className="px-5 py-4 space-y-4">
        {/* Enunciado */}
        <p className="font-medium leading-relaxed" style={{ color: '#0D1B2A', lineHeight: 1.75, fontSize: fz(14), ...(legibleStyle ?? {}) }}>
          {displayText}
        </p>

        {/* Figura */}
        {q.figure != null && (
          <div className="rounded-xl overflow-hidden border" style={{ borderColor: '#e2e8f0', background: '#fafafa' }}>
            <MathFigure figure={q.figure as Record<string, unknown>} />
          </div>
        )}

        {/* Ilustração / imagem da pergunta (upload ou pesquisa; data URL ou URL).
            Sem isto, o aluno não via a imagem ilustrativa — só o professor a via no
            preview e na correcção. A figura geométrica (MathFigure) é SVG à parte. */}
        {q.illustration && (
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={q.illustration} alt="Imagem da pergunta" draggable={false}
              className="rounded-xl max-h-80 object-contain" style={{ border: '1px solid #e2e8f0', background: '#fafafa' }} />
            {q.illustrationCredit && <p className="text-xs mt-1" style={{ color: '#9CA3AF' }}>{q.illustrationCredit}</p>}
          </div>
        )}

        {/* Calculadora inline */}
        {q.allowCalculator && showCalc && (
          <div className="rounded-2xl overflow-hidden border" style={{ borderColor: '#e2e8f0' }}>
            <Calculator inline onEntry={onCalcEntry} />
          </div>
        )}

        {/* ── Escolha múltipla ── */}
        {isMulti && displayOptions && (
          <div className="space-y-2">
            {displayOptions.map((opt, j) => {
              const letter = LETTERS[j] ?? String.fromCharCode(65 + j)
              const selected = answer === letter || answer === opt
              const optText = opt.replace(/^[A-E][).]\s*/, '').trim() || opt
              return (
                <label key={j}
                  className="flex items-center gap-3 p-3.5 rounded-xl cursor-pointer transition-all select-none"
                  style={{
                    border: `1.5px solid ${selected ? '#00B4D8' : '#e2e8f0'}`,
                    background: selected ? '#e0f7fc' : 'white',
                    boxShadow: selected ? '0 0 0 3px rgba(0,180,216,0.12)' : 'none',
                  }}>
                  <input type="radio" className="sr-only" checked={selected} onChange={() => onChange(letter)} />
                  {/* Letra badge */}
                  <span className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black transition-all"
                    style={{
                      background: selected ? '#00B4D8' : '#f1f5f9',
                      color: selected ? 'white' : '#6B7280',
                    }}>
                    {letter}
                  </span>
                  <span className="flex-1" style={{ color: selected ? '#0D1B2A' : '#374151', fontWeight: selected ? 600 : 400, fontSize: fz(14) }}>
                    {optText}
                  </span>
                  {selected && (
                    <span className="shrink-0 text-base" style={{ color: '#00B4D8' }}>●</span>
                  )}
                </label>
              )
            })}
          </div>
        )}

        {/* ── Verdadeiro / Falso com VÁRIAS afirmações (uma classificação por afirmação) ── */}
        {isTF && (q.statements?.length ?? 0) >= 2 && (() => {
          const sts = q.statements!
          const picks: Record<string, string> = {}
          for (const tok of answer.split(/[,;\n]+/)) {
            const m = tok.trim().match(/^([^-\s]+)\s*-\s*([vf])/i)
            if (m) picks[m[1].toLowerCase()] = m[2].toUpperCase()
          }
          const setPick = (k: string, v: string) => {
            const next = { ...picks }
            if (v) next[String(k).toLowerCase()] = v; else delete next[String(k).toLowerCase()]
            onChange(sts
              .map(s => { const p = next[String(s.key).toLowerCase()]; return p ? `${s.key}-${p}` : null })
              .filter(Boolean).join(','))
          }
          return (
            <div className="space-y-2.5">
              {sts.map((s, i) => {
                const cur = picks[String(s.key).toLowerCase()] ?? ''
                return (
                  <div key={s.key} className="rounded-xl p-3"
                    style={{ border: `1.5px solid ${cur ? '#bbf7d0' : '#e2e8f0'}`, background: cur ? '#f0fdf4' : 'white' }}>
                    <div className="flex items-start gap-2.5">
                      <span className="shrink-0 h-7 px-2 rounded-lg flex items-center justify-center text-xs font-black tabular-nums"
                        style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{n}.{i + 1}</span>
                      <p className="flex-1 min-w-0" style={{ color: '#0D1B2A', fontSize: fz(14), lineHeight: 1.6, ...(legibleStyle ?? {}) }}>{s.text}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-2.5">
                      {[{ label: 'Verdadeiro', val: 'V', icon: '✓' }, { label: 'Falso', val: 'F', icon: '✕' }].map(opt => {
                        const sel = cur === opt.val
                        return (
                          <label key={opt.val}
                            className="flex items-center justify-center gap-2 py-2 rounded-lg cursor-pointer select-none transition-all"
                            style={{ border: `1.5px solid ${sel ? '#00B4D8' : '#e2e8f0'}`, background: sel ? '#e0f7fc' : 'white' }}>
                            <input type="radio" className="sr-only" name={`tf-${q.index}-${s.key}`} checked={sel} onChange={() => setPick(s.key, opt.val)} />
                            <span className="font-black" style={{ color: sel ? '#0369a1' : '#9CA3AF' }}>{opt.icon}</span>
                            <span className="font-bold" style={{ color: sel ? '#0D1B2A' : '#374151', fontSize: fz(13) }}>{opt.label}</span>
                          </label>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })()}

        {/* ── Verdadeiro / Falso (afirmação única) ── */}
        {isTF && (q.statements?.length ?? 0) < 2 && (
          <div className="grid grid-cols-2 gap-3">
            {[
              { label: 'Verdadeiro', val: 'V', icon: '✓' },
              { label: 'Falso', val: 'F', icon: '✕' },
            ].map(opt => {
              const selected = answer === opt.val || answer === opt.label
              return (
                <label key={opt.label}
                  className="flex flex-col items-center justify-center gap-2 p-4 rounded-xl cursor-pointer transition-all select-none"
                  style={{
                    border: `1.5px solid ${selected ? '#00B4D8' : '#e2e8f0'}`,
                    background: selected ? '#e0f7fc' : 'white',
                    boxShadow: selected ? '0 0 0 3px rgba(0,180,216,0.12)' : 'none',
                  }}>
                  <input type="radio" className="sr-only" checked={selected} onChange={() => onChange(opt.val)} />
                  <span className="text-xl font-black"
                    style={{ color: selected ? '#0369a1' : '#9CA3AF' }}>
                    {opt.icon}
                  </span>
                  <span className="font-bold"
                    style={{ color: selected ? '#0D1B2A' : '#374151', fontSize: fz(14) }}>
                    {opt.label}
                  </span>
                </label>
              )
            })}
          </div>
        )}

        {/* ── Associação / correspondência (menu por item) ── */}
        {isMatch && q.match && (() => {
          const pairs: Record<string, string> = {}
          for (const tok of answer.split(/[,;\n]+/)) {
            const m = tok.trim().match(/^([^-\s]+)\s*-\s*(.+)$/)
            if (m) pairs[m[1].toLowerCase()] = m[2].toLowerCase()
          }
          const setPair = (leftKey: string, rightKey: string) => {
            const next = { ...pairs }
            if (rightKey) next[leftKey.toLowerCase()] = rightKey.toLowerCase(); else delete next[leftKey.toLowerCase()]
            onChange(q.match!.left
              .map(l => { const r = next[String(l.key).toLowerCase()]; return r ? `${l.key}-${r}` : null })
              .filter(Boolean).join(','))
          }
          return (
            <div className="space-y-3">
              {/* Coluna B — referência */}
              <div className="rounded-xl border p-3" style={{ borderColor: '#e2e8f0', background: '#f8fafc' }}>
                <p className="text-xs font-bold mb-1.5" style={{ color: '#64748b' }}>Coluna B</p>
                <ul className="space-y-1">
                  {q.match.right.map(r => (
                    <li key={r.key} style={{ color: '#0D1B2A', fontSize: fz(13), ...(legibleStyle ?? {}) }}>
                      <span className="font-black" style={{ color: '#00B4D8' }}>{r.key})</span> {r.text}
                    </li>
                  ))}
                </ul>
              </div>
              {/* Coluna A — itens com menu de escolha */}
              <div className="space-y-2">
                <p className="text-xs font-bold" style={{ color: '#64748b' }}>Coluna A — escolhe a correspondência</p>
                {q.match.left.map(l => {
                  const sel = pairs[String(l.key).toLowerCase()] ?? ''
                  return (
                    <div key={l.key} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-2.5 p-2.5 rounded-xl"
                      style={{ border: `1.5px solid ${sel ? '#bbf7d0' : '#e2e8f0'}`, background: sel ? '#f0fdf4' : 'white' }}>
                      <div className="flex items-center gap-2.5 flex-1 min-w-0">
                        <span className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black"
                          style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{l.key}</span>
                        <span className="flex-1 min-w-0" style={{ color: '#0D1B2A', fontSize: fz(14), ...(legibleStyle ?? {}) }}>{l.text}</span>
                      </div>
                      {/* O aluno escolhe directamente o TEXTO da Coluna B (sem decorar a
                          letra). O value continua a ser a letra → a correcção e o formato
                          "1-b,2-a" ficam exactamente iguais. */}
                      <select value={sel.toUpperCase()} onChange={e => setPair(String(l.key), e.target.value)}
                        className="w-full sm:w-auto sm:shrink-0 px-2.5 py-2 rounded-lg border text-sm font-medium"
                        style={{ borderColor: '#00B4D8', color: '#0369a1', background: 'white', minWidth: 140, maxWidth: '100%' }}>
                        <option value="">— escolhe —</option>
                        {q.match!.right.map(r => (
                          <option key={r.key} value={String(r.key).toUpperCase()}>
                            {String(r.text ?? '').trim() ? r.text : String(r.key).toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* ── Legendar imagem (associar da lista OU escrever) ── */}
        {isImageLabel && q.image && (() => {
          const markers = q.image.markers ?? []
          const mode = q.image.mode ?? 'select'
          // Resposta actual: uma linha por marcador, "chave: legenda".
          const current: Record<string, string> = {}
          for (const line of answer.split(/\r?\n/)) {
            const m = line.match(/^\s*([^:：\-]+?)\s*[:：\-]\s*(.*)$/)
            if (m) current[m[1].trim()] = m[2]
          }
          const setLabel = (key: string, val: string) => {
            const next = { ...current }
            if (val.trim()) next[key] = val; else delete next[key]
            // NÃO cortar o valor a cada tecla: como o input é controlado pelo valor
            // re-analisado da resposta, o .trim() comia o espaço final e impedia
            // legendas de mais do que uma palavra ("Horizonte O" → "HorizonteO").
            // Guarda-se tal e qual; só a inclusão/remoção usa trim. A correcção
            // automática normaliza espaços à parte (normBlank).
            onChange(markers
              .map(mk => (next[mk.key] && next[mk.key].trim()) ? `${mk.key}: ${next[mk.key]}` : null)
              .filter(Boolean).join('\n'))
          }
          // Modo 'select': lista baralhada das legendas certas (semente estável = índice).
          const choices = markers.map(mk => mk.label).filter(l => String(l ?? '').trim())
          if (mode === 'select') {
            let s = (q.index ?? 0) + 1
            const rng = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff }
            for (let i = choices.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1));[choices[i], choices[j]] = [choices[j], choices[i]] }
          }
          return (
            <div className="space-y-3">
              {/* Imagem com marcadores numerados */}
              <div className="relative rounded-xl overflow-hidden border select-none" style={{ borderColor: '#e2e8f0', background: '#fafafa' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={q.image.src} alt="" className="w-full block" draggable={false} />
                {markers.map(mk => (
                  <span key={mk.key} className="absolute flex items-center justify-center font-black"
                    style={{
                      left: `${mk.x}%`, top: `${mk.y}%`, transform: 'translate(-50%,-50%)',
                      width: 26, height: 26, borderRadius: 9999, fontSize: 13,
                      background: '#0D1B2A', color: '#F7F3EE', border: '2px solid #F7F3EE',
                      boxShadow: '0 1px 4px rgba(13,27,42,0.4)',
                    }}>
                    {mk.key}
                  </span>
                ))}
              </div>
              {/* Legendas: menu (select) ou campo de texto (write) por marcador */}
              <div className="space-y-2">
                <p className="text-xs font-bold" style={{ color: '#64748b' }}>
                  {mode === 'select' ? 'Associa a legenda certa a cada número' : 'Escreve a legenda de cada número'}
                </p>
                {markers.map(mk => {
                  const val = current[mk.key] ?? ''
                  const filled = val.trim().length > 0
                  return (
                    <div key={mk.key} className="flex items-center gap-2.5 p-2.5 rounded-xl"
                      style={{ border: `1.5px solid ${filled ? '#bbf7d0' : '#e2e8f0'}`, background: filled ? '#f0fdf4' : 'white' }}>
                      <span className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black"
                        style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{mk.key}</span>
                      {mode === 'select' ? (
                        <select value={val} onChange={e => setLabel(mk.key, e.target.value)}
                          className="flex-1 px-2 py-1.5 rounded-lg border text-sm font-medium"
                          style={{ borderColor: '#00B4D8', color: '#0369a1', background: 'white' }}>
                          <option value="">—</option>
                          {choices.map((c, ci) => <option key={ci} value={c}>{c}</option>)}
                        </select>
                      ) : (
                        <input type="text" value={val} onChange={e => setLabel(mk.key, e.target.value)}
                          placeholder="legenda…"
                          className="flex-1 px-3 py-1.5 rounded-lg border text-sm"
                          style={{ borderColor: '#e2e8f0', color: '#0D1B2A', ...(legibleStyle ?? {}) }} />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* ── Grelha / tabela (marcar X) ── */}
        {isGrid && q.grid && (() => {
          const g = q.grid
          const marked = new Set(answer.split(/[,;\n]+/).map(s => s.trim()).filter(c => /^\d+-\d+$/.test(c)))
          const emit = (set: Set<string>) => onChange([...set].sort((a, b) => {
            const [ar, ac] = a.split('-').map(Number), [br, bc] = b.split('-').map(Number)
            return ar - br || ac - bc
          }).join(','))
          const toggle = (r: number, c: number) => {
            const next = new Set(marked)
            const key = `${r}-${c}`
            if (g.mode === 'row') { for (let cc = 0; cc < g.columns.length; cc++) next.delete(`${r}-${cc}`); if (!marked.has(key)) next.add(key) }
            else if (g.mode === 'column') { for (let rr = 0; rr < g.rows.length; rr++) next.delete(`${rr}-${c}`); if (!marked.has(key)) next.add(key) }
            else { next.has(key) ? next.delete(key) : next.add(key) }
            emit(next)
          }
          return (
            <div className="overflow-x-auto -mx-1 px-1">
              <table className="border-collapse">
                <thead>
                  <tr>
                    <th className="p-1.5" />
                    {g.columns.map((col, c) => (
                      <th key={c} className="p-1.5 text-center align-bottom"
                        style={{ fontSize: fz(12), color: '#0D1B2A', fontWeight: 700, minWidth: 54, ...(legibleStyle ?? {}) }}>{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((row, r) => (
                    <tr key={r}>
                      <th className="p-1.5 text-left" style={{ fontSize: fz(13), color: '#0D1B2A', fontWeight: 700, whiteSpace: 'nowrap', ...(legibleStyle ?? {}) }}>{row}</th>
                      {g.columns.map((_, c) => {
                        const on = marked.has(`${r}-${c}`)
                        return (
                          <td key={c} className="p-1 text-center" style={{ border: '1px solid #e2e8f0' }}>
                            <button type="button" onClick={() => toggle(r, c)}
                              aria-label={`${g.rows[r]} / ${g.columns[c]}`}
                              className="w-7 h-7 rounded-md flex items-center justify-center mx-auto transition-all"
                              style={{ border: `1.5px solid ${on ? '#00B4D8' : '#cbd5e1'}`, background: on ? '#00B4D8' : 'white', color: on ? 'white' : 'transparent', fontWeight: 900 }}>
                              {on ? (g.mode === 'cell' ? '✕' : '●') : ''}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs mt-1.5" style={{ color: '#9CA3AF' }}>
                {g.mode === 'cell' ? 'Marca todas as células correctas — podes marcar várias por linha e por coluna.' : g.mode === 'row' ? 'Marca uma por linha.' : 'Marca uma por coluna.'}
              </p>
            </div>
          )
        })()}

        {/* ── Resposta aberta ── */}
        {isOpen && (
          <div className="space-y-2.5">
            {/* Botão teclado matemático */}
            <button onClick={() => setShowKeyboard(k => !k)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all"
              style={{
                borderColor: showKeyboard ? '#00B4D8' : '#e2e8f0',
                background: showKeyboard ? '#e0f7fc' : '#f8fafc',
                color: showKeyboard ? '#0369a1' : '#6B7280',
              }}>
              <span className="font-mono font-bold text-sm">±</span>
              {showKeyboard ? 'Fechar teclado matemático' : 'Teclado matemático'}
            </button>

            {/* Ditar por voz (speech-to-text) — só se o professor ligou as ajudas */}
            {allowAids && dictationAvailable() && (
              <>
                <button onClick={toggleDictation}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ml-2"
                  style={{ borderColor: listening ? '#dc2626' : '#e2e8f0', background: listening ? '#fef2f2' : '#f8fafc', color: listening ? '#dc2626' : '#6B7280' }}>
                  {listening ? '● A ouvir… (toca para parar)' : '🎤 Ditar resposta'}
                </button>
                <span className="text-xs ml-1" style={{ color: '#9CA3AF' }}>revê sempre o que for transcrito</span>
              </>
            )}

            {/* Teclado */}
            {showKeyboard && (
              <div className="rounded-2xl border overflow-hidden" style={{ borderColor: '#e2e8f0' }}>
                {/* Tabs */}
                <div className="flex overflow-x-auto border-b" style={{ borderColor: '#f1f5f9', background: '#f8fafc' }}>
                  {MATH_SYMBOLS.map((c, ci) => (
                    <button key={ci} onClick={() => setActiveCategory(ci)}
                      className="px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
                      style={{
                        background: activeCategory === ci ? 'white' : 'transparent',
                        color: activeCategory === ci ? '#0D1B2A' : '#9CA3AF',
                        borderBottom: `2px solid ${activeCategory === ci ? '#00B4D8' : 'transparent'}`,
                      }}>
                      {c.cat}
                    </button>
                  ))}
                </div>
                <div className="p-3 space-y-2.5 bg-white">
                  <div className="flex flex-wrap gap-1.5">
                    {cat.items.map((sym, si) => (
                      <button key={si} onClick={() => insertSymbol(sym.insert)}
                        className="min-w-[2.25rem] h-9 px-2 rounded-lg text-sm font-mono font-semibold transition-all active:scale-95"
                        style={{ border: '1px solid #e2e8f0', color: '#0D1B2A', background: '#f8fafc' }}
                        title={sym.insert}>
                        {sym.label}
                      </button>
                    ))}
                  </div>
                  {'hasFractionBuilder' in cat && cat.hasFractionBuilder && (
                    <div className="flex items-center gap-2 pt-2 border-t" style={{ borderColor: '#f1f5f9' }}>
                      <span className="text-xs font-medium shrink-0" style={{ color: '#6B7280' }}>
                        Fracção:
                      </span>
                      <input type="text" value={fracNum} onChange={e => setFracNum(e.target.value)}
                        className="w-12 text-center text-sm border rounded-lg px-1 py-1 font-mono"
                        style={{ borderColor: '#e2e8f0', outline: 'none' }} placeholder="a" />
                      <span className="font-bold" style={{ color: '#0D1B2A' }}>/</span>
                      <input type="text" value={fracDen} onChange={e => setFracDen(e.target.value)}
                        className="w-12 text-center text-sm border rounded-lg px-1 py-1 font-mono"
                        style={{ borderColor: '#e2e8f0', outline: 'none' }} placeholder="b" />
                      <button onClick={insertFraction}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold text-white"
                        style={{ background: '#00B4D8' }}>
                        Inserir
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Resposta: um campo por alínea (a) b) c)…) ou um campo único */}
            {hasAlineas ? (
              <div className="space-y-2">
                {alineaKeys.map(k => {
                  const val = subs[k] ?? ''
                  return (
                    <div key={k} className="flex items-start gap-2">
                      <span className="shrink-0 mt-2 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black"
                        style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{k})</span>
                      <textarea
                        ref={el => { alineaFieldRefs.current[k] = el }}
                        value={val}
                        onChange={e => applySubs({ ...subsRef.current, [k]: e.target.value })}
                        onFocus={e => { activeFieldRef.current = k; e.target.style.borderColor = '#00B4D8' }}
                        onBlur={e => (e.target.style.borderColor = val.trim() ? '#bbf7d0' : '#e2e8f0')}
                        data-qkey={`${q.index}:${k}`}
                        spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
                        rows={q.type === 'long_answer' ? 4 : 2}
                        placeholder={`resposta à alínea ${k})…`}
                        className="flex-1 min-w-0 px-4 py-2.5 rounded-xl resize-none transition-all"
                        style={{
                          border: `1.5px solid ${val.trim() ? '#bbf7d0' : '#e2e8f0'}`,
                          outline: 'none',
                          lineHeight: 1.75,
                          color: '#0D1B2A',
                          background: 'white',
                          fontSize: fz(14),
                          ...(legibleStyle ?? {}),
                        }}
                      />
                    </div>
                  )
                })}
              </div>
            ) : (
              <textarea
                ref={textareaRef} value={answer} onChange={e => onChange(e.target.value)}
                data-qkey={String(q.index)}
                spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
                rows={q.type === 'long_answer' ? 8 : 4}
                placeholder="Escreve a tua resposta aqui..."
                className="w-full px-4 py-3 rounded-xl resize-none transition-all"
                style={{
                  border: `1.5px solid ${answer.trim() ? '#bbf7d0' : '#e2e8f0'}`,
                  outline: 'none',
                  lineHeight: 1.75,
                  color: '#0D1B2A',
                  background: 'white',
                  fontSize: fz(14),
                  ...(legibleStyle ?? {}),
                }}
                onFocus={e => (e.target.style.borderColor = '#00B4D8')}
                onBlur={e => (e.target.style.borderColor = answer.trim() ? '#bbf7d0' : '#e2e8f0')}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
