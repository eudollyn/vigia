// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Assistente com ferramentas: a IA decide sozinha o que precisa (buscar no histórico inteiro do WhatsApp, ver
// e-mails, cotações, lembretes, música, quem está esperando resposta) em vez de responder só com um pedaço das
// mensagens. Você fala do seu jeito ("vê o que a Ana mandou e me lembra de responder às 3").
// Segurança: nenhuma ferramenta ENVIA mensagem. "preparar_mensagem" só abre o fluxo de sempre (lê de volta e
// só envia com a sua confirmação). Se nenhuma IA com ferramentas responder, o assistente antigo responde.
import { config, aplicarApelidos } from './config.js';
import * as mem from './memoria.js';

const e = process.env;
const PROVEDORES = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', chave: () => e.GROQ_API_KEY, modelo: () => e.GROQ_MODELO || 'openai/gpt-oss-120b', extra: { reasoning_effort: 'low' } },
  nvidia: { url: 'https://integrate.api.nvidia.com/v1/chat/completions', chave: () => e.NVIDIA_API_KEY, modelo: () => e.NVIDIA_MODELO || 'nvidia/nemotron-3.5-super-vl-120b-a12b', extra: { chat_template_kwargs: { enable_thinking: false } } },
  // Gemini também fala o formato OpenAI (com ferramentas); entra por último porque a cota grátis é pequena
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', chave: () => config.geminiChave, modelo: () => config.geminiModelo, extra: {} },
};
const semFerramentas = new Set(); // provedor que respondeu 400 a "tools": não tenta de novo nesta execução

let zap = null; // { bancoWhatsApp, buscarDestino } (só existe com o Vigia rodando; nos testes vem de fora)
export const definirZap = (z) => { zap = z; };

const sa = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const semEmoji = (s) => String(s || '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim();
const quando = (ms) => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// ---------- ferramentas ----------
export const FERRAMENTAS = [
  { nome: 'buscar_mensagens', desc: 'Procura mensagens no histórico COMPLETO do WhatsApp (recebidas e enviadas). Use para "última mensagem de X", "o que X falou sobre Y", "quando X mandou...", "o que eu respondi pro X". Sem pessoa, procura em todas as conversas.',
    params: { pessoa: { type: 'string', description: 'nome ou apelido do contato (como foi falado)' }, texto: { type: 'string', description: 'palavra ou assunto para procurar' }, dias: { type: 'integer', description: 'quantos dias para trás (padrão 30)' }, direcao: { type: 'string', enum: ['recebidas', 'enviadas', 'todas'] }, limite: { type: 'integer', description: 'quantas mensagens (padrão 15, máximo 40)' } } },
  { nome: 'esperando_resposta', desc: 'Lista quem mandou mensagem no WhatsApp e ainda está esperando resposta do dono (conversas diretas), mais antigas primeiro.', params: {} },
  { nome: 'emails_recentes', desc: 'E-mails recebidos nos últimos dias (remetente, assunto e resumo).', params: { de: { type: 'string', description: 'filtrar pelo remetente' }, dias: { type: 'integer' } } },
  { nome: 'cotacoes', desc: 'Situação das cotações (pedidos a fornecedores): quem respondeu e quem não respondeu, por evento.', params: { evento: { type: 'string', description: 'número do evento (6 dígitos), se falado' } } },
  { nome: 'lembretes', desc: 'Lista, cria ou apaga lembretes. Para criar, mande a frase com horário, ex.: "amanhã às 15h ligar para o cliente".', params: { acao: { type: 'string', enum: ['listar', 'criar', 'apagar'] }, frase: { type: 'string', description: 'para criar: o que e quando; para apagar: palavra do lembrete ou "todos"' } }, obrig: ['acao'] },
  { nome: 'musica', desc: 'Controla a música tocando no notebook (Spotify etc.): troca, pausa, aumenta/abaixa o volume, ou diz qual está tocando.', params: { acao: { type: 'string', enum: ['proxima', 'anterior', 'pausar', 'tocar', 'aumentar', 'abaixar', 'qual'] } }, obrig: ['acao'] },
  { nome: 'preparar_mensagem', desc: 'Prepara uma mensagem de WhatsApp para alguém. NÃO envia: depois da sua resposta o Vigia lê a mensagem de volta e só envia se o dono confirmar. Use quando o dono pedir para mandar/responder algo.',
    params: { pessoa: { type: 'string' }, texto: { type: 'string', description: 'a mensagem, no jeito informal do dono' } }, obrig: ['pessoa', 'texto'] },
  { nome: 'guardar_fato', desc: 'Guarda na memória um fato duradouro que o dono contou (pessoas, clientes, fornecedores, preferências). Nunca senhas.', params: { fato: { type: 'string' } }, obrig: ['fato'] },
];
const paraOpenAI = () => FERRAMENTAS.map((f) => ({ type: 'function', function: { name: f.nome, description: f.desc, parameters: { type: 'object', properties: f.params, required: f.obrig || [] } } }));

function acharPessoa(nome) {
  if (!zap?.buscarDestino || !nome) return { erro: 'agenda indisponível' };
  const r = zap.buscarDestino(aplicarApelidos(String(nome)));
  if (r.tipo === 'ok') return { destino: r.destino };
  if (r.tipo === 'varios') return { varios: r.opcoes.map((o) => semEmoji(o.de)) };
  return { erro: `não achei "${nome}" na agenda` };
}

/** executa uma ferramenta → { texto (para a IA), acao? (comando para depois da resposta) } */
export async function executar(nome, args = {}) {
  try {
    if (nome === 'buscar_mensagens') {
      const b = zap?.bancoWhatsApp?.(); if (!b) return { texto: 'O banco do WhatsApp não está disponível agora.' };
      const dias = Math.min(Math.max(Number(args.dias) || 30, 1), 365);
      const limite = Math.min(Math.max(Number(args.limite) || 15, 1), 40);
      const f = { desde: Math.floor(Date.now() / 1000) - dias * 86400, limite, ordem: 'recentes' };
      let quem = '';
      if (args.pessoa) {
        const p = acharPessoa(args.pessoa);
        if (p.varios) return { texto: `Há mais de um contato parecido com "${args.pessoa}": ${p.varios.join(', ')}. Pergunte ao dono qual é.` };
        if (p.erro) return { texto: p.erro + '. Pergunte ao dono o nome do contato.' };
        f.conversas = [...new Set([p.destino.jid, b.canonico?.(p.destino.jid)].filter(Boolean))];
        quem = semEmoji(p.destino.de);
      }
      if (args.texto) { f.termo = String(args.texto); f.todasPalavras = true; }
      if (args.direcao === 'recebidas' || args.direcao === 'enviadas') f.direcao = args.direcao;
      if (!args.pessoa) f.grupos = 'excluir';
      const r = b.consultar(f);
      if (!r.linhas.length) return { texto: `Nenhuma mensagem${quem ? ` com ${quem}` : ''}${args.texto ? ` sobre "${args.texto}"` : ''} nos últimos ${dias} dias.` };
      const linhas = r.linhas.slice().reverse().map((m) => {
        const autor = m.de_mim ? 'Você' : m.grupo ? `${semEmoji(m.remetente_nome) || 'alguém'} (grupo ${semEmoji(m.conversa_nome)})` : (quem || semEmoji(m.conversa_nome) || semEmoji(m.remetente_nome) || 'contato');
        return `[${quando(m.ts * 1000)}] ${autor}: ${String(m.texto || `[${m.tipo}]`).replace(/\s+/g, ' ').slice(0, 300)}`;
      });
      return { texto: `${quem ? `Conversa com ${quem}` : 'Mensagens'} (mais antigas primeiro; "Você" é o dono):\n${linhas.join('\n')}` };
    }
    if (nome === 'esperando_resposta') {
      const { whatsSemResposta } = await import('./pendencias.js');
      const l = whatsSemResposta(30);
      if (!l.length) return { texto: 'Ninguém esperando resposta no WhatsApp.' };
      return { texto: l.slice(0, 12).map((p) => `${semEmoji(p.nome)}: mandou ${quando(p.recebida)}`).join('\n') };
    }
    if (nome === 'emails_recentes') {
      const { lerHistorico, linha } = await import('./historico.js');
      const dias = Math.min(Math.max(Number(args.dias) || 3, 1), 7);
      const desde = Date.now() - dias * 86_400_000;
      let l = lerHistorico().filter((x) => x.canal === 'email' && Date.parse(x.quando) >= desde && x.prioridade !== 'baixa');
      if (args.de) l = l.filter((x) => sa(x.de).includes(sa(args.de)));
      return { texto: l.length ? l.slice(-15).map(linha).join('\n') : 'Nenhum e-mail encontrado nesse período.' };
    }
    if (nome === 'cotacoes') {
      const C = await import('./cotacoes-voz.js');
      const ctx = C.contextoCotacoes(args.evento ? `evento ${args.evento}` : 'cotações pendentes');
      return { texto: ctx || 'Nenhum pedido de cotação registrado nos últimos 15 dias.' };
    }
    if (nome === 'lembretes') {
      const L = await import('./lembretes.js');
      if (args.acao === 'criar') {
        const r = await L.criarLembrete(String(args.frase || ''));
        if (r.ok) return { texto: `Lembrete criado: ${L.quandoFalado(r.lembrete.quando)}, ${r.lembrete.texto}.` };
        return { texto: r.motivo === 'passado' ? 'Esse horário já passou.' : 'Não entendi o horário: peça ao dono o horário do lembrete.' };
      }
      if (args.acao === 'apagar') { const n = L.apagarLembretes(String(args.frase || '')); return { texto: n ? `${n} lembrete(s) apagado(s).` : 'Nenhum lembrete com isso.' }; }
      const l = L.pendentesLembretes();
      return { texto: l.length ? l.slice(0, 10).map((x) => `${L.quandoFalado(x.quando)}: ${x.texto}${x.repetir ? ` (repete: ${L.falarRepeticao(x.repetir)})` : ''}`).join('\n') : 'Nenhum lembrete marcado.' };
    }
    if (nome === 'musica') {
      const M = await import('./musica.js');
      const m = M.estadoMusica();
      if (!m.instalado || !m.ativo) return { texto: 'Nada tocando no notebook agora (ou o leitor de música não está ligado).' };
      if (args.acao === 'qual') return { texto: `Tocando: ${m.titulo} — ${m.artista}${m.tocando ? '' : ' (pausada)'}.` };
      M.executarMusicaFalada(args.acao);
      return { texto: `Feito (${args.acao}). Música atual: ${m.titulo} — ${m.artista}.` };
    }
    if (nome === 'preparar_mensagem') {
      const pessoa = String(args.pessoa || '').trim(), texto = String(args.texto || '').trim();
      if (!pessoa || !texto) return { texto: 'Faltou a pessoa ou o texto.' };
      const p = acharPessoa(pessoa);
      if (p.varios) return { texto: `Há mais de um contato parecido com "${pessoa}": ${p.varios.join(', ')}. Pergunte ao dono qual é antes de preparar.` };
      const para = p.destino ? semEmoji(p.destino.de) : pessoa;
      return { texto: `Mensagem preparada para ${para}, ainda NÃO enviada. Responda apenas algo como "Beleza, vou ler a mensagem para ${para} para você conferir." (não diga que enviou nem que já leu).`,
        acao: { c: 'enviar', t: `manda mensagem para ${para} dizendo ${texto}` } };
    }
    if (nome === 'guardar_fato') {
      const f = mem.lembrarFato(String(args.fato || ''));
      return { texto: f ? `Guardado: ${f}` : 'Não guardei (curto demais ou parece senha).' };
    }
    return { texto: `Ferramenta desconhecida: ${nome}` };
  } catch (err) {
    return { texto: `A ferramenta ${nome} falhou: ${err.message}` };
  }
}

// ---------- conversa com ferramentas ----------
async function chamar(nome, mensagens, prazoMs) {
  const p = PROVEDORES[nome];
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.chave()}` },
    body: JSON.stringify({ model: p.modelo(), temperature: 0.3, max_tokens: 1200, tools: paraOpenAI(), tool_choice: 'auto', messages: mensagens, ...p.extra }),
    signal: AbortSignal.timeout(prazoMs),
  });
  if (!r.ok) {
    let det = ''; try { det = (await r.text()).slice(0, 160); } catch {}
    const err = new Error(`${nome} ${r.status} ${det}`); err.status = r.status; throw err;
  }
  return (await r.json()).choices?.[0]?.message || {};
}

/**
 * sistema/historico/pergunta como no assistente comum → { resposta, via, acao? } ou null (nenhuma IA com ferramentas
 * conseguiu; o chamador usa o caminho antigo). ia = funções do assistente.js (ordem pela velocidade e "esfriar").
 */
export async function responderComFerramentas({ sistema, historico, pergunta, log = () => {}, ia, totalMs = 22_000 }) {
  const prontos = Object.keys(PROVEDORES).filter((n) => PROVEDORES[n].chave() && !semFerramentas.has(n));
  const chaveEsfria = (n) => (n === 'gemini' ? 'gemini:' + config.geminiModelo : n);
  const ordem = ia.maisRapidos(prontos.map(chaveEsfria)).map((c) => (c.startsWith('gemini:') ? 'gemini' : c));
  const ini = Date.now();
  for (const nome of ordem) {
    const msgs = [{ role: 'system', content: sistema },
      ...historico.map((t) => ({ role: t.quem === 'eu' ? 'user' : 'assistant', content: t.texto })), { role: 'user', content: pergunta }];
    let acao = null; const usadas = [];
    try {
      for (let volta = 0; volta < 5; volta++) {
        const resta = totalMs - (Date.now() - ini);
        if (resta < 2000) throw new Error('tempo esgotado');
        const t0 = Date.now();
        const m = await chamar(nome, msgs, Math.min(9000, resta));
        ia.anotarTempo(chaveEsfria(nome), Date.now() - t0);
        const chamadas = m.tool_calls || [];
        if (!chamadas.length) {
          const resposta = String(m.content || '').trim();
          if (!resposta) throw new Error('resposta vazia');
          return { resposta, via: `${nome}${usadas.length ? ` + ${usadas.join(', ')}` : ''} ${((Date.now() - ini) / 1000).toFixed(1)}s`, acao };
        }
        msgs.push({ role: 'assistant', content: m.content || '', tool_calls: chamadas });
        for (const c of chamadas) {
          let args = {}; try { args = JSON.parse(c.function?.arguments || '{}'); } catch {}
          const r = await executar(c.function?.name, args);
          usadas.push(c.function?.name);
          log(`assistente: ferramenta ${c.function?.name} ${JSON.stringify(args).slice(0, 120)}`);
          if (r.acao) acao = r.acao;
          msgs.push({ role: 'tool', tool_call_id: c.id, content: r.texto.slice(0, 6000) });
        }
      }
      throw new Error('muitas voltas de ferramentas');
    } catch (err) {
      log(`assistente (ferramentas): ${err.message}`);
      if (err.status === 400 || err.status === 404 || err.status === 422) semFerramentas.add(nome);
      else if (err.status === 429 || err.status === 503 || /timeout|aborted|esgotado/i.test(err.message)) ia.esfriar(chaveEsfria(nome));
    }
  }
  return null;
}

/** instruções do assistente comum adaptadas: aqui ele PODE agir pelas ferramentas */
export function instrucoesComFerramentas(base) {
  return base
    .replace(/Você não envia mensagens:[^.]*\.\s*/, '')
    .replace(/Você também NÃO abre, baixa nem analisa arquivos[^.]*\.[^.]*\.\s*/, '') +
    '\n\nFERRAMENTAS: você tem ferramentas para buscar no histórico completo do WhatsApp, ver e-mails, cotações, lembretes, ' +
    'quem está esperando resposta e controlar a música. Use-as sempre que a resposta depender de dados que não estão acima ' +
    '(ex.: "última mensagem de X" → buscar_mensagens com pessoa). Não invente: se a ferramenta não achou, diga isso. ' +
    'Para mandar mensagem use preparar_mensagem (ela NÃO envia; o dono confere e confirma depois). ' +
    'Você não abre arquivos, não acessa o PC e não envia nada sozinho. Responda em português, curto, para ser falado.';
}
