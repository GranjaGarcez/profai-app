import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'

// Data de hoje em Portugal (DD/MM/AAAA), com reserva local se o fuso não existir.
function todayPT(): string {
  try {
    const s = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Lisbon' }) // AAAA-MM-DD
    const [y, m, d] = s.split('-')
    if (y && m && d) return `${d}/${m}/${y}`
  } catch { /* ignora — usa a reserva */ }
  const d = new Date()
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

// Torna o título distinto à partida: garante o tema e acrescenta a data,
// para dois testes do mesmo tipo não saírem com o nome igual. Não-destrutivo:
// mantém o título gerado e só o enriquece quando falta tema ou data.
function distinctiveTitle(c: Record<string, unknown> | null | undefined): string {
  const base = (typeof c?.title === 'string' ? c.title : '').trim()
  const topic = (typeof c?.topic === 'string' ? c.topic : '').trim()
  const subject = (typeof c?.subject === 'string' ? c.subject : '').trim()
  const year = typeof c?.yearLevel === 'number' ? c.yearLevel : null

  let t = base || [subject, year ? `${year}.º ano` : ''].filter(Boolean).join(' — ') || 'Teste'

  if (topic && !t.toLowerCase().includes(topic.toLowerCase())) {
    t = `${t} — ${topic}`
  }

  const hasDate = /\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}/.test(t) || /\b(19|20)\d{2}\b/.test(t)
  if (!hasDate) t = `${t} · ${todayPT()}`

  return t.slice(0, 180)
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  // Garante que o perfil existe (protege contra utilizadores criados antes do trigger)
  await supabase.from('profiles').upsert(
    { id: user.id, email: user.email, role: 'teacher', country_code: 'PT', plan: 'free' },
    { onConflict: 'id', ignoreDuplicates: true }
  )

  const body = await request.json()
  const { type, content } = body
  const c = content as Record<string, unknown>

  // Título distinto à partida (tema + data) e sincronizado com o do documento.
  const finalTitle = distinctiveTitle(c)
  if (c && typeof c === 'object') c.title = finalTitle

  const { data, error } = await supabase.from('content_items').insert({
    teacher_id: user.id,
    type: type ?? 'test',
    title: finalTitle,
    subject: (c?.subject as string) ?? null,
    year_level: (c?.yearLevel as number) ?? null,
    country_code: (c?.countryCode as string) ?? 'PT',
    topic: (c?.topic as string) ?? null,
    content: c,
    is_public: false,
    tags: [],
  }).select('id').single()

  if (error) {
    console.error('Erro ao guardar conteúdo:', error.message, error.code, error.details)
    return NextResponse.json({ error: error.message ?? 'Erro desconhecido' }, { status: 500 })
  }

  return NextResponse.json({ id: data?.id })
}
