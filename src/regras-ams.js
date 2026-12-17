// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Regras de negócio AMS PURAS, extraídas de src/cotacoes-voz.js e src/cobranca-vale.js (mesmo crédito/licença dos originais).
// Calculam situação de cotações, seleção para cobrar e filtragem "vencendo" sobre DADOS INJETADOS e RELÓGIO INJETADO.
// Este módulo NÃO importa nada: sem fs, config, processo, rede, variáveis de ambiente, Date.now() ou new Date() implícitos.
// O corpo das regras é cópia fiel do contrato atual (ordem, correlação, limites de hora/data). Limites conhecidos
// (comparação de telefone pelos 8 últimos dígitos, fallback por contato etc.) foram PRESERVADOS de propósito: ver docs/separacao-ams.md.

export const DIA = 86_400_000;
export const HORA_MS = 3_600_000;
export const JA_COBRADO_MS = 20 * HORA_MS; // não oferece de novo o que foi cobrado nas últimas 20 h
export const DIAS_ANTES_PADRAO = 2;
export const TOLERANCIA_RESPOSTA_MS = 60_000; // resposta até 1 min "antes" do envio ainda conta (relógios/ordem de gravação)

export const emailDe = (s) => (String(s || '').match(/[\w.+-]+@[\w.-]+\.\w+/) || [''])[0].toLowerCase();
export const digitos = (s) => String(s || '').replace(/\D/g, '');
export const fimFone = (s) => digitos(s).slice(-8); // compara pelos 8 últimos dígitos (com ou sem 9, DDI, DDD)
const semAcento = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function exigirAgora(agora) {
  if (typeof agora !== 'number' || !Number.isFinite(agora)) throw new TypeError('agora (ms) injetado é obrigatório');
}

/**
 * Pedidos enviados, cada um com a resposta (se veio). Equivale a situacao() de cotacoes-voz.js, com
 * `dados` = conteúdo já lido de eventos-cotacao.json e `agora` = Date.now() injetado.
 */
export function situacaoDe(dados, { agora, dias = 15 } = {}) {
  exigirAgora(agora);
  const { envios = {}, cotacoes = {} } = dados;
  const desde = agora - dias * DIA;
  const recebidas = Object.entries(cotacoes).map(([id, c]) => ({ id, ...c }));
  const lista = [];
  for (const e of Object.values(envios)) {
    const d = e.data || {}; const em = e.enviadoEm || Date.parse(d.data_hora) || 0;
    if (!d.numero_evento || em < desde) continue;
    const mail = emailDe(d.destinatario), fone = d.canal === 'whatsapp' ? fimFone(d.destinatario) : '';
    if (String(d.numero_evento) === '999999' || /teste/i.test(d.nome_fornecedor || '')) continue; // envios de teste
    // a correlação já diz para qual pedido a resposta veio (id_envio); senão, mesmo evento + mesmo contato
    const resposta = recebidas.find((c) => (c.correlacao?.candidatos || []).some((k) => k.id_envio && k.id_envio === d.id_envio) && (c.eventos || []).includes(String(d.numero_evento)))
      || recebidas.find((c) => (c.eventos || []).includes(String(d.numero_evento)) && (c.recebidaEm || 0) >= em - TOLERANCIA_RESPOSTA_MS &&
      ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)))
      // sem número do evento na resposta, mas do mesmo contato depois do envio
      || recebidas.find((c) => (c.recebidaEm || 0) >= em && ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)));
    lista.push({ idEnvio: d.id_envio, assunto: e.assunto || null, cobranca: e.cobranca || null, evento: String(d.numero_evento), fornecedor: d.nome_fornecedor || d.destinatario, canal: d.canal, destinatario: d.destinatario,
      item: d.referencia_item || '', enviadoEm: em, respondida: Boolean(resposta), respostaEm: resposta?.recebidaEm || null });
  }
  return lista.sort((a, b) => a.enviadoEm - b.enviadoEm);
}

// `agora` nos predicados por item: número (ms) OU função de relógio. A função só é chamada quando o original
// chamava Date.now() (preserva a amostragem por item, inclusive o curto-circuito).
const lerRelogio = (agora) => (typeof agora === 'function' ? agora() : agora);

/** Predicado por item de pendentes(): sem resposta e com pelo menos `minHoras` desde o envio. O relógio só é lido se !respondida. */
export const ehPendente = (x, agora, minHoras = 0) => !x.respondida && lerRelogio(agora) - x.enviadoEm >= minHoras * HORA_MS;

/** Equivale a pendentes(minHoras) de cotacoes-voz.js, sobre a lista de situacaoDe e UM `agora` fixo (snapshot). */
export const pendentesDe = (lista, agora, minHoras = 0) => {
  exigirAgora(agora);
  return lista.filter((x) => ehPendente(x, agora, minHoras));
};

/** 1º passo de paraCobrar(fala): só cálculos sobre a fala (feitos ANTES de ler/pendentes, como no original). */
export function prepararFalaCobranca(fala) {
  const num = (String(fala).match(/\b3\d{5}\b/) || [])[0];
  const s = semAcento(fala);
  return { num, s };
}

/** 2º passo de paraCobrar: escolhe entre os pendentes(0) já calculados. */
export function selecionarParaCobrar({ num, s }, pendentes) {
  let p = pendentes;
  if (num) p = p.filter((x) => x.evento === num);
  const porNome = p.filter((x) => s.includes(semAcento(x.fornecedor).split(/\s+/)[0]));
  return porNome.length ? porNome : p;
}

/** Equivale a paraCobrar(fala) de cotacoes-voz.js, sobre a lista de pendentes(0) já calculada. */
export const paraCobrarDe = (fala, pendentes) => selecionarParaCobrar(prepararFalaCobranca(fala), pendentes);

// ---------- data/hora de São Paulo (relógio injetado) ----------

const partesSP = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
// Exige Date válida ou número finito: `undefined` faria o Intl usar o relógio real implicitamente.
function exigirInstante(d) {
  if (d instanceof Date) {
    if (Number.isNaN(d.getTime())) throw new RangeError('Date inválida');
    return;
  }
  if (typeof d !== 'number' || !Number.isFinite(d)) throw new TypeError('instante (Date válida ou ms finito) injetado é obrigatório');
}
/** AAAA-MM-DD em São Paulo. `d` (Date válida ou ms finito) é obrigatório: não há "agora" implícito. */
export const hojeSPDe = (d) => { exigirInstante(d); const p = partesSP(d); return `${p.year}-${p.month}-${p.day}`; };
/** Hora cheia (0–23) em São Paulo. Mesmas exigências de hojeSPDe. */
export const horaSPDe = (d) => { exigirInstante(d); return Number(partesSP(d).hour); };
/** dias corridos de hoje até o prazo (AAAA-MM-DD): 0 = hoje, 1 = amanhã, negativo = já venceu. `hoje` é obrigatório. */
export const diasAte = (prazo, hoje) => Math.round((Date.parse(prazo + 'T12:00:00Z') - Date.parse(hoje + 'T12:00:00Z')) / DIA);

/** Mesma normalização de COBRANCA_DIAS_ANTES em cobranca-vale.js, mas sobre o valor recebido (nada lido do ambiente). */
export const normalizarDiasAntes = (valor) => Math.max(0, Math.min(10, Number(valor ?? DIAS_ANTES_PADRAO)));

// Etapas de vencendo(), exportadas para o wrapper manter a mesma amostragem de relógio POR ITEM.
export const anexarPrazo = (x, prazos) => ({ ...x, p: prazos[x.evento] });
export const dentroDoPrazo = (x, hoje, diasAntes) => x.p?.prazo && !x.p.encerrado && !x.p.naoEncontrado && diasAte(x.p.prazo, hoje) >= 0 && diasAte(x.p.prazo, hoje) <= diasAntes;
/** Cobrado nas últimas 20 h? O relógio (número ou função) só é lido quando há pedidaEm, como no original. */
export const cobradoRecentemente = (x, agora) => Boolean(x.cobranca?.pedidaEm && lerRelogio(agora) - Date.parse(x.cobranca.pedidaEm) < JA_COBRADO_MS);
export const completarVencendo = (x, hoje) => ({ ...x, prazo: x.p.prazo, dias: diasAte(x.p.prazo, hoje) });
export const compararVencendo = (a, b) => a.dias - b.dias || a.evento.localeCompare(b.evento);

/**
 * Itens a oferecer: sem resposta, prazo conhecido entre hoje e diasAntes, não encerrado, não cobrado nas últimas 20 h.
 * Equivale a vencendo(hoje, lista, prazos) de cobranca-vale.js (sem a busca assíncrona da lista).
 */
export function vencendoDe({ lista, prazos, hoje, agora, diasAntes = DIAS_ANTES_PADRAO }) {
  exigirAgora(agora);
  return lista.map((x) => anexarPrazo(x, prazos))
    .filter((x) => dentroDoPrazo(x, hoje, diasAntes))
    .filter((x) => !cobradoRecentemente(x, agora))
    .map((x) => completarVencendo(x, hoje))
    .sort(compararVencendo);
}
