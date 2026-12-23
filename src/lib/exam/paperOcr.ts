// ── OCR de provas em papel (aditivo — não altera o fluxo digital existente) ────
// Reconstrói as RESPOSTAS de um aluno a partir de fotos da prova em papel.
// Como o teste já é conhecido (test_snapshot), o modelo de visão só transcreve
// as respostas por índice de questão — nunca as perguntas. Devolve confiança e
// sinalização de ilegibilidade por questão para revisão humana obrigatória.
import type { TestSnapshot } from './types'
import { getAllQuestions } from './types'
import { geminiProviders, callVisionCompat, parseJsonObject } from '@/lib/ai/cascade'

export interface OcrAnswer {
  text: string          // resposta transcrita (letra para MCQ/VF; texto para abertas)
  confidence: number    // 0..1 — confiança do reconhecimento
  illegible: boolean     // true se há palavras/trechos não reconhecidos
  notes?: string         // observações do OCR (ex.: "rasura", "resposta cortada na foto")
}

export interface OcrResult {
  answers: Record<string, OcrAnswer>   // { "1": {...}, "2": {...} }
  student: { name?: string; number?: string; class?: string }
  /** true se alguma questão ficou abaixo do limiar de confiança ou ilegível. */
  needsReview: boolean
  /** índices que exigem revisão do professor. */
  flagged: string[]
  /** avisos de integridade multipágina: caligrafia diferente, códigos/nomes que
   *  não batem certo (possível troca de folhas), páginas em falta ou fora de ordem. */
  warnings: string[]
}

export const OCR_REVIEW_THRESHOLD = 0.85

function buildOcrPrompt(snapshot: TestSnapshot): string {
  const qs = getAllQuestions(snapshot)
  const list = qs.map(q => {
    const opts = q.options?.length ? ` | Opções: ${q.options.join(' ')}` : ''
    let kind: string
    if (q.type === 'multiple_choice') {
      kind = 'escolha múltipla (devolve a letra assinalada: A/B/C/D; se houver mais do que uma marcada, separa por vírgula)'
    } else if (q.type === 'true_false' && (q.statements?.length ?? 0) >= 2) {
      const keys = q.statements!.map(s => s.key).join(', ')
      kind = `várias afirmações para classificar V/F (devolve "chave-V" ou "chave-F" separadas por vírgula, p.ex. "1-V,2-F"; chaves: ${keys})`
    } else if (q.type === 'true_false') {
      kind = 'verdadeiro/falso (transcreve APENAS V ou F)'
    } else if (q.type === 'fill_blank') {
      kind = 'preenchimento de espaços (transcreve o que o aluno escreveu, pela ordem dos espaços)'
    } else if (q.type === 'matching') {
      const L = q.match?.left?.map(l => l.key).join(', ') ?? ''
      const R = q.match?.right?.map(r => r.key).join(', ') ?? ''
      kind = `associação de colunas (devolve os pares "esquerda-direita" separados por vírgula, p.ex. "1-a,2-c"; esquerda: ${L}; direita: ${R})`
    } else if (q.type === 'image_label') {
      const mk = q.image?.markers?.map(m => m.key).join(', ') ?? ''
      kind = `legendar figura (devolve UMA linha por marcador no formato "chave: legenda"; marcadores: ${mk})`
    } else if (q.type === 'grid') {
      const rows = (q.grid?.rows ?? []).map((r, i) => `${i}=${r}`).join(' · ')
      const cols = (q.grid?.columns ?? []).map((c, i) => `${i}=${c}`).join(' · ')
      kind = `tabela/grelha com X (devolve só as células MARCADAS pelo aluno como "linha-coluna" 0-based separadas por vírgula, p.ex. "0-1,2-0". A 1.ª linha/coluna é o índice 0. Linhas: ${rows}. Colunas: ${cols})`
    } else {
      kind = 'resposta escrita (transcreve fielmente, à letra, o que o aluno escreveu)'
    }
    return `Q${q.index} [${kind}]: ${q.text.slice(0, 160)}${opts}`
  }).join('\n')

  return `És um assistente de transcrição rigoroso. Recebes FOTOGRAFIAS de uma prova em papel já preenchida por um aluno. O teste é CONHECIDO (lista abaixo) — a tua tarefa é transcrever APENAS as RESPOSTAS do aluno, questão a questão, tal como estão no papel. NUNCA inventes, completes ou corrijas; transcreve exactamente o que vês.

QUESTÕES DO TESTE (NÃO as transcrevas — servem só para localizares cada resposta):
${list}

REGRAS GERAIS (cumpre todas):
1. CADA resposta à SUA questão. Transcreve só o que o aluno escreveu/assinalou junto ao NÚMERO impresso dessa questão. Localiza cada resposta pelo número impresso no papel — NUNCA pela ordem de leitura nem pela proximidade física. Uma resposta pertence SÓ à questão cujo número está ao lado dela: nunca movas nem copies a resposta de uma questão vizinha para o campo de outra. Se a zona de uma questão está em branco, devolve "" para essa questão — não a preenchas com a resposta da questão de cima ou de baixo.
2. SÓ a mão do aluno. NUNCA incluas o enunciado, texto impresso, opções impressas nem a resposta "esperada". Transcreve apenas a caligrafia/marcas do próprio aluno. Se um fragmento não fizer sentido como resposta àquela questão, é quase sempre texto impresso ou de outra questão — NÃO o incluas. Nunca acrescentes, completes nem inventes palavras que não estejam escritas pela mão do aluno naquela zona. Em branco → "" (nunca o que "devia" lá estar).
3. LETRA A LETRA, COM os erros do aluno. NÃO corrijas ortografia, acentos, maiúsculas, pontuação nem gramática. PRESERVA tudo: se o aluno escreveu "nutrientis" NÃO escrevas "nutrientes"; se escreveu "agua"/"nao" sem acento, deixa "agua"/"nao"; mantém "porke", concordâncias erradas, etc. A transcrição TEM de mostrar os erros reais — serve para o aluno e o encarregado de educação verem o que escreveram. Corrigir é um ERRO grave.
4. PALAVRA CORTADA NO FIM DA LINHA (translineação): quando o aluno parte uma palavra no fim de uma linha com "-" e continua no início da linha seguinte (ex.: "nutri-" / "entes", "respi-" / "ração"), junta as duas partes numa ÚNICA palavra SEM o hífen ("nutrientes", "respiração"). Esse hífen é só marca de mudança de linha, não faz parte da palavra — removê-lo É a transcrição fiel, não é corrigir. MAS mantém os hífens que fazem mesmo parte da palavra na mesma linha (ex.: "guarda-chuva", "se-lo").
5. Onde não conseguires mesmo ler uma palavra, escreve [?] e marca illegible:true. Não adivinhes a palavra "provável".

RESPOSTAS POSICIONAIS (escolha múltipla, V/F, grelha) — aqui o que conta é a POSIÇÃO da marca, não ler texto; são as mais importantes para acertar:
6. Escolha múltipla: olha para CADA opção (A, B, C, D…) e vê qual tem a marca do aluno — bolha/quadrado preenchido, letra rodeada, X, visto, ou traço por cima. Devolve só essa letra. Se houver mais do que uma marcada, devolve todas separadas por vírgula. Nenhuma marcada → "".
7. V/F (uma afirmação): vê qual das caixas (V ou F) está assinalada e devolve só V ou F.
8. V/F (várias afirmações): para CADA afirmação (pela sua chave), vê qual caixa está assinalada; devolve "chave-V"/"chave-F" por vírgula. Não troques afirmações.
9. Grelha/tabela: percorre LINHA A LINHA; em cada linha verifica TODAS as colunas e considera a célula marcada se tiver QUALQUER traço do aluno (X, cruz, visto, ponto, preenchido). Devolve as células marcadas como "linha-coluna" 0-based (1.ª linha e 1.ª coluna = índice 0). Pode haver várias marcas por linha/coluna — devolve todas. Confere a posição com cuidado: uma marca atribuída à coluna errada estraga a correcção.

10. Devolve o "text" EXACTAMENTE no formato indicado entre parênteses na linha de cada questão (grelha → "0-1,2-0"; associação → "1-a,2-c"; legendagem → "chave: legenda"; V/F múltiplo → "1-V,2-F"). Resposta em branco → "".
11. confidence (0.0–1.0): quão seguro estás dessa transcrição. Manuscrito difícil, marca dúbia, rasura ou foto tremida → confiança baixa. É melhor confiança baixa/illegible do que adivinhar.
12. Lê o cabeçalho para o nome/número/turma do aluno, se visíveis.

INTEGRIDADE MULTIPÁGINA (as fotos podem ser várias páginas de UMA prova, na ordem em que as recebes). No campo "warnings" acrescenta uma frase curta (PT-PT) por cada problema detetado, ou deixa a lista vazia se estiver tudo bem:
- Se a CALIGRAFIA parecer diferente entre páginas (possível troca de folhas de outro aluno) → avisa, indicando a página.
- Se o rodapé "Prova <CÓDIGO>" não for o mesmo em todas as páginas, ou o nome/número diferir entre páginas → avisa (possível mistura de provas).
- Se a numeração "Página X de Y" indicar páginas em FALTA ou fora de ordem → avisa (ex.: "Falta a página 2 de 3").
- Qualquer outra incongruência (duas respostas para a mesma questão, resposta cortada na foto, etc.) → avisa.

Responde APENAS com JSON válido (sem markdown):
{"student":{"name":"","number":"","class":""},"answers":{"<índice>":{"text":"","confidence":0.0,"illegible":false,"notes":""}},"warnings":[]}`
}

/** Transcreve as respostas de uma prova em papel a partir de fotos (data-URIs). */
export async function transcribePaper(
  snapshot: TestSnapshot,
  images: string[],
): Promise<OcrResult | null> {
  if (!images.length) return null
  const prompt = buildOcrPrompt(snapshot)
  const providers = geminiProviders()
  if (!providers.length) return null

  for (const p of providers) {
    const text = await callVisionCompat(p.url, p.key, p.model, prompt, images, {
      label: `OCR:${p.label}`,
      systemPrompt: 'Transcritor fiel de provas manuscritas. Transcreve à letra, com os erros do aluno (não corrijas). Só a mão do aluno, nunca o enunciado. Cada resposta à sua própria questão — nunca mistures respostas de questões vizinhas. Junta palavras cortadas no fim da linha (hífen de translineação) numa só palavra, sem o hífen. Só JSON válido. Nunca inventes nem acrescentes respostas.',
      maxTokens: 8192,
      timeoutMs: 60_000,
      extraBody: { temperature: 0 },   // transcrição determinista — reduz "correcções" e invenções
    })
    const parsed = text ? parseJsonObject(text) as {
      student?: { name?: string; number?: string; class?: string }
      answers?: Record<string, { text?: string; confidence?: number; illegible?: boolean; notes?: string }>
      warnings?: unknown
    } | null : null
    if (!parsed?.answers) continue

    // Alguns modelos devolvem a chave como "Q1", "1.", "1)" ou " 1 " em vez de "1"
    // (a lista de questões no prompt usa "Q<índice>"). Normaliza pelos dígitos para
    // não perder NENHUMA resposta por simples diferença de formato da chave — era isto
    // que fazia a importação aparecer toda vazia mesmo tendo o OCR lido tudo.
    const raw = parsed.answers ?? {}
    const byDigits: Record<string, { text?: string; confidence?: number; illegible?: boolean; notes?: string }> = {}
    for (const [k, v] of Object.entries(raw)) {
      const d = String(k).replace(/\D+/g, '')
      if (d && byDigits[d] === undefined) byDigits[d] = v
    }
    const answers: Record<string, OcrAnswer> = {}
    const flagged: string[] = []
    for (const q of getAllQuestions(snapshot)) {
      const key = String(q.index)
      const a = raw[key] ?? byDigits[key.replace(/\D+/g, '')] ?? {}
      const conf = Math.min(Math.max(0, Number(a.confidence) ?? 0), 1)
      const illegible = Boolean(a.illegible) || /\[\?\]/.test(String(a.text ?? ''))
      answers[key] = {
        text: String(a.text ?? '').trim(),
        confidence: conf,
        illegible,
        notes: a.notes ? String(a.notes) : undefined,
      }
      if (illegible || conf < OCR_REVIEW_THRESHOLD) flagged.push(key)
    }
    const warnings = Array.isArray(parsed.warnings)
      ? parsed.warnings.map(w => String(w).trim()).filter(Boolean)
      : []
    return {
      answers,
      student: {
        name: parsed.student?.name?.trim() || undefined,
        number: parsed.student?.number?.trim() || undefined,
        class: parsed.student?.class?.trim() || undefined,
      },
      needsReview: flagged.length > 0 || warnings.length > 0,
      flagged,
      warnings,
    }
  }
  return null
}
