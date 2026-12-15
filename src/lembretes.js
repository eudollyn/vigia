// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Lembretes por voz: "me lembra às 3 de ligar pro cliente", "me lembra daqui a 20 minutos de tirar o bolo".
// O Gemini transforma a frase em data/hora + texto; os lembretes ficam em dados/lembretes.json.
import fs from 'node:fs';
import path from 'node:path';
import { config, DADOS } from './config.js';
import { log } from './avisos.js';

const ARQ = path.join(DADOS, 'lembretes.json');
let lista = [];
try { lista = JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch {}
const salvar = () => fs.writeFileSync(ARQ, JSON.stringify(lista, null, 1));

const agoraSP = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replace(' ', 'T'); // 2026-11-23T11:20:00

async function interpretar(fala) {
  const prompt = `Agora é ${agoraSP()} (horário de Brasília, ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', timeZone: 'America/Sao_Paulo' })}).
A pessoa pediu um lembrete com esta frase: "${fala}"
Extraia quando lembrar e do quê. Regras: "às 3" sem manhã/tarde = o próximo 3h ou 15h que ainda não passou (no horário comercial, prefira a tarde);
"daqui a X minutos/horas" = agora + X; "amanhã de manhã" sem hora = 08:00; "à tarde" sem hora = 14:00; "à noite" sem hora = 19:00.
O texto do lembrete é curto, no infinitivo ou como a pessoa falou, sem "me lembra". Se não houver horário entendível, quando = "".
Responda só JSON: {"quando":"AAAA-MM-DDTHH:MM","texto":"..."}`;
  const modelos = [...new Set([config.geminiModelo, ...config.geminiReservas])];
  // duas rodadas: se o Google estiver num pico de demanda, espera 2 s e tenta tudo de novo
  for (const m of [...modelos, 'pausa', ...modelos]) {
    if (m === 'pausa') { await new Promise((r) => setTimeout(r, 2000)); continue; }
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiChave },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) continue;
      const out = ((await r.json()).candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      const j = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
      if (!j.quando) return { quando: null, texto: j.texto || '' };
      const iso = String(j.quando).trim().replace(' ', 'T').slice(0, 19);
      const quando = new Date(`${iso.length === 16 ? iso + ':00' : iso}-03:00`).getTime(); // Brasília (sem horário de verão)
      return isNaN(quando) ? { quando: null, texto: j.texto || '' } : { quando, texto: String(j.texto || '').trim() };
    } catch {}
  }
  return null;
}

/** Quando falado: "hoje às 15 horas", "amanhã às 8 horas", "sexta, 28, às 10 e 30". */
export function quandoFalado(ms) {
  const d = new Date(ms), hoje = new Date(), amanha = new Date(); amanha.setDate(hoje.getDate() + 1);
  const h = d.getHours(), mi = d.getMinutes();
  const hora = `às ${h} ${h === 1 ? 'hora' : 'horas'}${mi ? ` e ${mi}` : ''}`;
  if (d.toDateString() === hoje.toDateString()) return `hoje ${hora}`;
  if (d.toDateString() === amanha.toDateString()) return `amanhã ${hora}`;
  return `${d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric' })}, ${hora}`;
}

/**
 * Compromisso com horário dentro de uma MENSAGEM recebida ("reunião amanhã às 15h", "te ligo quinta 10:30",
 * "entrega dia 12 às 9h") → o pedaço com dia e hora, para virar lembrete com "Vigia, me lembra disso". Ou null.
 */
export function acharCompromisso(texto) {
  const s = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const DIA = '(hoje|amanha|depois de amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|dia \\d{1,2}(?:\\/\\d{1,2})?)';
  const HORA = '(?:as|a partir das|ate as|por volta das)?\\s*(\\d{1,2})(?:(?::|h)(\\d{2})|\\s*(?:h|hs|horas)\\b)';
  const comDia = new RegExp(`\\b${DIA}\\b(?:[^.?!\\d]{0,25}?)\\s${HORA}`).exec(s);
  if (comDia && Number(comDia[2]) <= 23) return comDia[0].trim();
  const soHora = new RegExp(`\\b(?:as|ate as|a partir das)\\s+(\\d{1,2})(?:(?::|h)(\\d{2})|\\s*(?:h|hs|horas)\\b)`).exec(s);
  if (soHora && Number(soHora[1]) <= 23) return soHora[0].trim();
  return null;
}

/** → { ok: true, lembrete } | { ok: false, motivo } */
// "daqui a 20 minutos", "daqui a uma hora e meia", "em meia hora": calculado aqui, sem depender da IA
const NUM = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  quinze: 15, vinte: 20, 'vinte e cinco': 25, trinta: 30, quarenta: 40, 'quarenta e cinco': 45, cinquenta: 50 };
function relativo(fala) {
  const s = fala.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const re = /\b(?:daqui a|daqui|em|dentro de)\s+(meia hora|(\d+|[a-z]+(?: e [a-z]+)?)\s+(minutos?|min|horas?|h)(\s+e\s+meia)?)\b/;
  const m = re.exec(s);
  if (!m) return null;
  let ms;
  if (m[1] === 'meia hora') ms = 30 * 60_000;
  else {
    const n = /^\d+$/.test(m[2]) ? Number(m[2]) : NUM[m[2]];
    if (!n) return null;
    ms = /^h/.test(m[3]) ? n * 3600_000 : n * 60_000;
    if (m[4] && /^h/.test(m[3])) ms += 30 * 60_000;
  }
  // texto: o que vem depois de "de" / "para", tirando o pedaço do tempo
  const semTempo = fala.replace(new RegExp(m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  const texto = (/(?:\bde\b|\bpara\b|\bpra\b)\s+(.+)$/i.exec(semTempo.replace(/^\W*(me\s+)?(lembra|lembre|lembrar|lembrete)\s*/i, '')) || [])[1] || '';
  return { quando: Date.now() + ms, texto: texto.replace(/[.!?]+$/, '').trim() };
}

// Horário absoluto entendido no código (sem IA): "às 17 horas", "às 17:00", "às cinco e meia da tarde", "às três",
// "amanhã às 8", "meio-dia", "amanhã de manhã", "hoje à noite".
const HORA_PALAVRA = { uma: 1, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20,
  'vinte e uma': 21, 'vinte e duas': 22, 'vinte e tres': 23 };
const MIN_PALAVRA = { meia: 30, quinze: 15, trinta: 30, 'quarenta e cinco': 45, dez: 10, vinte: 20, cinco: 5, cinquenta: 50, quarenta: 40 };
function absoluto(fala, { repete = false } = {}) {
  const s = fala.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[-–]/g, ' ');
  const base = new Date();
  let dias = /\bdepois de amanha\b/.test(s) ? 2 : /\bamanha\b/.test(s) ? 1 : 0;
  let h = null, m = 0, pedaco = '';
  const pal = Object.keys(HORA_PALAVRA).sort((a, b) => b.length - a.length).join('|');
  const re = new RegExp(`\\b(?:as|a|ao|para as|pras)\\s+(\\d{1,2}|${pal})(?:\\s*(?::|h)\\s*(\\d{2}))?(?:\\s*(?:horas?|hs?)\\b)?(?:\\s+e\\s+(\\d{1,2}|meia|quinze|trinta|quarenta e cinco|vinte|dez|cinco|cinquenta|quarenta)(?:\\s+minutos?)?)?`);
  const x = re.exec(s);
  if (x) {
    h = /^\d+$/.test(x[1]) ? Number(x[1]) : HORA_PALAVRA[x[1]];
    if (x[2]) m = Number(x[2]); else if (x[3]) m = /^\d+$/.test(x[3]) ? Number(x[3]) : MIN_PALAVRA[x[3]];
    pedaco = x[0];
  } else if (/\bmeio dia\b/.test(s)) { h = 12; pedaco = (/\b(?:ao |as |a )?meio dia\b/.exec(s) || [''])[0]; }
  else if (/\bmeia noite\b/.test(s)) { h = 0; dias = dias || 1; pedaco = (/\b(?:a |as )?meia noite\b/.exec(s) || [''])[0]; }
  else if (/\b(de|pela|na) manha\b/.test(s)) { h = 8; pedaco = /\b(de|pela|na) manha\b/.exec(s)[0]; }
  else if (/\b(a|de|pela|na) tarde\b/.test(s)) { h = 14; pedaco = /\b(a|de|pela|na) tarde\b/.exec(s)[0]; }
  else if (/\b(a|de|pela|na) noite\b/.test(s)) { h = 19; pedaco = /\b(a|de|pela|na) noite\b/.exec(s)[0]; }
  if (h === null || h > 23 || m > 59) return null;
  const periodo = /\bda (tarde|noite)\b/.test(s) ? 'pm' : /\bda (manha|madrugada)\b/.test(s) ? 'am' : '';
  if (periodo === 'pm' && h < 12) h += 12;
  const d = new Date(base); d.setDate(d.getDate() + dias); d.setHours(h, m, 0, 0);
  // lembrete que repete ("todo dia às 7"): o horário vale como dito (não vira "da tarde" por já ter passado hoje)
  if (!periodo && h >= 1 && h <= 11 && x && !repete) {
    // "às três" sem manhã/tarde: até 7 é sempre da tarde; senão, se já passou hoje, usa o mesmo horário da tarde
    if (h <= 7) d.setHours(h + 12);
    else if (dias === 0 && d <= base) d.setHours(h + 12);
  }
  if (dias === 0 && d <= base) d.setDate(d.getDate() + 1); // já passou hoje: amanhã no mesmo horário
  // texto: o que vem depois de "de / que / pra / para" (tirando o comando e o horário)
  let resto = fala.normalize('NFC');
  const semAc = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const i = semAc(resto).indexOf(pedaco.trim());
  if (pedaco && i >= 0) resto = resto.slice(0, i) + ' ' + resto.slice(i + pedaco.trim().length);
  resto = resto.replace(/^\W*(me\s+)?(lembra|lembre|lembrar|lembrete|cria um lembrete|criar lembrete)\b/i, '')
    .replace(/\b(amanh[ãa]|hoje|depois de amanh[ãa])\b/gi, '').replace(/\bda (tarde|noite|manh[ãa]|madrugada)\b/gi, '');
  const t = (/(?:^|\s)(?:de|que|pra|para|do|da)\s+(.+)$/i.exec(resto.trim()) || [])[1] || '';
  return { quando: d.getTime(), texto: t.replace(/[.!?]+$/, '').trim() };
}

// ---------- repetição: "todo dia às 8", "toda segunda às 9", "todo dia útil às 7", "toda semana" ----------
const DIAS_SEMANA = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };
const NOME_DIA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
export function lerRepeticao(fala) {
  const s = fala.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let m;
  if ((m = /\b(todos? os dias? uteis|todo dia util|em dias? uteis|de segunda a sexta)\b/.exec(s))) return { repetir: 'uteis', pedaco: m[0] };
  if ((m = /\b(toda|todas as|todo|todos os|nas|aos)\s+(segunda|terca|quarta|quinta|sexta|sabado|domingo)s?(-feiras?| feiras?)?\b/.exec(s)) && /^(toda|todas|todo|todos)/.test(m[1])) return { repetir: `semana:${DIAS_SEMANA[m[2]]}`, pedaco: m[0] };
  if ((m = /\b(todo dia|todos os dias|diariamente|todo santo dia)\b/.exec(s))) return { repetir: 'diario', pedaco: m[0] };
  if ((m = /\b(toda semana|semanalmente)\b/.exec(s))) return { repetir: 'semana', pedaco: m[0] };
  if ((m = /\b(todo mes|mensalmente)\b/.exec(s))) return { repetir: 'mensal', pedaco: m[0] };
  return null;
}
/** próxima vez de um lembrete que repete (depois de "depois") */
export function proximaVez(l, depois = Date.now()) {
  const d = new Date(l.quando);
  const passo = () => {
    if (l.repetir === 'diario') d.setDate(d.getDate() + 1);
    else if (/^semana/.test(l.repetir)) d.setDate(d.getDate() + 7);
    else if (l.repetir === 'mensal') d.setMonth(d.getMonth() + 1);
    else if (l.repetir === 'uteis') { do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6); }
  };
  do passo(); while (d.getTime() <= depois);
  return d.getTime();
}
export const falarRepeticao = (r) => (r === 'diario' ? 'todo dia' : r === 'uteis' ? 'todo dia útil' : r === 'mensal' ? 'todo mês' : /^semana:/.test(r) ? `toda ${NOME_DIA[Number(r.split(':')[1])]}` : r === 'semana' ? 'toda semana' : '');

/** ajustarTexto(texto) → texto final (usado no "me lembra disso": troca o "disso" pela mensagem). */
export async function criarLembrete(fala, ajustarTexto) {
  const rep = lerRepeticao(fala);
  if (rep) {
    // tira o "toda segunda" da frase para o horário e o assunto saírem limpos
    const sem = fala.normalize('NFC');
    const i = sem.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().indexOf(rep.pedaco);
    if (i >= 0) fala = (sem.slice(0, i) + ' ' + sem.slice(i + rep.pedaco.length)).replace(/\s+/g, ' ').trim();
  }
  let r = relativo(fala) || absoluto(fala, { repete: Boolean(rep) });
  if (!r && rep) { const d = new Date(); d.setHours(9, 0, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1); r = { quando: d.getTime(), texto: '' }; } // "todo dia" sem hora: 9h
  if (r && rep && /^semana:/.test(rep.repetir)) {
    // "toda segunda às 8": leva para a próxima segunda nesse horário
    const alvo = Number(rep.repetir.split(':')[1]); const d = new Date(r.quando);
    while (d.getDay() !== alvo || d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    r.quando = d.getTime();
  }
  if (r && rep?.repetir === 'uteis') { const d = new Date(r.quando); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); r.quando = d.getTime(); }
  if (r && rep?.repetir === 'semana') rep.repetir = `semana:${new Date(r.quando).getDay()}`;
  if (r && rep) r.repetir = rep.repetir;
  if (r && !r.texto) r.texto = 'lembrete'; // sem assunto: "Senhor João, lembrete."
  if (!r) r = await interpretar(fala); // frase muito diferente: tenta a IA
  if (!r) return { ok: false, motivo: 'sem-hora' }; // nem o código nem a IA acharam um horário
  if (!r.quando) return { ok: false, motivo: 'sem-hora' };
  if (r.quando < Date.now() - 60_000) return { ok: false, motivo: 'passado' };
  if (ajustarTexto) r.texto = ajustarTexto(r.texto === 'lembrete' ? '' : r.texto || '');
  const lembrete = { id: Date.now().toString(36), quando: r.quando, texto: r.texto || 'lembrete', feito: false, ...(r.repetir ? { repetir: r.repetir } : {}) };
  lista.push(lembrete); salvar();
  log(`lembrete criado para ${new Date(r.quando).toLocaleString('pt-BR')}: ${lembrete.texto}`);
  return { ok: true, lembrete };
}

// ---------- listar, apagar, adiar ----------
let ultimoDisparado = null;
export const pendentesLembretes = () => lista.filter((l) => !l.feito).sort((a, b) => a.quando - b.quando);
/** "apaga o lembrete do cliente" / "apaga todos os lembretes" → quantos apagou */
export function apagarLembretes(trecho) {
  const s = String(trecho || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const antes = lista.filter((l) => !l.feito).length;
  if (/\btodos\b/.test(s)) lista = lista.filter((l) => l.feito);
  else {
    const palavras = s.replace(/\b(apaga|apague|apagar|cancela|cancele|cancelar|remove|remova|tira|exclui|o|a|os|as|do|da|de|lembretes?|meu|meus|que|esse|aquele|para|pra)\b/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
    if (!palavras.length) return 0;
    lista = lista.filter((l) => l.feito || !palavras.some((w) => l.texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(w)));
  }
  salvar();
  return antes - lista.filter((l) => !l.feito).length;
}
/** "me lembra de novo em 10 minutos" / "adia 15 minutos": o último lembrete que tocou volta daqui a ms */
export function adiarUltimo(ms) {
  if (!ultimoDisparado || Date.now() - ultimoDisparado.quando > 3 * 3600_000) return null;
  const l = { id: Date.now().toString(36), quando: Date.now() + ms, texto: ultimoDisparado.texto, feito: false };
  lista.push(l); salvar();
  log(`lembrete adiado para ${new Date(l.quando).toLocaleString('pt-BR')}: ${l.texto}`);
  return l;
}

/** Confere a cada 15 s; ao ligar, lembretes que venceram nas últimas 12 h tocam como "atrasados". */
export function iniciarLembretes(disparar) {
  const verificar = () => {
    const agora = Date.now();
    let mudou = false;
    for (const l of lista) {
      if (l.feito || l.quando > agora) continue;
      mudou = true;
      const atraso = agora - l.quando;
      if (atraso < 12 * 3600_000) { disparar(l, atraso > 5 * 60_000); ultimoDisparado = { ...l }; }
      if (l.repetir) l.quando = proximaVez(l, agora); // repete: agenda a próxima
      else l.feito = true;
    }
    if (mudou) { lista = lista.filter((l) => !l.feito || Date.now() - l.quando < 7 * 86_400_000); salvar(); }
  };
  setTimeout(verificar, 20_000); // espera o notebook conectar
  setInterval(verificar, 15_000);
}
