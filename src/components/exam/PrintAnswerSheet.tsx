'use client'
// Folha de respostas otimizada para OCR (aditivo). Gera, em janela própria, uma
// folha impressa com cabeçalho (nome/nº/turma + código da sessão) e zonas de
// resposta estruturadas: bolhas para objetivas, caixas com linhas para escritas.
// Não altera o print existente do teste.
import { type TestSnapshot, type Question } from '@/lib/exam/types'
import Link from 'next/link'
import { useSchoolProfile, type SchoolProfile } from '@/lib/hooks/useSchoolProfile'

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Identidade da escola no topo da folha. Segue a mesma regra da impressão normal do
// teste: cabeçalho oficial (imagem), quando existe; senão, logótipo + textos da escola.
function schoolHeader(p: SchoolProfile): string {
  if (p.headerDataUrl) {
    return `<img class="schoolhead" src="${p.headerDataUrl}" alt="Cabeçalho da escola">`
  }
  const hasText = Boolean(p.agrupamento || p.escola || p.concelho)
  if (!p.logoDataUrl && !hasText) return ''
  const logo = p.logoDataUrl ? `<img class="schoollogo" src="${p.logoDataUrl}" alt="Logótipo da escola">` : ''
  const text = hasText
    ? `<div class="schooltxt">
        ${p.agrupamento ? `<div class="sch-agr">${esc(p.agrupamento)}</div>` : ''}
        ${p.escola ? `<div class="sch-esc">${esc(p.escola)}</div>` : ''}
        ${p.concelho ? `<div class="sch-con">${esc(p.concelho)}</div>` : ''}
        ${p.anoLetivo ? `<div class="sch-ano">Ano letivo ${esc(p.anoLetivo)}</div>` : ''}
      </div>`
    : ''
  return `<div class="schoolblock">${logo}${text}</div>`
}

// Espera que todas as imagens da janela de impressão (cabeçalho, logótipo, figuras)
// estejam carregadas antes de imprimir; com um teto, para nunca bloquear a impressão.
function whenImagesReady(w: Window, maxMs: number): Promise<void> {
  const pending = Array.from(w.document.images)
    .filter(img => !img.complete)
    .map(img => new Promise<void>(resolve => {
      img.addEventListener('load', () => resolve(), { once: true })
      img.addEventListener('error', () => resolve(), { once: true })
    }))
  if (pending.length === 0) return Promise.resolve()
  const timeout = new Promise<void>(resolve => setTimeout(resolve, maxMs))
  return Promise.race([Promise.all(pending).then(() => undefined), timeout])
}

function optionLetters(q: Question): string[] {
  if (q.type === 'true_false') return ['V', 'F']
  const n = q.options?.length || 4
  return ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, Math.min(n, 6))
}

function answerZone(q: Question): string {
  if (q.type === 'multiple_choice' || q.type === 'true_false') {
    const bubbles = optionLetters(q).map(l => `<span class="bubble"><span class="o"></span>${l}</span>`).join('')
    return `<div class="bubbles">${bubbles}</div>`
  }
  if (q.type === 'fill_blank') return `<div class="lines">${'<div class="ln"></div>'.repeat(2)}</div>`
  const rows = q.type === 'long_answer' ? 8 : 3
  return `<div class="lines">${'<div class="ln"></div>'.repeat(rows)}</div>`
}

function clampPct(n: number): number {
  const v = Number(n)
  if (!isFinite(v)) return 50
  return Math.max(0, Math.min(100, v))
}

// Ilustração de apoio (data URL ou URL). Imprime como <img>, que sai bem no papel,
// com o crédito/atribuição por baixo, quando existe.
function illusZone(q: Question): string {
  if (!q.illustration) return ''
  const credit = String(q.illustrationCredit ?? '').trim()
  return `<div class="illus"><img src="${q.illustration}" alt="">${credit ? `<div class="cred">${esc(credit)}</div>` : ''}</div>`
}

// Legendar imagem: figura com marcadores numerados + linhas de legenda (uma por marcador).
// Em modo 'select', acrescenta um banco de palavras (as legendas baralhadas).
function figureZone(q: Question): string {
  const img = q.image
  const markers = img?.markers ?? []
  const fig = img?.src
    ? `<div class="figwrap"><img src="${img.src}" alt="">${markers.map((m, i) =>
        `<span class="mk" style="left:${clampPct(m.x)}%;top:${clampPct(m.y)}%">${i + 1}</span>`).join('')}</div>`
    : ''
  const labels = markers.map(m => esc(String(m.label ?? '').trim())).filter(Boolean)
  const bank = (img?.mode === 'select' && labels.length)
    ? `<div class="bank"><b>Banco:</b> ${[...labels].sort(() => Math.random() - 0.5).join(' &nbsp;·&nbsp; ')}</div>`
    : ''
  const lines = markers.length
    ? `<div class="leglines">${markers.map((_m, i) =>
        `<div class="legln"><b>${i + 1}.</b><span class="ln2"></span></div>`).join('')}</div>`
    : `<div class="lines">${'<div class="ln"></div>'.repeat(3)}</div>`
  return `<div class="figure">${fig}${bank}${lines}</div>`
}

// Grelha/tabela: imprime a matriz com células vazias para o aluno marcar X.
function gridZone(q: Question): string {
  const g = q.grid
  if (!g || !g.rows?.length || !g.columns?.length) return answerZone(q)
  const hint = g.mode === 'row' ? 'Marca um X por linha.'
    : g.mode === 'column' ? 'Marca um X por coluna.'
    : 'Marca com X todas as células correctas.'
  const head = `<tr><td class="corner"></td>${g.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr>`
  const rows = g.rows.map(r =>
    `<tr><th class="rowh">${esc(r)}</th>${g.columns.map(() => `<td class="cell"></td>`).join('')}</tr>`).join('')
  return `<div class="gridwrap"><div class="gridhint">${hint}</div><table class="grid">${head}${rows}</table></div>`
}

// Associação: Coluna A (numerada, com espaço para a letra) ↔ Coluna B (com letras).
function matchZone(q: Question): string {
  const m = q.match
  if (!m || !m.left?.length || !m.right?.length) return answerZone(q)
  const left = m.left.map(l =>
    `<div class="mrow"><b>${esc(l.key)}.</b> <span class="mt">${esc(l.text)}</span> <span class="mbox"></span></div>`).join('')
  const right = m.right.map(r =>
    `<div class="mrow"><b>${esc(r.key)})</b> <span class="mt">${esc(r.text)}</span></div>`).join('')
  return `<div class="matchwrap"><div class="gridhint">Escreve, em cada item da Coluna A, a letra correspondente da Coluna B.</div>
    <div class="match">
      <div class="mcol"><div class="mch">Coluna A</div>${left}</div>
      <div class="mcol"><div class="mch">Coluna B</div>${right}</div>
    </div></div>`
}

// V/F com várias afirmações: cada afirmação numerada (6.1, 6.2…) com bolhas V e F.
function statementsZone(q: Question): string {
  const st = q.statements ?? []
  const vf = '<span class="vf"><span class="bubble"><span class="o"></span>V</span><span class="bubble"><span class="o"></span>F</span></span>'
  const rows = st.map((s, i) =>
    `<div class="stmt"><span class="sn">${q.index}.${i + 1}</span><span class="st">${esc(s.text)}</span>${vf}</div>`).join('')
  return `<div class="stmts">${rows}</div>`
}

// Escolhe a zona de resposta correcta para cada tipo (figura/grelha/associação/afirmações
// têm a sua própria; o resto usa bolhas ou linhas).
function answerBlock(q: Question): string {
  if (q.type === 'image_label') return figureZone(q)
  if (q.type === 'grid') return gridZone(q)
  if (q.type === 'matching') return matchZone(q)
  if (Array.isArray(q.statements) && q.statements.length >= 2) return statementsZone(q)
  return answerZone(q)
}

export default function PrintAnswerSheet({
  title, accessCode, snapshot,
}: { title: string; accessCode: string; snapshot: TestSnapshot }) {
  const { profile, loaded } = useSchoolProfile()
  const schoolHeaderHtml = schoolHeader(profile)
  function print() {
    const renderQ = (q: Question): string => {
      const opts = (q.options?.length && q.type === 'multiple_choice')
        ? `<div class="opts">${q.options.map(o => esc(o)).join(' &nbsp; ')}</div>` : ''
      return `<div class="q">
        <div class="qh"><b>${q.index}.</b> <span class="pts">(${q.points} pt)</span> ${esc(q.text)}</div>
        ${opts}
        ${illusZone(q)}
        ${answerBlock(q)}
      </div>`
    }
    // Preserva a estrutura em grupos (Grupo I/II… + descrição). Sem grupos, lista simples.
    const groups = (snapshot.groups && snapshot.groups.length > 0)
      ? snapshot.groups
      : [{ label: '', description: '', questions: snapshot.questions ?? [] }]
    const body = groups.map(g => {
      const head = (g.label || g.description)
        ? `<div class="grp"><div class="grpl">${esc(g.label ?? '')}</div>${g.description ? `<div class="grpd">${esc(g.description)}</div>` : ''}</div>`
        : ''
      return head + (g.questions ?? []).map(renderQ).join('')
    }).join('')

    const html = `<!doctype html><html lang="pt-PT"><head><meta charset="utf-8">
<title>Folha de respostas — ${esc(title)}</title>
<style>
  /* Rodapé de página idêntico em TODAS as páginas: código da prova + numeração.
     Margem inferior maior reservada ao rodapé fixo. */
  @page { size: A4; margin: 14mm 14mm 20mm;
    @bottom-left  { content: "Prova ${esc(accessCode)}"; font: 8pt 'Courier New', monospace; color: #555; }
    @bottom-right { content: "Página " counter(page) " de " counter(pages); font: 8pt Arial, sans-serif; color: #555; }
  }
  * { box-sizing: border-box; }
  body { font: 11pt/1.4 Georgia, 'Times New Roman', serif; color: #111; margin: 0;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  img { max-width: 100%; }
  /* Reforço para navegadores que ignoram as margin-boxes do @page (ex.: Chrome):
     rodapé fixo repetido em cada página impressa. */
  .pagefoot { position: fixed; bottom: 4mm; left: 0; right: 0; display: flex;
    justify-content: space-between; font-size: 8pt; color: #555; padding: 0 2mm; }
  .pagefoot .c { font-family: 'Courier New', monospace; }
  @media screen { .pagefoot { display: none; } }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 6px; }
  .head h1 { font-size: 13pt; margin: 0 0 2px; }
  .head .sub { font-size: 9pt; color: #555; }
  .code { text-align: right; font-family: 'Courier New', monospace; }
  .code .lbl { font-size: 7pt; color: #777; letter-spacing: .5px; }
  .code .val { font-size: 15pt; font-weight: 700; letter-spacing: 2px; border: 2px solid #111; padding: 2px 8px; display: inline-block; }
  .idrow { display: flex; gap: 14px; font-size: 10pt; margin: 8px 0 12px; }
  .idrow .f { flex: 1; border-bottom: 1px solid #111; padding-bottom: 2px; }
  .idrow .f small { color: #777; font-size: 8pt; }
  .instr { font-size: 9.5pt; border: 1px solid #ccc; border-radius: 4px; padding: 6px 10px; margin: 0 0 12px; color: #333; }
  .grp { margin: 14px 0 8px; border-bottom: 1.5px solid #111; padding-bottom: 3px; page-break-after: avoid; page-break-inside: avoid; }
  .grpl { font-weight: 700; font-size: 11pt; }
  .grpd { font-size: 9pt; color: #555; margin-top: 2px; }
  .illus .cred { font-size: 7.5pt; color: #999; margin-top: 2px; }
  .q { margin: 0 0 11px; page-break-inside: avoid; }
  .qh { font-size: 10.5pt; }
  .qh .pts { color: #777; font-size: 8.5pt; }
  .opts { font-size: 9.5pt; color: #333; margin: 2px 0 3px 16px; }
  .bubbles { margin: 3px 0 0 16px; display: flex; gap: 16px; }
  .bubble { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; font-size: 10pt; }
  .bubble .o { width: 15px; height: 15px; border: 1.5px solid #111; border-radius: 50%; display: inline-block; }
  .lines { margin: 5px 0 0; }
  .ln { border-bottom: 1px solid #999; height: 18px; }
  .foot { margin-top: 10px; font-size: 7.5pt; color: #999; text-align: center; }
  .schoolhead { display: block; width: 100%; max-height: 40mm; object-fit: contain; margin-bottom: 8px; }
  /* Sem cabeçalho oficial em imagem: logótipo + textos da escola */
  .schoolblock { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; padding-bottom: 6px;
    border-bottom: 1px solid #999; page-break-inside: avoid; }
  .schoollogo { height: 16mm; width: auto; max-width: 32mm; object-fit: contain; flex: none; }
  .schooltxt { font-family: Arial, sans-serif; line-height: 1.3; }
  .sch-agr { font-size: 9.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #111; }
  .sch-esc { font-size: 9.5pt; font-weight: 600; color: #222; }
  .sch-con, .sch-ano { font-size: 8.5pt; color: #555; }
  /* Ilustração de apoio */
  .illus { margin: 5px 0; text-align: center; }
  .illus img { max-width: 72%; max-height: 60mm; object-fit: contain; }
  /* Legendar imagem: figura + marcadores + linhas de legenda */
  .figure { margin: 5px 0 0 16px; }
  .figwrap { position: relative; display: inline-block; max-width: 85%; }
  .figwrap img { max-width: 100%; max-height: 85mm; object-fit: contain; display: block; }
  .mk { position: absolute; transform: translate(-50%, -50%); min-width: 16px; height: 16px;
    padding: 0 2px; border: 1.5px solid #111; border-radius: 50%; background: #fff;
    font: 700 9px/14px Arial, sans-serif; text-align: center; color: #111; }
  .bank { font-size: 9.5pt; margin: 5px 0; }
  .leglines { margin-top: 6px; }
  .legln { display: flex; align-items: center; gap: 6px; margin: 3px 0; font-size: 10pt; }
  .legln .ln2 { flex: 1; border-bottom: 1px solid #999; height: 16px; }
  /* Grelha/tabela para marcar X */
  .gridwrap { margin: 5px 0 0 16px; }
  .gridhint { font-size: 8.5pt; color: #777; margin-bottom: 3px; }
  table.grid { border-collapse: collapse; font-size: 9.5pt; }
  table.grid th, table.grid td { border: 1px solid #111; padding: 3px 7px; text-align: center; vertical-align: middle; }
  table.grid th.rowh { text-align: left; font-weight: 600; }
  table.grid td.cell { width: 30px; height: 20px; }
  table.grid .corner { border: none; }
  /* Associação: duas colunas A ↔ B */
  .matchwrap { margin: 5px 0 0 16px; }
  .match { display: flex; gap: 24px; }
  .mcol { flex: 1; }
  .mch { font-size: 8pt; color: #777; font-weight: 700; margin-bottom: 3px; text-transform: uppercase; letter-spacing: .5px; }
  .mrow { font-size: 10pt; margin: 3px 0; display: flex; align-items: baseline; gap: 5px; }
  .mrow .mt { flex: 1; }
  .mbox { display: inline-block; width: 26px; border-bottom: 1px solid #111; align-self: flex-end; }
  /* V/F com várias afirmações */
  .stmts { margin: 5px 0 0 16px; }
  .stmt { display: flex; align-items: center; gap: 8px; font-size: 10pt; margin: 4px 0; }
  .stmt .sn { font-weight: 700; min-width: 32px; }
  .stmt .st { flex: 1; }
  .stmt .vf { display: flex; gap: 10px; }
</style></head><body>
  ${schoolHeaderHtml}
  <div class="head">
    <div><h1>${esc(title)}</h1><div class="sub">${esc(snapshot.subject)} · ${snapshot.yearLevel}.º ano · ${snapshot.totalPoints} pontos${snapshot.duration ? ` · ${snapshot.duration} min` : ''}</div></div>
    <div class="code"><div class="lbl">CÓDIGO DA PROVA</div><div class="val">${esc(accessCode)}</div></div>
  </div>
  <div class="idrow">
    <div class="f"><small>Nome</small></div>
    <div class="f" style="max-width:90px"><small>N.º</small></div>
    <div class="f" style="max-width:90px"><small>Turma</small></div>
  </div>
  ${snapshot.instructions ? `<div class="instr">${esc(snapshot.instructions)}</div>` : ''}
  ${body}
  <div class="foot">Escreve dentro das zonas indicadas e preenche a bolha correta a caneta escura. Não escrevas fora das margens. Entrega TODAS as páginas.</div>
  <div class="pagefoot"><span class="c">Prova ${esc(accessCode)}</span><span>Folha de respostas</span></div>
</body></html>`

    const w = window.open('', '_blank', 'width=800,height=1000')
    if (!w) return
    w.document.write(html)
    w.document.close()
    w.focus()
    // O cabeçalho pode ser uma imagem de ~2 MB (base64): imprimir só depois de carregar,
    // em vez de um atraso fixo, que deixava o cabeçalho/logótipo de fora da impressão.
    void whenImagesReady(w, 8000).then(() => setTimeout(() => w.print(), 150))
  }

  const hasSchoolIdentity = Boolean(
    profile.headerDataUrl || profile.logoDataUrl || profile.agrupamento || profile.escola,
  )

  return (
    <div>
      <button onClick={print}
        className="w-full rounded-2xl border p-3 text-sm font-medium transition-colors"
        style={{ borderColor: '#0D1B2A20', color: '#0D1B2A', background: 'white' }}>
        🖨️ Imprimir folha de respostas (otimizada para OCR)
      </button>
      {loaded && !hasSchoolIdentity && (
        <p className="mt-1 px-1 text-xs" style={{ color: '#6B7280' }}>
          Sem cabeçalho nem logótipo da escola neste navegador — a folha sai sem eles.{' '}
          <Link href="/dashboard/settings" className="underline">Configurar o perfil da escola</Link>
        </p>
      )}
    </div>
  )
}
