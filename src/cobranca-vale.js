// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito: veja o arquivo NOTICE)
// Cobrança das cotações perto de vencer na Vale, todo dia de manhã:
//  1. o Vigia manda ao Dot (vigia.cotacao.conferir_prazos) os eventos com fornecedor SEM resposta;
//  2. o Dot lê o prazo de cada evento na planilha e devolve (informar_prazos_cotacao);
//  3. o Vigia fala quais vencem em até COBRANCA_DIAS_ANTES dias e pergunta "quer que eu cobre?";
//  4. com "cobra", avisa o Dot (vigia.cotacao.cobrar), que escreve a mensagem e envia pelo conector do Vigia.
// O Vigia em si não envia nada aqui: quem envia é o Dot, e só depois do "cobra" da usuária.
import crypto from 'node:crypto';
import { log, naFila, dizer } from './avisos.js';
import * as E from './eventos-cotacao.js';

const DIA = 86_400_000;
const DIAS_ANTES = Math.max(0, Math.min(10, Number(process.env.COBRANCA_DIAS_ANTES ?? 2)));
// O PC costuma ligar por volta das 8 h: tudo roda assim que o Vigia sobe (6 h e 7 h são só o mínimo, para nunca falar de madrugada).
const HORA_PEDIDO = 6, HORA_AVISO = 7, HORA_FIM = 19;
const ESPERA_DOT_MS = 15 * 60_000;                        // sem resposta do Dot em 15 min: avisa com os prazos que já tem
const ESPERA_NOTEBOOK_ATE = 10;                           // fala quando o notebook conectar (você ouve); depois das 10 h fala mesmo sem ele
const OFERTA_MS = 3 * 3_600_000;                          // "Vigia, cobra" vale por 3 h depois do aviso
const JA_COBRADO_MS = 20 * 3_600_000;                     // não oferece de novo o que foi cobrado nas últimas 20 h

const partesSP = (d = new Date()) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
export const hojeSP = (d = new Date()) => { const p = partesSP(d); return `${p.year}-${p.month}-${p.day}`; };
const horaSP = (d = new Date()) => Number(partesSP(d).hour);
/** dias corridos de hoje até o prazo (AAAA-MM-DD): 0 = hoje, 1 = amanhã, negativo = já venceu */
export const diasAte = (prazo, hoje = hojeSP()) => Math.round((Date.parse(prazo + 'T12:00:00Z') - Date.parse(hoje + 'T12:00:00Z')) / DIA);
const isoSP = (ms) => { const d = new Date(ms - 3 * 3_600_000); return d.toISOString().slice(0, 19) + '-03:00'; };
const juntar = (l) => (l.length <= 1 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`);
const quando = (n) => (n === 0 ? 'vence hoje' : n === 1 ? 'vence amanhã' : `vence em ${n} dias`);
const falarEvento = (n) => String(n).split('').join(' '); // "3 2 3 3 2 9": a voz lê dígito a dígito, sem "trezentos e vinte e três mil"

async function semResposta() {
  const { pendentes } = await import('./cotacoes-voz.js');
  return pendentes(20); // pedidos com pelo menos 20 h e sem resposta
}

/** Itens a oferecer: sem resposta, prazo conhecido entre hoje e DIAS_ANTES, não encerrado, não cobrado nas últimas 20 h. */
export async function vencendo(hoje = hojeSP(), lista = null, prazos = E.prazosEventos()) {
  lista ||= await semResposta();
  return lista.map((x) => ({ ...x, p: prazos[x.evento] }))
    .filter((x) => x.p?.prazo && !x.p.encerrado && !x.p.naoEncontrado && diasAte(x.p.prazo, hoje) >= 0 && diasAte(x.p.prazo, hoje) <= DIAS_ANTES)
    .filter((x) => !(x.cobranca?.pedidaEm && Date.now() - Date.parse(x.cobranca.pedidaEm) < JA_COBRADO_MS))
    .map((x) => ({ ...x, prazo: x.p.prazo, dias: diasAte(x.p.prazo, hoje) }))
    .sort((a, b) => a.dias - b.dias || a.evento.localeCompare(b.evento));
}

/** "Cotações da Vale perto de vencer sem resposta: evento 3 2 3 3 2 9 vence amanhã, falta Fornecedor X…" */
export function fraseAviso(itens) {
  const porEvento = new Map();
  for (const x of itens) { const g = porEvento.get(x.evento) || { evento: x.evento, dias: x.dias, nomes: [] }; g.nomes.push(x.fornecedor); porEvento.set(x.evento, g); }
  const grupos = [...porEvento.values()];
  const partes = grupos.slice(0, 4).map((g) => { const n = [...new Set(g.nomes)];
    return `evento ${falarEvento(g.evento)} ${quando(g.dias)}, ${n.length === 1 ? 'falta' : 'faltam'} ${juntar(n.slice(0, 3))}${n.length > 3 ? ` e mais ${n.length - 3}` : ''}`; });
  const resto = grupos.length > 4 ? ` E mais ${grupos.length - 4} eventos.` : '';
  return `${itens.length === 1 ? 'Uma cotação da Vale perto de vencer' : `${itens.length} cotações da Vale perto de vencer`} sem resposta do fornecedor: ${partes.join('; ')}.${resto} `
    + 'Quer que eu peça ao Dot para cobrar? Diga: cobra.';
}

let oferta = null; // { itens, ate }
export const ofertaAtiva = () => (oferta && oferta.ate > Date.now() ? oferta : null);

/** A usuária disse "cobra": avisa o Dot com os itens. → frase para falar */
export function autorizar(itens) {
  if (!itens?.length) return 'Não tem cobrança pendente agora.';
  const agora = Date.now();
  const id = 'cob_' + crypto.createHash('sha256').update(JSON.stringify([itens.map((x) => x.idEnvio).sort(), hojeSP()])).digest('base64url').slice(0, 26);
  const data = { id_cobranca: id, autorizado_em: isoSP(agora), itens: itens.map((x) => ({
    id_envio: x.idEnvio, canal: x.canal, destinatario: x.destinatario, numero_evento: x.evento, referencia_item: x.item || null,
    nome_fornecedor: x.fornecedor || null, enviado_em: isoSP(x.enviadoEm), assunto_original: x.canal === 'email' ? (x.assunto || null) : null, prazo: x.prazo || null })) };
  const n = E.avisarDotEvento(E.EVENTO_COBRAR, id, data);
  oferta = null;
  if (!n) {
    log(`cobrança Vale: autorizada (${itens.length} fornecedor(es)), mas o Dot não está assinado ao evento ${E.EVENTO_COBRAR}`);
    return 'O Dot não está ligado para receber a cobrança. Peça ao ChatGPT para assinar o evento de cobrança do Vigia. Por enquanto, nada foi enviado.';
  }
  E.marcarCobrado(itens.map((x) => x.idEnvio));
  log(`cobrança Vale: autorizada por voz → Dot (${itens.length} fornecedor(es): ${itens.map((x) => `${x.fornecedor} ev. ${x.evento}`).join(', ')})`);
  return itens.length === 1 ? `Pronto. Pedi ao Dot para cobrar ${itens[0].fornecedor}.` : `Pronto. Pedi ao Dot para cobrar ${itens.length} fornecedores.`;
}

const SIM = /\b(cobra|cobre|cobrar|cobrem|pode|sim|manda|mande|claro|bora|isso|ok)\b/;
const NAO = /\b(nao|agora nao|depois|deixa|esquece|cancela)\b/;
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function avisar() {
  const hoje = hojeSP();
  E.diaCobranca(hoje, { anunciadoEm: new Date().toISOString() });
  const itens = await vencendo(hoje);
  if (!itens.length) { log('cobrança Vale: nenhuma cotação sem resposta perto de vencer hoje'); return; }
  oferta = { itens, ate: Date.now() + OFERTA_MS };
  const frase = fraseAviso(itens);
  log(`cobrança Vale: ${frase}`);
  await naFila(async () => {
    const { perguntar } = await import('./conversa.js');
    const r = semAcento(await perguntar(dizer, frase, 'cobrar?'));
    if (r && SIM.test(r) && !NAO.test(r)) return dizer(autorizar(itens));
    if (r && NAO.test(r)) { oferta = null; return dizer('Tá bom, não cobro.'); }
    // não ouviu: a oferta fica valendo por 3 h ("Vigia, cobra as cotações")
  });
}

let tAviso = null;
function agendarAviso(ms) {
  clearTimeout(tAviso);
  tAviso = setTimeout(() => { tAviso = null; ciclo().catch((e) => log(`cobrança Vale: ${e.message}`)); }, ms);
  tAviso.unref?.();
}

/** Roda a cada 5 min: pede os prazos uma vez por dia e fala quando eles chegam (ou após 40 min). */
export async function ciclo(agora = new Date()) {
  const hoje = hojeSP(agora), h = horaSP(agora);
  const dia = E.diaCobranca(hoje);
  if (dia.anunciadoEm || h < HORA_PEDIDO || h >= HORA_FIM) return;
  if (!dia.pedidoEm) {
    const lista = await semResposta();
    if (!lista.length) { E.diaCobranca(hoje, { pedidoEm: agora.toISOString(), anunciadoEm: agora.toISOString() }); log('cobrança Vale: nenhuma cotação sem resposta hoje'); return; }
    const prazos = E.prazosEventos();
    const porEvento = new Map();
    for (const x of lista) { const g = porEvento.get(x.evento) || { numero_evento: x.evento, prazo_conhecido: prazos[x.evento]?.prazo || null, fornecedores_sem_resposta: [] };
      if (!g.fornecedores_sem_resposta.includes(x.fornecedor)) g.fornecedores_sem_resposta.push(String(x.fornecedor).slice(0, 120)); porEvento.set(x.evento, g); }
    const eventos = [...porEvento.values()].slice(0, 200);
    const n = E.avisarDotEvento(E.EVENTO_PRAZOS, `prz_${hoje}`, { id_pedido: `prz_${hoje}`, data: hoje, eventos });
    E.diaCobranca(hoje, { pedidoEm: agora.toISOString(), semDot: !n });
    log(`cobrança Vale: ${n ? 'pedi ao Dot' : 'Dot não assinado; uso'} os prazos de ${eventos.length} evento(s) com fornecedor sem resposta`);
    if (n) return; // espera o Dot (aoReceberPrazos) ou 40 min
  }
  const d = E.diaCobranca(hoje);
  const esperou = Date.now() - Date.parse(d.pedidoEm) >= ESPERA_DOT_MS;
  if (h < HORA_AVISO) return;
  if (!(d.semDot || d.prazosEm || esperou)) return;
  let notebook = true;
  try { notebook = (await import('./alto-falante.js')).conectado(); } catch {}
  if (!notebook && h < ESPERA_NOTEBOOK_ATE) return; // tenta de novo no próximo ciclo (5 min) ou quando o notebook conectar
  await avisar();
}

let relogio = null;
export function iniciarCobrancaVale() {
  if (relogio) return;
  E.aoReceberPrazos(() => {
    const hoje = hojeSP(), d = E.diaCobranca(hoje);
    if (!d.pedidoEm || d.anunciadoEm) return;
    E.diaCobranca(hoje, { prazosEm: new Date().toISOString() });
    agendarAviso(60_000); // o Dot pode mandar em lotes: espera 1 min antes de falar
  });
  relogio = setInterval(() => ciclo().catch((e) => log(`cobrança Vale: ${e.message}`)), 5 * 60_000);
  // o notebook conectou (bom dia): se os prazos já chegaram, fala logo depois da saudação
  import('./alto-falante.js').then((af) => af.aoConectar(() => agendarAviso(45_000))).catch(() => {});
  relogio.unref?.();
  agendarAviso(90_000); // depois de ligar (WhatsApp/e-mail já carregados)
}
