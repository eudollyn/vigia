// Letras temporizadas para o modo musica. Nenhum historico de faixas e gravado.
const UA = 'Vigia/1.0 (+https://github.com/eudollyn/vigia)';
const cache = new Map(), inflight = new Map();
let fila = Promise.resolve(), bloqueadoAte = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = x => String(x ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const duration = x => Number.isFinite(x) && x > 0 && x <= 36000 ? x : null;
export function chaveFaixa(m) {
  return JSON.stringify([m.titulo || '', m.artista || '', m.album || '', duration(m.duracao) ? Math.round(m.duracao) : null]);
}
export function lerLrc(lrc) {
  if (typeof lrc !== 'string' || lrc.length > 200000) return [];
  const off = Number(/\[offset:\s*([+-]?\d+)\]/i.exec(lrc)?.[1] || 0) / 1000;
  const linhas = [];
  for (const row of lrc.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):([0-5]?\d(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const text = row.slice(stamps.at(-1).index + stamps.at(-1)[0].length).trim().slice(0,1500);
    for (const t of stamps) {
      const parts = t[2].split(/[.:]/);
      const sec = Number(parts[0]) + (parts[1] ? Number('0.' + parts[1]) : 0);
      const time = Math.max(0, Number(t[1]) * 60 + sec + off);
      if (Number.isFinite(time)) linhas.push({ t: time, texto: text });
    }
  }
  return linhas.sort((a,b)=>a.t-b.t).slice(0,2000);
}
export function escolherFaixa(records, m) {
  if (!Array.isArray(records) || !m.titulo || !m.artista) return null;
  const d = duration(m.duracao);
  const exact = records.filter(r => norm(r.trackName || r.name) === norm(m.titulo) &&
    norm(r.artistName) === norm(m.artista) && (!d || (Number.isFinite(r.duration) && Math.abs(r.duration-d) <= 3)));
  exact.sort((a,b) => {
    const score = r => (r.syncedLyrics ? 100 : r.instrumental ? 20 : 0) +
      (m.album && norm(r.albumName) === norm(m.album) ? 12 : 0) -
      (d ? Math.abs(r.duration-d) : 0);
    return score(b)-score(a);
  });
  if (exact.some(r => r.syncedLyrics || r.instrumental)) return exact[0];
  // A mesma faixa, artista e album pode ter uma pequena diferenca de duracao (intro/fade).
  // Identificamos explicitamente esse caso para nao prometer sincronia exata.
  const proximas = d && m.album ? records.filter(r => r.syncedLyrics && norm(r.trackName || r.name) === norm(m.titulo) && norm(r.artistName) === norm(m.artista) && norm(r.albumName) === norm(m.album) && Number.isFinite(r.duration) && Math.abs(r.duration-d) <= 8).sort((a,b)=>Math.abs(a.duration-d)-Math.abs(b.duration-d)) : [];
  return proximas[0] || exact[0] || null;
}
async function pedir(endpoint, query) {
  if (Date.now() < bloqueadoAte) throw new Error('limite');
  const res = await fetch('https://lrclib.net/api/' + endpoint + '?' + new URLSearchParams(query), {
    headers: { 'User-Agent': UA, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (res.status === 429) {
    const h = res.headers.get('retry-after'), n = Number(h);
    bloqueadoAte = Date.now() + Math.max(60000, Number.isFinite(n) && n > 0 ? n*1000 : (Date.parse(h)-Date.now()) || 60000);
    throw new Error('limite');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json();
}
async function buscar(m) {
  if (!m.titulo || !m.artista) return { estado: 'sem-letra' };
  const query = { track_name: m.titulo, artist_name: m.artista };
  const d = duration(m.duracao);
  let match = null;
  if (d) {
    const get = await pedir('get', { ...query, ...(m.album ? {album_name:m.album}:{}), duration: String(Math.round(d)) });
    if (get) match = escolherFaixa([get], m);
  }
  if (!match?.syncedLyrics && !match?.instrumental) {
    await sleep(350);
    const found = await pedir('search', query);
    const alternative = escolherFaixa(found, m);
    if (alternative?.syncedLyrics || !match) match = alternative;
  }
  if (!match) return { estado: 'sem-letra' };
  if (match.instrumental) return { estado:'instrumental' };
  const linhas = lerLrc(match.syncedLyrics);
  if (linhas.length) return { estado:'sincronizada', linhas, fonte:'LRCLIB', aproximada: Boolean(d && Math.abs(match.duration-d)>3), diferenca: d && Number.isFinite(match.duration) ? Math.round(Math.abs(match.duration-d)*10)/10 : 0 };
  return { estado:'sem-sincronia' };
}
export async function letrasDaFaixa(m) {
  const key = chaveFaixa(m), found = cache.get(key);
  if (found && found.ate > Date.now()) return found.result;
  if (inflight.has(key)) return inflight.get(key);
  const task = fila.catch(()=>{}).then(async()=>{
    let result;
    try { result = await buscar(m); }
    catch(e) { result = {estado: e.message === 'limite' ? 'limite' : 'indisponivel'}; }
    const ttl = result.estado === 'sincronizada' ? 60*60*1000 : result.estado === 'limite' ? Math.max(60000,bloqueadoAte-Date.now()) : result.estado === 'indisponivel' ? 60000 : 10*60*1000;
    cache.set(key,{result,ate:Date.now()+ttl});
    while(cache.size>40)cache.delete(cache.keys().next().value);
    await sleep(300);
    return result;
  });
  fila = task;
  inflight.set(key,task);
  try { return await task; } finally { inflight.delete(key); }
}
