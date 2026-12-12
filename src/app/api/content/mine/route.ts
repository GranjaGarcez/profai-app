import { createClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'

// GET — lista os testes DO PRÓPRIO PROFESSOR, para o selector "Importar de outro
// teste meu". Metadados leves apenas (sem o conteúdo/imagens base64): o conteúdo
// de um teste é obtido à parte, só quando o professor o escolhe (GET /content/[id]).
// Inclui os testes normais e as versões adaptadas (diferenciadas), que também têm
// questões; exclui planos de aula.
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })

  const { data, error } = await supabase
    .from('content_items')
    .select('id, title, subject, year_level, topic, type, created_at')
    .eq('teacher_id', user.id)
    .in('type', ['test', 'differentiated'])
    .order('created_at', { ascending: false })
    .limit(300)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ tests: data ?? [] })
}
