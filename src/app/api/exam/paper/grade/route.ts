// Correção de prova em papel após revisão humana (aditivo). Recebe as respostas
// JÁ REVISTAS pelo professor + meta do OCR; grava como submissão source='paper'
// e corrige com o motor existente (mesmos critérios) + análise de escrita.
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gradeSubmission } from '@/lib/exam/grading'
import { analyzeWriting } from '@/lib/exam/writingAnalysis'
import { canonicalTurma } from '@/lib/exam/turma'
import type { TestSnapshot } from '@/lib/exam/types'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { sessionId, studentName, studentNumber, studentClass, answers, ocrDetails } =
    await request.json() as {
      sessionId?: string; studentName?: string; studentNumber?: string; studentClass?: string
      answers?: Record<string, string>; ocrDetails?: unknown
    }

  if (!sessionId || !studentName?.trim() || !answers) {
    return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 })
  }

  // Confirma que a sessão é deste professor (com o cliente autenticado).
  const { data: session, error } = await supabase
    .from('exam_sessions')
    .select('id, test_snapshot')
    .eq('id', sessionId)
    .eq('teacher_id', user.id)
    .single()
  if (error || !session) {
    return NextResponse.json({ error: 'Sessão não encontrada.' }, { status: 404 })
  }

  // Verificado o dono da sessão, as gravações passam pelo cliente ADMIN (service role),
  // tal como o fluxo digital (submit) — evita que a RLS bloqueie a inserção feita pelo
  // professor (causa do "Erro ao guardar a submissão").
  const db = createAdminClient()

  // Normaliza turma/ano com a MESMA lógica determinística do fluxo digital, para a
  // prova de papel cair na turma e ano certos (e os dados ficarem iguais aos digitais):
  // o ano sai do dígito da turma, senão do ano do próprio teste (yearLevel).
  const snapshot = session.test_snapshot as TestSnapshot
  const fallbackYear = snapshot?.yearLevel ?? null
  const { ano, turma } = canonicalTurma(undefined, studentClass, fallbackYear)

  // Insere SÓ as colunas base (iguais ao digital, garantidamente existentes). Os campos
  // específicos do papel (source, ocr_details, student_year, writing_analysis) são
  // enriquecidos a seguir em best-effort, para a gravação nunca falhar se a migração do
  // OCR ainda não estiver aplicada em produção.
  const { data: submission, error: subErr } = await db
    .from('exam_submissions')
    .insert({
      session_id:     sessionId,
      student_name:   studentName.trim(),
      student_number: studentNumber?.trim() || null,
      student_class:  turma || (studentClass?.trim() || null),
      answers,
      status:         'grading',
    })
    .select('id')
    .single()
  if (subErr || !submission) {
    console.error('Erro ao inserir submissão de papel:', subErr)
    return NextResponse.json({ error: 'Erro ao guardar a submissão.' }, { status: 500 })
  }

  // Enriquecimento best-effort (cada update isolado; se a coluna não existir, ignora-se
  // o erro e a submissão fica na mesma gravada).
  try {
    const { error: e } = await db.from('exam_submissions')
      .update({ source: 'paper', ocr_details: ocrDetails ?? null }).eq('id', submission.id)
    if (e) console.warn('[PROFAI] source/ocr_details não gravados (migração paper_ocr?):', e.message)
  } catch { /* coluna ausente */ }
  try {
    if (ano) await db.from('exam_submissions').update({ student_year: ano }).eq('id', submission.id)
  } catch { /* coluna student_year ausente */ }

  // Correção + análise de escrita em paralelo, sem bloquear a resposta.
  Promise.all([gradeSubmission(snapshot, answers), analyzeWriting(snapshot, answers)])
    .then(async ([grade, writing]) => {
      // Campos nucleares da correcção primeiro (têm de persistir sempre).
      // MESMO caminho de estado do fluxo digital: fica "graded" (corrigido pela IA),
      // ou "por_corrigir" se a IA não avaliou alguma aberta. NUNCA "reviewed" aqui —
      // rever o OCR não é rever a CORRECÇÃO. "Revisto" só quando o professor ajusta/
      // confirma a nota à mão (api/exam/submissions/[id]).
      await db
        .from('exam_submissions')
        .update({
          grading_details: grade.details,
          total_score:     grade.totalScore,
          max_score:       grade.maxScore,
          status:          grade.pending > 0 ? 'por_corrigir' : 'graded',
          graded_at:       new Date().toISOString(),
        })
        .eq('id', submission.id)
      // Análise de escrita à parte (best-effort: a coluna pode não existir ainda).
      try {
        await db.from('exam_submissions').update({ writing_analysis: writing }).eq('id', submission.id)
      } catch { /* coluna writing_analysis ausente */ }
    })
    .catch(err => console.error('[PROFAI] Erro na correcção de papel:', err))

  return NextResponse.json({ submissionId: submission.id })
}
