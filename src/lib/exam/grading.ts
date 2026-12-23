import type { Question, GradingDetail, RubricCriterion, TestSnapshot } from './types'
import { getAllQuestions } from './types'
import { fixMarkSchemeSum } from './markScheme'
import { buildProviders, geminiProviders, callOpenAICompat, parseJsonObject, onCooldown, type Provider } from '@/lib/ai/cascade'

// Correcção: chaves Gemini com quota (rotação + cooldown partilhado com a geração),
// depois Groq gpt-oss-20b (o llama-3.3-70b-versatile foi removido do Groq → 404).
function gradingProviders(): Provider[] {
  const groq = buildProviders().find(p => p.id === 'groq-gpt-oss-20b')
  return [...geminiProviders(), ...(groq && !onCooldown(groq) ? [groq] : [])]
}

// ── Correcção automática MCQ / V-F ────────────────────────────────────────────
function gradeObjective(q: Question, rawAnswer: string): GradingDetail {
  const answer = rawAnswer.trim().toUpperCase()
  const correct = q.correctAnswer.trim().toUpperCase()

  // Normaliza opções: aceita "A", "A)", "A. texto", "Verdadeiro", "V", "True"
  let isCorrect = answer === correct

  // Verdadeiro / Falso — variantes aceites
  if (q.type === 'true_false') {
    const truthy = ['V', 'VERDADEIRO', 'TRUE', 'T']
    const falsy  = ['F', 'FALSO', 'FALSE']
    const normAnswer  = truthy.includes(answer) ? 'V' : falsy.includes(answer)  ? 'F' : answer
    const normCorrect = truthy.includes(correct) ? 'V' : falsy.includes(correct) ? 'F' : correct
    isCorrect = normAnswer === normCorrect
  }

  return {
    score:  isCorrect ? q.points : 0,
    max:    q.points,
    feedback: isCorrect ? 'Correcto.' : `Resposta correcta: ${q.correctAnswer}`,
    auto:   true,
  }
}

// ── Correcção automática V/F com VÁRIAS afirmações (statements[]) ──────────────
// Objectiva, com crédito PARCIAL: cada afirmação certa vale a SUA cotação. Lê o
// gabarito de `q.statements` e a resposta do aluno em "1-V,2-F,3-V".
function normVF(x: string | undefined): string {
  const u = String(x ?? '').trim().toUpperCase()
  if (['V', 'VERDADEIRO', 'TRUE', 'T'].includes(u)) return 'V'
  if (['F', 'FALSO', 'FALSE'].includes(u)) return 'F'
  return u
}
function gradeTrueFalseMulti(q: Question, rawAnswer: string): GradingDetail {
  const sts = q.statements ?? []
  const given = parseMatchPairs(rawAnswer)                        // {"1":"v","2":"f",…}
  const totalPts = sts.reduce((s, st) => s + (Number(st.points) || 0), 0)
  let okPts = 0, ok = 0
  for (const s of sts) {
    const g = normVF(given[String(s.key).toLowerCase()])
    if (g && g === normVF(s.answer)) { okPts += Number(s.points) || 0; ok++ }
  }
  // A cotação da questão é SEMPRE q.points — o valor mostrado no exame e impresso na
  // folha. Reparte-a proporcionalmente pelas afirmações certas, para um acerto total
  // valer sempre o máximo mostrado, mesmo que a soma dos pontos das afirmações não
  // bata com q.points (evita "a cotação não bate"). Quando batem, é idêntico ao antes.
  const max = q.points
  const frac = totalPts > 0 ? okPts / totalPts : (sts.length ? ok / sts.length : 0)
  const score = Math.min(max, Math.round(max * frac * 100) / 100)
  const gabarito = sts.map(s => `${s.key}) ${normVF(s.answer)}`).join(', ')
  return {
    score, max,
    feedback: ok === sts.length
      ? 'Correcto.'
      : `${ok} de ${sts.length} afirmações certas. Correcto: ${gabarito}`,
    auto: true,
  }
}

// ── Correcção automática ASSOCIAÇÃO (matching) ────────────────────────────────
// Objectiva, com crédito PARCIAL: cada par certo vale points/nLeft. Lê o gabarito do
// `correctAnswer` ("1-c,2-a,3-b,4-d") e a resposta do aluno no mesmo formato.
function parseMatchPairs(s: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const tok of String(s ?? '').split(/[,;\n]+/)) {
    const m = tok.trim().match(/^([^\s\-:=→]+)\s*[-:=→]\s*([^\s\-:=→]+)$/)
    if (m) map[m[1].toLowerCase()] = m[2].toLowerCase()
  }
  return map
}
function gradeMatching(q: Question, rawAnswer: string): GradingDetail {
  const correct = parseMatchPairs(q.correctAnswer)
  const given = parseMatchPairs(rawAnswer)
  const leftKeys = q.match?.left?.length
    ? q.match.left.map(l => String(l.key).toLowerCase())
    : Object.keys(correct)
  const n = leftKeys.length || 1
  let ok = 0
  for (const k of leftKeys) if (given[k] && given[k] === correct[k]) ok++
  const score = Math.min(q.points, Math.round((q.points * ok / n) * 2) / 2)   // crédito parcial, ao 0,5
  return {
    score,
    max: q.points,
    feedback: ok === n ? 'Correcto.' : `${ok} de ${n} associações certas. Associação correcta: ${q.correctAnswer}`,
    auto: true,
  }
}

// ── Correcção automática GRELHA / TABELA (grid) ───────────────────────────────
// Objectiva, com crédito PARCIAL. Gabarito em q.grid.correct ("0-2","1-0"); resposta
// do aluno no mesmo formato ("linha-coluna", 0-based). Três modos:
//   • row/column: cada linha/coluna COM gabarito vale igual; certa se o conjunto
//     marcado nessa linha/coluna bate exactamente com o gabarito. Linhas/colunas SEM
//     gabarito (rótulos, "nenhuma", gabarito incompleto) não são avaliáveis → ignoradas
//     (não dão pontos de borla a respostas em branco nem contam para o denominador).
//   • cell: crédito = max(0, certas − erradas) / total de certas (penaliza marcar a mais).
function parseCells(s: string): Set<string> {
  const set = new Set<string>()
  for (const tok of String(s ?? '').split(/[,;\n]+/)) {
    const t = tok.trim()
    if (/^\d+-\d+$/.test(t)) set.add(t)
  }
  return set
}
function gradeGrid(q: Question, rawAnswer: string): GradingDetail {
  const g = q.grid
  const points = q.points
  const nRows = g?.rows?.length ?? 0
  const nCols = g?.columns?.length ?? 0
  // Só considera células DENTRO das dimensões da grelha — defesa contra gabaritos
  // antigos/mal-formados ou índices 1-based herdados, que falseariam a contagem.
  const inRange = (cell: string) => {
    const [r, c] = cell.split('-').map(Number)
    return r >= 0 && c >= 0 && r < nRows && c < nCols
  }
  const correct = new Set([...parseCells((g?.correct ?? []).join(','))].filter(inRange))
  if (!g || correct.size === 0) {
    return { score: 0, max: points, feedback: 'Grelha sem gabarito definido — corrige manualmente.', auto: false }
  }
  const given = new Set([...parseCells(rawAnswer)].filter(inRange))
  let score = 0, msg = ''
  if (g.mode === 'row' || g.mode === 'column') {
    const idxOf = (cell: string) => { const [r, c] = cell.split('-').map(Number); return g.mode === 'row' ? r : c }
    // Avalia APENAS os grupos (linhas/colunas) que têm pelo menos uma célula no
    // gabarito. Um grupo sem gabarito não define resposta certa → fica de fora.
    const scoredGroups = [...new Set([...correct].map(idxOf))]
    // Crédito PARCIAL por grupo, em vez de tudo-ou-nada: no papel o aluno pode marcar
    // várias células por linha/coluna. Reconhece as certas e penaliza (meia célula) cada
    // marca a mais. Grupo certo e sem extras = cheio; marcar tudo = 0. No digital (uma
    // marca por grupo forçada) o resultado é idêntico ao exacto de antes.
    let acc = 0, exact = 0
    for (const i of scoredGroups) {
      const gi = new Set([...given].filter(c => idxOf(c) === i))
      const ci = new Set([...correct].filter(c => idxOf(c) === i))
      const hit = [...ci].filter(c => gi.has(c)).length      // células certas marcadas
      const extra = [...gi].filter(c => !ci.has(c)).length   // marcas erradas (a mais)
      acc += Math.min(1, Math.max(0, hit - 0.5 * extra) / (ci.size || 1))
      if (hit === ci.size && extra === 0) exact++
    }
    const nGroups = scoredGroups.length || 1
    score = points * acc / nGroups
    msg = `${exact} de ${nGroups} ${g.mode === 'row' ? 'linhas' : 'colunas'} certas.`
  } else {
    const interN = [...given].filter(c => correct.has(c)).length
    const wrongN = [...given].filter(c => !correct.has(c)).length
    score = points * Math.max(0, interN - wrongN) / correct.size
    msg = `${interN} de ${correct.size} células certas${wrongN ? `, ${wrongN} a mais` : ''}.`
  }
  score = Math.min(points, Math.max(0, Math.round(score * 100) / 100))
  return { score, max: points, feedback: score === points ? 'Correcto.' : msg, auto: true }
}

// ── Correcção automática LEGENDAR IMAGEM (image_label) ────────────────────────
// Objectiva, com crédito PARCIAL por marcador. Os DOIS modos partilham esta
// correcção: 'select' (o aluno escolhe a legenda de uma lista → acerto exacto) e
// 'write' (o aluno ESCREVE cada legenda → compara por significado: minúsculas, sem
// acentos nem pontuação, via normBlank — "Coração"="coracao"). Gabarito lido de
// `q.image.markers` (fonte de verdade); fallback para o espelho em `correctAnswer`.
// Resposta do aluno: uma linha por marcador, "chave: legenda" (a legenda pode ter
// espaços), serializada pela página do exame.
function parseLabelAnswer(s: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const line of String(s ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^:：\-]+?)\s*[:：\-]\s*(.*)$/)
    if (m && m[2].trim()) map[normBlank(m[1])] = normBlank(m[2])
  }
  return map
}
function gradeImageLabel(q: Question, rawAnswer: string): GradingDetail {
  const markers = q.image?.markers ?? []
  const correct: Record<string, string> = {}
  for (const mk of markers) if (String(mk.label ?? '').trim()) correct[normBlank(mk.key)] = normBlank(mk.label)
  if (!Object.keys(correct).length) {                      // defensivo: sem marcadores → espelho
    const fb = parseLabelAnswer(q.correctAnswer)
    for (const k in fb) correct[k] = fb[k]
  }
  const given = parseLabelAnswer(rawAnswer)
  const keys = Object.keys(correct)
  const n = keys.length || 1
  let ok = 0
  for (const k of keys) if (given[k] && given[k] === correct[k]) ok++
  const score = Math.min(q.points, Math.round((q.points * ok / n) * 2) / 2)   // crédito parcial, ao 0,5
  const gabarito = markers.length ? markers.map(m => `${m.key}-${m.label}`).join(', ') : q.correctAnswer
  return {
    score,
    max: q.points,
    feedback: ok === n ? 'Correcto.' : `${ok} de ${n} legendas certas. Legendas correctas: ${gabarito}`,
    auto: true,
  }
}

// Clamp cada critério ao seu max e devolve undefined se input vazio
function clampRubric(rubric: RubricCriterion[] | undefined, maxTotal?: number): RubricCriterion[] | undefined {
  if (!rubric?.length) return undefined
  const cleaned = rubric.map(r => ({
    criterion: r.criterion,
    max: Math.max(0, Number(r.max) || 0),
    score: Math.min(Math.max(0, Number(r.score) || 0), Math.max(0, Number(r.max) || 0)),
  }))
  // Normaliza a rubrica para somar a cotação da questão (q.points). A IA às vezes
  // devolve critérios cujos máximos somam menos (ou mais) que a cotação — o que deixava
  // a questão presa abaixo do seu máximo (ex.: rubrica /4 numa questão de 8 → 4/8 mesmo
  // com acerto total). Reescala máximos e notas na mesma proporção (preserva a fracção)
  // e acerta o arredondamento no último critério, para o total ser exactamente q.points.
  const rubMax = cleaned.reduce((s, r) => s + r.max, 0)
  if (maxTotal && maxTotal > 0 && rubMax > 0 && Math.abs(rubMax - maxTotal) > 0.001) {
    const k = maxTotal / rubMax
    const scaled = cleaned.map(r => ({
      criterion: r.criterion,
      max: Math.round(r.max * k * 100) / 100,
      score: Math.round(r.score * k * 100) / 100,
    }))
    const drift = Math.round((maxTotal - scaled.reduce((s, r) => s + r.max, 0)) * 100) / 100
    if (drift !== 0) { const last = scaled[scaled.length - 1]; last.max = Math.round((last.max + drift) * 100) / 100 }
    return scaled
  }
  return cleaned
}

// ── Nota de correcção específica por disciplina ────────────────────────────────
function gradingSubjectNote(subject: string): string {
  const s = subject.toLowerCase()
  if (s.includes('inglês') || s.includes('ingles') || s.includes('espanhol') || s.includes('francês') || s.includes('frances')) {
    const lang = (s.includes('inglês') || s.includes('ingles')) ? 'Inglês'
      : s.includes('espanhol') ? 'Espanhol' : 'Francês'
    return `\nNOTA ESPECÍFICA — LÍNGUA ESTRANGEIRA (${lang}):
- A resposta do aluno DEVE estar escrita em ${lang}. Se estiver em português quando a questão pedia resposta em ${lang}, penaliza fortemente o critério de cumprimento da tarefa, mesmo que o conteúdo em português esteja certo.
- Avalia gramática e ortografia segundo as normas do ${lang}, nunca do português.
- Pequenos erros gramaticais que não comprometem a compreensão → cotação parcial generosa (regra 8, in dubio pro disculpo).
- O "feedback" que escreves continua em Português de Portugal — só a resposta do aluno é avaliada em ${lang}.`
  }
  if (s.includes('educação física') || s.includes('educacao fisica')) {
    return `\nNOTA ESPECÍFICA — EDUCAÇÃO FÍSICA (componente teórica):
- Avalia apenas conhecimento teórico (regras, conceitos, fisiologia do exercício) — esta é a componente escrita, sem execução motora.
- Aceita terminologia desportiva equivalente (ex: "remate" e "finalização" no futebol são intermutáveis).`
  }
  if (s.includes('educação visual') || s.includes('educacao visual')) {
    return `\nNOTA ESPECÍFICA — EDUCAÇÃO VISUAL (componente teórica):
- Avalia conhecimento teórico, análise e justificação estética — esta é a componente escrita, sem produção plástica.
- Aceita terminologia visual equivalente desde que usada correctamente no contexto.`
  }
  if (s.includes('educação tecnológica') || s.includes('educacao tecnologica')) {
    return `\nNOTA ESPECÍFICA — EDUCAÇÃO TECNOLÓGICA (componente teórica):
- Avalia conhecimento teórico de materiais, processos e soluções técnicas — esta é a componente escrita, sem execução prática.
- Aceita soluções técnicas alternativas tecnicamente válidas, mesmo que diferentes da resposta modelo.`
  }
  // ATENÇÃO: 'tic' é substring de "matemática"/"artística" — usa SEMPRE fronteira de palavra.
  if (/\btic\b/.test(s)) {
    return `\nNOTA ESPECÍFICA — TIC (componente teórica):
- Avalia conhecimento teórico de segurança digital, pesquisa, comunicação e pensamento computacional — esta é a componente escrita, sem execução num computador real.
- Em questões de algoritmo/pseudocódigo, aceita qualquer solução logicamente correcta, mesmo que a sintaxe ou notação seja diferente da resposta modelo.
- Aceita terminologia técnica equivalente (ex: "memória RAM" e "memória principal" são intermutáveis).`
  }
  return ''
}

// ── Correcção por IA (resposta aberta) ────────────────────────────────────────
async function gradeOpenWithAI(
  q: Question,
  rawAnswer: string,
  subject: string,
  calcHistory?: string,   // formatted calc log, e.g. "1. sin(30) = 0.5 | 2. 3 × 4 = 12"
): Promise<GradingDetail> {
  const trimmed = rawAnswer.trim()
  if (!trimmed && !calcHistory) {
    return { score: 0, max: q.points, feedback: 'Sem resposta.', auto: true, ai_confidence: 1 }
  }

  const calcSection = calcHistory
    ? `\nCÁLCULOS EFECTUADOS NA CALCULADORA (registo cronológico bruto):
${calcHistory}

COMO INTERPRETAR ESTE REGISTO:
- O registo é bruto: pode conter teclas erradas, tentativas canceladas ou cálculos mentais verificados.
- Procura a sequência coerente que conduz ao resultado — ignora entradas isoladas ou sem relação com a questão.
- Se um passo intermédio não aparece (ex: o aluno escreve "16" sem mostrar "4×4"), trata-o como cálculo mental legítimo.
- Só penalizes cálculos da calculadora se forem claramente contraditórios com a resolução apresentada.`
    : ''

  const isLong = q.type === 'long_answer'

  // Defesa final antes da IA corrigir: garante que os critérios somam sempre
  // q.points, mesmo que a questão venha de geração antiga, edição manual do
  // professor, ou importação — um markScheme inconsistente confunde o modelo
  // e pode impedir a correcção automática de devolver uma rubrica coerente.
  const markScheme = fixMarkSchemeSum(q.markScheme, q.points)

  const rubricInstruction = isLong ? `
RUBRICA OBRIGATÓRIA: O markScheme contém critérios com pontuação máxima (ex: "Tese (7pt) + Argumentação (16pt)...").
Identifica cada critério e avalia-o individualmente. Devolve o array "rubric" com todos os critérios encontrados.
A soma dos "score" da rubrica DEVE ser igual ao "score" total.` : ''

  // Completar espaços: avaliar pelo SIGNIFICADO, não por correspondência exacta —
  // sinónimos/equivalentes contam; só se exige o termo exacto se for técnico/científico.
  const fillBlankInstruction = q.type === 'fill_blank' ? `
COMPLETAR ESPAÇOS — avalia ESPAÇO A ESPAÇO, pelo SIGNIFICADO:
• A "Resposta certa" lista as palavras esperadas pela ORDEM dos espaços (separadas por vírgula); a resposta do aluno vem na mesma ordem. Associa cada preenchimento ao seu espaço.
• Reparte a cotação igualmente pelos espaços (cotação total ÷ n.º de espaços) e soma o que cada espaço merece — NUNCA "tudo ou nada" no conjunto.
• Dá a cotação de um espaço quando o aluno escreve um SINÓNIMO ou expressão SEMANTICAMENTE EQUIVALENTE no contexto da frase (ex.: "elevadas"="altas"; "escassez"="falta de"/"pouca"/"ausência"; "baixas"="frias"/"geladas"). Ignora maiúsculas/minúsculas, acentos e pequenos erros ortográficos.
• EXIGE o termo EXACTO só quando a palavra esperada é um termo técnico/científico preciso sem sinónimo aceitável (ex.: "fototropismo", "mitose", "fotossíntese", "isósceles") — aí, uma palavra diferente, ainda que relacionada, não conta.
• NÃO dês pontos a um espaço com significado errado ou oposto (ex.: "quantidade" quando se pede "escassez"; "quente" quando se pede "terrestre").` : ''

  const responseFormat = isLong
    ? `{"score": <total 0–${q.points}>, "rubric": [{"criterion": "<nome>", "score": <pontos>, "max": <máximo>}], "feedback": "<frase curta PT-PT>", "confidence": <0.0–1.0>}`
    : `{"score": <0–${q.points}>, "feedback": "<frase curta PT-PT>", "confidence": <0.0–1.0>}`

  const prompt = `És um professor experiente de ${subject} a corrigir a resposta de um aluno.

QUESTÃO: ${q.text}
TIPO: ${q.type}
COTAÇÃO MÁXIMA: ${q.points} pontos
CRITÉRIOS DE CORRECÇÃO: ${markScheme ?? q.correctAnswer}

RESPOSTA DO ALUNO: ${trimmed || '(sem texto)'}
${calcSection}
${gradingSubjectNote(subject)}
REGRAS DE CORRECÇÃO — aplica todas sem excepção:
1. Avalia o TRABALHO RELEVANTE, não a apresentação: o que conta é a estratégia correcta e o resultado, não a formatação ou a existência de todos os passos escritos.
2. Passos intermédios omitidos (ex: escrever "16" sem mostrar "4×4") são cálculo mental legítimo — não penalizes.
3. Aceita qualquer notação matematicamente equivalente: 3/4 = 0,75 = ¾ = 75% são todas correctas.
4. Não penalizes a ausência de fórmula explícita se o desenvolvimento evidencia o processo.
5. Penaliza APENAS o que a questão pede explicitamente — não inventes requisitos.
6. Erro de cálculo menor com raciocínio correcto → cotação parcial (≥ 50%).
7. Resultado correcto com método diferente do esperado → cotação máxima.
8. IN DUBIO PRO DISCIPULUM: em caso de dúvida genuína sobre se a resposta é correcta ou parcialmente correcta, decide sempre a favor do aluno. A confiança deve reflectir essa dúvida (valor baixo).
9. O histórico da calculadora mostra a estratégia usada, não um rascunho limpo — procura a linha coerente e ignora ruído.
10. O feedback deve ser uma frase curta, construtiva e em Português de Portugal.
${rubricInstruction}${fillBlankInstruction}

Responde APENAS com JSON válido (sem texto extra, sem markdown):
${responseFormat}`

  for (const p of gradingProviders()) {
    const text = await callOpenAICompat(
      p.url, p.key, p.model, prompt, 20_000, `Correcção:${p.label}`, p.headers ?? {},
      'Responde APENAS com JSON válido. Nunca adiciones texto extra.', 900, p.extraBody
    )
    const parsed = text ? parseJsonObject(text) as { score?: number; feedback?: string; confidence?: number; rubric?: RubricCriterion[] } | null : null
    if (!parsed) continue
    const rubric = clampRubric(parsed.rubric, q.points)
    const score  = rubric ? Math.min(rubric.reduce((s, r) => s + r.score, 0), q.points) : Math.min(Math.max(0, Number(parsed.score) || 0), q.points)
    return {
      score,
      max: q.points,
      feedback: parsed.feedback ?? '',
      rubric,
      auto: true,
      ai_confidence: p.id.startsWith('gemini') ? (parsed.confidence ?? 0.8) : Math.min(parsed.confidence ?? 0.7, 0.7),
    }
  }
  // Falha total — marcar para revisão manual
  return {
    score: 0,
    max: q.points,
    feedback: '⚠️ Não foi possível avaliar automaticamente. Revê manualmente.',
    auto: false,
    ai_confidence: 0,
  }
}

// ── Correcção de "completar espaços" — determinística primeiro ─────────────────
// Compara ESPAÇO A ESPAÇO de forma determinística (minúsculas, sem acentos) e só
// recorre à IA para os espaços que não batem exactamente (pode ser sinónimo). Isto
// elimina a aleatoriedade do modelo no caso comum: branco = 0, acerto exacto/caso =
// cotação cheia, tudo sem IA. Se não conseguir alinhar os espaços, cai na IA (não
// perde o comportamento anterior).
function normBlank(s: string): string {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim()
    .replace(/[.,;:!?"'()«»]/g, '')
    .replace(/\s+/g, ' ')
}
const round2 = (n: number) => Math.round(n * 100) / 100

export async function gradeFillBlank(q: Question, rawAnswer: string, subject: string): Promise<GradingDetail> {
  const points = q.points
  const correct = String(q.correctAnswer ?? '').trim()
  if (!correct) return gradeOpenWithAI(q, rawAnswer, subject)   // sem gabarito → IA

  // Nº de espaços: conta os "____" do enunciado; alinha com o gabarito separado por vírgulas.
  const blanksInText = (String(q.text ?? '').match(/_{2,}/g) || []).length
  const expTokens = correct.split(/[,;]/).map(t => t.trim()).filter(Boolean)
  let expected: string[]
  if (blanksInText <= 1) expected = [correct]
  else if (expTokens.length === blanksInText) expected = expTokens
  else expected = expTokens.length > 1 ? expTokens : [correct]
  const n = expected.length

  // Divide a resposta do aluno em n tokens; se não alinhar, usa a IA (preserva tudo).
  const ans = String(rawAnswer ?? '')
  let given: string[] | null = null
  if (n === 1) given = [ans.trim()]
  else {
    const byComma = ans.split(/[,;]/).map(t => t.trim())
    if (byComma.length === n) given = byComma
    else {
      const byCommaE = ans.split(/[,;]|\s+e\s+/i).map(t => t.trim())
      if (byCommaE.length === n) given = byCommaE
    }
  }
  if (!given) return gradeOpenWithAI(q, rawAnswer, subject)

  const per = points / n
  let score = 0, exactCorrect = 0, empty = 0
  const ambiguous: Array<{ j: number; exp: string; got: string }> = []
  for (let i = 0; i < n; i++) {
    const got = (given[i] ?? '').trim()
    if (!got) { empty++; continue }                              // branco → 0 (determinístico)
    if (normBlank(got) === normBlank(expected[i])) { score += per; exactCorrect++; continue }
    ambiguous.push({ j: ambiguous.length + 1, exp: expected[i], got })
  }

  // Sem ambíguos → 100% determinístico (sem IA, sem aleatoriedade).
  if (ambiguous.length === 0) {
    return {
      score: round2(Math.min(points, score)), max: points,
      feedback: `${exactCorrect}/${n} espaços certos${empty ? `, ${empty} em branco` : ''}.`,
      auto: true, ai_confidence: 1,
    }
  }

  // Ambíguos → pergunta à IA SÓ por estes: são sinónimos aceitáveis no contexto?
  const prompt = `Questão de "completar espaços" de ${subject}. Frase: "${q.text}".
Para cada par [esperado → resposta do aluno], diz se a resposta do aluno é um SINÓNIMO ou equivalente ACEITÁVEL no contexto da frase (não exijas o termo exacto, salvo se for termo técnico/científico preciso sem sinónimo). Ignora maiúsculas e acentos.
Pares:
${ambiguous.map(a => `${a.j}. "${a.exp}" → "${a.got}"`).join('\n')}
Responde APENAS com JSON: {"aceites": [<números dos pares aceites>]}`
  let aiOk = false, accepted = 0
  for (const p of gradingProviders()) {
    const text = await callOpenAICompat(
      p.url, p.key, p.model, prompt, 15_000, `FillSyn:${p.label}`, p.headers ?? {},
      'Responde APENAS com JSON válido.', 300, p.extraBody,
    )
    const parsed = text ? parseJsonObject(text) as { aceites?: unknown } | null : null
    if (parsed && Array.isArray(parsed.aceites)) {
      const ok = new Set((parsed.aceites as unknown[]).map(x => Number(x)))
      for (const a of ambiguous) if (ok.has(a.j)) { score += per; accepted++ }
      aiOk = true
      break
    }
  }
  return {
    score: round2(Math.min(points, score)), max: points,
    feedback: aiOk
      ? `${exactCorrect + accepted}/${n} espaços válidos (sinónimos aceites quando aplicável)${empty ? `, ${empty} em branco` : ''}.`
      : `${exactCorrect}/${n} espaços certos; ${ambiguous.length} por confirmar (sinónimos) — revê.`,
    // Se a IA não respondeu, fica por rever (não penaliza injustamente os sinónimos).
    auto: aiOk, ai_confidence: aiOk ? 0.85 : 0,
  }
}

// ── Limitador global de concorrência da correção por IA ────────────────────────
// Protege a quota quando uma turma inteira submete quase ao mesmo tempo: em vez de
// disparar dezenas de chamadas Gemini em paralelo (→ 429 em cadeia → notas a 0),
// limita as chamadas simultâneas. Partilhado por todas as correções da instância.
const GRADING_CONCURRENCY = 4
let activeGrading = 0
const gradingQueue: Array<() => void> = []
function acquireGradingSlot(): Promise<void> {
  if (activeGrading < GRADING_CONCURRENCY) { activeGrading++; return Promise.resolve() }
  return new Promise(resolve => gradingQueue.push(resolve))
}
function releaseGradingSlot(): void {
  activeGrading = Math.max(0, activeGrading - 1)
  const next = gradingQueue.shift()
  if (next) { activeGrading++; next() }
}

// ── Correcção completa de uma submissão ───────────────────────────────────────
export async function gradeSubmission(
  snapshot: TestSnapshot,
  answers: Record<string, string>,
): Promise<{
  details: Record<string, GradingDetail>
  totalScore: number
  maxScore: number
  pending: number   // questões abertas que a IA NÃO conseguiu corrigir (quota/falha)
}> {
  const questions = getAllQuestions(snapshot)
  const details: Record<string, GradingDetail> = {}

  const tasks = questions.map(async q => {
    const key = String(q.index)
    const raw = answers[key] ?? ''
    const calcKey = `calc_${key}`
    const calcHistory = answers[calcKey] ?? undefined

    if (q.type === 'multiple_choice' || q.type === 'true_false') {
      details[key] = (q.type === 'true_false' && (q.statements?.length ?? 0) >= 2)
        ? gradeTrueFalseMulti(q, raw)
        : gradeObjective(q, raw)
    } else if (q.type === 'matching') {
      details[key] = gradeMatching(q, raw)
    } else if (q.type === 'image_label') {
      details[key] = gradeImageLabel(q, raw)
    } else if (q.type === 'grid') {
      details[key] = gradeGrid(q, raw)
    } else {
      await acquireGradingSlot()
      try {
        details[key] = q.type === 'fill_blank'
          ? await gradeFillBlank(q, raw, snapshot.subject)
          : await gradeOpenWithAI(q, raw, snapshot.subject, calcHistory)
      } finally {
        releaseGradingSlot()
      }
    }
  })

  await Promise.all(tasks)

  const totalScore = Object.values(details).reduce((s, d) => s + d.score, 0)
  const maxScore   = questions.reduce((s, q) => s + q.points, 0)
  // "pending" = abertas marcadas auto:false (a IA não as conseguiu avaliar) →
  // a submissão NÃO deve ficar como "corrigida"; fica "por_corrigir" para re-tentar.
  const pending = Object.values(details).filter(d => d.auto === false).length

  return { details, totalScore, maxScore, pending }
}

// ── Re-correcção SELECTIVA ─────────────────────────────────────────────────────
// Re-corrige apenas as perguntas para as quais shouldRegrade() devolve true
// (ex.: só as afectadas por uma melhoria do motor) e PRESERVA tal como estavam as
// restantes — poupa tokens e não arrisca mexer no que já estava bem. Devolve a
// submissão inteira (perguntas re-corrigidas + preservadas) com o total recalculado.
export async function regradeSubmissionSelective(
  snapshot: TestSnapshot,
  answers: Record<string, string>,
  existing: Record<string, GradingDetail>,
  shouldRegrade: (q: Question) => boolean,
): Promise<{ details: Record<string, GradingDetail>; totalScore: number; maxScore: number; pending: number; regradedCount: number }> {
  const questions = getAllQuestions(snapshot)
  const details: Record<string, GradingDetail> = {}
  let regradedCount = 0

  const tasks = questions.map(async q => {
    const key = String(q.index)
    // Preserva se não é para re-corrigir E já existe correcção para a pergunta.
    if (!shouldRegrade(q) && existing[key]) { details[key] = existing[key]; return }
    regradedCount++
    const raw = answers[key] ?? ''
    const calcHistory = answers[`calc_${key}`] ?? undefined
    if (q.type === 'multiple_choice' || q.type === 'true_false') {
      details[key] = (q.type === 'true_false' && (q.statements?.length ?? 0) >= 2)
        ? gradeTrueFalseMulti(q, raw)
        : gradeObjective(q, raw)
    } else if (q.type === 'matching') {
      details[key] = gradeMatching(q, raw)
    } else if (q.type === 'image_label') {
      details[key] = gradeImageLabel(q, raw)
    } else if (q.type === 'grid') {
      details[key] = gradeGrid(q, raw)
    } else {
      await acquireGradingSlot()
      try {
        details[key] = q.type === 'fill_blank'
          ? await gradeFillBlank(q, raw, snapshot.subject)
          : await gradeOpenWithAI(q, raw, snapshot.subject, calcHistory)
      } finally {
        releaseGradingSlot()
      }
    }
  })
  await Promise.all(tasks)

  const totalScore = Object.values(details).reduce((s, d) => s + d.score, 0)
  const maxScore   = questions.reduce((s, q) => s + q.points, 0)
  const pending    = Object.values(details).filter(d => d.auto === false).length
  return { details, totalScore, maxScore, pending, regradedCount }
}
