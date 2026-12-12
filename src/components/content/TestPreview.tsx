'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import MathFigure, { isSupportedFigureType } from '@/components/math/MathFigure'
import SchoolProfileModal from '@/components/school/SchoolProfileModal'
import ExamLauncher from '@/components/exam/ExamLauncher'
import DifferentiationPanel from '@/components/content/DifferentiationPanel'
import ImageStudio from '@/components/content/ImageStudio'
import BankPicker from '@/components/content/BankPicker'
import TestImportPicker from '@/components/content/TestImportPicker'
import { useSchoolProfile } from '@/lib/hooks/useSchoolProfile'
import { generateTestDocx } from '@/lib/export/testDocx'
import { fixMarkSchemeSum } from '@/lib/exam/markScheme'

// ── Tipos ─────────────────────────────────────────────────────────────────────
interface Question {
  index: number
  type: string
  bloomLevel?: string
  text: string
  figure?: unknown
  options?: string[]
  correctAnswer: string
  points: number
  markScheme?: string
  allowCalculator?: boolean
  // Associação (type='matching'): Coluna A (left) ↔ Coluna B (right); gabarito em correctAnswer ("1-c,2-a,…").
  match?: { left: Array<{ key: string; text: string }>; right: Array<{ key: string; text: string }> }
  // Legendar imagem (type='image_label'): imagem + marcadores numerados (x/y em %); cada um com a legenda correcta.
  // Modo 'select' = o aluno escolhe de uma lista; 'write' = escreve. Espelho do gabarito em correctAnswer ("1: aorta\n2: …").
  image?: { src: string; markers: Array<{ key: string; x: number; y: number; label: string }>; mode?: 'select' | 'write' }
  // V/F com várias afirmações: o aluno classifica V/F cada uma (6.1, 6.2…); gabarito-espelho em correctAnswer ("1-V,2-F,…").
  statements?: Array<{ key: string; text: string; answer: 'V' | 'F'; points: number }>
  // Grelha/tabela (type='grid'): matriz linhas × colunas; o aluno marca células (X). mode: 'cell' (vários X) / 'row' (um por linha) / 'column' (um por coluna); gabarito em correct ("linha-coluna", 0-based).
  grid?: { rows: string[]; columns: string[]; mode: 'cell' | 'row' | 'column'; correct: string[] }
  _bankId?: string   // ID no banco — presente quando a questão foi guardada/veio do banco
  _criteriaStale?: boolean   // interno: enunciado/opções/resposta editados → corrigenda pode estar desactualizada. Persiste no conteúdo (aviso sobrevive a recargas); removido do snapshot do exame em launch/route.ts
  _criteriaHistory?: Array<{ at: string; correctAnswer?: string; markScheme?: string; bloomLevel?: string; text?: string }>   // histórico reversível (ex.: antes de dividir V/F em subquestões)
  illustration?: string   // data URL base64 (IA) ou URL real — ilustração gerada/pesquisada no Estúdio de Imagens
  illustrationCredit?: string   // atribuição obrigatória quando a imagem vem de pesquisa (Wikimedia Commons)
}

interface TestGroup {
  label: string
  description: string
  totalPoints?: number
  questions: Question[]
}

interface TestContent {
  title: string
  subject: string
  yearLevel: number
  topic: string
  difficulty: string
  totalPoints: number
  duration?: number
  instructions?: string
  groups?: TestGroup[]
  questions?: Question[]
  _qualityWarning?: boolean
  _qualityWarningContext?: 'medida_suporte' | 'diferenciacao'
  _modelUsed?: string
  _personalModel?: string      // modelo pessoal do professor que gerou o teste
  _personalFallback?: boolean  // a chave pessoal atingiu o limite/falhou → usou-se a cascade gratuita
  _differentiationLevel?: 'A' | 'B' | 'C'
  _differentiationGroupId?: string
  _measureType?: 'MU' | 'MS'   // DL 54/2018 — Medida Universal / Medida Selectiva (impresso, discreto)
  _accessibilityLevel?: 'LF' | 'LS'   // versão de acessibilidade linguística (rótulo só para o professor)
}

const DIFF_LEVEL_LABEL: Record<'A' | 'B' | 'C', { label: string; color: string }> = {
  A: { label: 'Ficha A — Apoio', color: '#0EA5E9' },
  B: { label: 'Ficha B — Consolidação', color: '#0D1B2A' },
  C: { label: 'Ficha C — Aprofundamento', color: '#7C3AED' },
}

const ACCESS_LEVEL_LABEL: Record<'LF' | 'LS', { label: string; color: string }> = {
  LF: { label: 'Linguagem acessível', color: '#0891B2' },
  LS: { label: 'Simplificada (linguagem + apoio)', color: '#2563EB' },
}

const MEASURE_LABEL: Record<'MU' | 'MS', string> = {
  MU: 'Medida Universal (DL 54/2018)',
  MS: 'Medida Selectiva (DL 54/2018)',
}

// ── Utilitários ───────────────────────────────────────────────────────────────
const DIFFICULTY_LABEL: Record<string, string> = {
  easy: 'Fácil', medium: 'Média', hard: 'Difícil',
}

const TYPE_LABEL: Record<string, string> = {
  multiple_choice: 'Escolha múltipla',
  true_false: 'Verdadeiro / Falso',
  short_answer: 'Resposta curta',
  long_answer: 'Resposta longa',
  fill_blank: 'Completar espaços',
  grid: 'Grelha / tabela',
}

// Linhas de resposta por tipo (altura em px cada uma)
const ANSWER_LINES: Record<string, number> = {
  short_answer: 5, long_answer: 12, fill_blank: 3, true_false: 0, grid: 0,
}

const LETTERS = ['A', 'B', 'C', 'D', 'E']

// Funde questões type='text' (âncoras indevidas de versões antigas, antes da
// validação no backend impedir isto) na questão seguinte — nunca devem aparecer
// como questão própria com 0 pontos e corrigenda sem cotação correspondente.
function mergeOrphanTextQuestions(groups: TestGroup[]): TestGroup[] {
  return groups.map(g => {
    const merged: Question[] = []
    let pendingPrefix = ''
    for (const q of g.questions) {
      if (q.type === 'text') {
        pendingPrefix += (pendingPrefix ? '\n\n' : '') + (q.text ?? '').trim()
        continue
      }
      if (pendingPrefix) {
        q.text = `${pendingPrefix}\n\n${(q.text ?? '').trim()}`
        pendingPrefix = ''
      }
      merged.push(q)
    }
    if (pendingPrefix && merged.length > 0) {
      const last = merged[merged.length - 1]
      last.text = `${(last.text ?? '').trim()}\n\n${pendingPrefix}`
    }
    return { ...g, questions: merged }
  })
}

function normaliseGroups(test: TestContent): TestGroup[] {
  if (test.groups && test.groups.length > 0) return mergeOrphanTextQuestions(test.groups)
  if (test.questions && test.questions.length > 0) {
    return mergeOrphanTextQuestions([{ label: 'Questões', description: '', questions: test.questions }])
  }
  return []
}

function deepClone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) }

// Lê um ficheiro de imagem e devolve um data URL já REDIMENSIONADO (lado maior ≤ maxDim)
// para não inchar o teste/snapshot com fotos enormes de telemóvel. Mantém proporção.
async function fileToImageDataUrl(file: File, maxDim = 1000): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('Não foi possível ler o ficheiro'))
    r.readAsDataURL(file)
  })
  return await new Promise<string>((resolve) => {
    const img = new Image()
    img.onload = () => {
      const longest = Math.max(img.naturalWidth, img.naturalHeight)
      const scale = longest > 0 ? Math.min(1, maxDim / longest) : 1
      if (scale >= 1 && file.size < 400_000) return resolve(rawUrl) // já é pequena
      const w = Math.max(1, Math.round(img.naturalWidth * scale))
      const h = Math.max(1, Math.round(img.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return resolve(rawUrl)
      ctx.drawImage(img, 0, 0, w, h)
      const png = /image\/png/i.test(file.type)
      resolve(canvas.toDataURL(png ? 'image/png' : 'image/jpeg', 0.82))
    }
    img.onerror = () => resolve(rawUrl)
    img.src = rawUrl
  })
}

// ── Deteção de questão INCOMPLETA (aviso ao professor, não-destrutivo) ──────────
// O caso típico: V/F composto ("assinala V/F · corrige as afirmações falsas") em que
// as afirmações a classificar ficaram só nos critérios de correcção, fora do enunciado.
// Conservador de propósito — só dispara em V/F com 2+ veredictos (Verdadeiro/Falso) nos
// critérios que NÃO aparecem no enunciado. Nunca marca rubricas de parcelas (Dados/
// Fórmula/Cálculo…) de questões abertas, que também são numeradas mas estão correctas.
function incompleteReason(q: { type?: string; text?: string; markScheme?: string; options?: string[]; match?: unknown; image?: { src?: string; markers?: Array<{ label?: string }> }; statements?: unknown[]; grid?: { rows?: string[]; columns?: string[]; correct?: string[] } }): string | null {
  // V/F já dividida em subquestões (afirmações estruturadas) → completa por construção.
  if (q.type === 'true_false' && Array.isArray(q.statements) && q.statements.length >= 2) return null
  // Grelha/tabela: precisa de linhas, colunas e pelo menos uma célula no gabarito.
  if (q.type === 'grid') {
    const g = q.grid
    if (!g || !(g.rows?.length) || !(g.columns?.length)) return 'Grelha ainda sem linhas ou colunas. Define os rótulos da tabela.'
    if (!(g.correct?.length)) return 'Grelha sem gabarito. Assinala a verde as células correctas (clica nas células em modo edição).'
    return null
  }
  const text = String(q.text ?? '')
  const ms = String(q.markScheme ?? '')
  const low = text.toLowerCase()

  // Legendar imagem: precisa de imagem, marcadores e legenda em cada marcador.
  if (q.type === 'image_label') {
    if (!q.image?.src) return 'Questão de legendar imagem ainda sem imagem. Carrega a figura a legendar (⬆️ Carregar imagem).'
    const markers = Array.isArray(q.image.markers) ? q.image.markers : []
    if (markers.length === 0) return 'A imagem ainda não tem marcadores. Clica nos pontos da figura para marcar o que o aluno deve legendar.'
    if (markers.some(m => !String(m?.label ?? '').trim())) return 'Há marcadores sem legenda correcta. Preenche a legenda de cada número na lista abaixo da imagem.'
    return null
  }

  // Associação gerada sem estrutura: o enunciado fala em "Coluna A/B" ou "associa",
  // mas não é do tipo Associação nem tem colunas (q.match) → faltam as colunas.
  if (q.type !== 'matching' && !q.match) {
    const twoCols = /coluna\s*a\b/i.test(low) && /coluna\s*b\b/i.test(low)
    if (twoCols || (/\bassocia/i.test(low) && /coluna|corresponde/i.test(low))) {
      return 'Parece uma questão de associação (Coluna A ↔ Coluna B), mas as colunas não estão no enunciado. Cria uma questão de Associação (🔗) e preenche as colunas, ou regenera.'
    }
  }
  // Conta marcadores de lista "N." ou "N)" (N = 1–9), inclusive quando vários aparecem
  // na mesma linha separados por espaços ("… (3pt) 2. … 3. …"). Exige espaço a seguir
  // ao ponto/parêntese para não apanhar decimais ("1.5") nem cotações ("(3pt)").
  const countNumbered = (s: string) => {
    const set = new Set<string>()
    for (const m of s.matchAll(/(?:^|[\s;([])([1-9])[.)]\s/g)) set.add(m[1])
    return set.size
  }
  const combined = text + '\n' + (Array.isArray(q.options) ? q.options.join('\n') : '')
  const nVisible = countNumbered(combined)   // afirmações presentes no enunciado/opções
  const nMs = countNumbered(ms)              // afirmações enumeradas nos critérios
  const msVFverdicts = (ms.match(/\b(verdadeir|fals)/gi) ?? []).length
  const stemLooksVF = q.type === 'true_false'
    || /verdadeiro\s*\(?v?\)?\s*(ou|e|\/)\s*falso|assinala[^.]*\b[vf]\b|corrige\s+as\s+afirma|afirma[çc][õo]es\s+fals/i.test(low)
  if (stemLooksVF && nMs >= 2 && msVFverdicts >= 2 && nVisible < nMs) {
    return 'O enunciado não inclui as afirmações que o aluno deve classificar — aparecem só nos critérios de correcção. Regenera a questão (🔄 Alternativa) ou acrescenta as afirmações numeradas ao enunciado.'
  }
  return null
}

// ── Painel de distribuição de cotação ─────────────────────────────────────────
const GROUP_COLORS = ['#0D1B2A', '#00B4D8', '#7c3aed', '#059669', '#C8A84B']

interface CategoryDef {
  label: string
  types: string[]
  targetLabel: string
  okFn: (pct: number) => boolean
}

function getDisciplineProfile(subject: string): CategoryDef[] {
  const s = subject.toLowerCase()

  if (s.includes('português') || s.includes('portugues') || s.includes('língua')) {
    return [
      {
        label: 'Compreensão / Gramática',
        types: ['multiple_choice', 'true_false', 'short_answer', 'fill_blank'],
        targetLabel: '~55%', okFn: p => p >= 45 && p <= 70,
      },
      {
        label: 'Expressão Escrita',
        types: ['long_answer'],
        targetLabel: '≥ 35%', okFn: p => p >= 35,
      },
    ]
  }
  if (s.includes('história') || s.includes('historia') || s.includes('geograf')) {
    return [
      {
        label: 'Seleção',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 20%', okFn: p => p <= 20,
      },
      {
        label: 'Fontes / Resposta curta',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '30–45%', okFn: p => p >= 25,
      },
      {
        label: 'Desenvolvimento',
        types: ['long_answer'],
        targetLabel: '≥ 35%', okFn: p => p >= 35,
      },
    ]
  }
  if (s.includes('ciência') || s.includes('ciencia') || s.includes('natural') || s.includes('biolog')) {
    return [
      {
        label: 'Seleção',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 25%', okFn: p => p <= 25,
      },
      {
        label: 'Interpretação de dados',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '25–35%', okFn: p => p >= 20,
      },
      {
        label: 'Situação-problema',
        types: ['long_answer'],
        targetLabel: '≥ 40%', okFn: p => p >= 40,
      },
    ]
  }
  if (s.includes('físic') || s.includes('fisic') || s.includes('quím') || s.includes('quim')) {
    return [
      {
        label: 'Seleção',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 25%', okFn: p => p <= 25,
      },
      {
        label: 'Interpretação experimental',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '25–35%', okFn: p => p >= 20,
      },
      {
        label: 'Resolução de problemas',
        types: ['long_answer'],
        targetLabel: '≥ 40%', okFn: p => p >= 40,
      },
    ]
  }
  if (s.includes('inglês') || s.includes('ingles') || s.includes('espanhol') || s.includes('francês') || s.includes('frances')) {
    return [
      {
        label: 'Compreensão escrita',
        types: ['multiple_choice', 'true_false', 'short_answer'],
        targetLabel: '~35%', okFn: p => p >= 25 && p <= 45,
      },
      {
        label: 'Gramática / Vocabulário',
        types: ['fill_blank'],
        targetLabel: '~30%', okFn: p => p >= 20 && p <= 40,
      },
      {
        label: 'Produção escrita',
        types: ['long_answer'],
        targetLabel: '≥ 30%', okFn: p => p >= 30,
      },
    ]
  }
  if (s.includes('educação física') || s.includes('educacao fisica')) {
    return [
      {
        label: 'Regras e modalidades',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 30%', okFn: p => p <= 35,
      },
      {
        label: 'Aptidão física e saúde',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '30–40%', okFn: p => p >= 25,
      },
      {
        label: 'Situação aplicada',
        types: ['long_answer'],
        targetLabel: '≥ 30%', okFn: p => p >= 30,
      },
    ]
  }
  if (s.includes('educação visual') || s.includes('educacao visual')) {
    return [
      {
        label: 'Elementos e linguagem visual',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 25%', okFn: p => p <= 30,
      },
      {
        label: 'Análise de imagem',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '30–40%', okFn: p => p >= 25,
      },
      {
        label: 'Justificação estética',
        types: ['long_answer'],
        targetLabel: '≥ 35%', okFn: p => p >= 35,
      },
    ]
  }
  if (s.includes('educação tecnológica') || s.includes('educacao tecnologica')) {
    return [
      {
        label: 'Materiais e processos',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 25%', okFn: p => p <= 30,
      },
      {
        label: 'Análise de objectos técnicos',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '30–40%', okFn: p => p >= 25,
      },
      {
        label: 'Resolução de problema técnico',
        types: ['long_answer'],
        targetLabel: '≥ 35%', okFn: p => p >= 35,
      },
    ]
  }
  // ATENÇÃO: 'tic' é substring de "matemática"/"artística" — usa SEMPRE fronteira de palavra.
  if (/\btic\b/.test(s)) {
    return [
      {
        label: 'Segurança digital',
        types: ['multiple_choice', 'true_false'],
        targetLabel: '≤ 25%', okFn: p => p <= 30,
      },
      {
        label: 'Investigar / Comunicar',
        types: ['short_answer', 'fill_blank'],
        targetLabel: '30–40%', okFn: p => p >= 25,
      },
      {
        label: 'Criar e inovar',
        types: ['long_answer'],
        targetLabel: '≥ 35%', okFn: p => p >= 35,
      },
    ]
  }
  return [
    {
      label: 'Seleção',
      types: ['multiple_choice', 'true_false'],
      targetLabel: '≤ 25%', okFn: p => p <= 25,
    },
    {
      label: 'Cálculo / Curta',
      types: ['short_answer', 'fill_blank'],
      targetLabel: '25–35%', okFn: p => p >= 20,
    },
    {
      label: 'Resolução',
      types: ['long_answer'],
      targetLabel: '≥ 45%', okFn: p => p >= 45,
    },
  ]
}

function ScoreBreakdown({
  groups, totalPoints, subject,
}: {
  groups: TestGroup[]; totalPoints: number; subject: string
}) {
  const allQs = groups.flatMap(g => g.questions)
  const profile = getDisciplineProfile(subject)

  const groupData = groups.map((g, i) => ({
    label: g.label,
    pts: g.questions.reduce((s, q) => s + q.points, 0),
    color: GROUP_COLORS[i % GROUP_COLORS.length],
  }))

  const pct = (n: number) => totalPoints > 0 ? Math.round((n / totalPoints) * 100) : 0

  const categories = profile.map(cat => {
    const pts = allQs.filter(q => cat.types.includes(q.type)).reduce((s, q) => s + q.points, 0)
    const p = pct(pts)
    return { ...cat, pts, p, ok: pts === 0 || cat.okFn(p) }
  })

  const bloomMap: Record<string, number> = {}
  for (const q of allQs) if (q.bloomLevel) bloomMap[q.bloomLevel] = (bloomMap[q.bloomLevel] ?? 0) + 1
  const bloomEntries = Object.entries(bloomMap).sort((a, b) => b[1] - a[1])

  const warnings = categories.filter(c => c.pts > 0 && !c.ok)
  const cols = categories.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
  const allOk = warnings.length === 0 && allQs.length > 0

  return (
    <div className="no-print mb-6 rounded-2xl overflow-hidden"
      style={{ border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(13,27,42,0.06)' }}>

      {/* Header */}
      <div className="px-5 py-3.5 flex items-center justify-between"
        style={{ background: '#0D1B2A', borderBottom: '1px solid #1e3a5f' }}>
        <div className="flex items-center gap-2.5">
          <div className="w-1.5 h-5 rounded-sm" style={{ background: '#00B4D8' }} />
          <h3 className="text-sm font-bold tracking-wide" style={{ color: '#F7F3EE' }}>
            Estrutura e Distribuição da Cotação
          </h3>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs px-2.5 py-1 rounded-full font-medium"
            style={{ background: allOk ? '#059669' : '#d97706', color: 'white' }}>
            {allOk ? '✓ Equilibrado' : `${warnings.length} aviso${warnings.length > 1 ? 's' : ''}`}
          </span>
          <span className="text-xs" style={{ color: '#94a3b8' }}>
            {allQs.length} questões · {totalPoints} pts · {subject}
          </span>
        </div>
      </div>

      <div className="p-5 space-y-5" style={{ background: '#fafbfc' }}>

        {/* Barra de grupos */}
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider mb-2.5"
            style={{ color: '#64748b' }}>Distribuição por grupo</p>
          <div className="flex rounded-lg overflow-hidden h-8 gap-px" style={{ background: '#e2e8f0' }}>
            {groupData.map((g, i) => {
              const p = pct(g.pts)
              return p > 0 ? (
                <div key={i}
                  style={{ width: `${p}%`, background: g.color, transition: 'width 0.3s' }}
                  className="flex items-center justify-center text-xs text-white font-bold overflow-hidden relative"
                  title={`${g.label}: ${g.pts} pts (${p}%)`}>
                  {p > 8 && <span className="relative z-10">{p}%</span>}
                </div>
              ) : null
            })}
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 mt-2.5">
            {groupData.map((g, i) => (
              <span key={i} className="flex items-center gap-2 text-xs" style={{ color: '#374151' }}>
                <span className="inline-block w-3 h-3 rounded-sm shrink-0" style={{ background: g.color }} />
                <span style={{ color: '#6B7280' }}>{g.label}</span>
                <strong style={{ color: '#0D1B2A' }}>{g.pts} pts</strong>
                <span style={{ color: '#9CA3AF' }}>({pct(g.pts)}%)</span>
              </span>
            ))}
          </div>
        </div>

        {/* Categorias pedagógicas */}
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider mb-2.5"
            style={{ color: '#64748b' }}>
            Perfil pedagógico
            <span className="ml-2 normal-case font-normal" style={{ color: '#94a3b8' }}>
              boas práticas DGE · {subject}
            </span>
          </p>
          <div className={`grid ${cols} gap-2.5`}>
            {categories.map(cat => (
              <div key={cat.label}
                className="rounded-xl p-3.5"
                style={{
                  background: cat.pts === 0 ? '#f8fafc'
                    : cat.ok ? 'white' : '#fffbeb',
                  border: `1px solid ${cat.pts === 0 ? '#e2e8f0'
                    : cat.ok ? '#bbf7d0' : '#fcd34d'}`,
                  borderLeft: `3px solid ${cat.pts === 0 ? '#e2e8f0'
                    : cat.ok ? '#059669' : '#d97706'}`,
                }}>
                <p className="text-xs font-medium mb-2 leading-snug" style={{ color: '#6B7280' }}>
                  {cat.label}
                </p>
                <p className="text-2xl font-black leading-none mb-1"
                  style={{ color: cat.pts === 0 ? '#d1d5db' : cat.ok ? '#0D1B2A' : '#92400e', fontVariantNumeric: 'tabular-nums' }}>
                  {cat.p}%
                </p>
                <p className="text-xs" style={{ color: '#9CA3AF' }}>
                  {cat.pts} pts · alvo {cat.targetLabel}
                </p>
                {cat.pts > 0 && (
                  <p className="text-xs font-semibold mt-1.5"
                    style={{ color: cat.ok ? '#059669' : '#b45309' }}>
                    {cat.ok ? '✓ no intervalo' : '⚠ fora do intervalo'}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Bloom */}
        {bloomEntries.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider mb-2.5"
              style={{ color: '#64748b' }}>Taxonomia de Bloom</p>
            <div className="flex flex-wrap gap-2">
              {bloomEntries.map(([level, count]) => (
                <span key={level}
                  className="text-xs px-3 py-1 rounded-full font-medium"
                  style={{ background: '#e0f7fc', color: '#0369a1', border: '1px solid #bae6fd' }}>
                  {level}
                  <span className="ml-1.5 opacity-70">
                    {count} {count === 1 ? 'q.' : 'q.'}
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Avisos */}
        {warnings.length > 0 && (
          <div className="px-4 py-3 rounded-xl"
            style={{ background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e' }}>
            <p className="text-xs font-bold mb-1.5 flex items-center gap-1.5">
              <span>⚠</span> Recomendações de ajuste
            </p>
            {warnings.map(w => (
              <p key={w.label} className="text-xs">
                {w.label}: {w.p}% — alvo {w.targetLabel}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Campo editável ────────────────────────────────────────────────────────────
function EditField({
  value, onChange, editing, className, style, placeholder,
}: {
  value: string; onChange: (v: string) => void; editing: boolean
  className?: string; style?: React.CSSProperties; placeholder?: string
}) {
  if (!editing) return <span className={className} style={style}>{value}</span>
  return (
    <input type="text" value={value} onChange={e => onChange(e.target.value)}
      placeholder={placeholder} className={className}
      style={{ ...style, background: 'transparent', borderBottom: '1.5px dashed #00B4D8', outline: 'none', width: '100%', cursor: 'text' }}
    />
  )
}

// ── Área editável ─────────────────────────────────────────────────────────────
function EditArea({
  value, onChange, editing, className, style, placeholder,
}: {
  value: string; onChange: (v: string) => void; editing: boolean
  className?: string; style?: React.CSSProperties; placeholder?: string
}) {
  if (!editing) return <span className={className} style={style}>{value}</span>
  return (
    <textarea value={value} onChange={e => onChange(e.target.value)}
      placeholder={placeholder} rows={3} className={className}
      style={{ ...style, background: 'transparent', border: '1.5px dashed #00B4D8', borderRadius: 4, outline: 'none', width: '100%', resize: 'vertical', cursor: 'text', padding: '2px 4px', lineHeight: '1.7' }}
    />
  )
}

// ── Componente principal ──────────────────────────────────────────────────────
export default function TestPreview({
  content, contentItemId,
}: {
  content: unknown
  contentItemId?: string
}) {
  const rawTest = content as TestContent
  const [editableTest, setEditableTest] = useState<TestContent>(() => deepClone(rawTest))

  // ── Histórico (desfazer/refazer) ──────────────────────────────────────────
  // Observa editableTest em vez de tocar em cada função de mutação (updateRoot,
  // updateQuestion, deleteQuestion, etc.) — zero risco para a lógica já validada.
  // Debounce de 600ms: escrita contínua conta como UM passo, não um por tecla.
  const historyRef = useRef<TestContent[]>([deepClone(rawTest)])
  const historyIndexRef = useRef(0)
  const isHistoryNavRef = useRef(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  useEffect(() => {
    if (isHistoryNavRef.current) { isHistoryNavRef.current = false; return }
    const timer = setTimeout(() => {
      const truncated = historyRef.current.slice(0, historyIndexRef.current + 1)
      truncated.push(deepClone(editableTest))
      historyRef.current = truncated
      historyIndexRef.current = truncated.length - 1
      setCanUndo(historyIndexRef.current > 0)
      setCanRedo(false)
    }, 600)
    return () => clearTimeout(timer)
  }, [editableTest])

  const handleUndo = useCallback(() => {
    if (historyIndexRef.current <= 0) return
    historyIndexRef.current -= 1
    isHistoryNavRef.current = true
    setEditableTest(deepClone(historyRef.current[historyIndexRef.current]))
    setCanUndo(historyIndexRef.current > 0)
    setCanRedo(true)
    setIsDirty(true); setSaveMsg(null)
  }, [])

  const handleRedo = useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return
    historyIndexRef.current += 1
    isHistoryNavRef.current = true
    setEditableTest(deepClone(historyRef.current[historyIndexRef.current]))
    setCanUndo(true)
    setCanRedo(historyIndexRef.current < historyRef.current.length - 1)
    setIsDirty(true); setSaveMsg(null)
  }, [])

  const [isEditing, setIsEditing] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<'ok' | 'error' | null>(null)
  const [regeneratingIdx, setRegeneratingIdx] = useState<number | null>(null)
  const [regeneratingFigureIdx, setRegeneratingFigureIdx] = useState<number | null>(null)
  const [refreshingCriteriaIdx, setRefreshingCriteriaIdx] = useState<number | null>(null)
  const [splittingIdx, setSplittingIdx] = useState<number | null>(null)
  const [splittingTFIdx, setSplittingTFIdx] = useState<number | null>(null)
  const [showSchoolModal, setShowSchoolModal] = useState(false)
  const [showLauncher, setShowLauncher] = useState(false)
  const [showStaleGuard, setShowStaleGuard] = useState(false)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [addMenuGi, setAddMenuGi] = useState<number | null>(null)
  const [showDifferentiation, setShowDifferentiation] = useState(false)
  const [imageStudioFor, setImageStudioFor] = useState<{ gi: number; qi: number } | null>(null)
  const [bankPickerGi, setBankPickerGi] = useState<number | null>(null)
  const [importPickerGi, setImportPickerGi] = useState<number | null>(null)
  const [printMode, setPrintMode] = useState<'student' | 'teacher'>('student')
  const { profile, saveProfile, hasProfile } = useSchoolProfile()

  function handlePrint(mode: 'student' | 'teacher') {
    setPrintMode(mode)
    setTimeout(() => {
      window.onafterprint = () => {
        setPrintMode('student')
        window.onafterprint = null
      }
      window.print()
    }, 50)
  }

  const markDirty = useCallback(() => { setIsDirty(true); setSaveMsg(null) }, [])

  const updateRoot = useCallback(<K extends keyof TestContent>(key: K, val: TestContent[K]) => {
    setEditableTest(t => ({ ...t, [key]: val })); markDirty()
  }, [markDirty])
  const updateGroup = useCallback((gi: number, key: keyof TestGroup, val: unknown) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      ;(groups[gi] as unknown as Record<string, unknown>)[key as string] = val
      return { ...t, groups }
    }); markDirty()
  }, [markDirty])
  const updateQuestion = useCallback((gi: number, qi: number, key: keyof Question, val: unknown) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const target = groups[gi].questions[qi] as unknown as Record<string, unknown>
      target[key as string] = val
      // Corrigenda: editar enunciado/resposta/cotação pode invalidar os critérios →
      // marca como desactualizada. Editar os próprios critérios à mão limpa a marca.
      if (key === 'text' || key === 'correctAnswer') target._criteriaStale = true
      else if (key === 'markScheme') target._criteriaStale = false
      else if (key === 'points') {
        // (A) Reescala determinística das parcelas para a nova cotação (sem IA): os
        // pontos ficam logo divididos pelo novo total no markScheme guardado.
        target.markScheme = fixMarkSchemeSum(target.markScheme as string | undefined, Number(val) || 0) ?? target.markScheme
        // (B) Oferece o re-raciocínio opcional dos critérios (↻ Actualizar critérios).
        target._criteriaStale = true
      }
      return { ...t, groups }
    }); markDirty()
  }, [markDirty])
  // V/F com várias afirmações: ao editar as afirmações, mantém o gabarito-espelho
  // (correctAnswer "1-V,2-F,…") e a cotação total da questão em sincronia.
  const updateStatements = useCallback((gi: number, qi: number, sts: Array<{ key: string; text: string; answer: 'V' | 'F'; points: number }>) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const tq = groups[gi].questions[qi] as unknown as Record<string, unknown>
      tq.statements = sts
      tq.correctAnswer = sts.map(s => `${s.key}-${s.answer}`).join(',')
      tq.points = sts.reduce((a, s) => a + (Number(s.points) || 0), 0)
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      return { ...t, groups, totalPoints: groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0) }
    }); markDirty()
  }, [markDirty])
  const updateGrid = useCallback((gi: number, qi: number, grid: NonNullable<Question['grid']>) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const tq = groups[gi].questions[qi] as unknown as Record<string, unknown>
      tq.grid = grid
      // Gabarito-espelho em correctAnswer (coerência com os outros tipos; a correcção lê grid.correct)
      tq.correctAnswer = (grid.correct ?? []).join(',')
      return { ...t, groups }
    }); markDirty()
  }, [markDirty])
  const updateOption = useCallback((gi: number, qi: number, oi: number, val: string) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const opts = [...(groups[gi].questions[qi].options ?? [])]
      opts[oi] = val
      groups[gi].questions[qi].options = opts
      // Alterar uma opção pode mudar qual é a correcta → corrigenda desactualizada.
      ;(groups[gi].questions[qi] as unknown as Record<string, unknown>)._criteriaStale = true
      return { ...t, groups }
    }); markDirty()
  }, [markDirty])
  const recalcPoints = useCallback((gi: number) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
  }, [markDirty])

  const deleteQuestion = useCallback((gi: number, qi: number) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      groups[gi].questions.splice(qi, 1)
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
  }, [markDirty])

  // Adiciona uma questão (do tipo escolhido) e devolve a sua posição no grupo,
  // para que quem chama possa logo pedir a geração por IA nessa posição.
  const addQuestion = useCallback((gi: number, type: string = 'short_answer'): number => {
    const qi = (editableTest.groups ?? [])[gi]?.questions.length ?? 0
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const maxIdx = groups.flatMap(g => g.questions).reduce((m, q) => Math.max(m, q.index ?? 0), 0)
      const base: Question = {
        index: maxIdx + 1,
        type,
        text: 'Nova questão — edita o enunciado ou gera com IA.',
        correctAnswer: '',
        points: 5,
        markScheme: '',
      }
      if (type === 'multiple_choice') base.options = ['A) ', 'B) ', 'C) ', 'D) ']
      if (type === 'matching') {
        base.text = 'Associa cada item da Coluna A à Coluna B.'
        base.match = {
          left: [{ key: '1', text: '' }, { key: '2', text: '' }, { key: '3', text: '' }],
          right: [{ key: 'a', text: '' }, { key: 'b', text: '' }, { key: 'c', text: '' }],
        }
        base.correctAnswer = '1-a,2-b,3-c'
        base.markScheme = 'Associação objectiva — cada par correcto vale a sua parte da cotação (crédito parcial).'
      }
      if (type === 'image_label') {
        base.text = 'Legenda a figura: identifica cada número.'
        base.image = { src: '', markers: [], mode: 'select' }
        base.correctAnswer = ''
        base.markScheme = 'Legendagem objectiva — cada legenda correcta vale a sua parte da cotação (crédito parcial).'
      }
      if (type === 'grid') {
        base.text = 'Completa a tabela, assinalando com X as células correctas.'
        base.grid = { rows: ['Linha 1', 'Linha 2'], columns: ['Coluna 1', 'Coluna 2', 'Coluna 3'], mode: 'cell', correct: [] }
        base.correctAnswer = ''
        base.markScheme = 'Grelha objectiva — cada célula correcta vale a sua parte da cotação (crédito parcial).'
      }
      groups[gi].questions.push(base)
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
    return qi
  }, [editableTest, markDirty])

  // Duplicar uma questão: cópia exacta (enunciado, opções, corrigenda, figura,
  // ilustração…) com NOVO index único, inserida logo a seguir, no mesmo grupo. Limpa
  // o _bankId (é uma cópia, não a mesma questão do banco). Recalcula as cotações.
  const duplicateQuestion = useCallback((gi: number, qi: number) => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const src = groups[gi]?.questions[qi]
      if (!src) return t
      const maxIdx = groups.flatMap(g => g.questions).reduce((m, q) => Math.max(m, q.index ?? 0), 0)
      const copy = { ...src, index: maxIdx + 1 } as Question & Record<string, unknown>
      delete copy._bankId
      delete copy._criteriaStale
      groups[gi].questions.splice(qi + 1, 0, copy)
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
  }, [markDirty])

  // Inserir questões vindas do banco (selector "Adicionar do banco"). Aditivo: cada
  // uma recebe um index global novo e único, entra no fim do grupo, e as cotações são
  // recalculadas. Não toca em nada do que já lá está. As questões já chegam no formato
  // de exame (via bankToExamQuestion), com _bankId para rastreio e feedback 👍/👎.
  const insertBankQuestions = useCallback((gi: number, incoming: Array<Record<string, unknown>>) => {
    if (!incoming.length) return
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      if (!groups[gi]) return t
      let maxIdx = groups.flatMap(g => g.questions).reduce((m, q) => Math.max(m, q.index ?? 0), 0)
      for (const inc of incoming) {
        groups[gi].questions.push({ ...(inc as unknown as Question), index: ++maxIdx })
      }
      groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
  }, [markDirty])

  // Mover uma questão (−1 = para cima, +1 = para baixo). Dentro do grupo troca com
  // a vizinha; na fronteira do grupo passa para o fim do grupo anterior ou o início
  // do seguinte. Move o objecto inteiro (enunciado, opções, corrigenda, figura,
  // _bankId — tudo viaja junto). Recalcula as cotações de cada grupo (os pontos vão
  // com a questão), renumera o index global (coerente com exame/correcção, que
  // indexam por q.index) e remove grupos que fiquem vazios.
  const moveQuestion = useCallback((gi: number, qi: number, dir: -1 | 1) => {
    setEditableTest(t => {
      let groups = deepClone(t.groups ?? [])
      const qs = groups[gi]?.questions
      if (!qs) return t
      const ni = qi + dir
      if (ni >= 0 && ni < qs.length) {
        ;[qs[qi], qs[ni]] = [qs[ni], qs[qi]]           // dentro do grupo
      } else if (dir === -1 && gi > 0) {
        const [moved] = qs.splice(qi, 1)                // para o fim do grupo anterior
        groups[gi - 1].questions.push(moved)
      } else if (dir === 1 && gi < groups.length - 1) {
        const [moved] = qs.splice(qi, 1)                // para o início do grupo seguinte
        groups[gi + 1].questions.unshift(moved)
      } else {
        return t                                        // já na ponta do teste
      }
      // Remove grupos esvaziados (mantém sempre pelo menos um grupo).
      const pruned = groups.filter(g => g.questions.length > 0)
      if (pruned.length > 0) groups = pruned
      // Renumera index global + recalcula cotações por grupo.
      let n = 1
      for (const g of groups) {
        for (const q of g.questions) q.index = n++
        g.totalPoints = g.questions.reduce((s, q) => s + (q.points ?? 0), 0)
      }
      const total = groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0)
      return { ...t, groups, totalPoints: total }
    }); markDirty()
  }, [markDirty])

  // Redistribui proporcionalmente os pontos de todas as questões para somar 100
  // (inteiros; sobra/défice no mais pesado). Útil após acrescentar/retirar questões.
  const normalizeTo100 = useCallback(() => {
    setEditableTest(t => {
      const groups = deepClone(t.groups ?? [])
      const all = groups.flatMap(g => g.questions)
      const sum = all.reduce((s, q) => s + (q.points ?? 0), 0)
      if (!all.length || sum <= 0) return t
      let acc = 0
      for (const q of all) { q.points = Math.max(1, Math.round((q.points ?? 0) / sum * 100)); acc += q.points }
      const heaviest = all.reduce((m, q) => (q.points ?? 0) > (m.points ?? 0) ? q : m, all[0])
      if (heaviest) heaviest.points = Math.max(1, (heaviest.points ?? 0) + (100 - acc))
      // (A) Reescala as parcelas de cada markScheme para a nova cotação (determinístico,
      // sem IA). Operação em bloco → não marca critérios como desactualizados (sem ruído).
      for (const q of all) q.markScheme = fixMarkSchemeSum(q.markScheme, q.points ?? 0) ?? q.markScheme
      for (const g of groups) g.totalPoints = g.questions.reduce((s, q) => s + (q.points ?? 0), 0)
      return { ...t, groups, totalPoints: 100 }
    }); markDirty()
  }, [markDirty])

  const handleSaveEdits = useCallback(async () => {
    if (!contentItemId || isSaving) return
    setIsSaving(true); setSaveMsg(null)
    try {
      const res = await fetch(`/api/content/${contentItemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: editableTest }),
      })
      if (!res.ok) throw new Error()
      setIsDirty(false); setSaveMsg('ok')
      setTimeout(() => setSaveMsg(null), 3000)
    } catch {
      setSaveMsg('error')
    } finally {
      setIsSaving(false)
    }
  }, [contentItemId, editableTest, isSaving])

  // ── Gravação automática ────────────────────────────────────────────────────
  // Resolve o problema de o professor fechar o teste sem se lembrar de gravar —
  // 3s depois da última alteração, grava sozinho. Reaproveita handleSaveEdits,
  // zero lógica de gravação nova.
  useEffect(() => {
    if (!isDirty || !contentItemId) return
    const timer = setTimeout(() => { handleSaveEdits() }, 3000)
    return () => clearTimeout(timer)
  }, [isDirty, editableTest, contentItemId, handleSaveEdits])

  // Questões com corrigenda potencialmente desactualizada (editadas sem actualizar critérios).
  const staleRefs = useCallback(() => {
    const refs: Array<{ gi: number; qi: number }> = []
    ;(editableTest.groups ?? []).forEach((g, gi) =>
      g.questions.forEach((q, qi) => { if (q._criteriaStale) refs.push({ gi, qi }) }))
    return refs
  }, [editableTest])

  const handleLaunch = useCallback(async () => {
    if (isDirty && contentItemId) await handleSaveEdits()
    // Rede de segurança: não lançar às cegas com corrigendas por actualizar.
    if (staleRefs().length > 0) { setShowStaleGuard(true); return }
    setShowLauncher(true)
  }, [isDirty, contentItemId, handleSaveEdits, staleRefs])

  const handleRegenerate = useCallback(async (gi: number, qi: number) => {
    const globalIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setRegeneratingIdx(globalIdx)
    try {
      const allTexts = (editableTest.groups ?? [])
        .flatMap(g => g.questions)
        .map(q => q.text)
      const q = (editableTest.groups ?? [])[gi].questions[qi]
      const res = await fetch('/api/ai/generate-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:      editableTest.subject,
          yearLevel:    editableTest.yearLevel,
          topic:        editableTest.topic,
          questionType: q.type,
          points:       q.points,
          existingTexts: allTexts,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.question) return
      const newQ = { ...q, ...data.question, index: q.index, _bankId: undefined }
      setEditableTest(t => {
        const groups = deepClone(t.groups ?? [])
        groups[gi].questions[qi] = newQ
        return { ...t, groups }
      })
      markDirty()
    } finally {
      setRegeneratingIdx(null)
    }
  }, [editableTest, markDirty])

  // Gera uma questão NOVA (do tipo dado) directamente numa posição do grupo —
  // sobre o tema do teste, evitando repetir as questões já presentes. Não depende
  // de ler a questão do estado (pode ter acabado de ser adicionada).
  const generateNewInto = useCallback(async (gi: number, qi: number, type: string, points: number) => {
    const gIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setRegeneratingIdx(gIdx)
    try {
      const allTexts = (editableTest.groups ?? []).flatMap(g => g.questions).map(q => q.text)
      const res = await fetch('/api/ai/generate-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:      editableTest.subject,
          yearLevel:    editableTest.yearLevel,
          topic:        editableTest.topic,
          questionType: type,
          points,
          existingTexts: allTexts,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.question) {
        // Falhou a geração: não deixar um esqueleto mudo — dá uma pista clara,
        // mas só se o professor ainda não editou o enunciado de origem.
        setEditableTest(t => {
          const groups = deepClone(t.groups ?? [])
          const cur = groups[gi]?.questions[qi] as unknown as Record<string, unknown> | undefined
          if (cur && typeof cur.text === 'string' && cur.text.startsWith('Nova questão')) {
            cur.text = 'Não foi possível gerar agora — carrega em 🔄 Alternativa para tentar de novo, ou escreve o enunciado.'
          }
          return { ...t, groups }
        })
        return
      }
      setEditableTest(t => {
        const groups = deepClone(t.groups ?? [])
        const cur = groups[gi]?.questions[qi]
        if (!cur) return t
        groups[gi].questions[qi] = { ...cur, ...data.question, index: cur.index, _bankId: undefined, _criteriaStale: false }
        return { ...t, groups }
      })
      markDirty()
    } finally {
      setRegeneratingIdx(null)
    }
  }, [editableTest, markDirty])

  // Adicionar questão escolhendo o tipo: cria-a e gera logo uma questão real desse
  // tipo. Se a geração falhar, fica o esqueleto editável (nada se perde).
  const handleAddQuestion = useCallback(async (gi: number, type: string) => {
    const qi = addQuestion(gi, type)
    await generateNewInto(gi, qi, type, 5)
  }, [addQuestion, generateNewInto])

  // Actualizar SÓ a corrigenda (resposta + critérios) a partir da questão editada,
  // mantendo o enunciado e as opções do professor intactos. Distinto do "regenerar",
  // que troca a questão toda. Resolve a corrigenda desactualizada após uma edição.
  const handleRefreshCriteria = useCallback(async (gi: number, qi: number) => {
    const globalIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setRefreshingCriteriaIdx(globalIdx)
    try {
      const q = (editableTest.groups ?? [])[gi].questions[qi]
      const res = await fetch('/api/ai/refresh-criteria', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:   editableTest.subject,
          yearLevel: editableTest.yearLevel,
          topic:     editableTest.topic,
          type:      q.type,
          points:    q.points,
          text:      q.text,
          options:   q.options ?? null,
          figure:    q.figure ?? null,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.criteria) return
      setEditableTest(t => {
        const groups = deepClone(t.groups ?? [])
        const tq = groups[gi].questions[qi] as unknown as Record<string, unknown>
        if (data.criteria.markScheme)    tq.markScheme = data.criteria.markScheme
        if (data.criteria.correctAnswer) tq.correctAnswer = data.criteria.correctAnswer
        if (data.criteria.bloomLevel)    tq.bloomLevel = data.criteria.bloomLevel
        tq._criteriaStale = false
        return { ...t, groups }
      })
      markDirty()
    } finally {
      setRefreshingCriteriaIdx(null)
    }
  }, [editableTest, markDirty])

  // Rede de segurança do lançamento: actualiza TODAS as corrigendas pendentes e só
  // depois abre o lançador. Sequencial para não esgotar as quotas de IA de uma vez.
  const handleRefreshAllThenLaunch = useCallback(async () => {
    setRefreshingAll(true)
    try {
      for (const { gi, qi } of staleRefs()) {
        await handleRefreshCriteria(gi, qi)
      }
      if (contentItemId) await handleSaveEdits()
      setShowStaleGuard(false)
      setShowLauncher(true)
    } finally {
      setRefreshingAll(false)
    }
  }, [staleRefs, handleRefreshCriteria, contentItemId, handleSaveEdits])

  // Dividir uma questão de resposta aberta em alíneas a), b), c)… (versão A): mantém
  // o tema, estrutura o enunciado e repõe a corrigenda com cotação parcelar por alínea.
  const handleSplitAlineas = useCallback(async (gi: number, qi: number) => {
    const globalIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setSplittingIdx(globalIdx)
    try {
      const q = (editableTest.groups ?? [])[gi].questions[qi]
      const res = await fetch('/api/ai/split-alineas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:   editableTest.subject,
          yearLevel: editableTest.yearLevel,
          topic:     editableTest.topic,
          type:      q.type,
          points:    q.points,
          text:      q.text,
          figure:    q.figure ?? null,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.question) return
      setEditableTest(t => {
        const groups = deepClone(t.groups ?? [])
        const tq = groups[gi].questions[qi] as unknown as Record<string, unknown>
        tq.text = data.question.text
        if (data.question.markScheme)    tq.markScheme = data.question.markScheme
        if (data.question.correctAnswer) tq.correctAnswer = data.question.correctAnswer
        if (data.question.bloomLevel)    tq.bloomLevel = data.question.bloomLevel
        tq._criteriaStale = false   // enunciado e corrigenda refeitos em conjunto, já coerentes
        return { ...t, groups }
      })
      markDirty()
    } finally {
      setSplittingIdx(null)
    }
  }, [editableTest, markDirty])

  const handleSplitTF = useCallback(async (gi: number, qi: number) => {
    const globalIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setSplittingTFIdx(globalIdx)
    try {
      const q = (editableTest.groups ?? [])[gi].questions[qi]
      const res = await fetch('/api/ai/split-tf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:    editableTest.subject,
          yearLevel:  editableTest.yearLevel,
          topic:      editableTest.topic,
          points:     q.points,
          text:       q.text,
          markScheme: q.markScheme ?? null,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.question || !Array.isArray(data.question.statements)) return
      setEditableTest(t => {
        const groups = deepClone(t.groups ?? [])
        const tq = groups[gi].questions[qi] as unknown as Record<string, unknown>
        // Guarda o original (reversível) antes de reestruturar.
        const hist = Array.isArray(tq._criteriaHistory) ? tq._criteriaHistory as unknown[] : []
        hist.push({ at: new Date().toISOString(), correctAnswer: String(tq.correctAnswer ?? ''), markScheme: tq.markScheme as string | undefined, bloomLevel: tq.bloomLevel as string | undefined, text: String(tq.text ?? '') })
        tq._criteriaHistory = hist
        tq.text = data.question.text
        tq.statements = data.question.statements
        tq.correctAnswer = data.question.correctAnswer
        tq.points = Number(data.question.points) || tq.points
        if (data.question.markScheme) tq.markScheme = data.question.markScheme
        if (data.question.bloomLevel) tq.bloomLevel = data.question.bloomLevel
        tq._criteriaStale = false
        groups[gi].totalPoints = groups[gi].questions.reduce((s, q) => s + (q.points ?? 0), 0)
        return { ...t, groups, totalPoints: groups.reduce((s, g) => s + (g.totalPoints ?? 0), 0) }
      })
      markDirty()
    } finally {
      setSplittingTFIdx(null)
    }
  }, [editableTest, markDirty])

  const handleRegenerateFigure = useCallback(async (gi: number, qi: number) => {
    const globalIdx = (editableTest.groups ?? [])
      .slice(0, gi).flatMap(g => g.questions).length + qi
    setRegeneratingFigureIdx(globalIdx)
    try {
      const q = (editableTest.groups ?? [])[gi].questions[qi]
      const res = await fetch('/api/ai/generate-figure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:      editableTest.subject,
          yearLevel:    editableTest.yearLevel,
          questionText:  q.text,
          correctAnswer: q.correctAnswer ?? null,
          markScheme:    q.markScheme ?? null,
          existingFigure: q.figure ?? null,
        }),
      })
      const data = await res.json()
      if (!res.ok) return
      updateQuestion(gi, qi, 'figure', data.figure ?? null)
    } finally {
      setRegeneratingFigureIdx(null)
    }
  }, [editableTest, updateQuestion])

  const groups = normaliseGroups(editableTest)
  const allQuestions = groups.flatMap(g => g.questions)

  async function handleDocx() {
    await generateTestDocx(editableTest as Parameters<typeof generateTestDocx>[0])
  }

  return (
    <div>
      {showSchoolModal && (
        <SchoolProfileModal current={profile} onSave={saveProfile} onClose={() => setShowSchoolModal(false)} />
      )}
      {showLauncher && contentItemId && (
        <ExamLauncher contentItemId={contentItemId} contentTitle={editableTest.title} onClose={() => setShowLauncher(false)} />
      )}
      {showStaleGuard && (() => {
        const n = staleRefs().length
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: '#0D1B2A90' }}>
            <div className="w-full max-w-md rounded-2xl shadow-2xl p-6 space-y-4" style={{ background: 'white' }}>
              <h3 className="text-lg font-bold flex items-center gap-2" style={{ fontFamily: 'Playfair Display, serif', color: '#0D1B2A' }}>
                ⚠️ Corrigendas por actualizar
              </h3>
              <p className="text-sm" style={{ color: '#374151' }}>
                {n === 1
                  ? 'Há 1 questão que editaste cuja resposta e critérios de correcção podem já não corresponder ao enunciado.'
                  : `Há ${n} questões que editaste cuja resposta e critérios de correcção podem já não corresponder ao enunciado.`}
                {' '}Se lançares assim, a correcção automática pode atribuir notas erradas.
              </p>
              <div className="space-y-2">
                <button onClick={handleRefreshAllThenLaunch} disabled={refreshingAll}
                  className="w-full py-2.5 rounded-xl font-semibold text-white disabled:opacity-50"
                  style={{ background: '#b45309' }}>
                  {refreshingAll ? 'A actualizar corrigendas…' : `↻ Actualizar ${n === 1 ? 'a corrigenda' : 'as corrigendas'} e lançar`}
                </button>
                <button onClick={() => { setShowStaleGuard(false); setShowLauncher(true) }} disabled={refreshingAll}
                  className="w-full py-2 rounded-xl border text-sm font-medium disabled:opacity-50"
                  style={{ borderColor: '#0D1B2A30', color: '#0D1B2A' }}>
                  Lançar mesmo assim
                </button>
                <button onClick={() => setShowStaleGuard(false)} disabled={refreshingAll}
                  className="w-full py-2 text-sm font-medium disabled:opacity-50"
                  style={{ color: '#6B7280' }}>
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )
      })()}
      {imageStudioFor && (() => {
        const { gi, qi } = imageStudioFor
        const q = groups[gi]?.questions[qi]
        if (!q) return null
        return (
          <ImageStudio
            subject={editableTest.subject}
            yearLevel={editableTest.yearLevel}
            topic={editableTest.topic}
            initialDescription={q.text.slice(0, 200)}
            correctAnswer={q.correctAnswer}
            onUse={(dataUrl, credit) => {
              updateQuestion(gi, qi, 'illustration', dataUrl)
              updateQuestion(gi, qi, 'illustrationCredit', credit)
              setImageStudioFor(null)
            }}
            onUseTable={(table) => {
              updateQuestion(gi, qi, 'figure', table)
              setImageStudioFor(null)
            }}
            onClose={() => setImageStudioFor(null)}
          />
        )
      })()}
      {bankPickerGi !== null && (
        <BankPicker
          subject={editableTest.subject}
          yearLevel={editableTest.yearLevel}
          topic={editableTest.topic}
          existingBankIds={allQuestions.map(q => String(q._bankId ?? '')).filter(Boolean)}
          onInsert={(qs) => { insertBankQuestions(bankPickerGi, qs); setBankPickerGi(null) }}
          onClose={() => setBankPickerGi(null)}
        />
      )}
      {importPickerGi !== null && (
        <TestImportPicker
          subject={editableTest.subject}
          yearLevel={editableTest.yearLevel}
          currentContentItemId={contentItemId ?? null}
          onInsert={(qs) => { insertBankQuestions(importPickerGi, qs); setImportPickerGi(null) }}
          onClose={() => setImportPickerGi(null)}
        />
      )}
      {showDifferentiation && contentItemId && (
        <DifferentiationPanel
          contentItemId={contentItemId}
          test={editableTest}
          onClose={() => setShowDifferentiation(false)}
        />
      )}

      {/* ── Badge discreto de nível (só no ecrã do professor — nunca impresso) ── */}
      {editableTest._differentiationLevel && (
        <div className="no-print mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold"
          style={{
            background: `${DIFF_LEVEL_LABEL[editableTest._differentiationLevel].color}15`,
            color: DIFF_LEVEL_LABEL[editableTest._differentiationLevel].color,
            border: `1px solid ${DIFF_LEVEL_LABEL[editableTest._differentiationLevel].color}40`,
          }}>
          🎯 {DIFF_LEVEL_LABEL[editableTest._differentiationLevel].label}
          <span style={{ opacity: 0.7 }}>
            — nível invisível no papel{editableTest._measureType ? `; código "${editableTest._measureType}" impresso no cabeçalho` : ''}
          </span>
        </div>
      )}

      {/* Badge de acessibilidade linguística (só no ecrã do professor — nunca impresso) */}
      {editableTest._accessibilityLevel && (
        <div className="no-print mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold"
          style={{
            background: `${ACCESS_LEVEL_LABEL[editableTest._accessibilityLevel].color}15`,
            color: ACCESS_LEVEL_LABEL[editableTest._accessibilityLevel].color,
            border: `1px solid ${ACCESS_LEVEL_LABEL[editableTest._accessibilityLevel].color}40`,
          }}>
          🗣️ {ACCESS_LEVEL_LABEL[editableTest._accessibilityLevel].label}
          <span style={{ opacity: 0.7 }}>— versão invisível no papel</span>
        </div>
      )}

      {/* ── Aviso de qualidade (modelo fallback) ──────────────────────────── */}
      {editableTest._qualityWarning && editableTest._qualityWarningContext === 'medida_suporte' ? (
        <div className="no-print mb-4 flex items-start gap-3 rounded-xl border-2 px-4 py-3"
          style={{ background: '#fef2f2', borderColor: '#ef4444' }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>🛑</span>
          <div>
            <p className="text-sm font-bold" style={{ color: '#991b1b' }}>
              Atenção: esta ficha de medida de suporte foi gerada por um modelo de IA alternativo
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#b91c1c' }}>
              Os modelos principais estavam temporariamente sobrecarregados. Numa adaptação MU/MS, o rigor da ancoragem à Aprendizagem Essencial é crítico — <strong>revê questão a questão antes de usar isto num PEI ou relatório técnico-pedagógico</strong>. Se tiveres dúvidas, gera novamente mais tarde.
            </p>
          </div>
        </div>
      ) : editableTest._qualityWarning && editableTest._qualityWarningContext === 'diferenciacao' ? (
        <div className="no-print mb-4 flex items-start gap-3 rounded-xl border px-4 py-3"
          style={{ background: '#fffbeb', borderColor: '#f59e0b50' }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>⚠️</span>
          <div>
            <p className="text-sm font-semibold" style={{ color: '#92400e' }}>
              Esta versão diferenciada foi gerada por um modelo de IA alternativo
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#b45309' }}>
              Os modelos principais estavam temporariamente sobrecarregados. Revê se o cabeçalho ficou mesmo idêntico ao original antes de distribuir.
            </p>
          </div>
        </div>
      ) : editableTest._qualityWarning ? (
        <div className="no-print mb-4 flex items-start gap-3 rounded-xl border px-4 py-3"
          style={{ background: '#fffbeb', borderColor: '#f59e0b50' }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>⚠️</span>
          <div>
            <p className="text-sm font-semibold" style={{ color: '#92400e' }}>
              Algumas questões foram geradas por um modelo de IA alternativo
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#b45309' }}>
              Os nossos modelos principais estavam temporariamente sobrecarregados. Revê as questões geradas por IA antes de usar — as questões do banco (assinaladas com ★) têm qualidade verificada.
            </p>
          </div>
        </div>
      ) : null}

      {/* ── Chave pessoal: limite atingido → mudou para a cascade gratuita ─── */}
      {editableTest._personalFallback && (
        <div className="no-print mb-4 flex items-start gap-3 rounded-xl border px-4 py-3"
          style={{ background: '#fffbeb', borderColor: '#f59e0b50' }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>🔑</span>
          <div>
            <p className="text-sm font-semibold" style={{ color: '#92400e' }}>
              A tua chave de IA pessoal atingiu o limite (ou falhou) — mudei para os modelos gratuitos
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#b45309' }}>
              Este teste foi gerado, no todo ou em parte, pela cascade gratuita. Verifica o crédito/limites da tua chave nas Definições e revê as questões antes de usar.
            </p>
          </div>
        </div>
      )}

      {/* ── Chave pessoal usada com sucesso (confirmação discreta) ─────────── */}
      {editableTest._personalModel && !editableTest._personalFallback && (
        <div className="no-print mb-4 flex items-center gap-2 rounded-xl border px-4 py-2"
          style={{ background: '#eff6ff', borderColor: '#3b82f640' }}>
          <span style={{ fontSize: 16 }}>🔑</span>
          <p className="text-xs" style={{ color: '#1e40af' }}>
            Gerado com o teu modelo pessoal (<strong>{editableTest._personalModel}</strong>), à tua conta de API.
          </p>
        </div>
      )}

      {/* ── Barra de acções ────────────────────────────────────────────────── */}
      <div className="no-print mb-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Escola */}
          <button onClick={() => setShowSchoolModal(true)}
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-all"
            style={{
              borderColor: hasProfile ? '#C8A84B50' : '#e2e8f0',
              color: hasProfile ? '#92740a' : '#6B7280',
              background: hasProfile ? '#fefce8' : 'white',
            }}>
            <span style={{ fontSize: 15 }}>🏫</span>
            {hasProfile ? 'Escola configurada' : 'Configurar escola'}
          </button>

          {/* Medida DL 54/2018 — marca discreta impressa no cabeçalho */}
          <div className="flex items-center gap-1 px-1 py-1 rounded-lg border" style={{ borderColor: '#e2e8f0' }}>
            <span className="text-xs px-1.5" style={{ color: '#9CA3AF' }}>Medida:</span>
            {(['none', 'MU', 'MS'] as const).map(opt => (
              <button
                key={opt}
                onClick={() => updateRoot('_measureType', opt === 'none' ? undefined : opt)}
                title={opt === 'none' ? 'Sem marca no cabeçalho' : MEASURE_LABEL[opt]}
                className="px-2 py-1 rounded-md text-xs font-semibold transition-all"
                style={{
                  background: (editableTest._measureType ?? 'none') === opt ? '#0D1B2A' : 'transparent',
                  color: (editableTest._measureType ?? 'none') === opt ? '#F7F3EE' : '#6B7280',
                }}>
                {opt === 'none' ? '—' : opt}
              </button>
            ))}
          </div>

          {/* Editar */}
          <button onClick={() => setIsEditing(e => !e)}
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold border transition-all"
            style={{
              background: isEditing ? '#0D1B2A' : 'white',
              color: isEditing ? '#F7F3EE' : '#0D1B2A',
              borderColor: isEditing ? '#0D1B2A' : '#e2e8f0',
            }}>
            <span style={{ fontSize: 14 }}>{isEditing ? '👁' : '✏️'}</span>
            {isEditing ? 'Pré-visualizar' : 'Editar teste'}
          </button>

          {/* Desfazer / Refazer */}
          {isEditing && (
            <div className="flex items-center gap-1">
              <button onClick={handleUndo} disabled={!canUndo}
                title="Desfazer última alteração"
                className="flex items-center justify-center w-9 h-9 rounded-lg border text-sm disabled:opacity-30 transition-opacity"
                style={{ borderColor: '#e2e8f0', color: '#374151', cursor: canUndo ? 'pointer' : 'default' }}>
                ↩️
              </button>
              <button onClick={handleRedo} disabled={!canRedo}
                title="Refazer alteração"
                className="flex items-center justify-center w-9 h-9 rounded-lg border text-sm disabled:opacity-30 transition-opacity"
                style={{ borderColor: '#e2e8f0', color: '#374151', cursor: canRedo ? 'pointer' : 'default' }}>
                ↪️
              </button>
              <button onClick={normalizeTo100}
                title="Redistribuir os pontos de todas as questões para somar 100"
                className="flex items-center gap-1.5 px-3 h-9 rounded-lg border text-xs font-semibold transition-colors"
                style={{ borderColor: editableTest.totalPoints === 100 ? '#e2e8f0' : '#c8a84b', color: editableTest.totalPoints === 100 ? '#374151' : '#7c5e10', background: editableTest.totalPoints === 100 ? 'white' : '#fffdf5' }}>
                ⚖️ Normalizar a 100{editableTest.totalPoints !== 100 ? ` (${editableTest.totalPoints})` : ''}
              </button>
            </div>
          )}

          {/* Acções principais — à direita */}
          <div className="flex items-center gap-2 ml-auto">
            {/* Guardar edições */}
            {contentItemId && isDirty && (
              <button onClick={handleSaveEdits} disabled={isSaving}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all"
                style={{
                  background: isSaving ? '#e2e8f0' : '#0D1B2A',
                  color: isSaving ? '#9CA3AF' : '#F7F3EE',
                  border: '1px solid transparent',
                  cursor: isSaving ? 'wait' : 'pointer',
                }}>
                <span style={{ fontSize: 14 }}>{isSaving ? '⏳' : '💾'}</span>
                {isSaving ? 'A guardar…' : 'Guardar edições'}
              </button>
            )}
            {saveMsg === 'ok' && (
              <span className="text-xs font-semibold px-2.5 py-1.5 rounded-lg"
                style={{ background: '#dcfce7', color: '#166534' }}>
                ✓ Guardado
              </span>
            )}
            {saveMsg === 'error' && (
              <span className="text-xs font-semibold px-2.5 py-1.5 rounded-lg"
                style={{ background: '#fee2e2', color: '#991b1b' }}>
                ✗ Erro ao guardar
              </span>
            )}
            <button onClick={() => handlePrint('student')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all"
              style={{ background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0' }}
              title="Versão para os alunos — sem respostas">
              <span style={{ fontSize: 14 }}>🖨️</span> Alunos
            </button>
            <button onClick={() => handlePrint('teacher')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all"
              style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #86efac' }}
              title="Versão do professor — com respostas e critérios de cotação">
              <span style={{ fontSize: 14 }}>🔑</span> Professor
            </button>
            <button onClick={handleDocx}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all"
              style={{ background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0' }}>
              <span style={{ fontSize: 14 }}>📄</span> Word
            </button>
            {contentItemId && editableTest._differentiationLevel !== 'A' && editableTest._differentiationLevel !== 'C' && (
              <button onClick={() => setShowDifferentiation(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all"
                style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #6ee7b7' }}
                title="Gerar versões adaptadas (A/C pedagógico, ou MU/MS — medida de suporte DL 54/2018)">
                <span style={{ fontSize: 14 }}>🎯</span> Diferenciação
              </button>
            )}
            {contentItemId && (
              <button onClick={handleLaunch}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold text-white transition-all"
                style={{ background: 'linear-gradient(135deg, #00B4D8, #0096b7)', boxShadow: '0 2px 8px rgba(0,180,216,0.35)' }}>
                <span style={{ fontSize: 14 }}>🚀</span>
                {isDirty ? 'Guardar e Lançar' : 'Lançar Exame'}
              </button>
            )}
          </div>
        </div>

        {/* Avisos */}
        {isEditing && (
          <div className="px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2"
            style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}>
            ✏️ <span><strong>Modo de edição</strong> — clica em qualquer texto ou número para editar · usa 🗑 para apagar questões · usa + para adicionar.</span>
          </div>
        )}
        <div className="px-4 py-2 rounded-lg text-xs flex items-center gap-2"
          style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}>
          ⚠️ Revê sempre o conteúdo gerado por IA antes de distribuir aos alunos
        </div>
      </div>

      {/* ── Painel de distribuição ── */}
      <ScoreBreakdown groups={groups} totalPoints={editableTest.totalPoints} subject={editableTest.subject} />

      {/* ── Documento ──────────────────────────────────────────────────────── */}
      <div
        id="test-document"
        className={`bg-white rounded-2xl overflow-hidden print-area${printMode === 'teacher' ? ' print-teacher' : ''}`}
        style={{ border: '1px solid #e2e8f0', boxShadow: '0 2px 12px rgba(13,27,42,0.08)' }}
      >

        {/* Banda de cor topo */}
        <div style={{ height: 5, background: 'linear-gradient(90deg, #0D1B2A 0%, #0D1B2A 65%, #00B4D8 100%)' }} />

        {/* CABEÇALHO ─────────────────────────────────────────────────────── */}
        <div className="px-10 pt-7 pb-5" style={{ borderBottom: '2px solid #0D1B2A' }}>

          {/* Marca discreta DL 54/2018 — fica no documento impresso (aluno e professor),
              mas só o código (MU/MS) sem palavras, para não chamar a atenção da turma */}
          {editableTest._measureType && (
            <p
              className="text-right mb-1"
              style={{ fontSize: '7.5pt', color: '#9CA3AF', letterSpacing: '0.1em', lineHeight: 1 }}
              title={MEASURE_LABEL[editableTest._measureType]}
            >
              {editableTest._measureType}
            </p>
          )}

          {/* Cabeçalho oficial da escola (imagem), quando configurado */}
          {profile.headerDataUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={profile.headerDataUrl} alt="Cabeçalho da escola" className="w-full object-contain mb-4"
              style={{ printColorAdjust: 'exact', maxHeight: 150 } as React.CSSProperties} />
          )}

          {/* Linha topo: escola + classificação */}
          <div className="flex justify-between items-start mb-5">
            {!profile.headerDataUrl && (
            <div className="flex-1 flex items-start gap-4">
              {profile.logoDataUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={profile.logoDataUrl} alt="Logótipo"
                  className="h-16 w-16 object-contain shrink-0"
                  style={{ printColorAdjust: 'exact' } as React.CSSProperties} />
              )}
              <div>
                {hasProfile ? (
                  <>
                    {profile.agrupamento && (
                      <p className="text-xs font-black uppercase tracking-widest" style={{ color: '#0D1B2A', letterSpacing: '0.1em' }}>
                        {profile.agrupamento}
                      </p>
                    )}
                    {profile.escola && (
                      <p className="text-xs mt-0.5 font-medium" style={{ color: '#374151' }}>{profile.escola}</p>
                    )}
                    {profile.concelho && (
                      <p className="text-xs" style={{ color: '#6B7280' }}>{profile.concelho}</p>
                    )}
                    <div className="h-px w-40 my-1.5" style={{ background: '#0D1B2A25' }} />
                    <p className="text-xs" style={{ color: '#9CA3AF' }}>
                      Ano lectivo {profile.anoLetivo || '2025 / 2026'}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs uppercase tracking-widest font-black mb-0.5" style={{ color: '#9CA3AF', letterSpacing: '0.1em' }}>
                      Agrupamento de Escolas
                    </p>
                    <div className="h-px w-56 mb-1.5" style={{ background: '#0D1B2A15' }} />
                    <p className="text-xs" style={{ color: '#9CA3AF' }}>Ano lectivo 2025 / 2026</p>
                    <p className="text-xs mt-0.5 no-print" style={{ color: '#00B4D8' }}>
                      ↑ Clica em &quot;Configurar escola&quot; para personalizar
                    </p>
                  </>
                )}
              </div>
            </div>
            )}

            {/* Classificação */}
            <div className="shrink-0 ml-8">
              <div className="border-2 rounded-xl overflow-hidden" style={{ borderColor: '#0D1B2A', width: 110 }}>
                <div className="py-1 text-center" style={{ background: '#0D1B2A' }}>
                  <p className="text-xs font-bold tracking-widest text-white" style={{ fontSize: 9, letterSpacing: '0.12em' }}>
                    CLASSIFICAÇÃO
                  </p>
                </div>
                <div className="py-5 text-center" style={{ background: 'white' }}>
                  <p className="text-xs font-medium" style={{ color: '#0D1B2A' }}>
                    _____ / <strong>{editableTest.totalPoints}</strong>
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Título do teste */}
          <h1 className="text-center mb-1"
            style={{ fontFamily: 'Georgia, serif', color: '#0D1B2A', fontSize: '1.45rem', fontWeight: 800, letterSpacing: '-0.02em' }}>
            <EditField
              value={editableTest.title}
              onChange={v => updateRoot('title', v)}
              editing={isEditing}
              style={{ fontFamily: 'Georgia, serif', fontSize: '1.45rem', fontWeight: 800, color: '#0D1B2A', textAlign: 'center' }}
            />
          </h1>
          <p className="text-center text-sm mb-5" style={{ color: '#6B7280' }}>
            {editableTest.subject} · {editableTest.yearLevel}.º ano
            {editableTest.duration ? ` · ${editableTest.duration} min` : ''}
            {' · '}{DIFFICULTY_LABEL[editableTest.difficulty] ?? editableTest.difficulty}
            {' · '}
            {isEditing ? (
              <>
                <input type="number" min={0} max={999} value={editableTest.totalPoints}
                  onChange={e => updateRoot('totalPoints', Number(e.target.value))}
                  style={{ width: 48, borderBottom: '1.5px dashed #00B4D8', background: 'transparent', outline: 'none', textAlign: 'center' }}
                /> pontos
              </>
            ) : `${editableTest.totalPoints} pontos`}
          </p>

          {/* Dados do aluno */}
          <div className="grid grid-cols-12 gap-x-5 gap-y-4">
            {[
              { label: 'Nome completo do aluno', cols: 'col-span-7' },
              { label: 'N.º', cols: 'col-span-2' },
              { label: 'Turma', cols: 'col-span-3' },
              { label: 'Data', cols: 'col-span-3' },
              { label: 'Professor(a)', cols: 'col-span-5' },
              { label: 'Enc. de Educação', cols: 'col-span-4' },
            ].map(f => (
              <div key={f.label} className={f.cols}>
                <p className="text-xs font-semibold mb-1.5 uppercase tracking-wide" style={{ color: '#9CA3AF', fontSize: '9px', letterSpacing: '0.08em' }}>
                  {f.label}
                </p>
                <div className="h-7 border-b-2" style={{ borderColor: '#0D1B2A60' }} />
              </div>
            ))}
          </div>

          {/* Instruções */}
          {(editableTest.instructions || isEditing) && (
            <div className="mt-5 px-4 py-3 rounded-xl text-xs leading-relaxed"
              style={{ background: '#F7F3EE', color: '#374151', border: '1px solid #0D1B2A12' }}>
              <span className="font-bold uppercase tracking-wide" style={{ color: '#0D1B2A', fontSize: 10, letterSpacing: '0.08em' }}>
                Instruções:{' '}
              </span>
              <EditArea
                value={editableTest.instructions ?? ''}
                onChange={v => updateRoot('instructions', v)}
                editing={isEditing}
                placeholder="Escreve as instruções do teste..."
                style={{ fontSize: '0.75rem', color: '#374151', display: 'inline' }}
              />
            </div>
          )}
        </div>

        {/* GRUPOS ─────────────────────────────────────────────────────────── */}
        <div className="px-10 py-7 space-y-10">
          {groups.map((group, gi) => (
            <div key={gi} className="group-block">

              {/* Cabeçalho do grupo */}
              {group.label && (
                <div className="mb-6">
                  <div className="flex items-baseline justify-between py-2.5"
                    style={{ borderTop: '2px solid #0D1B2A', borderBottom: '1px solid #0D1B2A20' }}>
                    <div className="flex items-baseline gap-3">
                      {/* Dot decorativo colorido */}
                      <span className="no-print inline-block w-2 h-2 rounded-full shrink-0 translate-y-[-1px]"
                        style={{ background: GROUP_COLORS[gi % GROUP_COLORS.length] }} />
                      <h2 className="font-black" style={{ fontFamily: 'Georgia, serif', color: '#0D1B2A', fontSize: '0.95rem', letterSpacing: '-0.01em' }}>
                        <EditField
                          value={group.label}
                          onChange={v => updateGroup(gi, 'label', v)}
                          editing={isEditing}
                          style={{ fontFamily: 'Georgia, serif', fontWeight: 900, color: '#0D1B2A', fontSize: '0.95rem' }}
                        />
                      </h2>
                      {group.description && (
                        <p className="text-xs italic ml-1" style={{ color: '#6B7280' }}>
                          <EditField
                            value={group.description}
                            onChange={v => updateGroup(gi, 'description', v)}
                            editing={isEditing}
                            style={{ color: '#6B7280', fontSize: '0.75rem' }}
                          />
                        </p>
                      )}
                    </div>
                    {group.totalPoints != null && (
                      <span className="text-sm font-black ml-4 shrink-0 tabular-nums" style={{ color: '#0D1B2A' }}>
                        {group.totalPoints} pontos
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Questões */}
              <div className="space-y-8">
                {group.questions.map((q, qi) => {
                  const gIdx = groups.slice(0, gi).flatMap(g => g.questions).length + qi
                  return (
                    <QuestionBlock
                      key={qi}
                      q={q}
                      globalIndex={allQuestions.indexOf(q) + 1}
                      editing={isEditing}
                      onChangeText={v => updateQuestion(gi, qi, 'text', v)}
                      onChangeAnswer={v => updateQuestion(gi, qi, 'correctAnswer', v)}
                      onChangePoints={v => { updateQuestion(gi, qi, 'points', v); recalcPoints(gi) }}
                      onChangeMarkScheme={v => updateQuestion(gi, qi, 'markScheme', v)}
                      onChangeOption={(oi, v) => updateOption(gi, qi, oi, v)}
                      onChangeMatch={(m, ca) => { updateQuestion(gi, qi, 'match', m); if (ca !== undefined) updateQuestion(gi, qi, 'correctAnswer', ca) }}
                      onChangeImage={(im, ca) => { updateQuestion(gi, qi, 'image', im); if (ca !== undefined) updateQuestion(gi, qi, 'correctAnswer', ca) }}
                      onChangeStatements={sts => updateStatements(gi, qi, sts)}
                      onChangeGrid={grid => updateGrid(gi, qi, grid)}
                      onChangeCalculator={(v: boolean) => updateQuestion(gi, qi, 'allowCalculator' as keyof Question, v)}
                      onDuplicate={() => duplicateQuestion(gi, qi)}
                      onDelete={group.questions.length > 1 ? () => deleteQuestion(gi, qi) : undefined}
                      onMoveUp={(qi > 0 || gi > 0) ? () => moveQuestion(gi, qi, -1) : undefined}
                      onMoveDown={(qi < group.questions.length - 1 || gi < groups.length - 1) ? () => moveQuestion(gi, qi, 1) : undefined}
                      onRegenerate={() => handleRegenerate(gi, qi)}
                      isRegenerating={regeneratingIdx === gIdx}
                      onRefreshCriteria={() => handleRefreshCriteria(gi, qi)}
                      isRefreshingCriteria={refreshingCriteriaIdx === gIdx}
                      onIllustrate={() => setImageStudioFor({ gi, qi })}
                      onUploadImage={(dataUrl: string) => {
                        updateQuestion(gi, qi, 'illustration', dataUrl)
                        updateQuestion(gi, qi, 'illustrationCredit', undefined)   // imagem própria/copiada — sem atribuição obrigatória
                      }}
                      onRemoveIllustration={() => {
                        updateQuestion(gi, qi, 'illustration', undefined)
                        updateQuestion(gi, qi, 'illustrationCredit', undefined)
                      }}
                      onRegenerateFigure={() => handleRegenerateFigure(gi, qi)}
                      isRegeneratingFigure={regeneratingFigureIdx === gIdx}
                      onSplitAlineas={() => handleSplitAlineas(gi, qi)}
                      isSplitting={splittingIdx === gIdx}
                      onSplitTF={() => handleSplitTF(gi, qi)}
                      isSplittingTF={splittingTFIdx === gIdx}
                    />
                  )
                })}
              </div>

              {/* Adicionar questão — escolhe o tipo a gerar (ou em branco) */}
              {isEditing && (
                addMenuGi === gi ? (
                  <div className="no-print mt-4 p-3 rounded-xl border-2 border-dashed" style={{ borderColor: '#00B4D850', background: '#f8fdff' }}>
                    <p className="text-xs font-semibold mb-2" style={{ color: '#0D1B2A' }}>
                      Que tipo de questão gerar no {group.label}?
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(['multiple_choice', 'true_false', 'short_answer', 'long_answer', 'fill_blank'] as const).map(type => (
                        <button key={type}
                          onClick={() => { setAddMenuGi(null); handleAddQuestion(gi, type) }}
                          className="text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                          style={{ borderColor: '#00B4D850', color: '#0369a1', background: '#e0f7fc' }}>
                          {TYPE_LABEL[type]}
                        </button>
                      ))}
                      <button
                        onClick={() => { setAddMenuGi(null); addQuestion(gi, 'matching') }}
                        title="Questão de associação (Coluna A ↔ Coluna B) — preenches as colunas; correcção automática"
                        className="text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                        style={{ borderColor: '#C8A84B', color: '#92400e', background: '#fdf6e3' }}>
                        🔗 Associação
                      </button>
                      <button
                        onClick={() => { setAddMenuGi(null); addQuestion(gi, 'image_label') }}
                        title="Questão de legendar imagem — carregas a figura, marcas os pontos e defines a legenda de cada um; correcção automática"
                        className="text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                        style={{ borderColor: '#C8A84B', color: '#92400e', background: '#fdf6e3' }}>
                        🖼️ Legendar imagem
                      </button>
                      <button
                        onClick={() => { setAddMenuGi(null); addQuestion(gi, 'grid') }}
                        title="Questão de grelha/tabela — defines linhas e colunas e marcas as células correctas; o aluno assinala com X; correcção automática"
                        className="text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                        style={{ borderColor: '#C8A84B', color: '#92400e', background: '#fdf6e3' }}>
                        ▦ Grelha / tabela
                      </button>
                      <button
                        onClick={() => { setAddMenuGi(null); setBankPickerGi(gi) }}
                        title="Reutilizar questões já geradas (deste e de outros testes) do banco, por afinidade de disciplina, ano e tema"
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors"
                        style={{ borderColor: '#00B4D8', color: '#0369a1', background: '#e0f7fc' }}>
                        📚 Do banco
                      </button>
                      <button
                        onClick={() => { setAddMenuGi(null); setImportPickerGi(gi) }}
                        title="Copiar questões de outro teste teu — cópia completa (associação, legendagem, imagens e ilustrações incluídas)"
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors"
                        style={{ borderColor: '#0D9488', color: '#0f766e', background: '#f0fdfa' }}>
                        📄 De outro teste meu
                      </button>
                      <button
                        onClick={() => { setAddMenuGi(null); addQuestion(gi, 'short_answer') }}
                        className="text-xs px-3 py-1.5 rounded-lg border"
                        style={{ borderColor: '#e2e8f0', color: '#6B7280', background: 'white' }}>
                        Em branco (escrevo eu)
                      </button>
                      <button onClick={() => setAddMenuGi(null)} className="text-xs px-3 py-1.5" style={{ color: '#9CA3AF' }}>
                        Cancelar
                      </button>
                    </div>
                    <p className="text-xs mt-2" style={{ color: '#9CA3AF' }}>
                      A questão gerada usa o tema do teste e evita repetir as já presentes.
                    </p>
                  </div>
                ) : (
                  <button
                    onClick={() => setAddMenuGi(gi)}
                    className="no-print mt-4 w-full py-2.5 rounded-xl text-sm font-semibold border-2 border-dashed transition-all"
                    style={{ borderColor: '#00B4D850', color: '#00B4D8', background: 'transparent' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#e0f7fc' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                  >
                    + Adicionar questão ao {group.label}
                  </button>
                )
              )}
            </div>
          ))}
        </div>

        {/* RODAPÉ ─────────────────────────────────────────────────────────── */}
        <div className="px-10 py-3 flex justify-between items-center"
          style={{ borderTop: '1px solid #0D1B2A10', background: '#fafbfc' }}>
          <span className="text-xs" style={{ color: '#C8A84B', fontWeight: 600, letterSpacing: '0.02em' }}>
            PROF.IA
          </span>
          <span className="text-xs" style={{ color: '#9CA3AF' }}>
            Gerado por IA — rever antes de distribuir · {allQuestions.length} questões · {editableTest.totalPoints} pontos
          </span>
        </div>
      </div>

      {/* ── Indicador flutuante de gravação — sempre visível durante a edição ── */}
      {isEditing && contentItemId && (isDirty || isSaving || saveMsg) && (
        <div className="no-print fixed bottom-5 right-5 z-40 flex items-center gap-2 px-4 py-2.5 rounded-full shadow-lg text-sm font-semibold"
          style={{
            background: saveMsg === 'error' ? '#dc2626' : saveMsg === 'ok' ? '#166534' : isSaving ? '#0D1B2A' : '#92400e',
            color: 'white',
          }}>
          {saveMsg === 'error' ? (
            <>
              <span>✗</span> Erro ao guardar
              <button onClick={handleSaveEdits} className="underline font-bold">tentar de novo</button>
            </>
          ) : saveMsg === 'ok' ? (
            <><span>✓</span> Guardado automaticamente</>
          ) : isSaving ? (
            <><span>⏳</span> A guardar…</>
          ) : (
            <><span>●</span> Alterações por guardar — a gravar em breve…</>
          )}
        </div>
      )}

      {/* Estilos de impressão */}
      <style jsx global>{`
        /* Corrigenda do professor — sempre oculta no ecrã */
        .teacher-key { display: none; }
        /* Associação: caixa para o aluno escrever a letra — só no papel */
        .match-writein { display: none; }
        /* Legendar imagem: linha para o aluno escrever a legenda — só no papel */
        .label-writeline { display: none; }

        @media print {
          /* "body > * { display:none }" não funciona aqui — o Sidebar/Header/main
             estão todos dentro do MESMO <div> topo do layout, não são irmãos de
             #test-document. Escondê-los esconderia o documento também, sem
             nenhuma forma de o "mostrar de novo" via CSS (display:none num
             ancestral não pode ser revertido num descendente). Em vez disso,
             escondem-se especificamente Sidebar/Header (classe no-print neles
             próprios) e o resto do chrome da página (.no-print aqui mesmo). */
          #test-document {
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
          }
          .no-print { display: none !important; }
          .group-block { page-break-inside: avoid; }
          .question-block { page-break-inside: avoid; }
          /* Caixa de escrita da associação (Coluna A) — visível no papel */
          .match-writein {
            display: inline-block !important;
            width: 24pt; height: 15pt;
            border: 1pt solid #0D1B2A; border-radius: 3pt;
            margin-right: 6pt; flex: 0 0 auto; vertical-align: middle;
          }
          /* Linha de escrita da legenda (legendar imagem) — visível no papel */
          .label-writeline {
            display: inline-block !important;
            min-width: 150pt; height: 12pt;
            border-bottom: 1pt solid #0D1B2A;
            margin-left: 6pt; flex: 1 1 auto; vertical-align: bottom;
          }

          /* Versão professor: mostrar corrigenda em cada questão */
          #test-document.print-teacher .teacher-key {
            display: block !important;
          }
          /* Cabeçalho de versão professor no topo */
          #test-document.print-teacher::before {
            content: "VERSÃO PROFESSOR — CORRIGENDA CONFIDENCIAL";
            display: block;
            text-align: center;
            font-size: 9pt;
            font-weight: bold;
            letter-spacing: 0.12em;
            color: #166534;
            background: #dcfce7;
            padding: 4pt 0;
            border-bottom: 1.5pt solid #86efac;
          }

          @page { margin: 2cm 2.5cm; size: A4 portrait; }
        }
      `}</style>
    </div>
  )
}

// ── Botões de feedback 👍/👎 ─────────────────────────────────────────────────
function FeedbackButtons({ questionId }: { questionId: string }) {
  const [vote, setVote] = useState<1 | -1 | null>(null)
  const [loading, setLoading] = useState(false)
  const sentRef = useRef(false)

  async function handleVote(v: 1 | -1) {
    if (loading || sentRef.current) return
    setLoading(true)
    try {
      const res = await fetch('/api/questions/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, vote: v }),
      })
      if (res.ok) {
        setVote(v)
        sentRef.current = true  // só um voto por sessão de visualização
      }
    } catch {
      // silencioso — não interrompe o professor
    } finally {
      setLoading(false)
    }
  }

  return (
    <span className="no-print flex items-center gap-1 ml-auto shrink-0">
      {vote !== null ? (
        <span className="text-xs px-2 py-0.5 rounded-full font-medium"
          style={{ background: vote === 1 ? '#dcfce7' : '#fee2e2', color: vote === 1 ? '#166534' : '#991b1b' }}>
          {vote === 1 ? '👍 Obrigado!' : '👎 Anotado'}
        </span>
      ) : (
        <>
          <button
            onClick={() => handleVote(1)}
            disabled={loading}
            title="Questão de qualidade"
            className="text-sm px-1.5 py-0.5 rounded-md transition-all"
            style={{ background: 'transparent', color: '#6B7280', border: '1px solid transparent',
              cursor: loading ? 'wait' : 'pointer' }}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#dcfce7'; (e.currentTarget as HTMLButtonElement).style.color = '#166534' }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; (e.currentTarget as HTMLButtonElement).style.color = '#6B7280' }}>
            👍
          </button>
          <button
            onClick={() => handleVote(-1)}
            disabled={loading}
            title="Questão com problemas"
            className="text-sm px-1.5 py-0.5 rounded-md transition-all"
            style={{ background: 'transparent', color: '#6B7280', border: '1px solid transparent',
              cursor: loading ? 'wait' : 'pointer' }}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#fee2e2'; (e.currentTarget as HTMLButtonElement).style.color = '#991b1b' }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; (e.currentTarget as HTMLButtonElement).style.color = '#6B7280' }}>
            👎
          </button>
        </>
      )}
    </span>
  )
}

// ── Bloco de uma questão ──────────────────────────────────────────────────────
interface QuestionBlockProps {
  q: Question
  globalIndex: number
  editing: boolean
  onChangeText: (v: string) => void
  onChangeAnswer: (v: string) => void
  onChangePoints: (v: number) => void
  onChangeMarkScheme: (v: string) => void
  onChangeOption: (oi: number, v: string) => void
  onChangeMatch?: (match: Question['match'], correctAnswer?: string) => void
  onChangeImage?: (image: Question['image'], correctAnswer?: string) => void
  onChangeCalculator: (v: boolean) => void
  onDelete?: () => void
  onDuplicate?: () => void
  onMoveUp?: () => void
  onMoveDown?: () => void
  onRegenerate?: () => void
  isRegenerating?: boolean
  onRefreshCriteria?: () => void
  isRefreshingCriteria?: boolean
  onIllustrate?: () => void
  onUploadImage?: (dataUrl: string) => void
  onRemoveIllustration?: () => void
  onRegenerateFigure?: () => void
  isRegeneratingFigure?: boolean
  onSplitAlineas?: () => void
  isSplitting?: boolean
  onChangeStatements?: (sts: Array<{ key: string; text: string; answer: 'V' | 'F'; points: number }>) => void
  onChangeGrid?: (grid: NonNullable<Question['grid']>) => void
  onSplitTF?: () => void
  isSplittingTF?: boolean
}

function QuestionBlock({
  q, globalIndex, editing,
  onChangeText, onChangeAnswer, onChangePoints, onChangeMarkScheme, onChangeOption, onChangeMatch, onChangeImage, onChangeCalculator,
  onDelete, onDuplicate, onMoveUp, onMoveDown, onRegenerate, isRegenerating, onRefreshCriteria, isRefreshingCriteria, onIllustrate, onUploadImage, onRemoveIllustration,
  onRegenerateFigure, isRegeneratingFigure, onSplitAlineas, isSplitting,
  onChangeStatements, onChangeGrid, onSplitTF, isSplittingTF,
}: QuestionBlockProps) {
  const answerLines = ANSWER_LINES[q.type] ?? 0
  const hasStatements = q.type === 'true_false' && (q.statements?.length ?? 0) >= 2
  const isMulti = q.type === 'multiple_choice' || (q.type === 'true_false' && !hasStatements)
  const canSplit = q.type === 'long_answer' || q.type === 'short_answer'
  // Mostra "Dividir em subquestões (V/F)" numa V/F ainda não dividida cujo enunciado
  // (ou critérios) enumere 2+ afirmações — o caso de várias afirmações numa só resposta.
  const canSplitTF = q.type === 'true_false' && !hasStatements && (() => {
    const count = (s: string) => { const set = new Set<string>(); for (const m of String(s ?? '').matchAll(/(?:^|[\s;([])([1-9])[.)]\s/g)) set.add(m[1]); return set.size }
    return count(q.text) >= 2 || count(q.markScheme ?? '') >= 2
  })()

  return (
    <div className="question-block">
      <div className="flex gap-4">

        {/* Número da questão */}
        <span className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-sm font-black mt-0.5"
          style={{ background: '#0D1B2A', color: '#F7F3EE', letterSpacing: '-0.02em', boxShadow: '0 1px 3px rgba(13,27,42,0.25)' }}>
          {globalIndex}
        </span>

        <div className="flex-1">
          {/* Cabeçalho da questão */}
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <span className="text-xs px-2 py-0.5 rounded-md font-medium"
              style={{ background: '#f1f5f9', color: '#64748b' }}>
              {TYPE_LABEL[q.type] ?? q.type}
            </span>
            {q.bloomLevel && (
              <span className="text-xs px-2 py-0.5 rounded-md no-print"
                style={{ background: '#e0f7fc', color: '#0369a1' }}>
                {q.bloomLevel}
              </span>
            )}
            {/* Calculadora */}
            {editing ? (
              <label className="no-print flex items-center gap-1.5 px-2 py-0.5 rounded-md cursor-pointer border"
                style={{
                  borderColor: q.allowCalculator ? '#00B4D8' : '#e2e8f0',
                  background: q.allowCalculator ? '#e0f7fc' : 'transparent',
                  color: q.allowCalculator ? '#0369a1' : '#9CA3AF',
                }}>
                <input type="checkbox" checked={q.allowCalculator ?? false}
                  onChange={e => onChangeCalculator(e.target.checked)}
                  className="w-3 h-3 accent-cyan-500" />
                <span className="text-xs">🧮 calculadora</span>
              </label>
            ) : q.allowCalculator ? (
              <span className="no-print text-xs px-2 py-0.5 rounded-md"
                style={{ background: '#e0f7fc', color: '#0369a1' }}>
                🧮 calculadora
              </span>
            ) : null}

            {/* Pontuação */}
            <span className="text-xs font-black tabular-nums" style={{ color: '#C8A84B' }}>
              {editing ? (
                <span className="flex items-center gap-1">
                  <input type="number" min={0} max={100} value={q.points}
                    onChange={e => onChangePoints(Number(e.target.value))}
                    style={{ width: 40, textAlign: 'center', borderBottom: '1.5px dashed #00B4D8', background: 'transparent', outline: 'none', fontSize: '0.75rem', fontWeight: 900, color: '#C8A84B' }}
                  />
                  <span>pt</span>
                </span>
              ) : (
                <>({q.points} {q.points === 1 ? 'ponto' : 'pontos'})</>
              )}
            </span>

            {/* Acções de edição — só visíveis em modo edição */}
            {editing && (
              <span className="no-print flex items-center gap-1.5 ml-auto">
                {/* Mover questão (altera a ordem) */}
                {(onMoveUp || onMoveDown) && (
                  <span className="flex items-center gap-0.5 mr-1">
                    <button
                      onClick={onMoveUp}
                      disabled={!onMoveUp}
                      title="Mover para cima"
                      className="flex items-center justify-center w-6 h-6 rounded-md text-xs font-bold transition-all disabled:opacity-30"
                      style={{ color: '#0D1B2A', background: 'transparent', border: '1px solid #e2e8f0', cursor: onMoveUp ? 'pointer' : 'not-allowed' }}
                      onMouseEnter={e => { if (onMoveUp) (e.currentTarget as HTMLButtonElement).style.background = '#f1f5f9' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                    >
                      ↑
                    </button>
                    <button
                      onClick={onMoveDown}
                      disabled={!onMoveDown}
                      title="Mover para baixo"
                      className="flex items-center justify-center w-6 h-6 rounded-md text-xs font-bold transition-all disabled:opacity-30"
                      style={{ color: '#0D1B2A', background: 'transparent', border: '1px solid #e2e8f0', cursor: onMoveDown ? 'pointer' : 'not-allowed' }}
                      onMouseEnter={e => { if (onMoveDown) (e.currentTarget as HTMLButtonElement).style.background = '#f1f5f9' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                    >
                      ↓
                    </button>
                  </span>
                )}
                {/* Gerar alternativa */}
                <button
                  onClick={onRegenerate}
                  disabled={isRegenerating}
                  title="Gerar questão alternativa com IA"
                  className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-all"
                  style={{
                    color: isRegenerating ? '#9CA3AF' : '#7c3aed',
                    background: 'transparent',
                    border: `1px solid ${isRegenerating ? '#e2e8f0' : '#ddd6fe'}`,
                    cursor: isRegenerating ? 'wait' : 'pointer',
                  }}
                  onMouseEnter={e => { if (!isRegenerating) (e.currentTarget as HTMLButtonElement).style.background = '#ede9fe' }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                >
                  {isRegenerating ? '⏳' : '🔄'} {isRegenerating ? 'A gerar…' : 'Alternativa'}
                </button>
                {/* Ilustrar */}
                {onIllustrate && (
                  <button
                    onClick={onIllustrate}
                    title="Gerar ilustração de contexto com IA"
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-all"
                    style={{ color: '#7C3AED', background: 'transparent', border: '1px solid #e9d5ff' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#f5f3ff' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                  >
                    🎨 Ilustrar
                  </button>
                )}
                {/* Carregar imagem (upload do dispositivo) */}
                {onUploadImage && (
                  <label
                    title="Carregar uma imagem do teu dispositivo (útil para repor imagens ou copiar de outro teste)"
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold cursor-pointer transition-all"
                    style={{ color: '#0369a1', background: 'transparent', border: '1px solid #bae6fd' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLLabelElement).style.background = '#e0f7fc' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLLabelElement).style.background = 'transparent' }}
                  >
                    ⬆️ Carregar imagem
                    <input
                      type="file" accept="image/*" className="hidden"
                      onChange={async e => {
                        const f = e.target.files?.[0]
                        e.currentTarget.value = ''   // permite recarregar o mesmo ficheiro
                        if (!f) return
                        try { onUploadImage(await fileToImageDataUrl(f)) } catch { /* ignora ficheiro inválido */ }
                      }}
                    />
                  </label>
                )}
                {/* Duplicar */}
                {onDuplicate && (
                  <button
                    onClick={onDuplicate}
                    title="Duplicar esta questão (cópia logo a seguir)"
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-all"
                    style={{ color: '#0D1B2A', background: 'transparent', border: '1px solid #e2e8f0' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#f1f5f9' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                  >
                    ⧉ Duplicar
                  </button>
                )}
                {/* Eliminar */}
                {onDelete && (
                  <button
                    onClick={onDelete}
                    title="Eliminar questão"
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-all"
                    style={{ color: '#ef4444', background: 'transparent', border: '1px solid #fca5a5' }}
                    onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#fee2e2' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
                  >
                    🗑 Eliminar
                  </button>
                )}
              </span>
            )}
            {/* Feedback 👍/👎 — só visível no ecrã, nunca impresso */}
            {q._bankId && !editing && <FeedbackButtons questionId={q._bankId} />}
          </div>

          {/* Enunciado */}
          <div className="mb-3 leading-relaxed" style={{ color: '#0D1B2A', fontSize: '0.9rem', lineHeight: '1.75', fontWeight: 500 }}>
            <EditArea
              value={q.text} onChange={onChangeText} editing={editing}
              style={{ fontSize: '0.9rem', fontWeight: 500, color: '#0D1B2A', lineHeight: '1.75' }}
            />
          </div>

          {/* ── Aviso: questão parece incompleta (não-destrutivo, só no ecrã) ── */}
          {(() => {
            const reason = incompleteReason(q)
            if (!reason) return null
            return (
              <div className="no-print mb-3 flex items-start gap-2 px-3 py-2 rounded-lg"
                style={{ background: '#fffbeb', border: '1px solid #fbbf24' }}>
                <span style={{ fontSize: 14, lineHeight: 1.2 }}>⚠️</span>
                <div className="flex-1">
                  <p className="text-xs font-semibold" style={{ color: '#92400e' }}>Questão possivelmente incompleta</p>
                  <p className="text-xs mt-0.5" style={{ color: '#92400e' }}>{reason}</p>
                  {onRegenerate && (
                    <button onClick={onRegenerate} disabled={isRegenerating}
                      className="mt-1.5 text-xs font-semibold px-2.5 py-1 rounded-md disabled:opacity-50"
                      style={{ background: '#b45309', color: 'white' }}>
                      {isRegenerating ? '⏳ A gerar…' : '🔄 Gerar alternativa'}
                    </button>
                  )}
                </div>
              </div>
            )
          })()}

          {/* Ilustração gerada/pesquisada no Estúdio de Imagens (decorativa, separada do sistema de figuras) */}
          {!!q.illustration && (
            <div className="flex flex-col items-center my-3">
              <div className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={q.illustration} alt="Ilustração" className="rounded-xl max-h-56 object-contain"
                  style={{ border: '1px solid #e2e8f0' }} />
                {editing && onRemoveIllustration && (
                  <button
                    onClick={onRemoveIllustration}
                    title="Remover ilustração"
                    className="no-print absolute top-1 right-1 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold"
                    style={{ background: '#0D1B2Ad0', color: 'white' }}
                  >
                    ✕
                  </button>
                )}
              </div>
              {/* Atribuição obrigatória (Wikimedia Commons) — fica visível na impressão por exigência legal */}
              {q.illustrationCredit && (
                <p className="text-xs mt-1" style={{ color: '#9CA3AF' }}>{q.illustrationCredit}</p>
              )}
            </div>
          )}

          {/* Figura */}
          {!!q.figure && isSupportedFigureType(q.figure) && <MathFigure figure={q.figure} />}
          {!!q.figure && !isSupportedFigureType(q.figure) && (
            <div className="no-print mt-2 px-3 py-2 rounded-lg text-xs flex items-start gap-2"
              style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b' }}>
              <span>⚠️</span>
              <span>
                Esta questão refere uma figura/gráfico que a IA gerou num formato não suportado
                (tipo &quot;{String((q.figure as { type?: unknown })?.type ?? '?')}&quot;) — não vai aparecer no documento.
                Usa 🔄 Regenerar gráfico abaixo, ou edita o enunciado para remover a referência à imagem.
              </span>
            </div>
          )}
          {!!q.figure && editing && onRegenerateFigure && (
            <div className="no-print mt-1.5">
              <button
                onClick={onRegenerateFigure}
                disabled={isRegeneratingFigure}
                title="Gerar uma nova versão deste gráfico/figura com IA"
                className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-all"
                style={{
                  color: isRegeneratingFigure ? '#9CA3AF' : '#0369a1',
                  background: 'transparent',
                  border: `1px solid ${isRegeneratingFigure ? '#e2e8f0' : '#bae6fd'}`,
                  cursor: isRegeneratingFigure ? 'wait' : 'pointer',
                }}
              >
                {isRegeneratingFigure ? '⏳ A regenerar…' : '🔄 Regenerar gráfico'}
              </button>
            </div>
          )}

          {/* ── Escolha múltipla ── */}
          {q.type === 'multiple_choice' && q.options && q.options.length > 0 && (
            <div className="mt-3 space-y-2">
              {q.options.map((opt, j) => {
                const letter = LETTERS[j] ?? String.fromCharCode(65 + j)
                // Remove prefixo de letra se existir (ex: "A. texto" → "texto")
                const optText = editing ? opt : opt.replace(/^[A-E][).]\s*/, '').trim() || opt
                const isCorrect = letter === q.correctAnswer.trim().toUpperCase() ||
                                  opt.trim().charAt(0).toUpperCase() === q.correctAnswer.trim().toUpperCase()
                return (
                  <div key={j} className="flex items-start gap-3">
                    {/* Bolha de resposta */}
                    <span className="shrink-0 mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center text-xs font-bold"
                      style={{ borderColor: '#0D1B2A50', color: '#0D1B2A' }}>
                      {letter}
                    </span>
                    <span className="text-sm flex-1" style={{ color: '#374151', lineHeight: '1.6' }}>
                      {editing ? (
                        <input type="text" value={opt} onChange={e => onChangeOption(j, e.target.value)}
                          style={{ width: '100%', background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.875rem', color: '#374151' }}
                        />
                      ) : optText}
                    </span>
                    {isCorrect && !editing && (
                      <span className="ml-auto no-print text-xs font-bold shrink-0 mt-0.5"
                        style={{ color: '#059669' }}>✓</span>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* ── Verdadeiro / Falso com VÁRIAS afirmações (6.1, 6.2…) ── */}
          {q.type === 'true_false' && hasStatements && (
            <div className="mt-3 space-y-2">
              {q.statements!.map((s, i) => (
                <div key={s.key} className="rounded-lg p-2.5" style={{ border: '1px solid #e2e8f0', background: editing ? '#fafbfc' : 'white' }}>
                  <div className="flex items-start gap-2">
                    <span className="shrink-0 h-6 px-1.5 rounded-md flex items-center justify-center text-xs font-black tabular-nums"
                      style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{globalIndex}.{i + 1}</span>
                    {editing ? (
                      <textarea value={s.text}
                        onChange={e => onChangeStatements?.(q.statements!.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                        rows={2} placeholder="afirmação a classificar"
                        className="flex-1 min-w-0 resize-none"
                        style={{ background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.85rem', color: '#0D1B2A', lineHeight: 1.5 }} />
                    ) : (
                      <span className="flex-1 text-sm" style={{ color: '#0D1B2A', lineHeight: 1.6 }}>{s.text}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-4 mt-2 pl-8">
                    {(['V', 'F'] as const).map(v => {
                      const on = s.answer === v
                      const label = v === 'V' ? 'Verdadeiro' : 'Falso'
                      return editing ? (
                        <button key={v}
                          onClick={() => onChangeStatements?.(q.statements!.map((x, j) => j === i ? { ...x, answer: v } : x))}
                          className="text-xs font-bold px-2.5 py-1 rounded-md border"
                          style={{ borderColor: on ? '#00B4D8' : '#e2e8f0', background: on ? '#e0f7fc' : 'white', color: on ? '#0369a1' : '#9CA3AF' }}>
                          {label}{on ? ' ✓' : ''}
                        </button>
                      ) : (
                        <span key={v} className="flex items-center gap-1.5">
                          <span className="w-4 h-4 rounded-full border-2 shrink-0" style={{ borderColor: '#0D1B2A50' }} />
                          <span className="text-sm font-medium" style={{ color: '#374151' }}>{label}</span>
                          {on && <span className="no-print text-xs font-bold" style={{ color: '#059669' }}>✓</span>}
                        </span>
                      )
                    })}
                    {editing && (
                      <span className="ml-auto flex items-center gap-1 text-xs" style={{ color: '#64748b' }}>
                        <input type="number" min={0} value={s.points}
                          onChange={e => onChangeStatements?.(q.statements!.map((x, j) => j === i ? { ...x, points: Number(e.target.value) || 0 } : x))}
                          className="w-12 text-center rounded-md border px-1 py-0.5 tabular-nums"
                          style={{ borderColor: '#e2e8f0', color: '#C8A84B', fontWeight: 800 }} />
                        pt
                      </span>
                    )}
                  </div>
                </div>
              ))}
              {editing && (
                <div className="flex gap-3 no-print">
                  <button onClick={() => onChangeStatements?.([...q.statements!, { key: String(q.statements!.length + 1), text: '', answer: 'V', points: 1 }])}
                    className="text-xs font-semibold" style={{ color: '#00B4D8' }}>+ afirmação</button>
                  {q.statements!.length > 2 && (
                    <button onClick={() => onChangeStatements?.(q.statements!.slice(0, -1).map((x, j) => ({ ...x, key: String(j + 1) })))}
                      className="text-xs font-semibold" style={{ color: '#ef4444' }}>− afirmação</button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Verdadeiro / Falso (afirmação única) ── */}
          {q.type === 'true_false' && !hasStatements && (
            <div className="mt-3 flex gap-8">
              {['Verdadeiro', 'Falso'].map(opt => {
                const val = opt.charAt(0)
                const isCorrect = val === q.correctAnswer.trim().toUpperCase() ||
                  opt.toUpperCase() === q.correctAnswer.trim().toUpperCase() ||
                  (opt === 'Verdadeiro' && ['V', 'VERDADEIRO', 'TRUE', 'T'].includes(q.correctAnswer.trim().toUpperCase())) ||
                  (opt === 'Falso' && ['F', 'FALSO', 'FALSE'].includes(q.correctAnswer.trim().toUpperCase()))
                return (
                  <div key={opt} className="flex items-center gap-2.5">
                    <span className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
                      style={{ borderColor: '#0D1B2A50' }} />
                    <span className="text-sm font-medium" style={{ color: '#374151' }}>{opt}</span>
                    {isCorrect && !editing && (
                      <span className="no-print text-xs font-bold" style={{ color: '#059669' }}>✓</span>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* ── Associação / correspondência (Coluna A ↔ Coluna B) ── */}
          {q.type === 'matching' && q.match && (() => {
            const correctMap: Record<string, string> = {}
            for (const tok of String(q.correctAnswer).split(/[,;\n]+/)) {
              const m = tok.trim().match(/^([^-\s]+)\s*-\s*(.+)$/)
              if (m) correctMap[m[1].toLowerCase()] = m[2].toLowerCase()
            }
            const mt = q.match
            return (
              <div className="mt-3">
                <div className="grid grid-cols-2 gap-4">
                  {/* Coluna A */}
                  <div>
                    <p className="text-xs font-black mb-1.5" style={{ color: '#64748b' }}>Coluna A</p>
                    <div className="space-y-1.5">
                      {mt.left.map((l, li) => (
                        <div key={li} className="flex items-start gap-2">
                          <span className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-black" style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{l.key}</span>
                          {!editing && <span className="match-writein" aria-hidden="true" />}
                          {editing ? (
                            <input value={l.text} onChange={e => onChangeMatch?.({ left: mt.left.map((x, i) => i === li ? { ...x, text: e.target.value } : x), right: mt.right })}
                              placeholder="item da Coluna A"
                              style={{ flex: 1, background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.85rem', color: '#0D1B2A' }} />
                          ) : <span className="text-sm flex-1" style={{ color: '#0D1B2A' }}>{l.text}</span>}
                          {!editing && (
                            <span className="shrink-0 text-xs font-bold no-print" style={{ color: '#059669' }}>→ {(correctMap[String(l.key).toLowerCase()] ?? '?').toUpperCase()}</span>
                          )}
                        </div>
                      ))}
                    </div>
                    {editing && (
                      <div className="flex gap-3 mt-1.5">
                        <button onClick={() => onChangeMatch?.({ left: [...mt.left, { key: String(mt.left.length + 1), text: '' }], right: mt.right })} className="text-xs font-semibold" style={{ color: '#00B4D8' }}>+ linha</button>
                        {mt.left.length > 1 && <button onClick={() => onChangeMatch?.({ left: mt.left.slice(0, -1), right: mt.right })} className="text-xs font-semibold" style={{ color: '#ef4444' }}>− linha</button>}
                      </div>
                    )}
                  </div>
                  {/* Coluna B */}
                  <div>
                    <p className="text-xs font-black mb-1.5" style={{ color: '#64748b' }}>Coluna B</p>
                    <div className="space-y-1.5">
                      {mt.right.map((r, ri) => (
                        <div key={ri} className="flex items-start gap-2">
                          <span className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-black" style={{ background: '#00B4D8', color: 'white' }}>{r.key}</span>
                          {editing ? (
                            <input value={r.text} onChange={e => onChangeMatch?.({ left: mt.left, right: mt.right.map((x, i) => i === ri ? { ...x, text: e.target.value } : x) })}
                              placeholder="item da Coluna B"
                              style={{ flex: 1, background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.85rem', color: '#0D1B2A' }} />
                          ) : <span className="text-sm flex-1" style={{ color: '#0D1B2A' }}>{r.text}</span>}
                        </div>
                      ))}
                    </div>
                    {editing && (
                      <div className="flex gap-3 mt-1.5">
                        <button onClick={() => onChangeMatch?.({ left: mt.left, right: [...mt.right, { key: String.fromCharCode(97 + mt.right.length), text: '' }] })} className="text-xs font-semibold" style={{ color: '#00B4D8' }}>+ linha</button>
                        {mt.right.length > 1 && <button onClick={() => onChangeMatch?.({ left: mt.left, right: mt.right.slice(0, -1) })} className="text-xs font-semibold" style={{ color: '#ef4444' }}>− linha</button>}
                      </div>
                    )}
                  </div>
                </div>
                {editing && (
                  <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold" style={{ color: '#059669' }}>Associação correcta:</span>
                    <input value={q.correctAnswer} onChange={e => onChangeMatch?.(mt, e.target.value)} placeholder="1-c,2-a,3-b,4-d"
                      style={{ minWidth: 160, background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.75rem', fontWeight: 700, color: '#059669' }} />
                    <span className="text-xs" style={{ color: '#9CA3AF' }}>(formato: 1-c,2-a,…)</span>
                  </div>
                )}
              </div>
            )
          })()}

          {/* ── Legendar imagem (upload + marcadores + associar/escrever) ── */}
          {q.type === 'image_label' && (() => {
            const img = q.image ?? { src: '', markers: [], mode: 'select' as const }
            const markers = img.markers ?? []
            const mode = img.mode ?? 'select'
            type Mk = { key: string; x: number; y: number; label: string }
            const syncCA = (ms: Mk[]) => ms.map(m => `${m.key}: ${m.label}`).join('\n')
            const renumber = (ms: Mk[]): Mk[] => ms.map((m, i) => ({ ...m, key: String(i + 1) }))
            const setImg = (next: NonNullable<Question['image']>, ca?: string) => onChangeImage?.(next, ca)
            return (
              <div className="mt-3 space-y-3">
                {/* Modo (só edição) */}
                {editing && (
                  <div className="flex items-center gap-2 flex-wrap no-print">
                    <span className="text-xs font-bold" style={{ color: '#64748b' }}>Como responde o aluno:</span>
                    {(['select', 'write'] as const).map(m => (
                      <button key={m} onClick={() => setImg({ ...img, mode: m })}
                        className="text-xs font-semibold px-2.5 py-1 rounded-md border transition-colors"
                        style={{ borderColor: mode === m ? '#00B4D8' : '#e2e8f0', color: mode === m ? '#0369a1' : '#6B7280', background: mode === m ? '#e0f7fc' : 'white' }}>
                        {m === 'select' ? 'Associar da lista' : 'Escrever a legenda'}
                      </button>
                    ))}
                  </div>
                )}

                {/* Imagem com marcadores */}
                {img.src ? (
                  <div className="relative inline-block max-w-full rounded-xl overflow-hidden border"
                    style={{ borderColor: '#e2e8f0', cursor: editing ? 'crosshair' : 'default' }}
                    onClick={editing ? (e => {
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                      const x = Math.min(100, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * 1000) / 10))
                      const y = Math.min(100, Math.max(0, Math.round(((e.clientY - r.top) / r.height) * 1000) / 10))
                      const nm = renumber([...markers, { key: '', x, y, label: '' }])
                      setImg({ ...img, markers: nm }, syncCA(nm))
                    }) : undefined}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.src} alt="" className="block max-w-full" draggable={false} style={{ maxHeight: 420 }} />
                    {markers.map(mk => (
                      <span key={mk.key} className="absolute flex items-center justify-center font-black"
                        style={{ left: `${mk.x}%`, top: `${mk.y}%`, transform: 'translate(-50%,-50%)', width: 24, height: 24, borderRadius: 9999, fontSize: 12, background: '#0D1B2A', color: '#F7F3EE', border: '2px solid #F7F3EE', boxShadow: '0 1px 3px rgba(0,0,0,.4)' }}>
                        {mk.key}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-xl border-2 border-dashed p-4 text-center no-print" style={{ borderColor: '#e2e8f0', color: '#9CA3AF' }}>
                    <p className="text-xs">Sem imagem. Carrega a figura que o aluno vai legendar.</p>
                  </div>
                )}

                {/* Upload / substituir / remover (só edição) */}
                {editing && (
                  <div className="flex items-center gap-2 flex-wrap no-print">
                    <label className="text-xs font-semibold px-2.5 py-1 rounded-md border cursor-pointer" style={{ borderColor: '#bae6fd', color: '#0369a1' }}>
                      {img.src ? '⬆️ Substituir imagem' : '⬆️ Carregar imagem'}
                      <input type="file" accept="image/*" className="hidden" onChange={async e => {
                        const f = e.target.files?.[0]; e.currentTarget.value = ''
                        if (!f) return
                        try { setImg({ ...img, src: await fileToImageDataUrl(f) }) } catch { /* ignora ficheiro inválido */ }
                      }} />
                    </label>
                    {img.src && (
                      <span className="text-xs" style={{ color: '#00B4D8' }}>
                        {markers.length === 0 ? 'Clica nos pontos da imagem para marcar o que o aluno deve legendar.' : 'Clica na imagem para pôr mais um marcador.'}
                      </span>
                    )}
                    {img.src && (
                      <button onClick={() => setImg({ ...img, src: '' })} className="text-xs font-semibold ml-auto" style={{ color: '#ef4444' }}>Remover imagem</button>
                    )}
                  </div>
                )}

                {/* Lista de marcadores: legenda correcta editável OU linha de escrita no papel */}
                {markers.length > 0 && (
                  <div className="space-y-1.5">
                    {editing ? markers.map((mk, mi) => (
                      <div key={mi} className="flex items-center gap-2">
                        <span className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-black" style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{mk.key}</span>
                        <input value={mk.label} onChange={e => {
                          const nm = markers.map((x, i) => i === mi ? { ...x, label: e.target.value } : x)
                          setImg({ ...img, markers: nm }, syncCA(nm))
                        }} placeholder="legenda correcta"
                          style={{ flex: 1, background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', fontSize: '0.85rem', color: '#0D1B2A' }} />
                        <button onClick={() => {
                          const nm = renumber(markers.filter((_, i) => i !== mi))
                          setImg({ ...img, markers: nm }, syncCA(nm))
                        }} className="shrink-0 text-xs font-bold no-print" style={{ color: '#ef4444' }}>remover</button>
                      </div>
                    )) : markers.map(mk => (
                      <div key={mk.key} className="flex items-center gap-2">
                        <span className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-black" style={{ background: '#0D1B2A', color: '#F7F3EE' }}>{mk.key}</span>
                        <span className="label-writeline" aria-hidden="true" />
                        <span className="no-print text-xs font-bold" style={{ color: '#059669' }}>→ {mk.label || '?'}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Banco de legendas (modo "associar da lista") — visível no ecrã e no papel */}
                {mode === 'select' && markers.some(m => String(m.label ?? '').trim()) && (
                  <div className="rounded-lg border p-2.5" style={{ borderColor: '#e2e8f0', background: '#f8fafc' }}>
                    <p className="text-xs font-black mb-1" style={{ color: '#64748b' }}>Legendas disponíveis</p>
                    <p className="text-sm" style={{ color: '#0D1B2A' }}>
                      {markers.map(m => m.label).filter(Boolean).sort((a, b) => a.localeCompare(b, 'pt')).join('  ·  ')}
                    </p>
                  </div>
                )}
              </div>
            )
          })()}

          {/* ── Grelha / tabela (marcar X) ── */}
          {q.type === 'grid' && (() => {
            const g = q.grid ?? { rows: ['Linha 1', 'Linha 2'], columns: ['Coluna 1', 'Coluna 2'], mode: 'cell' as const, correct: [] }
            const correct = new Set(g.correct ?? [])
            const setGrid = (next: NonNullable<Question['grid']>) => onChangeGrid?.(next)
            const pruneCorrect = (rows: string[], cols: string[]) =>
              [...correct].filter(k => { const [r, c] = k.split('-').map(Number); return r < rows.length && c < cols.length })
            const toggleCorrect = (r: number, c: number) => {
              const key = `${r}-${c}`
              const nx = new Set(correct)
              if (g.mode === 'row') { for (let cc = 0; cc < g.columns.length; cc++) nx.delete(`${r}-${cc}`); if (!correct.has(key)) nx.add(key) }
              else if (g.mode === 'column') { for (let rr = 0; rr < g.rows.length; rr++) nx.delete(`${rr}-${c}`); if (!correct.has(key)) nx.add(key) }
              else { correct.has(key) ? nx.delete(key) : nx.add(key) }
              setGrid({ ...g, correct: [...nx].sort() })
            }
            return (
              <div className="mt-3 space-y-2.5">
                {editing && (
                  <div className="flex items-center gap-2 flex-wrap no-print">
                    <span className="text-xs font-bold" style={{ color: '#64748b' }}>Como marca o aluno:</span>
                    {([['cell', 'Vários X (livre)'], ['row', 'Um X por linha'], ['column', 'Um X por coluna']] as const).map(([m, label]) => (
                      <button key={m} onClick={() => setGrid({ ...g, mode: m, correct: [] })}
                        className="text-xs font-semibold px-2.5 py-1 rounded-md border transition-colors"
                        style={{ borderColor: g.mode === m ? '#00B4D8' : '#e2e8f0', color: g.mode === m ? '#0369a1' : '#6B7280', background: g.mode === m ? '#e0f7fc' : 'white' }}>
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <div className="overflow-x-auto -mx-1 px-1">
                  <table className="border-collapse">
                    <thead>
                      <tr>
                        <th className="p-1" />
                        {g.columns.map((col, c) => (
                          <th key={c} className="p-1 align-bottom" style={{ minWidth: 56 }}>
                            {editing ? (
                              <div className="flex flex-col items-center gap-1">
                                <input value={col} onChange={e => setGrid({ ...g, columns: g.columns.map((x, i) => i === c ? e.target.value : x) })}
                                  className="w-full text-center" style={{ fontSize: '0.72rem', fontWeight: 700, color: '#0D1B2A', background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8' }} />
                                {g.columns.length > 1 && <button onClick={() => { const cols = g.columns.filter((_, i) => i !== c); setGrid({ ...g, columns: cols, correct: pruneCorrect(g.rows, cols) }) }} className="text-xs no-print" style={{ color: '#ef4444' }}>✕</button>}
                              </div>
                            ) : <span className="block text-center" style={{ fontSize: '0.72rem', fontWeight: 700, color: '#0D1B2A' }}>{col}</span>}
                          </th>
                        ))}
                        {editing && <th className="p-1"><button onClick={() => setGrid({ ...g, columns: [...g.columns, `Coluna ${g.columns.length + 1}`] })} className="text-xs font-semibold no-print" style={{ color: '#00B4D8' }}>+col</button></th>}
                      </tr>
                    </thead>
                    <tbody>
                      {g.rows.map((row, r) => (
                        <tr key={r}>
                          <th className="p-1 text-left" style={{ whiteSpace: 'nowrap' }}>
                            {editing ? (
                              <span className="flex items-center gap-1">
                                <input value={row} onChange={e => setGrid({ ...g, rows: g.rows.map((x, i) => i === r ? e.target.value : x) })}
                                  style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0D1B2A', background: 'transparent', outline: 'none', borderBottom: '1.5px dashed #00B4D8', minWidth: 90 }} />
                                {g.rows.length > 1 && <button onClick={() => { const rows = g.rows.filter((_, i) => i !== r); setGrid({ ...g, rows, correct: pruneCorrect(rows, g.columns) }) }} className="text-xs no-print" style={{ color: '#ef4444' }}>✕</button>}
                              </span>
                            ) : <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0D1B2A' }}>{row}</span>}
                          </th>
                          {g.columns.map((_, c) => {
                            const on = correct.has(`${r}-${c}`)
                            return (
                              <td key={c} className="p-1 text-center" style={{ border: '1px solid #e2e8f0' }}>
                                {editing ? (
                                  <button onClick={() => toggleCorrect(r, c)} title="Assinala a célula correcta (gabarito)"
                                    className="w-6 h-6 rounded-md flex items-center justify-center mx-auto"
                                    style={{ border: `1.5px solid ${on ? '#059669' : '#cbd5e1'}`, background: on ? '#059669' : 'white', color: on ? 'white' : 'transparent', fontWeight: 900 }}>
                                    {on ? '✓' : ''}
                                  </button>
                                ) : (
                                  <span className="inline-flex items-center justify-center w-6 h-6 mx-auto"
                                    style={{ border: '1.5px solid #cbd5e1', borderRadius: g.mode === 'cell' ? 4 : 9999 }}>
                                    {on && <span className="no-print text-xs font-black" style={{ color: '#059669' }}>✓</span>}
                                  </span>
                                )}
                              </td>
                            )
                          })}
                          {editing && <td />}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {editing && (
                  <div className="flex items-center gap-3 flex-wrap no-print">
                    <button onClick={() => setGrid({ ...g, rows: [...g.rows, `Linha ${g.rows.length + 1}`] })} className="text-xs font-semibold" style={{ color: '#00B4D8' }}>+ linha</button>
                    <span className="text-xs" style={{ color: '#9CA3AF' }}>
                      {g.mode === 'cell' ? 'Clica em TODAS as células certas — podes marcar várias por linha e por coluna.' : g.mode === 'row' ? 'Clica numa célula certa por linha.' : 'Clica numa célula certa por coluna.'} As verdes são o gabarito.
                    </span>
                  </div>
                )}
              </div>
            )
          })()}

          {/* Resposta correcta editável (MCQ/VF em modo edição) */}
          {isMulti && editing && (
            <div className="mt-2 flex items-center gap-2">
              <span className="text-xs font-bold" style={{ color: '#059669' }}>Correcta:</span>
              <input type="text" value={q.correctAnswer} onChange={e => onChangeAnswer(e.target.value)}
                style={{ width: 40, textAlign: 'center', borderBottom: '1.5px dashed #00B4D8', background: 'transparent', outline: 'none', fontSize: '0.75rem', fontWeight: 700, color: '#059669' }}
              />
              <span className="text-xs" style={{ color: '#9CA3AF' }}>(A, B, C, D, V ou F)</span>
            </div>
          )}

          {/* ── Linhas de resposta (questões abertas) ── */}
          {!isMulti && answerLines > 0 && (
            <div className="mt-5 space-y-0">
              {Array.from({ length: answerLines }).map((_, j) => (
                <div key={j} style={{ height: 32, borderBottom: '1px solid #0D1B2A18' }} />
              ))}
            </div>
          )}

          {/* ── Corrigenda (no-print — só no ecrã, colapsável) ── */}
          <div className="no-print mt-3">
            {editing && canSplit && onSplitAlineas && (
              <div className="mb-2">
                <button
                  onClick={onSplitAlineas}
                  disabled={isSplitting}
                  title="Reescreve esta questão em alíneas a), b), c)… com cotação parcelar — continua a ser uma questão"
                  className="text-xs font-semibold px-2.5 py-1 rounded-md border disabled:opacity-50"
                  style={{ borderColor: '#C8A84B', color: '#92400e', background: '#fdf6e3' }}>
                  {isSplitting ? 'A dividir…' : '➗ Dividir em alíneas'}
                </button>
              </div>
            )}
            {editing && canSplitTF && onSplitTF && (
              <div className="mb-2">
                <button
                  onClick={onSplitTF}
                  disabled={isSplittingTF}
                  title="Separa as várias afirmações numa subquestão V/F cada (6.1, 6.2…), com cotação parcial — continua a ser uma questão. Revê antes de gravar."
                  className="text-xs font-semibold px-2.5 py-1 rounded-md border disabled:opacity-50"
                  style={{ borderColor: '#C8A84B', color: '#92400e', background: '#fdf6e3' }}>
                  {isSplittingTF ? 'A dividir…' : '➗ Dividir em subquestões (V/F)'}
                </button>
              </div>
            )}
            {editing && q._criteriaStale && (
              <div className="mb-2 flex items-start gap-2 px-3 py-2 rounded-lg"
                style={{ background: '#fffbeb', border: '1px solid #fde68a' }}>
                <span style={{ fontSize: 14, lineHeight: 1.2 }}>⚠️</span>
                <div className="flex-1">
                  <p className="text-xs" style={{ color: '#92400e' }}>
                    Editaste a questão — a resposta e os critérios de correcção podem precisar de ser actualizados.
                  </p>
                  <button
                    onClick={onRefreshCriteria}
                    disabled={isRefreshingCriteria}
                    className="mt-1.5 text-xs font-semibold px-2.5 py-1 rounded-md disabled:opacity-50"
                    style={{ background: '#b45309', color: 'white' }}>
                    {isRefreshingCriteria ? 'A actualizar…' : '↻ Actualizar critérios'}
                  </button>
                </div>
              </div>
            )}
            <details>
              <summary className="text-xs font-semibold cursor-pointer select-none inline-flex items-center gap-1"
                style={{ color: '#00B4D8', listStyle: 'none' }}>
                <span>▸</span> Ver corrigenda
              </summary>
              <div className="mt-2 p-3 rounded-xl text-xs space-y-1.5"
                style={{ background: '#f0fdf4', border: '1px solid #bbf7d0' }}>
                {!isMulti && (
                  <p>
                    <span className="font-bold" style={{ color: '#166534' }}>Resposta: </span>
                    {editing ? (
                      <input type="text" value={q.correctAnswer} onChange={e => onChangeAnswer(e.target.value)}
                        style={{ borderBottom: '1.5px dashed #00B4D8', background: 'transparent', outline: 'none', fontSize: '0.75rem', color: '#166534', width: '80%' }}
                      />
                    ) : <span style={{ color: '#166534' }}>{q.correctAnswer}</span>}
                  </p>
                )}
                {(q.markScheme || editing) && (
                  <p>
                    <span className="font-bold" style={{ color: '#166534' }}>Critérios: </span>
                    {editing ? (
                      // Enquanto editas, o campo mostra o teu texto CRU — assim podes reajustar
                      // as parcelas livremente sem que a soma seja reescrita a cada tecla. A
                      // consistência (parcelas = total) é aplicada só ao SAIR do campo (onBlur),
                      // e também na correcção/impressão/vista fora de edição. Não se perde nada.
                      <textarea value={q.markScheme ?? ''} onChange={e => onChangeMarkScheme(e.target.value)}
                        onBlur={() => { const fixed = fixMarkSchemeSum(q.markScheme, q.points); if (typeof fixed === 'string' && fixed !== q.markScheme) onChangeMarkScheme(fixed) }}
                        rows={3}
                        style={{ width: '100%', resize: 'vertical', border: '1.5px dashed #00B4D8', borderRadius: 4, background: 'transparent', outline: 'none', fontSize: '0.75rem', color: '#374151', padding: '2px 4px' }}
                      />
                    ) : <span style={{ color: '#374151' }}>{fixMarkSchemeSum(q.markScheme, q.points)}</span>}
                  </p>
                )}
              </div>
            </details>
          </div>

          {/* ── Corrigenda impressa (versão professor) — oculta no ecrã, visível via CSS em print-teacher ── */}
          <div className="teacher-key mt-3 px-3 py-2.5 rounded-lg"
            style={{ background: '#f0fdf4', border: '1.5px solid #86efac', pageBreakInside: 'avoid' }}>
            <p style={{ fontSize: '8pt', fontWeight: 700, color: '#15803d', letterSpacing: '0.06em', marginBottom: '4pt', textTransform: 'uppercase' }}>
              ✓ Corrigenda — Q{globalIndex}
            </p>
            {q.correctAnswer && (
              <p style={{ fontSize: '9pt', color: '#166534', marginBottom: '3pt', lineHeight: 1.5 }}>
                <strong>Resposta: </strong>{q.correctAnswer}
              </p>
            )}
            {q.markScheme && (
              <p style={{ fontSize: '9pt', color: '#374151', lineHeight: 1.5 }}>
                <strong>Critérios de cotação: </strong>{fixMarkSchemeSum(q.markScheme, q.points)}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
