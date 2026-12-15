// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Mini player da página: o "Leitor de música" roda no NOTEBOOK (notebook-musica/musica.ps1), lê a música que o Windows
// de lá está tocando (Spotify etc.) e manda para cá a cada ~1 s; na volta leva os botões apertados na página
// (tocar/pausar, próxima, anterior). Tudo fica só na memória.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { config, DADOS, RAIZ } from './config.js';
import { placaLocal } from './ligar-pc.js';
import { chaveFaixa, letrasDaFaixa } from './letras.js';
import { comandoMusicaVoz } from './rotas-voz.js';

const MODELOS = path.join(RAIZ, 'notebook-musica');
const COMANDOS = new Set(['tocar-pausar', 'proxima', 'anterior', 'volume-mais', 'volume-menos']);
let atual = { ativo: false };
let capa = null; // { id, tipo, dados: Buffer }
let visto = 0;   // última vez que o notebook mandou notícia
const fila = [];

const texto = (v, max = 200) => String(v ?? '').slice(0, max);

/** Estado para a página. `instalado` = o leitor do notebook mandou notícia nos últimos 15 s. */
export function estadoMusica() {
  const instalado = Date.now() - visto < 15_000;
  const estado = instalado ? {...atual} : { ativo: false };
  if (estado.ativo) {
    estado.faixa = chaveFaixa(estado);
    if (estado.posicao !== null && estado.tocando) estado.posicao = Math.min(estado.duracao, estado.posicao + Math.max(0,Date.now()-visto)/1000*estado.velocidade);
  }
  return { instalado, ...estado, capa: instalado && atual.ativo && capa ? capa.id : null };
}

/** O notebook manda { ativo, titulo, artista, album, app, tocando, capaId, capa(base64)? } e recebe os comandos. */
export function receberDoNotebook(r) {
  visto = Date.now();
  const duracao = typeof r?.duracao === 'number' && Number.isFinite(r.duracao) && r.duracao > 0 && r.duracao <= 36000 ? r.duracao : null;
  const posicao = duracao && typeof r?.posicao === 'number' && Number.isFinite(r.posicao) && r.posicao >= 0 && r.posicao <= duracao+2 ? Math.min(duracao,r.posicao) : null;
  const velocidade = typeof r?.velocidade === 'number' && Number.isFinite(r.velocidade) && r.velocidade > 0 && r.velocidade <= 4 ? r.velocidade : 1;
  atual = r?.ativo ? {
    ativo: true, titulo: texto(r.titulo), artista: texto(r.artista), album: texto(r.album),
    app: /spotify/i.test(r.app || '') ? 'Spotify' : texto(r.app, 80), tocando: Boolean(r.tocando), posicao, duracao, velocidade,
  } : { ativo: false };
  // volume do Windows do notebook (0–100); leitor antigo não manda: a página pede para atualizar
  if (atual.ativo && Number.isInteger(r.volume) && r.volume >= 0 && r.volume <= 100) atual.volume = r.volume;
  if (atual.ativo && Number.isInteger(r.versao)) atual.versao = r.versao; // leitor 2+: sabe mudar o volume (mesmo sem informar o nível)
  // capa: o notebook manda a imagem só quando o capaId dele é diferente do que devolvemos aqui
  const capaId = texto(r?.capaId, 100);
  if (!r?.ativo || !capaId) capa = null;
  else if (capa?.idNotebook !== capaId) {
    const dados = r.capa ? Buffer.from(String(r.capa), 'base64') : Buffer.alloc(0);
    capa = dados.length && dados.length < 1_500_000
      ? { id: crypto.createHash('sha1').update(dados).digest('hex').slice(0, 12), idNotebook: capaId, tipo: dados[0] === 0x89 ? 'image/png' : 'image/jpeg', dados }
      : null; // faixa nova sem imagem: não deixa a capa da anterior
  }
  return { comandos: fila.splice(0), capaId: capa?.idNotebook ?? null };
}

export function comandoMusica(c) {
  if (!COMANDOS.has(c)) return false;
  if (fila.length < 10) fila.push(c);
  return true;
}

// Pelo atalho (Page Up) a frase já é um pedido ao Vigia: aceita "próxima", "volta", "pausa", "continua" (com ou sem "música").
// Frases em src/rotas-voz.js (as mesmas da página). q = minúscula, sem acento, sem o "Vigia".
export function comandoMusicaFalado(q) {
  return comandoMusicaVoz(String(q || ''), true);
}
export function executarMusicaFalada(mc) {
  const m = estadoMusica();
  if (mc === 'proxima') comandoMusica('proxima');
  else if (mc === 'anterior') { comandoMusica('anterior'); if ((m.posicao || 0) > 3) setTimeout(() => comandoMusica('anterior'), 1500); }
  else if (mc === 'pausar' && m.tocando) comandoMusica('tocar-pausar');
  else if (mc === 'tocar' && !m.tocando) comandoMusica('tocar-pausar');
  else if (mc === 'aumentar' || mc === 'abaixar') { const c = mc === 'aumentar' ? 'volume-mais' : 'volume-menos'; comandoMusica(c); comandoMusica(c); } // falado: 10%
}

/** Rotas /musica/... (já com o acesso conferido). `notebook()` → dados para o instalador (null sem o modo rede). Devolve true se tratou. */
export function tratarMusica(req, res, url, notebook = () => null) {
  if (!url.pathname.startsWith('/musica') && url.pathname !== '/notebook/musica.zip') return false;
  const json = (codigo, obj) => res.writeHead(codigo, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj));
  if (url.pathname === '/musica' && req.method === 'GET') { json(200, estadoMusica()); return true; }
  if (url.pathname === '/musica/letras' && req.method === 'GET') {
    const m = estadoMusica();
    if (!m.instalado || !m.ativo || !m.duracao || url.searchParams.get('faixa') !== m.faixa) { json(409,{estado:'aguardando'}); return true; }
    letrasDaFaixa(m).then(r=>json(200,{...r,faixa:m.faixa})).catch(()=>json(200,{estado:'indisponivel',faixa:m.faixa}));
    return true;
  }
  if (url.pathname === '/musica/capa') {
    if (!capa) { res.writeHead(404).end(); return true; }
    res.writeHead(200, { 'Content-Type': capa.tipo, 'Cache-Control': 'private, max-age=86400' }).end(capa.dados);
    return true;
  }
  if (url.pathname === '/musica/comando' && req.method === 'POST') {
    res.writeHead(comandoMusica(url.searchParams.get('c')) ? 204 : 400).end();
    return true;
  }
  if (url.pathname === '/musica/notebook' && req.method === 'POST') {
    const partes = []; let tam = 0;
    req.on('data', (d) => { tam += d.length; if (tam > 3_000_000) req.destroy(); else partes.push(d); });
    req.on('end', () => {
      let r = {}; try { r = JSON.parse(Buffer.concat(partes).toString('utf8')); } catch {}
      json(200, receberDoNotebook(r));
    });
    return true;
  }
  if (url.pathname === '/notebook/musica.zip') {
    const info = notebook();
    if (!info) { res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Ligue o acesso pela rede (Configurações > Página > PAGINA_REDE) e reinicie o Vigia antes de instalar no notebook.'); return true; }
    const zip = montarLeitorMusica(info);
    if (!zip) { res.writeHead(500).end('Não consegui montar o instalador.'); return true; }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="Vigia-Musica.zip"', 'Cache-Control': 'no-store' });
    fs.createReadStream(zip).pipe(res);
    return true;
  }
  return false;
}

/** Gera dados/musica-notebook.zip com o endereço deste PC já preenchido.
 *  info = { chave, https, porta, impressao } (src/alto-falante.js acessoNotebook): a chave vai no cabeçalho, nunca na URL. */
export function montarLeitorMusica(info) {
  const placa = placaLocal();
  if (!placa || !info?.chave) return null;
  const valores = { IP: placa.ip, PORTA: String(info.porta || config.altoFalantePorta), PROTOCOLO: info.https ? 'https' : 'http', CHAVE: info.chave, IMPRESSAO: info.impressao || '' };
  const pasta = path.join(DADOS, 'musica-notebook');
  fs.rmSync(pasta, { recursive: true, force: true });
  fs.mkdirSync(pasta, { recursive: true });
  for (const nome of fs.readdirSync(MODELOS)) {
    let t = fs.readFileSync(path.join(MODELOS, nome), 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => valores[k] ?? m);
    if (nome.endsWith('.ps1')) t = '﻿' + t.replace(/^﻿/, ''); // PowerShell 5.1 precisa do BOM para ler acentos
    t = t.replace(/\r?\n/g, '\r\n');
    fs.writeFileSync(path.join(pasta, nome), t, 'utf8');
  }
  const zip = path.join(DADOS, 'musica-notebook.zip');
  fs.rmSync(zip, { force: true });
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${pasta}\\*' -DestinationPath '${zip}' -Force`], { windowsHide: true });
  return r.status === 0 && fs.existsSync(zip) ? zip : null;
}
