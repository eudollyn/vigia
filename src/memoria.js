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

// O drive da nuvem depende da internet e do rclone: desmontado ou com a internet caída, mexer nele de forma
// síncrona travava o Vigia inteiro por 5 a 40 s a cada PageUp. Agora ele é testado fora da thread principal
// (no máximo 3 s) e o resultado fica guardado; a memória só usa o drive quando o último teste passou.
let nuvemOk = false, testando = false;
async function testarNuvem() {
  if (testando) return nuvemOk; // teste anterior ainda preso no drive: não empilha outro
  testando = true;
  const teste = (async () => { await fs.promises.mkdir(NUVEM, { recursive: true }); await fs.promises.access(NUVEM, fs.constants.W_OK); return true; })().catch(() => false);
  teste.finally(() => { testando = false; });
  let t; const prazo = new Promise((ok) => { t = setTimeout(() => ok(false), 3000); });
  nuvemOk = await Promise.race([teste, prazo]); clearTimeout(t);
  sincronizar();
  return nuvemOk;
}
function pasta() {
  if (nuvemOk) return NUVEM;
  try { fs.mkdirSync(LOCAL, { recursive: true }); } catch {}
  return LOCAL;
}
let dir = pasta();
testarNuvem();
setInterval(testarNuvem, 30_000).unref();
export const testarTeleDisco = testarNuvem;
export const ondeEsta = () => dir;

const arqFatos = () => path.join(dir, 'fatos.json');
// cópia de segurança no PC (dados/memoria/copia): o drive da nuvem já "perdeu" um arquivo recém-gravado
const COPIA = path.join(LOCAL, 'copia');
const copiaDe = (arq) => path.join(COPIA, path.basename(arq));
// O drive da nuvem às vezes volta um arquivo para uma versão antiga (até com data nova): quem manda é a cópia do PC.
// O drive da nuvem vira cópia de segurança: só é lido quando o PC ainda não tem o arquivo, e é corrigido quando diverge.
function lerJson(arq, padrao) {
  const ler = (a) => { try { return JSON.parse(fs.readFileSync(a, 'utf8')); } catch { return undefined; } };
  const local = ler(copiaDe(arq));
  const nuvem = arq === copiaDe(arq) ? undefined : ler(arq);
  if (local === undefined) {
    if (nuvem === undefined) return padrao;
    try { fs.mkdirSync(COPIA, { recursive: true }); gravarOriginal(copiaDe(arq), JSON.stringify(nuvem, null, 1)); } catch {}
    return nuvem;
  }
  if (nuvem !== undefined && JSON.stringify(nuvem) !== JSON.stringify(local)) { try { gravarOriginal(arq, JSON.stringify(local, null, 1)); } catch {} }
  return local;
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
  // lixo do reconhecimento de voz ("aí ó ...", "tipo assim ..."), frase sem conteúdo ou pedaço de comando
  const n = norm(texto);
  if (/^(ai|o|oh|e|eh|tipo|ne|hum|ah|uai|po|pois|entao|bom|olha|ok)\b/.test(n) && n.split(/\s+/).filter((w) => w.length >= 4).length < 3) return null;
  if (n.split(/\s+/).filter((w) => w.length >= 4).length < 2) return null;
  if (/^(vigia\b|manda|mande|responde|responda|leia|le\b|cancela|para de)/.test(n)) return null;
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
