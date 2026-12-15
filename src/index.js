// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Vigia de mensagens: WhatsApp + e-mail → resumo pelo Claude → notificação do Windows + voz.
import fs from 'node:fs';
import path from 'node:path';
import { config, emailAtivo, DADOS } from './config.js';
import { avisar, iniciarResumoBaixa, log, notificar } from './avisos.js';
import { resumir, resumoSimples } from './resumo.js';
import { iniciarEmail } from './email.js';
import { iniciarWhatsApp } from './whatsapp.js';

// Impede duas cópias rodando ao mesmo tempo (duas conexões do WhatsApp brigariam).
const TRAVA = path.join(DADOS, 'vigia.pid');
try {
  const pid = Number(fs.readFileSync(TRAVA, 'utf8'));
  if (pid && pid !== process.pid) { process.kill(pid, 0); console.log(`O Vigia já está rodando (processo ${pid}).`); process.exit(0); }
} catch {}
fs.writeFileSync(TRAVA, String(process.pid));
const soltar = () => { try { if (Number(fs.readFileSync(TRAVA, 'utf8')) === process.pid) fs.unlinkSync(TRAVA); } catch {} };
process.on('exit', soltar);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
process.on('unhandledRejection', (e) => log(`erro não tratado: ${e?.message || e}`));
process.on('uncaughtException', (e) => log(`erro não tratado: ${e?.message || e}`));

const dominioProprio = (config.email.usuario.split('@')[1] || '').toLowerCase();
const mesmoDominio = (end) => Boolean(dominioProprio && String(end || '').toLowerCase().endsWith('@' + dominioProprio));

// resumo pela IA com no máximo 10 s; o relógio é desligado quando a IA responde (antes ele ficava ligado e
// registrava "demorou mais de 10 s" até quando o resumo tinha chegado em 1 s)
function resumoComPrazo(msg) {
  let t;
  const prazo = new Promise((ok) => { t = setTimeout(() => { log('resumo: IA demorou mais de 10 s, aviso sem esperar'); ok(resumoSimples(msg)); }, 10_000); });
  return Promise.race([resumir(msg).finally(() => clearTimeout(t)), prazo]);
}

async function aoChegar(msg) {
  // gatilho Vigia → Dot (só respostas de cotação da AMS, só com o Dot assinado): à parte, não atrasa nem muda o aviso
  if (config.gpt) import('./eventos-cotacao.js').then((m) => { m.cotacaoRecebida(msg); m.emailRecebido(msg); }).catch((e) => log(`Dot: gatilho falhou (${e.message})`));
  // Regra: só os nomes de BAIXA_PRIORIDADE (ex.: grupo de promoções) ficam em baixa; todo o resto avisa e fala.
  const nome = `${msg.grupo || ''} ${msg.de || ''} ${msg.endereco || ''}`.toLowerCase();
  const ehBaixa = config.baixaPrioridade.some((b) => nome.includes(b));
  // Baixa prioridade nunca é falada: não gasta a cota da IA com ela (resumo simples basta para o resumo de hora em hora)
  // recuperadas de grupo (de quando o Vigia estava fora) também não gastam a IA: podem ser muitas de uma vez
  // resumo pela IA: no máximo 10 s (com o Gemini sobrecarregado ele tenta vários modelos e o aviso atrasava minutos)
  // áudios longos do WhatsApp já chegam resumidos (pontos mais importantes primeiro: resumo-audios.js)
  const r = msg.resumoPronto ? { ...msg.resumoPronto }
    : ehBaixa || (msg.atrasada && msg.grupo) ? resumoSimples(msg)
    : await resumoComPrazo(msg);
  if (ehBaixa) r.prioridade = 'baixa';
  // E-mail de newsletter/anúncio: não avisa nada (só fica no histórico). Exige as DUAS coisas: a IA achar que é
  // propaganda E o e-mail ter marca de envio em massa (Precedence: bulk, noreply, mkt@...). E-mail do próprio domínio nunca.
  else if (msg.canal === 'email' && r.prioridade === 'baixa' && msg.automatico && !mesmoDominio(msg.endereco)) r.prioridade = 'silencio';
  else if (r.prioridade === 'baixa') r.prioridade = 'normal';
  // e-mails de pessoas (não propaganda) entram no resumo do bom dia
  if (msg.canal === 'email' && !['silencio', 'baixa'].includes(r.prioridade) && !msg.automatico) {
    import('./pendencias.js').then((p) => p.emailRecebido(msg.de, msg.assunto)).catch(() => {});
  }
  if (msg.canal === 'email' && msg.anexos?.length) r.resumo += ` (anexo: ${msg.anexos.slice(0, 3).join(', ')})`;
  // Mensagem curta do WhatsApp: fala as PALAVRAS EXATAS da pessoa (a IA reescrevia "faz o L" como "fazendo o L")
  const literal = falaLiteral(msg);
  if (literal && !msg.resumoPronto) r.fala = literal;
  await avisar({ ...msg, ...r, resumoPronto: undefined, textoOriginal: undefined });
}

const LIMITE_LITERAL = 30; // palavras
function falaLiteral(msg) {
  if (msg.canal !== 'whatsapp' || !msg.texto || msg.grupo) return null; // grupos: várias pessoas juntas, fica o resumo
  let t = String(msg.texto);
  let prefixo = '';
  const audio = /^\[mandou um áudio de \d+ segundos dizendo:\]\s*/.exec(t);
  if (audio) { prefixo = 'Mandou um áudio: '; t = t.slice(audio[0].length); }
  else if (/^\[/.test(t)) return null; // foto, figurinha, arquivo…: fica a descrição da IA
  t = t.replace(/https?:\/\/\S+/g, 'um link').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > LIMITE_LITERAL) return null;
  // entre aspas: a voz lê como citação (sem aspas, "Faz o L." virava "fazendão UEL")
  return `${prefixo}"${t.replace(/"/g, '')}"`;
}

// Vigia · github.com/eudollyn/vigia · AGPL-3.0 · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
log('Vigia iniciado.');
// anota quando o Vigia inteiro fica parado (>5 s) e tira uma foto do PC se passar de 10 s (dados/travamentos.log)
import('./travamentos.js').then((m) => m.iniciarVigiaDeTravamentos({ pasta: DADOS, log })).catch((e) => log(`travamentos: não ligou (${e.message})`));
console.log('Vigia · software livre (AGPL-3.0) · https://github.com/eudollyn/vigia');
const ligados = [];
if (config.whatsapp) { iniciarWhatsApp(aoChegar); ligados.push('WhatsApp'); }
if (emailAtivo()) { iniciarEmail(aoChegar); ligados.push('e-mail'); }
else log('E-mail desligado: preencha EMAIL_USUARIO e EMAIL_SENHA no .env para ativar.');
iniciarResumoBaixa();
// conector do ChatGPT (MCP): o GPT manda cotação pelo WhatsApp/e-mail com a ficha técnica
if (config.gpt) import('./conector-gpt.js').then((m) => m.iniciarConectorGPT()).catch((e) => log(`ChatGPT: conector falhou (${e.message})`));
// atalho de teclado (padrão Page Down): corta a fala no PC e na página do notebook, como o "cancela"
if (config.voz) import('./atalho.js').then(({ iniciarAtalho }) => iniciarAtalho(config.atalhoCancelar,
  () => import('./comandos.js').then((c) => c.cancelar({ silencioso: true })), log)).catch((e) => log(`atalho: ${e.message}`));
// atalho de conversar (padrão Page Up): abre o microfone para falar com o assistente
if (config.voz) import('./atalho.js').then(({ iniciarAtalho }) => iniciarAtalho(config.atalhoConversar,
  () => import('./comandos.js').then((c) => c.conversarPorAtalho()), log, 'conversar com o assistente')).catch((e) => log(`atalho conversar: ${e.message}`));
// memória (MEMORIA_PASTA ou dados/memoria): carrega já os nomes ensinados ("quando eu falar Gisela é Gisele") para todos os comandos
import('./memoria.js').catch((e) => log(`memória: ${e.message}`));
// aprendizado da noite (23h): guarda os fatos duradouros das conversas do dia
import('./aprender-noite.js').then((m) => m.iniciarAprendizado(log)).catch((e) => log(`aprendizado: ${e.message}`));
if (config.saidaVoz !== 'pc') {
  const af = await import('./alto-falante.js');
  (await import('./comandos.js')).iniciarComandos(af);
  af.iniciarAltoFalante();
}

if (!ligados.length) {
  log('Nada para vigiar: ligue o WhatsApp ou configure o e-mail no .env.');
  process.exit(1);
}
notificar('Vigia ligado', `Vigiando: ${ligados.join(' e ')}.${config.claude ? '' : ' (resumo sem Claude)'}`);
