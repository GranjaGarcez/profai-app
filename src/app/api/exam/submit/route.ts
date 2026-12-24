import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { gradeSubmission } from '@/lib/exam/grading'
import { analyzeWriting } from '@/lib/exam/writingAnalysis'
import { canonicalTurma } from '@/lib/exam/turma'
import { studentKey } from '@/app/api/exam/draft/route'
import type { TestSnapshot } from '@/lib/exam/types'

export async function POST(request: NextRequest) {
  const supabase = createAdminClient()

  const { sessionId, studentName, studentNumber, studentClass, studentYear, studentEmail, answers } = await request.json()

  if (!sessionId || !studentName?.trim()) {
    return NextResponse.json({ error: 'Dados de submissão incompletos.' }, { status: 400 })
  }

  // Valida sessão
  const { data: session, error: sessErr } = await supabase
    .from('exam_sessions')
    .select('id, status, test_snapshot, teacher_id')
    .eq('id', sessionId)
    .single()

  if (sessErr || !session) {
    return NextResponse.json({ error: 'Sessão não encontrada.' }, { status: 404 })
  }
  if (session.status !== 'active') {
    return NextResponse.json({ error: 'O exame já foi encerrado.' }, { status: 410 })
  }

  // Normaliza turma/ano logo à entrada (determinístico): resolve "6g"/"G", "6º G",
  // "turma A"… para um par canónico, para os alunos caírem na turma certa.
  const fallbackYear = (session.test_snapshot as TestSnapshot)?.yearLevel ?? null
  const { ano, turma } = canonicalTurma(studentYear, studentClass, fallbackYear)

  // Insere submissão em estado "grading"
  const { data: submission, error: subErr } = await supabase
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
    console.error('Erro ao inserir submissão:', subErr)
    return NextResponse.json({ error: 'Erro ao guardar submissão.' }, { status: 500 })
  }

  // Enriquecimento best-effort: ano do aluno + criação automática da turma.
  // NUNCA pode fazer falhar a submissão (as respostas já estão guardadas acima),
  // por isso fica isolado em try/catch — se a migração ainda não estiver aplicada,
  // simplesmente não faz nada.
  const anoNum = ano
  const turmaNome = turma
  try {
    if (anoNum) {
      await supabase.from('exam_submissions').update({ student_year: anoNum }).eq('id', submission.id)
    }
    const emailTrim = String(studentEmail ?? '').trim()
    if (emailTrim.includes('@')) {
      await supabase.from('exam_submissions').update({ student_email: emailTrim }).eq('id', submission.id)
    }
    if (turmaNome && session.teacher_id) {
      await supabase.from('turmas').upsert(
        { teacher_id: session.teacher_id, nome: turmaNome, ano: anoNum },
        { onConflict: 'teacher_id,ano,nome', ignoreDuplicates: true },
      )
    }
    // Entregue → apaga o rascunho em curso (se a tabela existir).
    await supabase.from('exam_drafts')
      .delete()
      .eq('session_id', sessionId)
      .eq('student_key', studentKey(studentName, studentYear, studentClass, studentNumber))
  } catch (e) {
    console.warn('[PROFAI] enriquecimento turma/ano falhou (migração aplicada?):', e)
  }

  // Corrige assincronamente (não bloqueia a resposta ao aluno). O perfil de escrita
  // (análise de erros, NÃO-pontuável) corre em paralelo — igual ao fluxo de papel —
  // para aparecer também nas provas digitais. O corrector do browser está desligado
  // nos campos de resposta, por isso os erros transcritos são os reais do aluno.
  const snapshot = session.test_snapshot as TestSnapshot
  Promise.all([gradeSubmission(snapshot, answers), analyzeWriting(snapshot, answers)])
    .then(async ([grade, writing]) => {
      await supabase
        .from('exam_submissions')
        .update({
          grading_details: grade.details,
          total_score:     grade.totalScore,
          max_score:       grade.maxScore,
          // Se a IA não conseguiu avaliar alguma aberta (quota/falha), fica
          // "por_corrigir" (não "graded" com zeros) → re-correção com 1 clique.
          status:          grade.pending > 0 ? 'por_corrigir' : 'graded',
          graded_at:       new Date().toISOString(),
        })
        .eq('id', submission.id)
      // Perfil de escrita à parte (best-effort: a coluna writing_analysis pode não
      // existir ainda em produção — se faltar, a correcção fica na mesma gravada).
      try {
        await supabase.from('exam_submissions').update({ writing_analysis: writing }).eq('id', submission.id)
      } catch { /* coluna writing_analysis ausente */ }
    })
    .catch(err => console.error('[PROFAI] Erro na correcção:', err))

  return NextResponse.json({ submissionId: submission.id })
}
