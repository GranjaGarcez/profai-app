'use client'
// Render visual (read-only) de uma resposta de GRELHA/TABELA na correcção e no
// resultado: mostra a grelha preenchida pelo aluno com o gabarito sobreposto —
// ✓ marcou certo · ✗ marcou errado · ◦ faltou marcar. Mesma leitura em todo o lado.
import type { CSSProperties } from 'react'

type GridDef = { rows?: string[]; columns?: string[]; correct?: string[]; mode?: string }

// Células marcadas ("0-1,2-3" / "0-1;2-3" / linhas) → conjunto de chaves "linha-coluna".
function parseGridCells(s: string): Set<string> {
  return new Set(String(s ?? '').split(/[,;\n]+/).map(x => x.trim()).filter(x => /^\d+-\d+$/.test(x)))
}

export default function GridAnswerView({ grid, answer }: { grid: GridDef; answer: string }) {
  const marked = parseGridCells(answer)
  const correct = new Set((grid.correct ?? []).map(c => String(c).trim()))
  const rows = grid.rows ?? []
  const cols = grid.columns ?? []
  // Sem dimensões → não dá para desenhar; mostra o texto cru como salvaguarda.
  if (!rows.length || !cols.length) {
    return <p className="text-sm" style={{ color: '#374151' }}>{answer || <span style={{ color: '#9CA3AF' }}>(em branco)</span>}</p>
  }
  const base: CSSProperties = { border: '1px solid #cbd5e1', padding: '3px 7px', textAlign: 'center', fontSize: 11, minWidth: 30 }
  return (
    <div className="overflow-x-auto mt-1">
      <table style={{ borderCollapse: 'collapse' }}>
        <tbody>
          <tr>
            <td style={{ ...base, border: 'none' }} />
            {cols.map((c, ci) => <th key={ci} style={{ ...base, background: '#f1f5f9', color: '#334155', fontWeight: 600 }}>{c}</th>)}
          </tr>
          {rows.map((r, ri) => (
            <tr key={ri}>
              <th style={{ ...base, background: '#f8fafc', color: '#334155', textAlign: 'left', fontWeight: 600 }}>{r}</th>
              {cols.map((_c, ci) => {
                const key = `${ri}-${ci}`
                const m = marked.has(key), ok = correct.has(key)
                let bg = 'white', fg = '#cbd5e1', ch = ''
                if (m && ok) { bg = '#dcfce7'; fg = '#166534'; ch = '✓' }
                else if (m && !ok) { bg = '#fee2e2'; fg = '#991b1b'; ch = '✗' }
                else if (!m && ok) { bg = '#fffbeb'; fg = '#b45309'; ch = '◦' }
                return <td key={ci} style={{ ...base, background: bg, color: fg, fontWeight: 700 }}>{ch}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs mt-1" style={{ color: '#9CA3AF' }}>✓ marcou certo · ✗ marcou errado · ◦ faltou marcar (gabarito)</p>
    </div>
  )
}
