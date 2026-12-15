// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Achar o contato pelo nome FALADO (o reconhecimento de voz erra: "Teli" = Telín, "Paulinho" = Paulin).
// Separado do whatsapp.js para poder testar sem WhatsApp.
export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export function lev(a, b) { // distância de edição (erros de transcrição: "tiago" ~ "thiago")
  const m = a.length, n = b.length; if (!m || !n) return m || n;
  let ant = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const at = [i]; for (let j = 1; j <= n; j++) at[j] = Math.min(ant[j] + 1, at[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); ant = at; }
  return ant[n];
}
// "chave de som" em português: Thiago / Tiago / Thyago → "tiago"; Paulinho / Paulim / Paulin → "paulin";
// Rafael / Raphael → "rafael"; Gessica / Jéssica → "jesica"; Celso / Selso → "selso"
export const som = (w) => w.replace(/ph/g, 'f').replace(/c(?=[ei])/g, 's').replace(/g(?=[ei])/g, 'j').replace(/sch/g, 'x')
  .replace(/(inho|inha|im)$/, (x) => (x === 'inha' ? 'ina' : 'in'))
  .replace(/h/g, '').replace(/y/g, 'i').replace(/w/g, 'v').replace(/k/g, 'c').replace(/qu/g, 'c').replace(/z/g, 's').replace(/m$/, 'n')
  .replace(/(.)\1+/g, '$1');
const parecido = (a, b) => a === b || som(a) === som(b) ||
  (a.length >= 3 && b.length >= 3 && 1 - lev(som(a), som(b)) / Math.max(som(a).length, som(b).length) >= 0.75);
/** nota de 0 a 100: quanto o nome falado (q) parece o nome da agenda (os dois já com norm) */
export function pontuar(q, nome) {
  if (!q || !nome) return 0;
  if (q === nome) return 100;
  const pq = q.split(' '), pn = nome.split(' ');
  const extra = Math.max(0, pn.length - pq.length) * 3; // "Thiago" vence "Thiago Oficina Mecânica"
  if (som(q) === som(nome)) return 95;
  if (nome.startsWith(q + ' ') || pn[0] === q) return 85 - extra;
  if (pq.length === 1 && som(pn[0]) === som(q)) return 80 - extra; // "paulinho" → "Paulin Silva"
  if (pq.every((w) => pn.includes(w))) return 72 - extra;
  if (pq.every((w) => pn.some((x) => som(x) === som(w)))) return 68 - extra;
  // começo do som: "Rafa" → "Rafael", "Teli" → "Telín" (antes de "parecido", que é mais solto)
  if (pq.length === 1 && som(q).length >= 3 && som(pn[0]).startsWith(som(q))) return 62 - extra;
  if (pq.length === 1 && som(q).length >= 3 && pn.some((x) => som(x).startsWith(som(q)))) return 58 - extra;
  if (pq.every((w) => pn.some((x) => parecido(w, x)))) return 55 - extra;
  if (pq.length === 1 && q.length >= 4 && pn.some((x) => x.startsWith(q))) return 45 - extra;
  return 0;
}

/**
 * lista = [{ p (nota), destino }] já com um item por nome; contar(jid) → nº de mensagens trocadas (ou 0).
 * → { tipo: 'ok', destino } | { tipo: 'varios', opcoes } | { tipo: 'nenhum' }
 * Notas parecidas (até 6 pontos) contam como empate; no empate vence quem você conversa MUITO mais
 * (pelo menos 4 vezes mais e 20 mensagens). Se ainda assim ficar em dúvida, o Vigia pergunta.
 */
export function escolher(lista, contar = () => 0) {
  if (!lista.length) return { tipo: 'nenhum' };
  const ord = [...lista].sort((a, b) => b.p - a.p);
  const topo = ord[0].p;
  const perto = ord.filter((x) => x.p >= topo - (topo >= 95 ? 0 : 6));
  if (perto.length === 1) return { tipo: 'ok', destino: perto[0].destino };
  const comConversa = perto.map((x) => ({ ...x, n: x.destino.grupo ? 0 : Number(contar(x.destino.jid)) || 0 })).sort((a, b) => b.n - a.n || b.p - a.p);
  const [a, b] = comConversa;
  if (a.n >= 20 && a.n >= 4 * Math.max(1, b.n)) return { tipo: 'ok', destino: a.destino };
  // mesma nota exata e nenhuma conversa decide: os de nota máxima primeiro
  return { tipo: 'varios', opcoes: comConversa.sort((x, y) => y.p - x.p || y.n - x.n).slice(0, 4).map((x) => x.destino) };
}
