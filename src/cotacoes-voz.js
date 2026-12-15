// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Cotações por voz: "quais fornecedores ainda não responderam o evento 300123?", "quais cotações estão pendentes?",
// e a cobrança ("Vigia, cobra o evento 300123"). Lê o registro que o Vigia já mantém para o Dot
// (dados/eventos-cotacao.json): pedidos enviados (envios) e respostas recebidas (cotacoes). Só leitura.
import fs from 'node:fs';
import path from 'node:path';
import { DADOS } from './config.js';

const ARQ = path.join(DADOS, 'eventos-cotacao.json');
const DIA = 86_400_000;
function ler() { try { return JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch { return { envios: {}, cotacoes: {} }; } }
const emailDe = (s) => (String(s || '').match(/[\w.+-]+@[\w.-]+\.\w+/) || [''])[0].toLowerCase();
const digitos = (s) => String(s || '').replace(/\D/g, '');
const fimFone = (s) => digitos(s).slice(-8); // compara pelos 8 últimos dígitos (com ou sem 9, DDI, DDD)
const quando = (ms) => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const idade = (ms) => { const d = Math.floor((Date.now() - ms) / DIA); return d <= 0 ? 'hoje' : d === 1 ? 'há 1 dia' : `há ${d} dias`; };

/** pedidos enviados, cada um com a resposta (se veio) */
export function situacao({ dias = 15 } = {}) {
  const { envios = {}, cotacoes = {} } = ler();
  const desde = Date.now() - dias * DIA;
  const recebidas = Object.entries(cotacoes).map(([id, c]) => ({ id, ...c }));
  const lista = [];
  for (const e of Object.values(envios)) {
    const d = e.data || {}; const em = e.enviadoEm || Date.parse(d.data_hora) || 0;
    if (!d.numero_evento || em < desde) continue;
    const mail = emailDe(d.destinatario), fone = d.canal === 'whatsapp' ? fimFone(d.destinatario) : '';
    if (String(d.numero_evento) === '999999' || /teste/i.test(d.nome_fornecedor || '')) continue; // envios de teste
    // a correlação já diz para qual pedido a resposta veio (id_envio); senão, mesmo evento + mesmo contato
    const resposta = recebidas.find((c) => (c.correlacao?.candidatos || []).some((k) => k.id_envio && k.id_envio === d.id_envio) && (c.eventos || []).includes(String(d.numero_evento)))
      || recebidas.find((c) => (c.eventos || []).includes(String(d.numero_evento)) && (c.recebidaEm || 0) >= em - 60_000 &&
      ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)))
      // sem número do evento na resposta, mas do mesmo contato depois do envio
      || recebidas.find((c) => (c.recebidaEm || 0) >= em && ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)));
    lista.push({ idEnvio: d.id_envio, assunto: e.assunto || null, cobranca: e.cobranca || null, evento: String(d.numero_evento), fornecedor: d.nome_fornecedor || d.destinatario, canal: d.canal, destinatario: d.destinatario,
      item: d.referencia_item || '', enviadoEm: em, respondida: Boolean(resposta), respostaEm: resposta?.recebidaEm || null });
  }
  return lista.sort((a, b) => a.enviadoEm - b.enviadoEm);
}

export const pendentes = (minHoras = 0) => situacao().filter((x) => !x.respondida && Date.now() - x.enviadoEm >= minHoras * 3600_000);

/** bloco de texto para o assistente, quando a pergunta fala de cotação/evento/fornecedor */
export function contextoCotacoes(pergunta) {
  const nums = [...new Set((String(pergunta).match(/\b3\d{5}\b/g) || []))];
  const todas = situacao();
  if (!todas.length) return '';
  const linha = (x) => `evento ${x.evento} · ${x.fornecedor} (${x.canal}) · pedido ${quando(x.enviadoEm)} · ${x.respondida ? `RESPONDEU ${quando(x.respostaEm)}` : `SEM RESPOSTA (${idade(x.enviadoEm)})`}${x.item ? ` · item ${x.item}` : ''}`;
  if (nums.length) {
    const doEvento = todas.filter((x) => nums.includes(x.evento));
    if (!doEvento.length) return `COTAÇÕES: não há pedido registrado para o evento ${nums.join(', ')} nos últimos 15 dias.`;
    return `COTAÇÕES do evento ${nums.join(', ')} (pedidos enviados pelo Vigia/ChatGPT):\n${doEvento.map(linha).join('\n')}`;
  }
  const pend = todas.filter((x) => !x.respondida);
  const resp = todas.filter((x) => x.respondida);
  return `COTAÇÕES dos últimos 15 dias: ${todas.length} pedidos, ${resp.length} respondidos, ${pend.length} sem resposta.\n` +
    `Sem resposta (mais antigos primeiro):\n${pend.slice(0, 25).map(linha).join('\n') || '(nenhum)'}\n` +
    `Respondidos recentes:\n${resp.slice(-10).map(linha).join('\n') || '(nenhum)'}\n` +
    '(O valor cotado não fica neste registro: se perguntarem preço, procure nas mensagens/e-mails do fornecedor.)';
}

/** frase curta para o "bom dia" e a cobrança automática */
export function fraseCobranca(minHoras = 48) {
  const p = pendentes(minHoras);
  if (!p.length) return '';
  const ev = [...new Set(p.map((x) => x.evento))];
  // fala curta: quantos e os 3 mais antigos (a lista inteira fica para "Vigia, quais cotações estão pendentes?")
  const antigos = p.slice(0, 3).map((x) => `${x.fornecedor} do evento ${x.evento}`);
  return `${p.length === 1 ? 'Tem uma cotação' : `Tem ${p.length} cotações`} sem resposta há mais de ${Math.round(minHoras / 24)} dias, em ${ev.length} ${ev.length === 1 ? 'evento' : 'eventos'}. ` +
    `As mais antigas: ${antigos.join(', ')}. Para cobrar, diga: Vigia, cobra o evento, e o número.`;
}

/** "cobra o evento 300123 (do fornecedor X)" → pedidos sem resposta desse evento (para montar a cobrança) */
export function paraCobrar(fala) {
  const num = (String(fala).match(/\b3\d{5}\b/) || [])[0];
  const s = String(fala).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let p = pendentes(0);
  if (num) p = p.filter((x) => x.evento === num);
  const porNome = p.filter((x) => s.includes(String(x.fornecedor).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/)[0]));
  return porNome.length ? porNome : p;
}

export const textoCobranca = (x) => `Bom dia! Tudo bem? Passando para saber se conseguiu ver a solicitação de cotação do evento ${x.evento}${x.item ? ` (item ${x.item})` : ''}. Fico no aguardo, obrigado!`;
