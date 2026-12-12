'use client'

// Selector "Importar de outro teste meu" — abre no editor. Dois passos:
//  1) escolher um teste do próprio professor (por defeito os da mesma disciplina/ano);
//  2) escolher as questões desse teste a copiar para o teste actual.
// A cópia é PROFUNDA e SEM PERDAS (enunciado, opções, resposta, critérios, cotação,
// associação, legendagem, imagem, ilustração, figura). Só lê os testes; a inserção é
// aditiva, feita por quem chama. Não passa pelo banco nem pela IA.

import { useCallback, useEffect, useState } from 'react'

interface MyTest {
  id: string
  title: string
  subject: string
  year_level: number
  topic: string
  type: string
  created_at: string
}

interface TestImportPickerProps {
  subject: string
  yearLevel: number
  currentContentItemId: string | null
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

// Marcas de conteúdo rico que a cópia leva consigo (para o professor ter a certeza).
function richBadges(q: Record<string, unknown>): string[] {
  const b: string[] = []
  if (q.match) b.push('colunas')
  if (q.image && typeof q.image === 'object' && (q.image as { src?: string }).src) b.push('imagem')
  if (q.illustration) b.push('ilustração')
  if (q.figure) b.push('figura')
  return b
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

function flattenQuestions(content: unknown): Record<string, unknown>[] {
  const c = content as { groups?: Array<{ questions?: unknown[] }>; questions?: unknown[] } | null
  if (!c) return []
  if (Array.isArray(c.groups) && c.groups.length) return c.groups.flatMap(g => (g.questions ?? []) as Record<string, unknown>[])
  return (c.questions ?? []) as Record<string, unknown>[]
}

// Cópia limpa: sem marcas internas (rastreio do banco, estado de edição, histórico).
function cleanCopy(q: Record<string, unknown>): Record<string, unknown> {
  const c = JSON.parse(JSON.stringify(q)) as Record<string, unknown>
  delete c._bankId
  delete c._criteriaStale
  delete c._criteriaHistory
  return c
}

export default function TestImportPicker({ subject, yearLevel, currentContentItemId, onInsert, onClose }: TestImportPickerProps) {
  const [tests, setTests] = useState<MyTest[]>([])
  const [loadingTests, setLoadingTests] = useState(true)
  const [errorTests, setErrorTests] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)

  const [chosen, setChosen] = useState<MyTest | null>(null)
  const [questions, setQuestions] = useState<Record<string, unknown>[]>([])
  const [loadingQ, setLoadingQ] = useState(false)
  const [errorQ, setErrorQ] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<string | null>(null)

  // Carrega a lista dos meus testes (uma vez).
  useEffect(() => {
    let alive = true
    ;(async () => {
      setLoadingTests(true); setErrorTests(null)
      try {
        const res = await fetch('/api/content/mine')
        if (!res.ok) { if (alive) setErrorTests('Não foi possível carregar os teus testes.'); return }
        const data = await res.json()
        if (alive) setTests(Array.isArray(data.tests) ? data.tests : [])
      } catch {
        if (alive) setErrorTests('Falha de ligação ao carregar os testes.')
      } finally {
        if (alive) setLoadingTests(false)
      }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { chosen ? setChosen(null) : onClose() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, chosen])

  const openTest = useCallback(async (t: MyTest) => {
    setChosen(t); setQuestions([]); setSelected(new Set()); setExpanded(null)
    setLoadingQ(true); setErrorQ(null)
    try {
      const res = await fetch(`/api/content/${t.id}`)
      if (!res.ok) { setErrorQ('Não foi possível abrir este teste.'); return }
      const data = await res.json()
      setQuestions(flattenQuestions(data.item?.content))
    } catch {
      setErrorQ('Falha de ligação ao abrir o teste.')
    } finally {
      setLoadingQ(false)
    }
  }, [])

  const visibleTests = tests
    .filter(t => t.id !== currentContentItemId)
    .filter(t => showAll || (t.subject === subject && Number(t.year_level) === Number(yearLevel)))
    .filter(t => !search.trim() || norm(`${t.title} ${t.topic ?? ''}`).includes(norm(search)))

  const qKey = (q: Record<string, unknown>, i: number) => String(q.index ?? `p${i}`)
  const toggleSel = (id: string) => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  const insert = () => {
    const chosenQs = questions.filter((q, i) => selected.has(qKey(q, i))).map(cleanCopy)
    if (chosenQs.length) onInsert(chosenQs)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: '#0D1B2A90' }} onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{ background: 'white' }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">

        {/* Cabeçalho */}
        <div className="px-6 pt-5 pb-4 border-b" style={{ borderColor: '#f1f5f9' }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-black" style={{ color: '#0D1B2A' }}>📄 Importar de outro teste meu</h2>
              <p className="text-xs mt-0.5" style={{ color: '#64748b' }}>
                {chosen
                  ? <>Questões de <strong>{chosen.title}</strong> — escolhe as que queres copiar</>
                  : <>Os teus testes · cópia completa (associação, legendagem e imagens incluídas)</>}
              </p>
            </div>
            <button onClick={onClose} className="text-xl leading-none" style={{ color: '#9CA3AF' }} aria-label="Fechar">✕</button>
          </div>

          {/* Passo 1: pesquisa e filtro dos testes */}
          {!chosen && (
            <div className="mt-3 flex items-center gap-2">
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="procurar um teste meu…"
                className="flex-1 px-3 py-2 rounded-xl border text-sm"
                style={{ borderColor: '#e2e8f0', color: '#0D1B2A' }}
              />
              <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer select-none" style={{ color: '#64748b' }}>
                <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} />
                Mostrar todos
              </label>
            </div>
          )}

          {/* Passo 2: voltar à lista */}
          {chosen && (
            <button onClick={() => setChosen(null)} className="mt-3 text-xs font-semibold" style={{ color: '#00B4D8' }}>
              ← voltar aos testes
            </button>
          )}
        </div>

        {/* Corpo */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2" style={{ background: '#fafbfc' }}>

          {/* ── Passo 1: lista de testes ── */}
          {!chosen && (
            <>
              {loadingTests && <p className="text-sm text-center py-8" style={{ color: '#9CA3AF' }}>A carregar os teus testes…</p>}
              {!loadingTests && errorTests && <p className="text-sm text-center py-8" style={{ color: '#dc2626' }}>{errorTests}</p>}
              {!loadingTests && !errorTests && visibleTests.length === 0 && (
                <p className="text-sm text-center py-8 leading-relaxed" style={{ color: '#9CA3AF' }}>
                  {tests.length === 0
                    ? 'Ainda não tens testes guardados.'
                    : <>Nenhum teste da mesma disciplina/ano.<br />Activa &ldquo;Mostrar todos&rdquo; para ver os restantes.</>}
                </p>
              )}
              {!loadingTests && !errorTests && visibleTests.map(t => (
                <button key={t.id} onClick={() => openTest(t)}
                  className="w-full text-left rounded-xl border p-3 transition-all hover:shadow-sm"
                  style={{ borderColor: '#e2e8f0', background: 'white' }}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold" style={{ color: '#0D1B2A' }}>{t.title}</span>
                    {t.type === 'differentiated' && (
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ background: '#fef3c7', color: '#92400e' }}>adaptado</span>
                    )}
                    <span className="ml-auto text-xs" style={{ color: '#cbd5e1' }}>▸</span>
                  </div>
                  <p className="text-xs mt-0.5" style={{ color: '#64748b' }}>
                    {t.subject} · {t.year_level}.º ano{t.topic ? ` · ${t.topic}` : ''}
                  </p>
                </button>
              ))}
            </>
          )}

          {/* ── Passo 2: questões do teste escolhido ── */}
          {chosen && (
            <>
              {loadingQ && <p className="text-sm text-center py-8" style={{ color: '#9CA3AF' }}>A abrir o teste…</p>}
              {!loadingQ && errorQ && <p className="text-sm text-center py-8" style={{ color: '#dc2626' }}>{errorQ}</p>}
              {!loadingQ && !errorQ && questions.length === 0 && (
                <p className="text-sm text-center py-8" style={{ color: '#9CA3AF' }}>Este teste não tem questões.</p>
              )}
              {!loadingQ && !errorQ && questions.map((q, i) => {
                const id = qKey(q, i)
                const on = selected.has(id)
                const isOpen = expanded === id
                const opts = Array.isArray(q.options) ? q.options as string[] : null
                const badges = richBadges(q)
                return (
                  <div key={id} className="rounded-xl border transition-all"
                    style={{ borderColor: on ? '#00B4D8' : '#e2e8f0', background: on ? '#f0fbff' : 'white' }}>
                    <div className="flex items-start gap-3 p-3">
                      <input type="checkbox" checked={on} onChange={() => toggleSel(id)} className="mt-1 shrink-0" aria-label="Seleccionar" />
                      <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setExpanded(isOpen ? null : id)}>
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ background: '#f1f5f9', color: '#64748b' }}>
                            {TYPE_LABEL[String(q.type)] ?? String(q.type)}
                          </span>
                          <span className="text-xs font-black tabular-nums" style={{ color: '#C8A84B' }}>{Number(q.points) || 0} pts</span>
                          {badges.map(b => (
                            <span key={b} className="text-xs px-1.5 py-0.5 rounded-full" style={{ background: '#ecfeff', color: '#0369a1' }}>{b}</span>
                          ))}
                          <span className="ml-auto text-xs" style={{ color: '#cbd5e1' }}>{isOpen ? '▾' : '▸'}</span>
                        </div>
                        <p className="text-sm leading-snug" style={{
                          color: '#0D1B2A',
                          ...(isOpen ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
                        }}>
                          {String(q.text ?? '')}
                        </p>
                        {isOpen && (
                          <div className="mt-2 space-y-1.5 text-xs">
                            {opts && opts.length > 0 && (
                              <ul className="space-y-0.5">{opts.map((o, j) => <li key={j} style={{ color: '#374151' }}>{o}</li>)}</ul>
                            )}
                            {q.correctAnswer ? <p><span className="font-bold" style={{ color: '#166534' }}>Resposta: </span><span style={{ color: '#166534' }}>{String(q.correctAnswer)}</span></p> : null}
                            {q.markScheme ? <p><span className="font-bold" style={{ color: '#166534' }}>Critérios: </span><span style={{ color: '#374151' }}>{String(q.markScheme)}</span></p> : null}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </div>

        {/* Rodapé */}
        <div className="px-6 py-3.5 border-t flex items-center gap-3" style={{ borderColor: '#f1f5f9' }}>
          <span className="text-xs" style={{ color: '#64748b' }}>
            {chosen
              ? (selected.size > 0 ? `${selected.size} seleccionada${selected.size === 1 ? '' : 's'}` : 'Escolhe as questões a copiar')
              : 'Escolhe um teste'}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={onClose} className="px-3 py-2 rounded-xl text-sm font-medium border" style={{ borderColor: '#e2e8f0', color: '#6B7280' }}>Cancelar</button>
            <button onClick={insert} disabled={!chosen || selected.size === 0}
              className="px-4 py-2 rounded-xl text-sm font-bold text-white disabled:opacity-40"
              style={{ background: '#0D1B2A' }}>
              Adicionar{chosen && selected.size > 0 ? ` (${selected.size})` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
