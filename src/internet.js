// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Reconexão esperta: com a internet fora, WhatsApp e e-mail esperam cada vez mais entre as tentativas (até 5 min).
// Quando a internet volta, não faz sentido esperar o resto desse tempo: aqui um teste leve (DNS, a cada 10 s, só
// enquanto alguém está esperando para reconectar) percebe a volta e dispara as reconexões na hora.
import dns from 'node:dns';

const NOMES = ['web.whatsapp.com', 'www.google.com'];
const INTERVALO_MS = 10_000;
const esperando = new Set();   // { fn, timer, rotulo }
let relogio = null;
let online = null;             // último resultado do teste (null = ainda não testou)
let log = () => {};

export function definirLog(fn) { log = fn; }

/** true se algum dos nomes resolve no DNS em até 5 s */
export async function temInternet(nomes = NOMES, resolver = (n) => dns.promises.lookup(n)) {
  const um = (n) => Promise.race([resolver(n).then(() => true), new Promise((ok) => setTimeout(() => ok(false), 5000).unref?.())]).catch(() => false);
  for (const n of nomes) if (await um(n)) return true;
  return false;
}

async function testar(teste) {
  const agora = await teste();
  const voltou = online === false && agora;
  online = agora;
  if (!voltou || !esperando.size) return;
  const lista = [...esperando]; esperando.clear();
  log(`internet voltou: reconectando agora (${lista.map((e) => e.rotulo).join(', ')})`);
  for (const e of lista) { clearTimeout(e.timer); try { e.fn(); } catch {} }
  parar();
}

function parar() { if (!esperando.size && relogio) { clearInterval(relogio); relogio = null; } }

/** Como setTimeout(fn, ms), mas roda fn antes se a internet estava fora e voltou. */
export function reconectarEm(fn, ms, rotulo = 'conexão', teste = temInternet) {
  const e = { fn, rotulo };
  e.timer = setTimeout(() => { esperando.delete(e); parar(); fn(); }, ms);
  if (ms < 15_000) return e; // espera curta: não vale testar
  esperando.add(e);
  testar(teste);             // fotografa o estado agora (logo depois da falha)
  if (!relogio) { relogio = setInterval(() => testar(teste), INTERVALO_MS); relogio.unref?.(); }
  return e;
}

// para os testes
export function _zerar() { for (const e of esperando) clearTimeout(e.timer); esperando.clear(); if (relogio) clearInterval(relogio); relogio = null; online = null; }
