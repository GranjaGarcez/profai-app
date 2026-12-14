import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'

// GET — devolve o conteúdo de um teste DO PRÓPRIO PROFESSOR (para o selector
// "Importar de outro teste meu"). Só lê; protegido por teacher_id = utilizador.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { id } = await params
  const { data, error } = await supabase
    .from('content_items')
    .select('id, title, subject, year_level, topic, type, content')
    .eq('id', id)
    .eq('teacher_id', user.id)
    .single()

  if (error || !data) return NextResponse.json({ error: 'Não encontrado' }, { status: 404 })
  return NextResponse.json({ item: data })
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { id } = await params
  const body = await request.json()

  // Renomeação leve: só o título, sem reenviar todo o conteúdo do teste.
  if (!body.content && typeof body.title === 'string') {
    const title = (body.title as string).trim()
    if (!title) return NextResponse.json({ error: 'título vazio' }, { status: 400 })
    const { data: existing } = await supabase
      .from('content_items')
      .select('content')
      .eq('id', id)
      .eq('teacher_id', user.id)
      .single()
    const upd: Record<string, unknown> = { title }
    if (existing?.content && typeof existing.content === 'object') {
      upd.content = { ...(existing.content as Record<string, unknown>), title }
    }
    const { error } = await supabase
      .from('content_items')
      .update(upd)
      .eq('id', id)
      .eq('teacher_id', user.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  const c = body.content as Record<string, unknown>
  if (!c) return NextResponse.json({ error: 'content obrigatório' }, { status: 400 })

  const { error } = await supabase
    .from('content_items')
    .update({
      title:      (c.title as string)     ?? undefined,
      subject:    (c.subject as string)   ?? undefined,
      year_level: (c.yearLevel as number) ?? undefined,
      topic:      (c.topic as string)     ?? undefined,
      content:    c,
    })
    .eq('id', id)
    .eq('teacher_id', user.id)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
