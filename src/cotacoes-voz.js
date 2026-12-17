// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Cotações por voz: "quais fornecedores ainda não responderam o evento 300123?", "quais cotações estão pendentes?",
// e a cobrança ("Vigia, cobra o evento 300123"). Lê o registro que o Vigia já mantém para o Dot
// (dados/eventos-cotacao.json): pedidos enviados (envios) e respostas recebidas (cotacoes). Só leitura.
import fs from 'node:fs';
import path from 'node:path';
import { DADOS } from './config.js';
// As regras de cálculo (situação, pendentes, seleção para cobrar) são puras e vivem em regras-ams.js (ver docs/separacao-ams.md);
// aqui ficam a leitura do registro, o relógio real e os textos.
import { situacaoDe, ehPendente, prepararFalaCobranca, selecionarParaCobrar } from './regras-ams.js';

const ARQ = path.join(DADOS, 'eventos-cotacao.json');
const DIA = 86_400_000;
function ler() { try { return JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch { return { envios: {}, cotacoes: {} }; } }
const quando = (ms) => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const idade = (ms) => { const d = Math.floor((Date.now() - ms) / DIA); return d <= 0 ? 'hoje' : d === 1 ? 'há 1 dia' : `há ${d} dias`; };

/** pedidos enviados, cada um com a resposta (se veio) */
export function situacao({ dias = 15 } = {}) {
  const dados = ler(); // primeiro lê o registro; só depois amostra o relógio (argumento abaixo)
  return situacaoDe(dados, { agora: Date.now(), dias });
}

// O relógio é amostrado POR ITEM (e só para itens sem resposta), como antes da extração.
export const pendentes = (minHoras = 0) => situacao().filter((x) => ehPendente(x, () => Date.now(), minHoras));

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
  const preparo = prepararFalaCobranca(fala); // cálculos sobre a fala ANTES de ler o registro (pendentes)
  return selecionarParaCobrar(preparo, pendentes(0));
}

export const textoCobranca = (x) => `Bom dia! Tudo bem? Passando para saber se conseguiu ver a solicitação de cotação do evento ${x.evento}${x.item ? ` (item ${x.item})` : ''}. Fico no aguardo, obrigado!`;
