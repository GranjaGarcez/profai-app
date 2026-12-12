// PROF.IA — Dividir uma questão VERDADEIRO/FALSO com várias afirmações em SUBQUESTÕES
// V/F (uma classificação por afirmação). Mantém o tema e as afirmações, mas devolve-as
// estruturadas: um enunciado-mãe curto + cada afirmação com a sua resposta (V/F), razão
// e cotação parcial a somar a cotação total. Continua a ser UMA questão (uma cotação
// total); o aluno passa a classificar cada afirmação (6.1, 6.2…). Revisto pelo professor.
import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { callJsonCascade } from '@/lib/ai/singleCall'

export const runtime = 'nodejs'

// Reparte `total` por `n` parcelas inteiras ≥1, o mais uniforme possível (resto às
// primeiras). Usado quando a IA não devolve cotações que somem ao total.
function splitPoints(total: number, n: number): number[] {
  const t = Math.max(n, Math.round(total))
  const base = Math.floor(t / n)
  let rem = t - base * n
  return Array.from({ length: n }, () => base + (rem-- > 0 ? 1 : 0))
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { subject, yearLevel, topic, points, text, markScheme } = await request.json()
  if (!subject || !yearLevel || !points || !text) {
    return NextResponse.json({ error: 'Parâmetros incompletos' }, { status: 400 })
  }

  const prompt = `És professor especialista de ${subject} do ${yearLevel}.º ano em Portugal (2.º ciclo, 10-12 anos).

Tens uma questão de VERDADEIRO/FALSO que junta VÁRIAS afirmações numa só resposta. Vais separá-la para que o aluno classifique CADA afirmação como Verdadeira (V) ou Falsa (F). Continua a ser UMA questão (uma cotação total de ${points} pontos), apenas com uma classificação por afirmação.

CONTEXTO: ${subject} · ${yearLevel}.º ano${topic ? ` · Tema: "${topic}"` : ''}
Cotação total: ${points} pontos.

ENUNCIADO ACTUAL:
${text}
${markScheme ? `\nCRITÉRIOS DE CORRECÇÃO ACTUAIS (fonte do gabarito por afirmação — respeita-os):\n${markScheme}` : ''}

O QUE DEVES PRODUZIR:
• lead: uma frase introdutória curta para o enunciado-mãe (ex.: "Classifica cada afirmação como Verdadeira (V) ou Falsa (F)."). Inclui o excerto/contexto comum SE existir, mas NÃO repitas as afirmações nela.
• statements: a lista das afirmações, pela ordem do enunciado. Cada uma com:
   - text: a afirmação, completa e clara, sem o número à frente.
   - answer: "V" ou "F" (a classificação correcta, segundo os critérios actuais).
   - points: a cotação parcial (inteiro ≥1). A soma de TODAS tem de ser EXACTAMENTE ${points}.
   - reason: justificação breve (uma linha) para o gabarito.

REGRAS OBRIGATÓRIAS:
1. Português de Portugal estrito (actividade, óptimo, facto, fórmula, fracção).
2. Nível e linguagem do 2.º ciclo — nada acima do ${yearLevel}.º ano.
3. NÃO inventes afirmações novas nem mudes o sentido das existentes; usa as que já lá estão.
4. NÃO mudes a classificação correcta que decorre dos critérios actuais.
5. Tem de haver pelo menos 2 afirmações.

Responde APENAS com este JSON válido (sem texto extra, sem markdown):
{
  "lead": "<frase introdutória curta>",
  "statements": [
    { "text": "<afirmação>", "answer": "V|F", "points": <inteiro>, "reason": "<razão breve>" }
  ],
  "bloomLevel": "<nível Bloom em PT-PT: Recordar/Compreender/Aplicar/Analisar/Avaliar/Criar>"
}`

  const c = await callJsonCascade(prompt, { maxTokens: 2_500 })
  if (!c) return NextResponse.json({ error: 'Não foi possível dividir a questão. Tenta novamente.' }, { status: 503 })

  const rawStatements = Array.isArray(c.statements) ? c.statements as Array<Record<string, unknown>> : []
  if (rawStatements.length < 2) {
    return NextResponse.json({ error: 'Não foi possível identificar pelo menos duas afirmações. Tenta novamente.' }, { status: 502 })
  }

  const total = Number(points)
  const n = rawStatements.length

  // Cotações: usa as da IA se forem válidas e somarem ao total; senão reparte uniformemente.
  let pts = rawStatements.map(s => Math.round(Number(s.points)))
  if (pts.some(p => !Number.isFinite(p) || p < 1) || pts.reduce((a, b) => a + b, 0) !== total) {
    pts = splitPoints(total, n)
  }

  const statements = rawStatements.map((s, i) => ({
    key: String(i + 1),
    text: String(s.text ?? '').trim(),
    answer: (String(s.answer ?? '').trim().toUpperCase().startsWith('F') ? 'F' : 'V') as 'V' | 'F',
    points: pts[i],
  }))

  if (statements.some(s => !s.text)) {
    return NextResponse.json({ error: 'A IA devolveu afirmações incompletas. Tenta novamente.' }, { status: 502 })
  }

  const correctAnswer = statements.map(s => `${s.key}-${s.answer}`).join(',')
  const markSchemeOut = statements
    .map((s, i) => `${s.key}. ${s.answer} — ${String(rawStatements[i].reason ?? '').trim()} (${s.points}pt)`)
    .join(' ') + ` Cada afirmação errada não conta; total ${total}pt.`

  return NextResponse.json({
    question: {
      text:          String(c.lead ?? 'Classifica cada afirmação como Verdadeira (V) ou Falsa (F).').trim(),
      statements,
      correctAnswer,
      markScheme:    markSchemeOut,
      points:        total,
      bloomLevel:    c.bloomLevel ? String(c.bloomLevel).trim() : undefined,
    },
  })
}
