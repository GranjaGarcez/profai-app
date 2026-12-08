'use client'

// Selector "Adicionar do banco de questões" — abre no editor, pré-preenchido pela
// afinidade do teste (disciplina/ano/tema). O professor procura, pré-visualiza,
// escolhe uma ou várias e insere-as no grupo. SÓ LÊ o banco; a inserção é aditiva.

import { useCallback, useEffect, useRef, useState } from 'react'

interface PickerItem {
  question: Record<string, unknown>
  meta: {
    qualityScore: number
    upvotes: number
    downvotes: number
    usageCount: number
    isMine: boolean
    topic: string
    difficulty: string
    type: string
  }
}

interface BankPickerProps {
  subject: string
  yearLevel: number
  topic: string
  existingBankIds: string[]
  onInsert: (questions: Record<string, unknown>[]) => void
  onClose: () => void
}

const TYPE_LABEL: Record<string, string> = {
  multiple_choice: 'Escolha múltipla',
  true_false: 'V / F',
  short_answer: 'Resposta curta',
  long_answer: 'Resposta longa',
  fill_blank: 'Completar espaços',
  matching: 'Associação',
  image_label: 'Legendar imagem',
}
const TYPE_CHIPS = ['multiple_choice', 'true_false', 'short_answer', 'long_answer', 'fill_blank'] as const
const DIFF_LABEL: Record<string, string> = { easy: 'fácil', medium: 'média', hard: 'difícil' }

function qualityColor(q: number): string {
  if (q >= 0.75) return '#059669'
  if (q >= 0.6) return '#C8A84B'
  return '#9CA3AF'
}

export default function BankPicker({ subject, yearLevel, topic, existingBankIds, onInsert, onClose }: BankPickerProps) {
  const [query, setQuery] = useState(topic ?? '')
  const [types, setTypes] = useState<string[]>([])
  const [onlyMine, setOnlyMine] = useState(false)
  const [items, setItems] = useState<PickerItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const bankId = (it: PickerItem) => String(it.question._bankId ?? '')

  const run = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch('/api/questions/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, yearLevel, query, types, onlyMine, excludeBankIds: existingBankIds, limit: 60 }),
      })
      if (!res.ok) { setError('Não foi possível pesquisar o banco. Tenta de novo.'); setItems([]); return }
      const data = await res.json()
      setItems(Array.isArray(data.items) ? data.items : [])
    } catch {
      setError('Falha de ligação ao pesquisar o banco.')
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [subject, yearLevel, query, types, onlyMine, existingBankIds])

  // Pesquisa inicial (pelo tema do teste) + re-pesquisa quando filtros mudam.
  useEffect(() => { run() }, [types, onlyMine])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { searchRef.current?.focus() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const toggleType = (t: string) => setTypes(ts => ts.includes(t) ? ts.filter(x => x !== t) : [...ts, t])
  const toggleSel = (id: string) => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  const insert = () => {
    const chosen = items.filter(it => selected.has(bankId(it))).map(it => it.question)
    if (chosen.length) onInsert(chosen)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: '#0D1B2A90' }}
      onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{ background: 'white' }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">

        {/* Cabeçalho */}
        <div className="px-6 pt-5 pb-4 border-b" style={{ borderColor: '#f1f5f9' }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-black" style={{ color: '#0D1B2A' }}>📚 Adicionar do banco</h2>
              <p className="text-xs mt-0.5" style={{ color: '#64748b' }}>
                Questões de outros testes · {subject} · {yearLevel}.º ano
              </p>
            </div>
            <button onClick={onClose} className="text-xl leading-none" style={{ color: '#9CA3AF' }} aria-label="Fechar">✕</button>
          </div>

          {/* Pesquisa */}
          <div className="mt-3 flex gap-2">
            <input
              ref={searchRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') run() }}
              placeholder="procurar por tema ou palavra…"
              className="flex-1 px-3 py-2 rounded-xl border text-sm"
              style={{ borderColor: '#e2e8f0', color: '#0D1B2A' }}
            />
            <button onClick={run}
              className="px-4 py-2 rounded-xl text-sm font-bold text-white"
              style={{ background: '#00B4D8' }}>
              Procurar
            </button>
          </div>

          {/* Filtros */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {TYPE_CHIPS.map(t => {
              const on = types.includes(t)
              return (
                <button key={t} onClick={() => toggleType(t)}
                  className="text-xs font-semibold px-2.5 py-1 rounded-full border transition-colors"
                  style={{ borderColor: on ? '#00B4D8' : '#e2e8f0', color: on ? '#0369a1' : '#6B7280', background: on ? '#e0f7fc' : 'white' }}>
                  {TYPE_LABEL[t]}
                </button>
              )
            })}
            <label className="ml-auto flex items-center gap-1.5 text-xs font-medium cursor-pointer select-none" style={{ color: '#64748b' }}>
              <input type="checkbox" checked={onlyMine} onChange={e => setOnlyMine(e.target.checked)} />
              Só as minhas
            </label>
          </div>
        </div>

        {/* Resultados */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2" style={{ background: '#fafbfc' }}>
          {loading && <p className="text-sm text-center py-8" style={{ color: '#9CA3AF' }}>A procurar no banco…</p>}
          {!loading && error && (
            <div className="text-sm text-center py-8" style={{ color: '#dc2626' }}>
              {error}
              <div><button onClick={run} className="mt-2 text-xs font-semibold underline" style={{ color: '#00B4D8' }}>Tentar de novo</button></div>
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <p className="text-sm text-center py-8 leading-relaxed" style={{ color: '#9CA3AF' }}>
              Nada encontrado para este tema.<br />
              Experimenta alargar a pesquisa, tirar filtros, ou gerar com IA.
            </p>
          )}
          {!loading && !error && items.map(it => {
            const id = bankId(it)
            const on = selected.has(id)
            const isOpen = expanded === id
            const q = it.question
            const opts = Array.isArray(q.options) ? q.options as string[] : null
            return (
              <div key={id} className="rounded-xl border transition-all"
                style={{ borderColor: on ? '#00B4D8' : '#e2e8f0', background: on ? '#f0fbff' : 'white' }}>
                <div className="flex items-start gap-3 p-3">
                  <input type="checkbox" checked={on} onChange={() => toggleSel(id)} className="mt-1 shrink-0" aria-label="Seleccionar" />
                  <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setExpanded(isOpen ? null : id)}>
                    {/* Metadados */}
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ background: '#f1f5f9', color: '#64748b' }}>
                        {TYPE_LABEL[it.meta.type] ?? it.meta.type}
                      </span>
                      <span className="text-xs font-black tabular-nums" style={{ color: '#C8A84B' }}>{Number(q.points) || 0} pts</span>
                      <span className="inline-flex items-center gap-1 text-xs" style={{ color: '#64748b' }} title="Qualidade estimada">
                        <span style={{ width: 8, height: 8, borderRadius: 9999, background: qualityColor(it.meta.qualityScore), display: 'inline-block' }} />
                        {Math.round(it.meta.qualityScore * 100)}%
                      </span>
                      {(it.meta.upvotes > 0 || it.meta.downvotes > 0) && (
                        <span className="text-xs" style={{ color: '#64748b' }}>👍 {it.meta.upvotes} 👎 {it.meta.downvotes}</span>
                      )}
                      {it.meta.isMine && <span className="text-xs font-semibold" style={{ color: '#059669' }}>minha</span>}
                      <span className="ml-auto text-xs" style={{ color: '#cbd5e1' }}>{isOpen ? '▾' : '▸'}</span>
                    </div>
                    {/* Enunciado (2 linhas quando fechado) */}
                    <p className="text-sm leading-snug" style={{
                      color: '#0D1B2A',
                      ...(isOpen ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
                    }}>
                      {String(q.text ?? '')}
                    </p>
                    {/* Pré-visualização expandida */}
                    {isOpen && (
                      <div className="mt-2 space-y-1.5 text-xs">
                        {opts && opts.length > 0 && (
                          <ul className="space-y-0.5">
                            {opts.map((o, i) => <li key={i} style={{ color: '#374151' }}>{o}</li>)}
                          </ul>
                        )}
                        <p><span className="font-bold" style={{ color: '#166534' }}>Resposta: </span><span style={{ color: '#166534' }}>{String(q.correctAnswer ?? '')}</span></p>
                        {q.markScheme ? <p><span className="font-bold" style={{ color: '#166534' }}>Critérios: </span><span style={{ color: '#374151' }}>{String(q.markScheme)}</span></p> : null}
                        <p style={{ color: '#9CA3AF' }}>tema: {it.meta.topic} · dificuldade {DIFF_LABEL[it.meta.difficulty] ?? it.meta.difficulty}</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        {/* Rodapé */}
        <div className="px-6 py-3.5 border-t flex items-center gap-3" style={{ borderColor: '#f1f5f9' }}>
          <span className="text-xs" style={{ color: '#64748b' }}>
            {selected.size > 0 ? `${selected.size} seleccionada${selected.size === 1 ? '' : 's'}` : 'Escolhe as questões a adicionar'}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={onClose} className="px-3 py-2 rounded-xl text-sm font-medium border" style={{ borderColor: '#e2e8f0', color: '#6B7280' }}>Cancelar</button>
            <button onClick={insert} disabled={selected.size === 0}
              className="px-4 py-2 rounded-xl text-sm font-bold text-white disabled:opacity-40"
              style={{ background: '#0D1B2A' }}>
              Adicionar{selected.size > 0 ? ` (${selected.size})` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
