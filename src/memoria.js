// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Memória do assistente: fatos permanentes ("a Ana é minha namorada", "Bombas Exemplo é fornecedor de bombas")
// e o registro de todas as conversas com o Vigia. Fica em MEMORIA_PASTA (ex.: um drive na nuvem montado no PC) quando
// ela está acessível; se não estiver (ou se estiver vazia), usa dados/memoria e copia para lá quando ela voltar.
import fs from 'node:fs';
import path from 'node:path';
import { DADOS, config } from './config.js';

const LOCAL = path.join(DADOS, 'memoria');
const NUVEM = (process.env.MEMORIA_PASTA || '').trim();
const CONTEXTO_MS = 15 * 60_000; // a conversa "continua" por 15 min sem falar nada
const MAX_TURNOS = 12;

function pasta() {
  for (const p of [NUVEM, LOCAL].filter(Boolean)) {
    try { fs.mkdirSync(p, { recursive: true }); fs.accessSync(p, fs.constants.W_OK); return p; } catch {}
  }
  return LOCAL;
}
let dir = pasta();
export const ondeEsta = () => dir;

const arqFatos = () => path.join(dir, 'fatos.json');
// cópia de segurança no PC (dados/memoria/copia): o drive da nuvem já "perdeu" um arquivo recém-gravado
const COPIA = path.join(LOCAL, 'copia');
const copiaDe = (arq) => path.join(COPIA, path.basename(arq));
// o drive da nuvem às vezes volta um arquivo para uma versão antiga: vale a versão MAIS NOVA entre ele e a cópia do PC
function lerJson(arq, padrao) {
  const versoes = [];
  for (const a of [arq, copiaDe(arq)]) {
    try { versoes.push({ a, t: fs.statSync(a).mtimeMs, v: JSON.parse(fs.readFileSync(a, 'utf8')) }); } catch {}
  }
  if (!versoes.length) return padrao;
  versoes.sort((x, y) => y.t - x.t);
  const nova = versoes[0];
  // conserta a versão velha (para o drive da nuvem voltar a ficar igual)
  if (versoes[1] && JSON.stringify(versoes[1].v) !== JSON.stringify(nova.v)) { try { gravarOriginal(versoes[1].a, JSON.stringify(nova.v, null, 1)); } catch {} }
  return nova.v;
}
const gravarOriginal = fs.writeFileSync.bind(fs);
function gravarJson(arq, conteudo) {
  try { gravarOriginal(arq, conteudo); } catch {}
  try { fs.mkdirSync(COPIA, { recursive: true }); gravarOriginal(copiaDe(arq), conteudo); } catch {}
}

// se começou no disco local (drive da nuvem desmontado) e o drive da nuvem voltou, leva tudo para lá
export function sincronizar() {
  const agora = pasta();
  if (agora === dir) return dir;
  if (agora === NUVEM && dir === LOCAL) {
    for (const n of fs.readdirSync(LOCAL)) {
      const de = path.join(LOCAL, n), para = path.join(NUVEM, n);
      try {
        if (n === 'fatos.json') {
          const a = lerJson(para, []), b = lerJson(de, []);
          const vistos = new Set(a.map((f) => f.texto.toLowerCase()));
          fs.writeFileSync(para, JSON.stringify([...a, ...b.filter((f) => !vistos.has(f.texto.toLowerCase()))], null, 1));
        } else fs.appendFileSync(para, fs.readFileSync(de));
        fs.unlinkSync(de);
      } catch {}
    }
  }
  dir = agora;
  return dir;
}

// ---------- fatos ----------
export const fatos = () => lerJson(arqFatos(), []);
export function lembrarFato(texto, extra = {}) {
  texto = String(texto || '').trim().replace(/[.!]+$/, '');
  if (!texto || texto.split(/\s+/).length < 3) return null;
  // nunca guardar senha, chave ou token (a memória fica no drive da nuvem)
  if (/\b(senha|password|token|chave (de )?api|api key|pin|cvv|cart[aã]o)\b/i.test(texto)) return null;
  const lista = fatos();
  if (lista.some((f) => f.texto.toLowerCase() === texto.toLowerCase())) return texto;
  lista.push({ texto, quando: new Date().toISOString(), ...extra });
  gravarJson(arqFatos(), JSON.stringify(lista, null, 1));
  return texto;
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** apaga os fatos que contêm as palavras ditas; devolve quantos */
export function esquecerFato(trecho) {
  const palavras = norm(trecho).split(/\W+/).filter((w) => w.length >= 3);
  if (!palavras.length) return 0;
  const lista = fatos();
  const ficam = lista.filter((f) => !palavras.every((w) => norm(f.texto).includes(w)));
  gravarJson(arqFatos(), JSON.stringify(ficam, null, 1));
  return lista.length - ficam.length;
}

// ---------- nomes que o reconhecimento de voz erra ("Gisela" → Gisele) ----------
// Ensinados por voz ("quando eu falar Gisela é Gisele") ou nas Configurações. Valem para todos os comandos
// (manda mensagem, leia, responda, perguntas), porque entram na mesma lista dos APELIDOS do .env.
const arqApelidos = () => path.join(dir, 'apelidos.json');
// "o Dieguinho o Dieguinho" → "Dieguinho" (artigo e repetição do reconhecimento de voz)
function limparNome(s) {
  let w = String(s || '').replace(/[.,!?"“”]+/g, ' ').trim().split(/\s+/).filter((x) => x && !/^(o|a|os|as)$/i.test(x));
  for (let n = Math.floor(w.length / 2); n >= 1; n--) if (w.length % n === 0 && w.every((x, i) => x.toLowerCase() === w[i % n].toLowerCase())) { w = w.slice(0, n); break; }
  return w.join(' ');
}
export const apelidosAprendidos = () => lerJson(arqApelidos(), []).map(([de, para]) => [de, limparNome(para) || para]);
function aplicarNaConfig() {
  for (const [de, para] of apelidosAprendidos()) {
    const i = config.apelidos.findIndex(([a]) => norm(a) === norm(de));
    if (i >= 0) config.apelidos[i] = [de, para]; else config.apelidos.push([de, para]);
  }
}
export function aprenderApelido(de, para) {
  de = limparNome(de); para = limparNome(para);
  if (!de || !para || norm(de) === norm(para)) return null;
  const lista = apelidosAprendidos().filter(([a]) => norm(a) !== norm(de));
  lista.push([de, para]);
  gravarJson(arqApelidos(), JSON.stringify(lista, null, 1));
  aplicarNaConfig();
  return [de, para];
}
export function esquecerApelido(de) {
  const lista = apelidosAprendidos();
  const ficam = lista.filter(([a]) => norm(a) !== norm(de));
  gravarJson(arqApelidos(), JSON.stringify(ficam, null, 1));
  const i = config.apelidos.findIndex(([a]) => norm(a) === norm(de)); if (i >= 0) config.apelidos.splice(i, 1);
  return lista.length - ficam.length;
}
try { aplicarNaConfig(); } catch {}

// ---------- conversa contínua ----------
let turnos = []; // { quem: 'eu' | 'vigia', texto, quando }
export function turnosRecentes() {
  const ultimo = turnos[turnos.length - 1];
  if (!ultimo || Date.now() - ultimo.quando > CONTEXTO_MS) turnos = [];
  return turnos.slice(-MAX_TURNOS);
}
export function registrarTurno(quem, texto) {
  turnosRecentes();
  const t = { quem, texto: String(texto || ''), quando: Date.now() };
  turnos.push(t);
  try { fs.appendFileSync(path.join(dir, 'conversas.jsonl'), JSON.stringify({ ...t, quando: new Date(t.quando).toISOString() }) + '\n'); } catch {}
}
export const esquecerConversa = () => { turnos = []; };
/** conversas com o Vigia desde "desdeMs" (do arquivo, para o aprendizado da noite) */
export function conversasDesde(desdeMs) {
  try {
    return fs.readFileSync(path.join(dir, 'conversas.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((t) => t && Date.parse(t.quando) >= desdeMs);
  } catch { return []; }
}
