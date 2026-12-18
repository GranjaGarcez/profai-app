'use client'

import { useState, useEffect, useMemo } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { turmaLabel as turmaLabelOf } from '@/lib/exam/turma'

interface Slip {
  id: string
  student_name: string
  student_number: string | null
  student_class: string | null
  student_year?: number | null
}

export default function ResultSlips({
  title, submissions, fallbackYear, initialTurma,
}: {
  title: string
  submissions: Slip[]
  fallbackYear: number | null
  initialTurma?: string
}) {
  const [origin, setOrigin] = useState('')
  useEffect(() => { setOrigin(window.location.origin) }, [])

  const labelOf = (s: Slip) => turmaLabelOf(s.student_year, s.student_class, fallbackYear)

  // Todas as turmas presentes, ordenadas.
  const turmas = useMemo(
    () => Array.from(new Set(submissions.map(labelOf))).sort((a, b) => a.localeCompare(b, 'pt')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [submissions, fallbackYear],
  )

  // Filtro por turma. Aceita uma turma inicial (ex.: vinda do botão "QR" do painel),
  // mas só se existir mesmo — senão mostra todas.
  const [turma, setTurma] = useState<'all' | string>(
    initialTurma && turmas.includes(initialTurma) ? initialTurma : 'all',
  )

  // Grupos a mostrar: um por turma (cada um começa em página nova ao imprimir).
  const groups = useMemo(() => {
    const picked = turma === 'all' ? turmas : turmas.filter(t => t === turma)
    return picked.map(label => ({
      label,
      slips: submissions
        .filter(s => labelOf(s) === label)
        .sort((a, b) => (a.student_name ?? '').localeCompare(b.student_name ?? '', 'pt')),
    })).filter(g => g.slips.length > 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submissions, turmas, turma, fallbackYear])

  const totalShown = groups.reduce((n, g) => n + g.slips.length, 0)

  return (
    <div>
      {/* Barra (não impressa) */}
      <div className="no-print flex items-center justify-between gap-3 mb-4 flex-wrap">
        <div>
          <h1 className="text-lg font-bold" style={{ color: '#0D1B2A' }}>Folha de resultados — {title}</h1>
          <p className="text-sm" style={{ color: '#6B7280' }}>
            Um talão por aluno com o QR da sua correcção. Imprime, corta e entrega como quem devolve a prova.
            Cada aluno só acede ao seu; a correcção abre depois de divulgares.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <label className="text-sm" style={{ color: '#6B7280' }}>Turma:</label>
          <select value={turma} onChange={e => setTurma(e.target.value)}
            className="px-2.5 py-2 rounded-lg text-sm border" style={{ borderColor: '#0D1B2A20', color: '#0D1B2A' }}>
            <option value="all">Todas ({submissions.length})</option>
            {turmas.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <button onClick={() => window.print()}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white"
            style={{ background: '#0D1B2A' }}>
            🖨️ Imprimir {turma === 'all' ? 'todas' : turma}
          </button>
        </div>
      </div>

      {totalShown === 0 && (
        <p className="no-print text-sm text-center py-10" style={{ color: '#9CA3AF' }}>Sem alunos nesta turma.</p>
      )}

      {/* Um bloco por turma — cada turma começa em página nova ao imprimir */}
      {groups.map((g, gi) => (
        <section key={g.label} className={`slip-group${gi > 0 ? ' slip-group-break' : ''}`}>
          <h2 className="slip-group-title">Turma {g.label} <span className="slip-group-count">· {g.slips.length} aluno(s)</span></h2>
          <div className="slips-grid">
            {g.slips.map(s => {
              const url = origin ? `${origin}/exam/resultado/${s.id}` : ''
              return (
                <div key={s.id} className="slip">
                  <div className="slip-info">
                    <p className="slip-name">{s.student_name}</p>
                    <p className="slip-meta">{g.label}{s.student_number ? ` · N.º ${s.student_number}` : ''}</p>
                    <p className="slip-hint">Aponta a câmara do telemóvel ao QR para veres a tua correcção.</p>
                  </div>
                  <div className="slip-qr">
                    {url && <QRCodeSVG value={url} size={96} level="M" marginSize={0} />}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}

      <style>{`
        .slip-group { margin-bottom: 18px; }
        .slip-group-title { font-size: 14px; font-weight: 700; color: #0D1B2A; margin: 0 0 8px; }
        .slip-group-count { font-weight: 500; color: #94a3b8; font-size: 12px; }
        .slips-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .slip {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          border: 1px dashed #94a3b8; border-radius: 10px; padding: 12px 14px;
          page-break-inside: avoid; break-inside: avoid; background: #fff;
        }
        .slip-info { min-width: 0; }
        .slip-name { font-weight: 700; color: #0D1B2A; font-size: 14px; }
        .slip-meta { color: #475569; font-size: 12px; margin-top: 2px; }
        .slip-hint { color: #94a3b8; font-size: 10px; margin-top: 6px; max-width: 190px; line-height: 1.3; }
        .slip-qr { flex-shrink: 0; }
        @media print {
          .no-print { display: none !important; }
          .slips-grid { gap: 8px; }
          .slip { border-color: #94a3b8; }
          .slip-group-break { page-break-before: always; break-before: page; }
          @page { margin: 12mm; }
        }
      `}</style>
    </div>
  )
}
