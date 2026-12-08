// ── Corrige inconsistências entre o markScheme (texto livre com pontos parcelares,
// ex: "Conteúdo (16pt) + Organização (12pt) = 28pt") e o "points" total da questão.
// A IA por vezes erra a soma, ou um passo de normalização posterior altera "points"
// depois do markScheme já estar escrito — sem isto, a correcção automática recebe
// um prompt contraditório (cotação máxima vs. critérios que não somam o mesmo) e
// falha ou produz uma rubrica que não bate certo com o total. ──────────────────────

const POINT_RE = /(=\s*)?(\d+(?:[.,]\d+)?)(\s*)(pts?|pontos?)\b/gi

// Decide se um token "N pt/pontos" é uma REAFIRMAÇÃO DO TOTAL (não um critério
// parcelar). É total quando:
//  (a) vem com "= " ("… = 28pt"); ou
//  (b) é precedido, no mesmo critério (até ao ";" anterior), pela palavra "total"
//      sem um "(" pelo meio — ex: "Total de 6 pontos, distribuídos…"; ou
//  (c) é seguido de "… no total / ao todo / no conjunto".
// Sem isto, a frase em prosa "Total de 6 pontos" era contada como uma parcela de
// 6, corrompendo a soma e a reescala (cabeçalho e critérios deixavam de bater).
function isTotalToken(markScheme: string, eq: string | undefined, index: number): boolean {
  if (eq) return true
  const before = markScheme.slice(Math.max(0, index - 30), index)
  const seg = before.split(';').pop() ?? before
  const totalIdx = seg.toLowerCase().lastIndexOf('total')
  if (totalIdx !== -1 && !seg.slice(totalIdx).includes('(')) return true
  const after = markScheme.slice(index, index + 24).toLowerCase()
  return /\bno\s+total\b|\bao\s+todo\b|\bno\s+conjunto\b/.test(after)
}

export function fixMarkSchemeSum(markScheme: string | undefined, points: number): string | undefined {
  // Alguns caminhos legados (ex: importação de documentos) podem gravar um
  // markScheme estruturado (objecto) em vez de texto — nunca assumir string.
  if (!markScheme || !points || typeof markScheme !== 'string') return markScheme

  const all = [...markScheme.matchAll(POINT_RE)]
  if (all.length === 0) return markScheme

  // Os tokens de total (restated ou em prosa) forçam-se sempre a "points" e nunca
  // entram na reescala proporcional; só as parcelas verdadeiras é que são reescaladas.
  const criteria = all.filter(m => !isTotalToken(markScheme, m[1], m.index ?? 0))
  const totals = all.filter(m => isTotalToken(markScheme, m[1], m.index ?? 0))
  if (criteria.length === 0) return markScheme

  const values = criteria.map(m => parseFloat(m[2].replace(',', '.')))
  const sum = values.reduce((a, b) => a + b, 0)
  if (sum === 0) return markScheme

  const needsFix = Math.abs(sum - points) >= 0.01
  const totalMismatched = totals.some(m => Math.abs(parseFloat(m[2].replace(',', '.')) - points) >= 0.01)
  if (!needsFix && !totalMismatched) return markScheme

  // Reescala proporcionalmente e arredonda a inteiros com soma exacta = points
  // (método do maior resto — evita que arredondamentos independentes desviem o total).
  const scaled = values.map(v => (v / sum) * points)
  const floors = scaled.map(Math.floor)
  const remainder = points - floors.reduce((a, b) => a + b, 0)
  const order = scaled
    .map((v, i) => ({ i, frac: v - floors[i] }))
    .sort((a, b) => b.frac - a.frac)
  const corrected = [...floors]
  for (let k = 0; k < remainder && k < order.length; k++) corrected[order[k].i] += 1

  let ci = 0
  return markScheme.replace(POINT_RE, (_match, eq: string | undefined, _num: string, space: string, unit: string, offset: number) => {
    if (isTotalToken(markScheme, eq, offset)) return `${eq ?? ''}${points}${space}${unit}`
    return `${corrected[ci++]}${space}${unit}`
  })
}
