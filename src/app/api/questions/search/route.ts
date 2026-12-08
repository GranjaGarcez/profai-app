// Pesquisa manual do banco de questões para o selector "Adicionar do banco" do
// editor. SÓ LEITURA: devolve candidatas por afinidade (disciplina/ano/tema) para
// o professor inserir num teste. Não altera nada no banco.
import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { searchBankForPicker } from '@/lib/exam/questionBank'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 }) }

  const subject = String(body.subject ?? '').trim()
  const yearLevel = Number(body.yearLevel)
  if (!subject || !Number.isFinite(yearLevel)) {
    return NextResponse.json({ error: 'Falta a disciplina ou o ano.' }, { status: 400 })
  }

  const types = Array.isArray(body.types) ? body.types.map(String).filter(Boolean) : undefined
  const excludeBankIds = Array.isArray(body.excludeBankIds) ? body.excludeBankIds.map(String) : undefined

  const items = await searchBankForPicker({
    subject,
    yearLevel,
    query: body.query ? String(body.query) : undefined,
    types: types?.length ? types : undefined,
    onlyMine: Boolean(body.onlyMine),
    userId: user.id,
    excludeBankIds,
    limit: Number(body.limit) || 50,
  })

  return NextResponse.json({ items })
}
