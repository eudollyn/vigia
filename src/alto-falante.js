// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Alto-falante e microfone pela rede: o notebook abre uma página no navegador,
// toca as falas do Vigia e, quando o Vigia pede, grava a sua voz e manda de volta.
// Sem instalar nada no notebook. Acesso: link de uso único → cookie de sessão (src/pagina-acesso.js); por padrão só
// neste PC (127.0.0.1); pela rede só com PAGINA_REDE=https (certificado próprio) ou http (sem criptografia).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, DADOS } from './config.js';
import { log, verificarCancelado, cancelarTudo, Cancelado, marcarAtividade, vigiarResposta } from './avisos.js';
import { tratarMusica } from './musica.js';
import { criarAcesso, iniciarServidores, basesDaPagina, gerarLinkDaPagina, ipsDaRede } from './pagina-acesso.js';
import { garantirCertificado } from './certificado.js';

const acesso = criarAcesso({
  pasta: DADOS, log,
  sessaoMs: Math.max(1, config.paginaSessaoDias) * 24 * 3600e3,
  linkMs: Math.max(1, config.paginaLinkMinutos) * 60e3,
});
if (acesso.chaveTrocada) log('página: chave do aparelho trocada por uma de 32 bytes. No notebook, baixe e rode de novo o "Ligar o PC" e o "Leitor de música".');
let certificado = null; // { cert, key, impressao, sha256, arquivoCert } com PAGINA_REDE=https

const clientes = [];                 // { res, mic } conexões abertas (páginas de notebook), a última é a mais nova
const audios = new Map();            // id → caminho do WAV
const esperando = new Map();         // id → resolve (fim de reprodução / fala recebida)

export const conectado = () => clientes.length > 0;
const ouvintesComando = [], ouvintesConexao = [];
/** fn(comando, textoOuvido) para "ate-amanha", "cancela", "responda" ditos no notebook */
export const aoComando = (fn) => ouvintesComando.push(fn);
/** dispara um comando como se tivesse vindo da página (usado quando a escuta depois de um aviso ouve outro comando) */
export function dispararComando(c, t) {
  log(`comando de voz: ${c} ("${t}") [da escuta do aviso]`);
  if (!['cancela', 'ate-amanha', 'abrir-link'].includes(c)) vigiarResposta(`comando ${c} ("${String(t).slice(0, 60)}")`, ['assistente', 'perguntar'].includes(c) ? 60_000 : 40_000);
  for (const fn of ouvintesComando) Promise.resolve(fn(c, t)).catch((e) => log(`comando ${c}: ${e.message}`));
}
/** fn() quando um notebook conecta na página */
export const aoConectar = (fn) => ouvintesConexao.push(fn);
/** Mostra um aviso na lista da página (sem conteúdo para contatos privados). */
export function mostrarAviso(a) {
  const dados = JSON.stringify(a);
  for (const c of clientes) c.res.write(`event: aviso\ndata: ${dados}\n\n`);
}
/** Há um notebook conectado com microfone liberado? */
export const temMic = () => clientes.some((c) => c.mic);

const bases = () => basesDaPagina({ modo: config.paginaRede, porta: config.altoFalantePorta, portaHttps: config.paginaHttpsPorta });
/** Endereço da página no PRÓPRIO PC (localhost: o navegador libera o microfone sem configurar nada). Sem segredo. */
export const linkLocal = () => `${bases().local}/`;
/** Endereços da página para OUTRO aparelho da mesma rede (vazio com o modo rede desligado). Sem segredo. */
export const enderecos = () => bases().rede.map((b) => `${b}/`);
/** Gera um link de uso único novo (o anterior deixa de valer) e atualiza dados/LINK-DA-PAGINA.txt. → { local, rede: [] } */
export const novoLinkDeAcesso = () => gerarLinkDaPagina(acesso, DADOS, bases(), config.paginaLinkMinutos);
/** Dados para os programas do notebook (Leitor de música, Ligar o PC); null com o modo rede desligado. */
export function acessoNotebook() {
  if (config.paginaRede === '0') return null;
  const https = config.paginaRede === 'https';
  return {
    chave: acesso.chave, https,
    porta: https ? config.paginaHttpsPorta : config.altoFalantePorta,
    impressao: https && certificado ? certificado.impressao : '',
    certificado: https && certificado ? certificado.arquivoCert : null,
  };
}

// ---------- rascunho editável: a mensagem aparece numa caixa na página, com "Enviar" e "Cancelar" ----------
const rascunhos = new Map(); // id → { resolver, editando, promessa }
/** Mostra (ou atualiza) o rascunho na página. → { id, promessa (resolve com {texto} ou {cancelar}), editando() } */
export function mostrarRascunho(texto, para, idAnterior) {
  const id = idAnterior && rascunhos.has(idAnterior) ? idAnterior : crypto.randomBytes(6).toString('hex');
  if (!rascunhos.has(id)) {
    let resolver; const promessa = new Promise((ok) => { resolver = ok; });
    rascunhos.set(id, { resolver: (v) => { resolver(v); }, editando: false, promessa });
  }
  const dados = JSON.stringify({ id, texto, para });
  for (const c of clientes) c.res.write(`event: rascunho\ndata: ${dados}\n\n`);
  const r = rascunhos.get(id);
  return { id, promessa: r.promessa, editando: () => r.editando };
}
export function esconderRascunho(id) {
  rascunhos.delete(id);
  for (const c of clientes) c.res.write(`event: rascunho-fim\ndata: ${JSON.stringify({ id })}\n\n`);
}

/** "Cancelar": manda o notebook parar (fala, escuta, gravação) e solta quem estava esperando. */
export function pararTudo() {
  for (const c of clientes) { try { c.res.write('event: parar\ndata: 1\n\n'); } catch {} }
  for (const fim of [...esperando.values()]) { try { fim(null); } catch {} }
}
const PEDIU_CANCELAR = /\bcancel(a|ar|e|ou|em)\b/;
const semAcentoAF = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Manda o WAV para o(s) notebook(s) e espera terminar de tocar. Devolve false se ninguém estiver conectado. */
export function tocarRemoto(arq) {
  if (!clientes.length) return Promise.resolve(false);
  const id = crypto.randomBytes(6).toString('hex');
  audios.set(id, arq);
  let segundos = 5;
  try { segundos = Math.max(1, (fs.statSync(arq).size - 44) / 48000); } catch {} // 24 kHz, 16 bits, mono
  return new Promise((resolve) => {
    const fim = (ok) => { clearTimeout(t); esperando.delete(id); setTimeout(() => audios.delete(id), 60_000); resolve(ok); };
    const t = setTimeout(() => fim(true), (segundos + 6) * 1000); // se a página não responder, segue em frente
    esperando.set(id, fim);
    for (const c of clientes) c.res.write(`event: tocar\ndata: ${id}\n\n`);
  });
}

/** Pede ao notebook para ouvir (com bipe e detecção de fala no navegador). → WAV 16 kHz ou null. */
export async function ouvirRemoto(opcoes = {}) {
  verificarCancelado();
  const r = await ouvirRemoto0(opcoes);
  verificarCancelado();
  // disse "cancelar" (no ditado, na confirmação, no meio da gravação…): cancela TUDO, não envia nada
  const texto = r && typeof r === 'object' && !Buffer.isBuffer(r) ? r.texto : '';
  if (texto && PEDIU_CANCELAR.test(semAcentoAF(texto))) {
    log(`voz: ouvi "${texto}" → cancelar`);
    await cancelarTudo();
    import('./avisos.js').then((a) => a.naFila(() => a.dizer('Cancelado.'))).catch(() => {});
    throw new Cancelado();
  }
  return r;
}
function ouvirRemoto0({ esperaMs = 7000, silencioMs = 1400, maxMs = 20000, gravar = false, pausas = false, automatico = false } = {}) {
  const c = [...clientes].reverse().find((x) => x.mic);
  if (!c) return Promise.resolve(null);
  if (!automatico) marcarAtividade();
  const id = crypto.randomBytes(6).toString('hex');
  return new Promise((resolve) => {
    // a página devolve TEXTO pronto (reconhecimento do Chrome), um WAV (para o Gemini) ou, com gravar, a GRAVAÇÃO (webm/opus)
    const fim = (r) => {
      clearTimeout(t); esperando.delete(id);
      if (r && typeof r === 'object' && r.gravacao) {
        log(`voz: gravação recebida do notebook (${Math.round(r.gravacao.length / 1024)} KB)`);
        return resolve(r.gravacao.length > 2000 ? r : null);
      }
      if (r && typeof r === 'object' && 'texto' in r) {
        if (!r.texto) {
          const motivo = { 'not-allowed': 'microfone bloqueado no Chrome', 'service-not-allowed': 'serviço de voz do Chrome recusou',
            'audio-capture': 'nenhum microfone funcionando', network: 'sem internet para o reconhecimento', aborted: 'escuta interrompida' };
          const erros = r.erro ? r.erro.split(',').filter(Boolean) : [];
          log(`voz: o Chrome do notebook não reconheceu fala${erros.length ? ' — erro: ' + erros.map((e) => motivo[e] ? `${e} (${motivo[e]})` : e).join(', ') : ' (silêncio)'}`);
        }
        return resolve(r.texto ? { texto: r.texto } : null);
      }
      if (r) log(`voz: recebi áudio gravado do notebook (${r.length} bytes; página ANTIGA? aperte F5 no notebook)`);
      resolve(r && r.length > 1000 ? r : null);
    };
    const t = setTimeout(() => fim(null), esperaMs + maxMs + 8000);
    esperando.set(id, fim);
    c.res.write(`event: ouvir\ndata: ${JSON.stringify({ id, esperaMs, silencioMs, maxMs, gravar, pausas, automatico })}\n\n`);
  });
}

// Página do notebook: src/pagina.html (relida a cada acesso, para mudanças valerem sem reiniciar)
const PAGINA_ARQ = new URL('./pagina.html', import.meta.url);
const ROTAS_ARQ = new URL('./rotas-voz.js', import.meta.url);
// a página recebe os comandos de voz de src/rotas-voz.js (os mesmos do Page Up), colados no lugar do marcador
const montarPagina = () => fs.readFileSync(PAGINA_ARQ, 'utf8').replace('/*ROTAS_VOZ*/', () => fs.readFileSync(ROTAS_ARQ, 'utf8').replace(/^export /gm, ''));

// Rotas da página, chamadas só depois de src/pagina-acesso.js conferir a sessão (ou a chave do aparelho).
function rotas(req, res, url) {
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(montarPagina()); return; }
    if (tratarMusica(req, res, url, acessoNotebook)) return; // mini player (src/musica.js)
    // link de uso único para outro aparelho (aba Configurações; atalho "Vigia" do notebook, com a chave no cabeçalho)
    if (url.pathname === '/sessao/link' && req.method === 'POST') {
      const l = novoLinkDeAcesso();
      log('página: link de acesso de uso único gerado (o anterior deixou de valer)');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ local: l.local, rede: l.rede, modo: config.paginaRede, minutos: config.paginaLinkMinutos }));
      return;
    }
    if (url.pathname === '/eventos') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      res.write(`event: config\ndata: ${JSON.stringify({ nome: config.saudacaoNome })}\n\n`);
      const cli = { res, mic: url.searchParams.get('mic') === '1' };
      clientes.push(cli);
      for (const fn of ouvintesConexao) setTimeout(() => Promise.resolve(fn(cli)).catch(() => {}), 2500);
      log(`alto-falante: notebook conectado (${req.socket.remoteAddress?.replace('::ffff:', '')}), microfone ${cli.mic ? 'liberado' : 'indisponível'}`);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(ping);
        const i = clientes.indexOf(cli); if (i >= 0) clientes.splice(i, 1);
        log('alto-falante: notebook desconectou (voz e microfone voltam para o PC)');
      });
      return;
    }
    let m = /^\/audio\/([a-f0-9]+)$/.exec(url.pathname);
    if (m && audios.has(m[1])) { res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' }); fs.createReadStream(audios.get(m[1])).pipe(res); return; }
    m = /^\/tocado\/([a-f0-9]+)$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      // a página não conseguiu tocar (som bloqueado pelo navegador etc.): fala no PC para o aviso não se perder
      const erro = url.searchParams.get('erro');
      if (erro) log(`voz: a página do notebook não tocou o áudio (${erro.slice(0, 60)}); falando no PC`);
      esperando.get(m[1])?.(!erro);
      res.writeHead(204).end(); return;
    }
    // rascunho editado na página: { acao: 'enviar', texto } | { acao: 'cancelar' } | { acao: 'editando' }
    m = /^\/rascunho\/([a-f0-9]+)$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const partes = []; req.on('data', (d) => partes.push(d));
      req.on('end', () => {
        let r = {}; try { r = JSON.parse(Buffer.concat(partes).toString('utf8')); } catch {}
        const rasc = rascunhos.get(m[1]);
        if (rasc) {
          if (r.acao === 'editando') rasc.editando = true;
          else if (r.acao === 'enviar' && String(r.texto || '').trim()) rasc.resolver({ texto: String(r.texto).trim().slice(0, 4000) });
          else if (r.acao === 'cancelar') rasc.resolver({ cancelar: true });
        }
        res.writeHead(204).end();
      });
      return;
    }
    // aba Configurações: GET lê, POST grava; /config/envios zera o contador; /config/memoria lista/apaga fatos
    if (url.pathname.startsWith('/config')) {
      const json = (obj, st = 200) => res.writeHead(st, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj));
      const corpo = () => new Promise((ok) => { const p = []; req.on('data', (d) => p.push(d)); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(p).toString('utf8') || '{}')); } catch { ok({}); } }); });
      (async () => {
        const cfg = await import('./configuracoes.js');
        const mem = await import('./memoria.js');
        const gpt = config.gpt ? await import('./conector-gpt.js').catch(() => null) : null;
        if (url.pathname === '/config/envios' && req.method === 'POST') { gpt?.zerarEnvios(); return json({ envios: gpt?.situacaoEnvios() }); }
        if (url.pathname === '/config/memoria' && req.method === 'POST') {
          const b = await corpo();
          if (b.adicionar) mem.lembrarFato(b.adicionar);
          if (b.apagar) mem.esquecerFato(b.apagar);
          return json({ fatos: mem.fatos() });
        }
        if (url.pathname === '/config' && req.method === 'POST') { const alteradas = cfg.gravarConfiguracoes(await corpo()); return json({ alteradas }); }
        const { provedores, saudeIAs } = await import('./assistente.js');
        // painel de saúde: IAs, pasta da memória, WhatsApp, página, lembretes, cotações, problemas das últimas 3 h
        const saude = {};
        try { saude.ias = saudeIAs(); } catch {}
        try { const p = mem.sincronizar(); saude.teledisco = !p.startsWith(DADOS) ? 'conectada' : (process.env.MEMORIA_PASTA ? 'fora do ar (usando o PC)' : 'no PC'); } catch {}
        try { saude.whatsapp = (await import('./whatsapp.js')).jidProprio() ? 'conectado' : 'desconectado'; } catch { saude.whatsapp = '?'; }
        saude.pagina = clientes.length ? `${clientes.length} aberta(s)` : 'nenhuma';
        try { saude.lembretes = (await import('./lembretes.js')).pendentesLembretes().length; } catch {}
        try { saude.cotacoesSemResposta = (await import('./cotacoes-voz.js')).pendentes(48).length; } catch {}
        try { saude.problemas = (await import('./avisos.js')).problemasRecentes().slice(-8).map((p) => `${new Date(p.quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} ${p.msg}`); } catch {}
        return json({ campos: cfg.lerConfiguracoes(), envios: gpt?.situacaoEnvios() || null, memoria: { pasta: mem.sincronizar(), fatos: mem.fatos() }, provedores: provedores(), saude });
      })().catch((e) => { log(`configurações: ${e.message}`); json({ erro: e.message }, 500); });
      return;
    }
    if (url.pathname === '/comando' && req.method === 'POST') {
      const c = url.searchParams.get('c'), t = (url.searchParams.get('t') || '').slice(0, 300);
      res.writeHead(204).end();
      if (['ate-amanha', 'cancela', 'responda', 'enviar', 'enviar-audio', 'lembrete', 'leia', 'leia-email', 'ouca-audio', 'leia-de', 'ouca-de', 'responda-de', 'hora', 'clima', 'emails', 'repete', 'abrir-link', 'silenciar', 'dessilenciar', 'perguntar', 'assistente', 'cobrar', 'usar-sugestao','encaminhar', 'recado'].includes(c)) {
        log(`comando de voz: ${c} ("${t}")`);
        if (!['cancela', 'ate-amanha', 'abrir-link'].includes(c)) vigiarResposta(`comando ${c} ("${t.slice(0, 60)}")`, ['assistente', 'perguntar'].includes(c) ? 60_000 : 40_000);
        for (const fn of ouvintesComando) Promise.resolve(fn(c, t)).catch((e) => log(`comando ${c}: ${e.message}`));
      }
      return;
    }
    // o "Ligar o PC" do notebook pergunta se a página do Vigia já está aberta lá
    if (url.pathname === '/status') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ notebooks: clientes.length }));
      return;
    }
    // instalador do "Ligar o PC" para o notebook, já com os dados deste PC
    if (url.pathname === '/notebook/ligar-pc.zip') {
      const info = acessoNotebook();
      if (!info) { res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Ligue o acesso pela rede (Configurações > Página > PAGINA_REDE) e reinicie o Vigia antes de instalar no notebook.'); return; }
      import('./ligar-pc.js').then(async ({ montarLigarPc }) => {
        const zip = await montarLigarPc(info);
        if (!zip) { res.writeHead(500).end('Não consegui montar o instalador.'); return; }
        log('alto-falante: instalador do "Ligar o PC" baixado');
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="Vigia-Ligar-o-PC.zip"', 'Cache-Control': 'no-store' });
        fs.createReadStream(zip).pipe(res);
      }).catch(() => res.writeHead(500).end());
      return;
    }
    m = /^\/fala\/([a-f0-9]+)$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const partes = []; let tam = 0;
      req.on('data', (d) => { tam += d.length; if (tam > 5_000_000) req.destroy(); else partes.push(d); });
      req.on('end', () => {
        const corpo = Buffer.concat(partes);
        const tipo = String(req.headers['content-type'] || '');
        let texto = ''; try { texto = decodeURIComponent(String(req.headers['x-texto'] || '')).slice(0, 2000); } catch {}
        esperando.get(m[1])?.(
          tipo.startsWith('text/plain') ? { texto: corpo.toString('utf8').trim().slice(0, 2000), erro: String(req.headers['x-erro'] || '').replace(/[^\w,-]/g, '').slice(0, 200) }
          : tipo.startsWith('audio/webm') ? { gravacao: corpo, texto }
          : corpo);
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(404).end();
}

export function iniciarAltoFalante() {
  if (config.paginaRede === 'https') {
    try {
      certificado = garantirCertificado(path.join(DADOS, 'pagina-https'), ipsDaRede());
      if (certificado.novo) log(`página: certificado próprio gerado (SHA-256 ${certificado.sha256}). No notebook, rode de novo o instalador do "Ligar o PC" para confiar nele.`);
    } catch (e) { log(`página: não consegui gerar o certificado HTTPS (${e.message}); a página fica só neste PC`); }
  }
  if (config.paginaRede === 'http') log('página: ATENÇÃO, acesso pela rede SEM criptografia (PAGINA_REDE=http). Qualquer aparelho no mesmo Wi-Fi pode ver o tráfego. Prefira PAGINA_REDE=https.');
  let primeiro = true;
  iniciarServidores({
    acesso, tratar: rotas, modo: config.paginaRede, porta: config.altoFalantePorta, portaHttps: config.paginaHttpsPorta, certificado,
    aoErro: (e, proto, p) => log(`alto-falante: não abriu a porta ${p} (${proto}: ${e.message})`),
    aoOuvir: ({ protocolo, host, porta }) => {
      log(`página do Vigia: ${protocolo.toUpperCase()} em ${host}:${porta}${host === '127.0.0.1' ? ' (só este PC)' : ' (rede local)'}`);
      if (!primeiro) return;
      primeiro = false;
      novoLinkDeAcesso();
      log(`página do Vigia neste PC → ${linkLocal()} (link de acesso de uso único em dados/LINK-DA-PAGINA.txt)`);
      for (const u of enderecos()) log(`página do Vigia em outro aparelho da rede → ${u}`);
      // ABRIR_PAGINA=1 (quem usa tudo no mesmo PC): se nenhuma página conectar em 12 s, abre no navegador deste PC
      if (config.abrirPagina) setTimeout(() => {
        if (clientes.length) return;
        log('página do Vigia: abrindo no navegador deste PC');
        spawn('rundll32.exe', ['url.dll,FileProtocolHandler', novoLinkDeAcesso().local], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      }, 12_000);
    },
  });
}
