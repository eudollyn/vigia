// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Avisos: notificação do Windows, voz em fila (uma fala por vez) e histórico em disco.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, DADOS, RAIZ } from './config.js';
import { expandirGirias } from './girias.js';
import { AsyncLocalStorage } from 'node:async_hooks';

// ---------- "cancelar" ----------
// Cada item da fila de voz roda com a "geração" em que entrou. "Cancelar" troca a geração: o que estava esperando
// é descartado e a conversa em andamento é interrompida no próximo passo (falar, ouvir, gravar, enviar).
const execucao = new AsyncLocalStorage();
let geracao = 0;
export class Cancelado extends Error { constructor() { super('cancelado pelo usuário'); this.cancelado = true; } }
/** Lança Cancelado se o usuário disse "cancelar" depois que esta conversa começou. */
export function verificarCancelado() { const g = execucao.getStore(); if (g !== undefined && g !== geracao) throw new Cancelado(); }
export async function cancelarTudo() {
  geracao++;
  log('cancelar: tudo o que estava em andamento foi interrompido');
  pararSomLocal();
  try { (await import('./alto-falante.js')).pararTudo(); } catch {}
}
// som tocando no PC agora (tocar.ps1 / falar.ps1): "cancelar" e o atalho de teclado encerram na hora
const somLocal = new Set();
function pararSomLocal() {
  for (const p of somLocal) { try { p.kill(); } catch {} }
  somLocal.clear();
}

const b64 = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('base64');
const HIST = path.join(DADOS, 'historico.jsonl');

function powershell(script, args, { som = false } = {}) {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(RAIZ, 'scripts', script), ...args],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    if (som) somLocal.add(p);
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code, sinal) => {
      const cortado = som && !somLocal.has(p); // encerrado pelo "cancelar"/atalho: não é erro
      somLocal.delete(p);
      if (code && !cortado && !sinal) log(`erro em ${script}: ${err.trim().slice(0, 300)}`);
      resolve();
    });
    p.on('error', (e) => { somLocal.delete(p); log(`erro em ${script}: ${e.message}`); resolve(); });
  });
}

// últimos problemas (painel de saúde nas Configurações)
const problemas = [];
export const problemasRecentes = (ms = 3 * 3600_000) => problemas.filter((p) => Date.now() - p.quando < ms);
export function log(msg) {
  const linha = `[${new Date().toLocaleString('pt-BR')}] ${msg}`;
  if (/falhou|\berro\b|error|\b(429|500|503)\b|timeout|n[aã]o consegui/i.test(String(msg))) { problemas.push({ quando: Date.now(), msg: String(msg).slice(0, 160) }); if (problemas.length > 50) problemas.shift(); }
  console.log(linha);
  try { fs.appendFileSync(path.join(DADOS, 'vigia.log'), linha + '\n'); } catch {}
}

function emSilencio(d = new Date()) {
  if (!config.silencio) return false;
  const [ini, fim] = config.silencio;
  const h = d.getHours();
  return ini <= fim ? h >= ini && h < fim : h >= ini || h < fim;
}

export function notificar(titulo, texto, urgente = false) {
  return powershell('toast.ps1', ['-TituloB64', b64(titulo.slice(0, 120)), '-TextoB64', b64(texto.slice(0, 400)), '-Urgente', urgente ? '1' : '0']);
}

const tocarLocal = (arq) => powershell('tocar.ps1', ['-Arquivo', arq], { som: true });

// Toca no notebook (se a página do alto-falante estiver aberta), senão no PC. SAIDA_VOZ=ambos toca nos dois.
async function reproduzir(arq) {
  const g = geracao;
  if (config.saidaVoz !== 'pc') {
    const af = await import('./alto-falante.js');
    if (af.conectado()) {
      if (config.saidaVoz === 'ambos') { await Promise.all([af.tocarRemoto(arq), tocarLocal(arq)]); return; }
      if (await af.tocarRemoto(arq)) return;
    }
  }
  if (g !== geracao) return; // cortada ("cancela"/atalho) enquanto tocava no notebook: não repete no PC
  return tocarLocal(arq);
}

// Voz do Windows (reserva): gera um WAV para poder tocar no notebook também
async function vozWindows(texto) {
  const arq = path.join(DADOS, 'voz', `aviso-${Date.now()}-win.wav`);
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  await powershell('falar.ps1', ['-TextoB64', b64(texto.slice(0, 600)), '-Voz', config.vozNome, '-Velocidade', String(config.vozVelocidade), '-Arquivo', arq]);
  verificarCancelado();
  if (fs.existsSync(arq)) return reproduzir(arq);
  return powershell('falar.ps1', ['-TextoB64', b64(texto.slice(0, 600)), '-Voz', config.vozNome, '-Velocidade', String(config.vozVelocidade)], { som: true });
}
let avisouVoz = false;

// Ordem de tentativa: motor escolhido → Microsoft → (voz do Windows, em tocar())
// Pronúncia: troca só no que é FALADO (PRONUNCIA=Ana=Aná;Outro=Outro jeito). Palavra inteira, sem diferenciar maiúsculas.
// Consoante maiúscula sozinha é lida pelo nome da letra: "faz o L" saía "fazendão UEL"; com "éle" sai certo.
// (Vogais ficam de fora: "A", "O", "E" sozinhos costumam ser artigo ou conjunção.)
const NOME_LETRA = { B: 'bê', C: 'cê', D: 'dê', F: 'éfe', G: 'gê', H: 'agá', J: 'jota', K: 'cá', L: 'éle', M: 'ême', N: 'êne',
  P: 'pê', Q: 'quê', R: 'érre', S: 'ésse', T: 'tê', V: 'vê', W: 'dáblio', X: 'xis', Y: 'ípsilon', Z: 'zê' };
export function pronunciar(texto) {
  const mapa = new Map(config.pronuncia.map(([de, para]) => [de.toLowerCase(), para]));
  // 1) internetês → palavras ("vc" → "você", "kkkk" → "risos", "simmm" → "sim")
  // 2) nomes com pronúncia própria (PRONUNCIA) e letras soltas ("L" → "éle")
  // separa em palavras (letras) e o resto; troca só palavras inteiras ("Aninha" não vira "Anáho")
  return expandirGirias(texto).split(/(\p{L}+)/u).map((p) => mapa.get(p.toLowerCase()) ?? NOME_LETRA[p] ?? p).join('');
}
async function gerarAudio(texto) {
  const t = pronunciar(texto).slice(0, 600);
  const motores = [];
  if (config.vozMotor === 'google' && config.geminiChave) motores.push(['Google', () => import('./voz-google.js').then((m) => m.vozGoogle(t))]);
  if (config.vozMotor !== 'windows') motores.push(['Microsoft', () => import('./voz-microsoft.js').then((m) => m.vozMicrosoft(t))]);
  for (const [nome, gerar] of motores) {
    try { return await gerar(); }
    catch (e) { if (!avisouVoz) { log(`voz ${nome} falhou (${e.message}). Tentando a próxima.`); avisouVoz = true; } }
  }
  return null;
}
/** O último link (http/https ou www.) de um texto, ou ''. */
export function acharLink(texto) {
  const links = String(texto || '').match(/\bhttps?:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+/gi);
  if (!links) return '';
  const l = links[links.length - 1].replace(/[).,;!?]+$/, '');
  return /^https?:\/\//i.test(l) ? l : 'https://' + l;
}

/** Abre o link no navegador padrão do PC. Só http/https, sem passar pelo shell. */
export async function abrirLink(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(u.protocol)) return false;
  return new Promise((ok) => {
    const p = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', u.href], { windowsHide: true, detached: true, stdio: 'ignore' });
    p.on('error', () => ok(false)); p.on('spawn', () => { p.unref(); ok(true); });
  });
}

// a última coisa falada, para o comando "repete"
let ultimaFalaTexto = '';
export const ultimaFala = () => ultimaFalaTexto;
// "Nenhuma fala sem resposta": todo comando de voz tem que terminar em fala, escuta ou ação visível.
// marcarAtividade() é chamado ao falar e ao abrir o microfone; vigiarResposta() confere depois de um tempo.
let ultimaAtividade = 0;
export const marcarAtividade = () => { ultimaAtividade = Date.now(); };
export function vigiarResposta(rotulo, ms = 40_000) {
  const desde = Date.now(), g = geracao;
  setTimeout(() => {
    if (ultimaAtividade >= desde || g !== geracao) return; // falou/ouviu algo, ou foi cancelado
    log(`não consegui responder: ${rotulo} (nada aconteceu em ${Math.round(ms / 1000)} s)`);
    naFila(() => dizer('Não consegui fazer isso agora. Tenta de novo.'));
  }, ms).unref?.();
}
async function tocar(audio, texto) {
  marcarAtividade();
  verificarCancelado();
  if (texto && !/^(cancelado\.?|vou repetir\.?)$/i.test(String(texto).trim())) ultimaFalaTexto = texto;
  const arq = await audio;
  verificarCancelado();
  if (arq) { avisouVoz = false; await reproduzir(arq); verificarCancelado(); return; }
  return vozWindows(texto);
}
export const tocarArquivo = (arq) => reproduzir(arq);
/** Fala agora (usado dentro da conversa, que já está na vez dela na fila). */
export const dizer = (texto) => tocar(gerarAudio(texto), texto);
/** Gera o WAV da fala (voz configurada, ex.: Francisca) sem tocar. → caminho do arquivo ou null */
export const gerarAudioArquivo = (texto) => gerarAudio(texto);

let filaVoz = Promise.resolve();
/** Põe a fala na fila; "depois" roda logo após a fala, ainda segurando a fila (ex.: ouvir "responda"). */
export function falar(texto, depois) {
  if (!config.voz || emSilencio()) return;
  const audio = gerarAudio(texto); // gera já, em paralelo, mas toca na ordem
  const g = geracao;
  filaVoz = filaVoz.then(() => execucao.run(g, async () => {
    if (g !== geracao) return; // cancelado enquanto esperava a vez
    try {
      await tocar(audio, texto);
      if (depois) await depois();
    } catch (e) { if (!e.cancelado) log(`conversa: ${e.message}`); }
  }));
}

/** Roda fn na vez dela na fila de voz (nada fala por cima). */
export function naFila(fn) {
  const g = geracao;
  // devolve o resultado de fn (ex.: o que a pessoa falou depois do "Pode falar."); a fila em si nunca rejeita
  const vez = filaVoz.then(() => execucao.run(g, async () => {
    if (g !== geracao) return; // cancelado enquanto esperava a vez
    try { return await fn(); } catch (e) { if (!e.cancelado) log(`fila de voz: ${e.message}`); }
  }));
  filaVoz = vez.then(() => {}, () => {});
  return vez;
}

let enviarWhatsApp = null;
export const registrarEnvio = (fn) => { enviarWhatsApp = fn; };
export const enviarPeloWhatsApp = () => enviarWhatsApp;
let enviarAudioWhatsApp = null;
export const registrarEnvioAudio = (fn) => { enviarAudioWhatsApp = fn; };
export const enviarAudioPeloWhatsApp = () => enviarAudioWhatsApp;
let encaminharWhatsApp = null;
export const registrarEncaminhar = (fn) => { encaminharWhatsApp = fn; };
export const encaminharPeloWhatsApp = () => encaminharWhatsApp;

// Último aviso de WhatsApp (para o comando "responda" dito a qualquer momento)
let ultimoWhats = null;
export const ultimoAvisoWhatsApp = () => (ultimoWhats && Date.now() - ultimoWhats.quando < 15 * 60_000 ? ultimoWhats.item : null);
// Último aviso de qualquer canal (para o comando "leia" dito a qualquer momento)
let ultimoQualquer = null;
export const ultimoAviso = () => (ultimoQualquer && Date.now() - ultimoQualquer.quando < 30 * 60_000 ? ultimoQualquer.item : null);

// Mensagens de prioridade baixa (grupos, propaganda) ficam juntas e viram um resumo periódico.
const baixa = [];
export function iniciarResumoBaixa() {
  setInterval(() => {
    if (!baixa.length) return;
    const itens = baixa.splice(0);
    const porOrigem = {};
    for (const i of itens) porOrigem[i.origemCurta] = (porOrigem[i.origemCurta] || 0) + 1;
    const partes = Object.entries(porOrigem).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([o, n]) => `${o} (${n})`);
    notificar(`Resumo: ${itens.length} mensagens sem pressa`, partes.join(' · '));
  }, Math.max(5, config.resumoBaixaMin) * 60_000).unref?.();
}

const semEmoji = (s) => String(s || '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim() || 'um contato';
const ehPrivado = (item) => !item.grupo && config.privados.some((p) => `${item.de} ${item.endereco || ''}`.toLowerCase().includes(p));

/**
 * item = { canal: 'whatsapp'|'email', de, assunto?, grupo?, resumo, fala, prioridade: 'urgente'|'normal'|'baixa', textoOriginal }
 */
export async function avisar(item) {
  try { fs.appendFileSync(HIST, JSON.stringify({ quando: new Date().toISOString(), ...item }) + '\n'); } catch {}
  const icone = item.canal === 'email' ? '✉️' : '💬';
  const origem = item.grupo ? `${item.de} em ${item.grupo}` : item.de;
  log(`${item.prioridade.toUpperCase()} ${item.canal} ${origem}: ${item.resumo}`);

  if (item.prioridade === 'silencio') return; // newsletter/anúncio por e-mail: só histórico
  // PRIORIDADE (Configurações): contatos que nunca caem em "baixa" e avisam mesmo silenciados no WhatsApp
  const prio = String(process.env.PRIORIDADE || '').split(',').map((s) => semEmoji(s).toLowerCase().trim()).filter(Boolean);
  const nomePrio = semEmoji(item.grupo || item.de).toLowerCase();
  const ehPrio = prio.some((n) => nomePrio === n || nomePrio.startsWith(n + ' ') || nomePrio.includes(n));
  if (ehPrio && item.prioridade === 'baixa') item.prioridade = 'normal';
  if (ehPrio) item.silenciadaNoZap = false;
  if (item.prioridade === 'baixa') {
    baixa.push({ origemCurta: item.grupo || item.de });
    return;
  }
  // conversa silenciada no próprio WhatsApp: só na tela (sem voz e sem notificação), mas "leia" ainda funciona
  // SEMPRE_AVISAR (Configurações): contatos que avisam e falam mesmo silenciados no WhatsApp
  const sempre = String(process.env.SEMPRE_AVISAR || '').split(',').map((s) => semEmoji(s).toLowerCase().trim()).filter(Boolean);
  const nomeItem = semEmoji(item.grupo || item.de).toLowerCase();
  if (item.silenciadaNoZap && !sempre.some((n) => nomeItem === n || nomeItem.startsWith(n + ' '))) {
    mostrarNaTela(item);
    const nome = semEmoji(item.de);
    ultimoWhats = ultimoQualquer = { quando: Date.now(), item: { ...item, de: nome, grupo: item.grupo && semEmoji(item.grupo), privado: ehPrivado(item) } };
    log(`aviso: ${item.grupo ? `grupo ${semEmoji(item.grupo)}` : nome} está silenciado no WhatsApp (só na tela)`);
    return;
  }
  if (item.atrasada) return guardarAtrasada(item, icone, origem);
  const urgente = item.prioridade === 'urgente';
  // mensagens picadas da mesma pessoa / pessoa silenciada: só na tela, sem notificação nem voz
  if (item.canal === 'whatsapp' && item.jid && !urgente && seguraAviso(item)) return;
  const titulo = `${urgente ? '🔴 URGENTE · ' : ''}${icone} ${origem}`;
  const texto = item.assunto ? `${item.assunto}\n${item.resumo}` : item.resumo;
  await notificar(titulo, texto, urgente);
  const canalFala = item.canal === 'email' ? 'E-mail de' : 'Mensagem de';
  // Contato privado (ex.: Ana): a voz NÃO fala o conteúdo, só de quem é.
  item.privado = ehPrivado(item);
  const nomeFalado = semEmoji(item.de);
  if (item.canal === 'whatsapp' && item.jid) ultimoWhats = { quando: Date.now(), item: { ...item, de: nomeFalado } };
  if (config.saidaVoz !== 'pc') import('./alto-falante.js').then((af) => af.mostrarAviso({
    canal: item.canal, de: item.de, grupo: item.grupo, urgente,
    resumo: item.privado ? '' : (item.assunto ? `${item.assunto} — ${item.resumo}` : item.resumo),
    hora: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  })).catch(() => {});
  const itemFalado = { ...item, de: nomeFalado, grupo: item.grupo && semEmoji(item.grupo) };
  ultimoQualquer = { quando: Date.now(), item: itemFalado };
  const grupoFalado = itemFalado.grupo ? `, no grupo ${itemFalado.grupo}` : '';

  if (config.lerSobDemanda) {
    // Aviso curto: só de quem é (e o grupo). O conteúdo só é lido se você disser "leia" quando o microfone abrir.
    const depois = config.responderVoz
      ? () => import('./conversa.js').then((m) => m.aposAviso(itemFalado, { dizer, enviar: enviarWhatsApp }))
      : undefined;
    // mensagem com link: "Ana mandou um link." (aí "abra o link" abre no navegador do PC)
    const comLink = item.canal === 'whatsapp' && acharLink(item.texto);
    falar(comLink
      ? `${urgente ? 'Urgente. ' : ''}${nomeFalado} mandou um link${grupoFalado}.`
      : `${urgente ? 'Urgente. ' : ''}${canalFala} ${nomeFalado}${grupoFalado}.`, depois);
    return;
  }
  // modo antigo (LER_SOB_DEMANDA=0): já lê o conteúdo junto
  const depois = item.canal === 'whatsapp' && item.jid && config.responderVoz
    ? () => import('./conversa.js').then((m) => m.talvezResponder(itemFalado, { dizer, enviar: enviarWhatsApp }))
    : undefined;
  const conteudo = item.privado ? '' : ` ${item.fala || item.resumo}`;
  falar(`${urgente && !item.privado ? 'Urgente. ' : ''}${canalFala} ${nomeFalado}${grupoFalado}.${conteudo}`, depois);
}

// ---------- mensagens picadas: pausa por pessoa e "silencia o Ana" ----------
// Depois de falar "Mensagem de Ana", as próximas do Ana ficam só na tela por PAUSA_MESMA_PESSOA_MIN (5 min).
// No fim da pausa, se chegou mais coisa: "Ana mandou mais 6 mensagens." O "leia" lê tudo o que juntou.
const falouDe = new Map();    // jid → quando foi o último aviso FALADO dessa conversa
// Conversa ativa: você mandou mensagem nela nos últimos 10 min. Aí não tem pausa: cada resposta é avisada.
const voceMandou = new Map(); // jid → quando você mandou a última mensagem
export function marcarConversa(ids) {
  const t = Date.now();
  for (const id of ids) {
    voceMandou.set(id, t);
    // você respondeu durante a pausa: já viu as mensagens, então não precisa do "mandou mais N mensagens"
    const g = seguradas.get(id);
    if (g) { clearTimeout(g.timer); seguradas.delete(id); }
  }
}
export const conversaAtiva = (jid) => Date.now() - (voceMandou.get(jid) || 0) < 10 * 60_000;
const seguradas = new Map();  // jid → { itens: [...], timer }
const ARQ_SIL = path.join(DADOS, 'silenciados.json');
let silenciados = [];         // { ids: [...], nome, ate, qtd }
try { silenciados = JSON.parse(fs.readFileSync(ARQ_SIL, 'utf8')).filter((s) => s.ate > Date.now()); } catch {}
const salvarSil = () => { try { fs.writeFileSync(ARQ_SIL, JSON.stringify(silenciados)); } catch {} };

// junta várias mensagens num item só (o "leia" lê todas, o "abra o link" pega o último link)
function juntar(itens) {
  const u = itens[itens.length - 1];
  if (itens.length === 1) return u;
  const qtd = itens.reduce((s, i) => s + (i.quantidade || 1), 0);
  return { ...u, quantidade: qtd, texto: itens.map((i) => i.texto).join('\n'), msgIds: itens.flatMap((i) => i.msgIds || []),
    resumo: itens.map((i) => i.resumo).filter(Boolean).join(' '), fala: itens.map((i) => i.fala || i.resumo).filter(Boolean).join(' ') };
}
function mostrarNaTela(item) {
  if (config.saidaVoz === 'pc') return;
  import('./alto-falante.js').then((af) => af.mostrarAviso({
    canal: item.canal, de: item.de, grupo: item.grupo, urgente: false, resumo: ehPrivado(item) ? '' : item.resumo,
    hora: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  })).catch(() => {});
}
/** true = não avisa agora (fica só na tela). Também marca quando falou dessa pessoa. */
function seguraAviso(item) {
  const nome = semEmoji(item.de);
  const itemFalado = { ...item, de: nome, grupo: item.grupo && semEmoji(item.grupo), privado: ehPrivado(item) };
  // 1) silenciada por voz ("silencia o Ana")
  const s = silenciados.find((x) => x.ate > Date.now() && x.ids.includes(item.jid));
  if (s) {
    s.qtd += item.quantidade || 1; salvarSil();
    mostrarNaTela(item);
    ultimoWhats = ultimoQualquer = { quando: Date.now(), item: itemFalado };
    log(`aviso: ${nome} está silenciado (só na tela)`);
    return true;
  }
  // 2) pausa depois de um aviso falado da mesma conversa (mas NÃO se você está conversando com a pessoa)
  const ult = falouDe.get(item.jid);
  if (ult && Date.now() - ult < config.pausaPessoaMs && !conversaAtiva(item.jid)) {
    let g = seguradas.get(item.jid);
    if (!g) {
      g = { itens: [] }; seguradas.set(item.jid, g);
      g.timer = setTimeout(() => soltarSeguradas(item.jid), ult + config.pausaPessoaMs - Date.now());
    }
    g.itens.push(itemFalado);
    mostrarNaTela(item);
    ultimoWhats = ultimoQualquer = { quando: Date.now(), item: juntar(g.itens) };
    log(`aviso: ${nome} mandou de novo dentro da pausa (só na tela, ${g.itens.length} juntas)`);
    return true;
  }
  falouDe.set(item.jid, Date.now());
  return false;
}
// fim da pausa: um aviso só com o total
function soltarSeguradas(jid) {
  const g = seguradas.get(jid); seguradas.delete(jid);
  if (!g?.itens.length) return;
  const item = juntar(g.itens);
  const n = item.quantidade || g.itens.length;
  falouDe.set(jid, Date.now()); // a próxima pausa começa agora
  ultimoWhats = ultimoQualquer = { quando: Date.now(), item };
  const grupo = item.grupo ? `, no grupo ${item.grupo}` : '';
  const frase = `${item.de} mandou mais ${n === 1 ? 'uma mensagem' : `${n} mensagens`}${grupo}.`;
  log(`aviso: ${frase}`);
  notificar(`💬 ${item.grupo ? `${item.de} em ${item.grupo}` : item.de}`, `+${n} mensagens`);
  const depois = config.lerSobDemanda && config.responderVoz
    ? () => import('./conversa.js').then((m) => m.aposAviso(item, { dizer, enviar: enviarWhatsApp }))
    : undefined;
  falar(frase, depois);
}

/** "Silencia o Ana por uma hora": ids = todas as formas do contato (telefone e @lid). */
export function silenciar(ids, nome, minutos) {
  silenciados = silenciados.filter((s) => !s.ids.some((i) => ids.includes(i)));
  silenciados.push({ ids, nome: semEmoji(nome), ate: Date.now() + minutos * 60_000, qtd: 0 });
  salvarSil();
}
/** "Volta a avisar o Ana" → quantas mensagens chegaram enquanto estava silenciado (ou null se não estava). */
export function dessilenciar(ids) {
  const s = silenciados.find((x) => x.ids.some((i) => ids.includes(i)));
  if (!s) return null;
  silenciados = silenciados.filter((x) => x !== s); salvarSil();
  return s.qtd;
}
// o silêncio acabou sozinho: conta o que chegou
setInterval(() => {
  const agora = Date.now();
  const fim = silenciados.filter((s) => s.ate <= agora);
  if (!fim.length) return;
  silenciados = silenciados.filter((s) => s.ate > agora); salvarSil();
  for (const s of fim) {
    log(`aviso: acabou o silêncio de ${s.nome} (${s.qtd} mensagens)`);
    falar(s.qtd ? `Acabou o silêncio de ${s.nome}. Nesse tempo, chegaram ${s.qtd === 1 ? 'uma mensagem' : `${s.qtd} mensagens`}.` : `Acabou o silêncio de ${s.nome}. Não chegou nada nesse tempo.`);
  }
}, 30_000).unref?.();

// Mensagens que chegaram enquanto o Vigia estava fora (PC desligado, reinício): em vez de falar uma por uma,
// junta tudo e fala UM aviso só ("Enquanto eu estava desligado, chegaram mensagens de Ana e do grupo X.").
const atrasadas = [];
let tAtrasadas;
function guardarAtrasada(item, icone, origem) {
  item.privado = ehPrivado(item);
  const nomeFalado = semEmoji(item.de);
  const itemFalado = { ...item, de: nomeFalado, grupo: item.grupo && semEmoji(item.grupo) };
  if (item.jid) ultimoWhats = { quando: Date.now(), item: itemFalado };
  ultimoQualquer = { quando: Date.now(), item: itemFalado };
  if (config.saidaVoz !== 'pc') import('./alto-falante.js').then((af) => af.mostrarAviso({
    canal: item.canal, de: item.de, grupo: item.grupo, urgente: false,
    resumo: item.privado ? '' : item.resumo,
    hora: 'enquanto estava fora',
  })).catch(() => {});
  atrasadas.push({ origem: itemFalado.grupo ? `do grupo ${itemFalado.grupo}` : `de ${nomeFalado}`, titulo: `${icone} ${origem}`, itemFalado });
  clearTimeout(tAtrasadas);
  tAtrasadas = setTimeout(falarAtrasadas, 12_000); // espera o WhatsApp terminar de entregar tudo
}
async function falarAtrasadas() {
  let lista = atrasadas.splice(0);
  if (!lista.length) return;
  // o que você já leu ou respondeu no celular enquanto o Vigia estava fora não é falado (fica só na tela)
  try {
    const { jaLidaNoCelular } = await import('./whatsapp.js');
    const pendentes = lista.filter((a) => a.itemFalado.canal !== 'whatsapp' || !jaLidaNoCelular(a.itemFalado));
    if (pendentes.length < lista.length) log(`aviso das mensagens de quando estava fora: ${lista.length - pendentes.length} de ${lista.length} já lidas/respondidas no celular (sem voz)`);
    lista = pendentes;
  } catch {}
  if (!lista.length) return;
  const origens = [...new Set(lista.map((a) => a.origem))];
  const nomes = origens.slice(0, 4);
  const resto = origens.length - nomes.length;
  const junta = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}` : l[0]);
  const frase = `Enquanto eu estava desligado, chegaram mensagens ${junta(resto > 0 ? [...nomes, `mais ${resto} conversas`] : nomes)}.`;
  log(`aviso das mensagens de quando estava fora: ${frase}`);
  notificar('💬 Enquanto o Vigia estava fora', lista.map((a) => a.titulo).slice(0, 8).join(' · '));
  const ultima = lista[lista.length - 1].itemFalado;
  const depois = config.lerSobDemanda && config.responderVoz && ultima.jid
    ? () => import('./conversa.js').then((m) => m.aposAviso(ultima, { dizer, enviar: enviarWhatsApp }))
    : undefined;
  falar(frase, depois);
}

/** O que a voz lê quando você pede "leia". */
export function textoParaLer(item) {
  const corpo = item.fala || item.resumo || 'sem texto';
  const base = item.canal === 'email' && item.assunto ? `Assunto: ${item.assunto}. ${corpo}` : corpo;
  // compromisso com horário na mensagem ("reunião amanhã às 15h"): oferece o lembrete (uma frase, no fim)
  return compromissoNa(item) ? `${base} Se quiser, diga: Vigia, me lembra disso.` : base;
}
let acharCompromissoFn = null;
import('./lembretes.js').then((L) => { acharCompromissoFn = L.acharCompromisso; }).catch(() => {});
const compromissoNa = (item) => Boolean(acharCompromissoFn && !item.grupo && item.prioridade !== 'baixa' && acharCompromissoFn(`${item.texto || ''} ${item.resumo || ''}`));
