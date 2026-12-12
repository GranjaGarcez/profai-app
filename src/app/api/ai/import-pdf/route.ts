// Importação de teste a partir de PDF (aditivo, sem dano). O cliente renderiza as páginas
// do PDF em imagens e envia-as; o Gemini (visão) estrutura o teste no esquema da app — todos
// os tipos, grelha incluída — e, para cada questão com figura, devolve a CAIXA da figura na
// página, que o cliente recorta e anexa. Devolve um RASCUNHO para REVISÃO (não grava).
//
// Não toca na cascata de geração nem na correcção; reutiliza o helper de visão e as chaves
// Gemini (geminiProviders) já usados na correcção de provas em papel.
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { callVisionCompat, geminiProviders, parseJsonObject } from '@/lib/ai/cascade'

export const runtime = 'nodejs'
export const maxDuration = 60

const KNOWN_TYPES = ['multiple_choice', 'true_false', 'short_answer', 'long_answer', 'fill_blank', 'matching', 'image_label', 'grid']

function buildPrompt(subject: string, yearLevel: number): string {
  return `És um professor português experiente de ${subject} (${yearLevel}.º ano). Recebes as PÁGINAS de um teste/ficha de avaliação como IMAGENS, por ordem (página 1, 2, …). TRANSCREVE e ESTRUTURA fielmente esse teste num teste digital, questão a questão, em Português de Portugal ESTRITO (grafia pré-Acordo Ortográfico: "actividade", "correcção", "fracção", "óptimo", "objectivo"), SEM inventar conteúdo que não esteja no original.

Devolve APENAS JSON válido (sem markdown, sem comentários):
{
 "title": "<título do teste, do cabeçalho>",
 "topic": "<tema/assunto principal>",
 "groups": [ { "label": "<ex.: 'Grupo I' ou 'Questões'>", "questions": [ <questão>, ... ] } ]
}

Cada <questão> tem sempre:
{ "type": "<um de: ${KNOWN_TYPES.join(' | ')}>", "text": "<enunciado completo e fiel, em PT-PT>", "points": <número: usa a cotação do original se existir; senão estima> }
e, consoante o tipo, os campos próprios abaixo.

REGRAS POR TIPO:
- Desenvolvimento / explicação / "diz por palavras tuas" / linhas para escrever → "long_answer" (ou "short_answer" se for resposta curta). Acrescenta "correctAnswer":"" e "markScheme":"" (vazios se o original não trouxer a solução).
- Escolher UMA opção (a/b/c/d ou A/B/C/D) → "multiple_choice" com "options":["A) …","B) …","C) …","D) …"] e "correctAnswer":"<letra>" (só se a solução constar; senão "").
- Verdadeiro/Falso de UMA afirmação → "true_false" com "correctAnswer":"V" ou "F" (só se constar; senão "").
- VÁRIAS afirmações para classificar V/F na mesma questão → "true_false" com "statements":[{"key":"1","text":"<afirmação>","answer":"V"|"F","points":<n>}, …].
- Completar espaços / lacunas → "fill_blank".
- Ligar / associar Coluna A a Coluna B → "matching" com "match":{"left":[{"key":"1","text":"…"}],"right":[{"key":"a","text":"…"}]} e "correctAnswer":"1-a,2-b,…".
- Legendar uma figura / esquema com números (ex.: "faz a legenda do…") → "image_label" com "image":{"src":"","markers":[],"mode":"write"}.
- TABELA / GRELHA onde o aluno marca com X (classificar, assinalar, "coloca o sinal X", "completa a tabela com X") → "grid". Os campos da grelha vão DENTRO de um objecto "grid". Exemplo COMPLETO:
   { "type":"grid", "text":"Completa a tabela, assinalando com X.", "points":10, "grid": { "rows":["<linha 1>","<linha 2>"], "columns":["<col 1>","<col 2>"], "mode":"column", "correct":[] } }
   • "mode":"column" → cada COLUNA recebe UM X. "mode":"row" → cada LINHA um X. "mode":"cell" → podem existir VÁRIOS X.
   • "correct" = células "linha-coluna" (0-based). Sem respostas no original → "correct":[]. Transcreve TODOS os rótulos pela ordem do original.

FIGURAS / IMAGENS (importante): se uma questão TEM uma figura, imagem, esquema, diagrama ou ilustração no original (ex.: a figura a legendar, um gráfico, um desenho), acrescenta a essa questão:
   "figure": { "page": <número da página, 1-based, onde está a figura>, "box": [ymin, xmin, ymax, xmax] }
onde a caixa delimita APENAS a figura (sem o texto do enunciado nem as linhas de resposta), em coordenadas NORMALIZADAS de 0 a 1000 relativas a ESSA página (ymin/ymax = topo/base; xmin/xmax = esquerda/direita). Se a questão NÃO tem figura, não incluas o campo "figure".

REGRAS GERAIS (invioláveis):
- NUNCA inventes respostas/gabarito que não estejam no original. Sem solução → campo vazio.
- Mantém a ORDEM e o NÚMERO das questões do original.
- Português de Portugal estrito, grafia pré-Acordo.

Responde só com o JSON.`
}

interface RawQ { type?: string; text?: string; points?: number; options?: unknown; correctAnswer?: unknown; markScheme?: unknown; bloomLevel?: unknown; match?: unknown; image?: unknown; grid?: unknown; statements?: unknown; figure?: unknown; rows?: unknown; columns?: unknown; mode?: unknown; correct?: unknown }

function asStr(x: unknown): string { return x == null ? '' : String(x) }
function num(x: unknown): number { return Number(x) || 0 }

function sanitizeGrid(raw: unknown): { rows: string[]; columns: string[]; mode: 'cell' | 'row' | 'column'; correct: string[] } {
  const g = (raw ?? {}) as Record<string, unknown>
  const rows = Array.isArray(g.rows) ? g.rows.map(asStr).filter(Boolean) : []
  const columns = Array.isArray(g.columns) ? g.columns.map(asStr).filter(Boolean) : []
  const mode = (['cell', 'row', 'column'].includes(String(g.mode)) ? g.mode : 'cell') as 'cell' | 'row' | 'column'
  const correct = Array.isArray(g.correct)
    ? g.correct.map(asStr).filter(c => {
        const m = c.match(/^(\d+)-(\d+)$/); if (!m) return false
        return Number(m[1]) < rows.length && Number(m[2]) < columns.length
      })
    : []
  return {
    rows: rows.length ? rows : ['Linha 1', 'Linha 2'],
    columns: columns.length ? columns : ['Coluna 1', 'Coluna 2'],
    mode, correct,
  }
}

function sanitizeMatch(raw: unknown): { left: Array<{ key: string; text: string }>; right: Array<{ key: string; text: string }> } {
  const m = (raw ?? {}) as Record<string, unknown>
  const col = (arr: unknown, fb: (i: number) => string) =>
    (Array.isArray(arr) ? arr : []).map((x, i) => {
      const o = (x ?? {}) as Record<string, unknown>
      return { key: asStr(o.key) || fb(i), text: asStr(o.text) }
    })
  return { left: col(m.left, i => String(i + 1)), right: col(m.right, i => String.fromCharCode(97 + i)) }
}

function sanitizeStatements(raw: unknown): Array<{ key: string; text: string; answer: 'V' | 'F'; points: number }> {
  return (Array.isArray(raw) ? raw : []).map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>
    return {
      key: asStr(o.key) || String(i + 1),
      text: asStr(o.text),
      answer: String(o.answer).toUpperCase().startsWith('F') ? 'F' : 'V',
      points: Math.max(0, Math.round(num(o.points)) || 1),
    }
  })
}

// Caixa da figura: {page (1-based), box:[ymin,xmin,ymax,xmax] 0..1000}. Devolvida ao cliente
// como _figureBox para o recorte; descartada antes de guardar.
function sanitizeFigureBox(raw: unknown): { page: number; box: [number, number, number, number] } | null {
  const f = (raw ?? {}) as Record<string, unknown>
  const page = Math.round(num(f.page))
  const box = Array.isArray(f.box) ? f.box.map(num) : []
  if (page < 1 || box.length !== 4) return null
  const clamp = (v: number) => Math.min(1000, Math.max(0, v))
  const [ymin, xmin, ymax, xmax] = box.map(clamp)
  if (xmax <= xmin || ymax <= ymin) return null
  return { page, box: [ymin, xmin, ymax, xmax] }
}

function normalize(raw: Record<string, unknown>, subject: string, yearLevel: number) {
  const groupsRaw: Array<{ label?: string; questions?: unknown }> =
    Array.isArray(raw.groups) && raw.groups.length ? raw.groups as Array<{ label?: string; questions?: unknown }>
    : [{ label: 'Questões', questions: Array.isArray(raw.questions) ? raw.questions : [] }]

  let idx = 1
  const groups = groupsRaw.map(g => {
    const qs = (Array.isArray(g.questions) ? g.questions : []) as RawQ[]
    const questions = qs.map(q => {
      let type = asStr(q.type) || 'short_answer'
      if (!KNOWN_TYPES.includes(type)) type = 'short_answer'
      const points = Math.max(0, Math.round(num(q.points))) || 5
      const base: Record<string, unknown> = {
        index: idx++, type, text: asStr(q.text).trim(), points,
        correctAnswer: asStr(q.correctAnswer), markScheme: asStr(q.markScheme),
      }
      if (q.bloomLevel) base.bloomLevel = asStr(q.bloomLevel)
      if (type === 'multiple_choice') {
        base.options = Array.isArray(q.options) && q.options.length ? q.options.map(asStr) : ['A) ', 'B) ', 'C) ', 'D) ']
      }
      if (type === 'matching') {
        base.match = sanitizeMatch(q.match)
        if (!base.markScheme) base.markScheme = 'Associação objectiva — cada par correcto vale a sua parte da cotação (crédito parcial).'
      }
      if (type === 'image_label') {
        base.image = { src: '', markers: [], mode: 'write' }
        if (!base.markScheme) base.markScheme = 'Legendagem objectiva — cada legenda correcta vale a sua parte da cotação (crédito parcial).'
      }
      if (type === 'grid') {
        // Tolerante: alguns modelos devolvem rows/columns no topo da questão em vez de em "grid".
        const grid = sanitizeGrid((q.grid && typeof q.grid === 'object') ? q.grid : q)
        base.grid = grid
        base.correctAnswer = grid.correct.join(',')
        if (!base.markScheme) base.markScheme = 'Grelha objectiva — cada célula correcta vale a sua parte da cotação (crédito parcial).'
      }
      if (type === 'true_false' && Array.isArray(q.statements) && q.statements.length >= 2) {
        const sts = sanitizeStatements(q.statements)
        base.statements = sts
        base.correctAnswer = sts.map(s => `${s.key}-${s.answer}`).join(',')
        base.points = sts.reduce((a, s) => a + s.points, 0) || points
      }
      const fig = sanitizeFigureBox(q.figure)
      if (fig) base._figureBox = fig   // caixa para o cliente recortar; não é guardada
      return base
    })
    return {
      label: asStr(g.label) || 'Questões',
      description: '',
      questions,
      totalPoints: questions.reduce((s, q) => s + num(q.points), 0),
    }
  }).filter(g => g.questions.length)

  const totalPoints = groups.reduce((s, g) => s + g.totalPoints, 0)
  return {
    title: asStr(raw.title) || `Importado — ${subject}`,
    subject, yearLevel, countryCode: 'PT',
    topic: asStr(raw.topic), totalPoints, groups, _imported: true,
  }
}

async function structureFromImages(images: string[], prompt: string): Promise<Record<string, unknown> | null> {
  const providers = geminiProviders()
  if (!providers.length) return null
  for (const p of providers) {
    const text = await callVisionCompat(p.url, p.key, p.model, prompt, images, {
      label: `import-pdf:${p.label}`,
      systemPrompt: 'Estruturador fiel de testes em PT-PT. Só JSON válido. Nunca inventes respostas.',
      maxTokens: 12_000,
      timeoutMs: 55_000,
      extraBody: p.extraBody,   // thinking_budget 0 (evita truncar o JSON)
    })
    const parsed = text ? parseJsonObject(text) : null
    if (parsed) return parsed
  }
  return null
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const body = await request.json() as { images?: string[]; subject?: string; yearLevel?: number }
  const subject = asStr(body.subject) || 'Ciências Naturais'
  const yearLevel = num(body.yearLevel) || 6
  const images = Array.isArray(body.images) ? body.images : []

  if (!images.length) return NextResponse.json({ error: 'Faltam as páginas do PDF.' }, { status: 400 })
  if (images.length > 12) return NextResponse.json({ error: 'Máximo de 12 páginas por teste.' }, { status: 400 })
  if (!images.every(i => typeof i === 'string' && i.startsWith('data:image/'))) {
    return NextResponse.json({ error: 'Formato de página inválido.' }, { status: 400 })
  }

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json({ error: 'Importação indisponível (sem chave de visão configurada).' }, { status: 503 })
  }

  const raw = await structureFromImages(images, buildPrompt(subject, yearLevel))
  if (!raw) {
    return NextResponse.json({ error: 'Não foi possível ler o PDF. Tenta um PDF mais nítido, ou converte o Word para PDF e tenta de novo.' }, { status: 502 })
  }

  const content = normalize(raw, subject, yearLevel)
  if (!content.groups.length) {
    return NextResponse.json({ error: 'Não foram encontradas questões no PDF.' }, { status: 422 })
  }

  return NextResponse.json({ content })
}
