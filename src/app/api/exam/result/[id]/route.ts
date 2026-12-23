// Correcção do aluno — acesso público por id de submissão (UUID não adivinhável).
// SÓ devolve a correcção quando o professor já divulgou (results_released).
// Cada id dá acesso apenas à sua própria submissão; não há listagem.
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAllQuestions } from '@/lib/exam/types'
import type { TestSnapshot, GradingDetail } from '@/lib/exam/types'
import { parseIntegrity } from '@/lib/exam/integrity'
import { readLanguage } from '@/lib/exam/language'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = createAdminClient()

  const { data: sub, error } = await supabase
    .from('exam_submissions')
    .select('id, session_id, student_name, total_score, max_score, status, grading_details, answers')
    .eq('id', id)
    .single()
  if (error || !sub) return NextResponse.json({ error: 'Resultado não encontrado.' }, { status: 404 })

  const { data: session } = await supabase
    .from('exam_sessions')
    .select('title, test_snapshot, results_released')
    .eq('id', sub.session_id)
    .single()
  if (!session) return NextResponse.json({ error: 'Exame não encontrado.' }, { status: 404 })

  const title = session.title as string
  const integ = parseIntegrity((sub.answers ?? {}) as Record<string, string>)
  // Divulgado se a SESSÃO está divulgada (global) OU se esta submissão foi libertada
  // por turma (marcador `released` na integridade). `released === false` oculta esta
  // submissão mesmo que a sessão esteja divulgada globalmente.
  const isReleased = integ?.released === false ? false : (!!session.results_released || integ?.released === true)
  // Ainda não divulgado, ou ainda por corrigir → não revelar nada da correcção.
  if (!isReleased) {
    return NextResponse.json({ released: false, title, studentName: sub.student_name })
  }
  // Submissão RETIDA (fortes indícios, por certificar) → não libertar, mesmo com a
  // sessão divulgada. O professor tem de a certificar primeiro.
  if (integ?.held && !integ?.cleared) {
    return NextResponse.json({ released: true, pending: true, held: true, title, studentName: sub.student_name })
  }
  if (sub.status !== 'graded' && sub.status !== 'reviewed') {
    return NextResponse.json({ released: true, pending: true, title, studentName: sub.student_name })
  }

  const snapshot = session.test_snapshot as TestSnapshot
  const details = (sub.grading_details ?? {}) as Record<string, GradingDetail>
  const answers = (sub.answers ?? {}) as Record<string, string>

  const questions = getAllQuestions(snapshot).map((q, i) => {
    const key = String(q.index)
    const d = details[key]
    return {
      n: i + 1,
      type: q.type,
      text: q.text,
      options: q.options ?? null,
      match: q.match ?? null,
      image: q.image ?? null,
      grid: q.grid ?? null,
      figure: q.figure ?? null,
      illustration: q.illustration ?? null,
      illustrationCredit: q.illustrationCredit ?? null,
      studentAnswer: answers[key] ?? '',
      correctAnswer: q.correctAnswer,
      points: q.points,
      earned: d?.score ?? 0,
      feedback: d?.feedback ?? '',
      teacherComment: d?.teacherComment ?? '',
      exemplar: d?.highlight === 'exemplar',   // só o destaque positivo chega ao aluno
    }
  })

  // Análise de língua para o aluno/pais — só se o professor a divulgou (_showLanguage),
  // houver texto suficiente e a escrita for fidedigna. NUNCA se envia o sinal de
  // "suspeita" (anti-cópia) ao aluno: se a escrita for suspeita, não se mostra nada.
  let language = null as null | {
    per100: number; total: number; wordCount: number
    counts: Record<string, number>
    issues: { category: string; wrong: string; correct: string }[]
    preAO: { wrong: string; correct: string }[]
    virtues: string[]; diagnostic: string; recommendations: string[]
  }
  if (snapshot._showLanguage) {
    const la = readLanguage(answers)
    if (la && la.reliability !== 'suspeita' && la.wordCount >= 8 && (la.total > 0 || la.diagnostic)) {
      language = {
        per100: la.per100, total: la.total, wordCount: la.wordCount,
        counts: la.counts,
        issues: la.issues.map(i => ({ category: i.category, wrong: i.wrong, correct: i.correct })),
        preAO: la.preAO ?? [],
        virtues: la.virtues, diagnostic: la.diagnostic, recommendations: la.recommendations,
      }
    }
  }

  return NextResponse.json({
    released: true,
    title,
    studentName: sub.student_name,
    totalScore: sub.total_score,
    maxScore: sub.max_score ?? snapshot.totalPoints ?? 100,
    allowAids: !!snapshot._allowAids,
    questions,
    language,
  })
}
