// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Quem pode abrir a página do Vigia.
// - Chave do aparelho (32 bytes, dados/alto-falante-chave.txt, só para o seu usuário): usada pelos programas do notebook
//   (Leitor de música, Ligar o PC) no cabeçalho X-Vigia-Chave. Nunca vai na URL.
// - Link de uso único (/entrar?t=…): vale por pouco tempo e uma vez só; ao abrir, vira um cookie de sessão HttpOnly
//   com validade. Gerar um link novo invalida o anterior.
// - Tentativas erradas (link ou chave) por endereço: atraso progressivo (429). Acessos negados vão para o log sem
//   nenhum segredo (só motivo, IP e caminho, sem a parte "?…").
// - Sem o modo rede, os servidores só escutam em 127.0.0.1 e recusam qualquer outro endereço.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

export const COOKIE = 'vigia_sessao';
export const CABECALHO_CHAVE = 'x-vigia-chave';
const DIA = 24 * 3600e3;

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest();
/** Compara segredos em tempo constante, inclusive quando os tamanhos são diferentes (compara os hashes). */
export function igualSeguro(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = hash(a), hb = hash(b);
  return crypto.timingSafeEqual(ha, hb);
}
export const ehLoopback = (end) => {
  const a = String(end || '').replace(/^::ffff:/, '');
  return a === '::1' || /^127\./.test(a);
};
const ipDe = (req) => String(req.socket?.remoteAddress || '?').replace(/^::ffff:/, '');
const gravarPrivado = (arq, texto) => {
  // 0o600: só o dono lê/escreve (no Windows o Node só consegue marcar somente-leitura; a pasta dados já é do seu usuário)
  try { fs.unlinkSync(arq); } catch {}
  fs.writeFileSync(arq, texto, { mode: 0o600 });
  try { fs.chmodSync(arq, 0o600); } catch {}
};
const lerJson = (arq, padrao) => { try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { return padrao; } };

/** Lê a chave do aparelho; cria (ou troca, se for a antiga curta) uma de 32 bytes. → { chave, trocada } */
export function garantirChave(arq) {
  let chave = '';
  try { chave = fs.readFileSync(arq, 'utf8').trim(); } catch {}
  if (/^[A-Za-z0-9_-]{43,}$/.test(chave)) { try { fs.chmodSync(arq, 0o600); } catch {} return { chave, trocada: false }; }
  const tinha = Boolean(chave);
  chave = crypto.randomBytes(32).toString('base64url');
  gravarPrivado(arq, chave);
  return { chave, trocada: tinha };
}

/**
 * Estado de acesso guardado em `pasta`.
 * opções: sessaoMs (30 dias), linkMs (60 min), agora() (relógio, para testes), log(texto)
 */
export function criarAcesso({ pasta, sessaoMs = 30 * DIA, linkMs = 60 * 60e3, agora = Date.now, log = () => {}, maxSessoes = 50 } = {}) {
  fs.mkdirSync(pasta, { recursive: true });
  const ARQ_CHAVE = path.join(pasta, 'alto-falante-chave.txt');
  const ARQ_LINK = path.join(pasta, 'pagina-link.json');
  const ARQ_SESSOES = path.join(pasta, 'pagina-sessoes.json');
  const { chave, trocada } = garantirChave(ARQ_CHAVE);

  // sessões: só o hash do cookie fica guardado (quem lê o arquivo não consegue entrar)
  const sessoes = new Map(Object.entries(lerJson(ARQ_SESSOES, {})));
  const gravarSessoes = () => gravarPrivado(ARQ_SESSOES, JSON.stringify(Object.fromEntries(sessoes)));
  const limparVencidas = () => { let mudou = false; for (const [h, s] of sessoes) if (!(s.expira > agora())) { sessoes.delete(h); mudou = true; } return mudou; };
  if (limparVencidas()) gravarSessoes();

  // tentativas erradas por IP: 3 livres, depois 1 s, 2 s, 4 s… até 15 min. Esquece depois de 1 h sem errar.
  const falhas = new Map();
  const bloqueio = (ip) => {
    const f = falhas.get(ip);
    if (!f) return 0;
    if (agora() - f.ultima > 3600e3) { falhas.delete(ip); return 0; }
    return Math.max(0, f.ate - agora());
  };
  const errou = (ip) => {
    const f = falhas.get(ip) || { n: 0, ate: 0, ultima: 0 };
    f.n++; f.ultima = agora();
    f.ate = f.n >= 3 ? agora() + Math.min(1000 * 2 ** (f.n - 3), 15 * 60e3) : 0;
    falhas.set(ip, f);
    if (falhas.size > 1000) for (const [k, v] of falhas) if (agora() - v.ultima > 3600e3) falhas.delete(k);
  };
  const acertou = (ip) => falhas.delete(ip);

  // log de negados: no máximo 1 linha por IP+motivo por minuto (o Chrome reconecta a cada 3 s)
  const ultimoLog = new Map();
  const negado = (req, motivo) => {
    const ip = ipDe(req), k = ip + '|' + motivo;
    if (agora() - (ultimoLog.get(k) || 0) < 60e3) return;
    ultimoLog.set(k, agora());
    if (ultimoLog.size > 500) ultimoLog.clear();
    const caminho = String(req.url || '').split('?')[0].slice(0, 80);
    log(`página: acesso negado (${motivo}) de ${ip} em ${caminho}`);
  };

  function novoLink() {
    const token = crypto.randomBytes(32).toString('base64url');
    gravarPrivado(ARQ_LINK, JSON.stringify({ hash: hash(token).toString('hex'), expira: agora() + linkMs }));
    return token;
  }

  function criarSessao(ip) {
    const valor = crypto.randomBytes(32).toString('base64url');
    limparVencidas();
    sessoes.set(hash(valor).toString('hex'), { expira: agora() + sessaoMs, criada: agora(), ip });
    while (sessoes.size > maxSessoes) sessoes.delete(sessoes.keys().next().value); // tira as mais antigas
    gravarSessoes();
    return valor;
  }

  /** Troca o link de uso único por uma sessão. → { ok, sessao } | { ok:false, status, motivo, esperaMs } */
  function trocar(token, req) {
    const ip = ipDe(req);
    const espera = bloqueio(ip);
    if (espera) return { ok: false, status: 429, motivo: 'muitas tentativas', esperaMs: espera };
    const pend = lerJson(ARQ_LINK, null);
    const bate = pend && typeof pend.hash === 'string' && pend.hash.length === 64
      && crypto.timingSafeEqual(hash(token || ''), Buffer.from(pend.hash, 'hex'));
    if (!bate) { errou(ip); return { ok: false, status: 403, motivo: 'link inválido ou já usado' }; }
    if (!(pend.expira > agora())) { try { fs.unlinkSync(ARQ_LINK); } catch {} return { ok: false, status: 403, motivo: 'link vencido' }; }
    try { fs.unlinkSync(ARQ_LINK); } catch {} // uso único
    acertou(ip);
    return { ok: true, sessao: criarSessao(ip) };
  }

  const lerCookie = (req) => {
    for (const p of String(req.headers.cookie || '').split(';')) {
      const i = p.indexOf('=');
      if (i > 0 && p.slice(0, i).trim() === COOKIE) return p.slice(i + 1).trim();
    }
    return '';
  };

  /** Pedido autenticado? (sessão por cookie ou chave do aparelho no cabeçalho) → { ok } | { ok:false, status, motivo, esperaMs } */
  function autenticar(req) {
    const c = lerCookie(req);
    if (c) {
      const h = hash(c).toString('hex'), s = sessoes.get(h);
      if (s && s.expira > agora()) return { ok: true, via: 'sessao' };
      if (s) { sessoes.delete(h); gravarSessoes(); return { ok: false, status: 403, motivo: 'sessão expirada' }; }
    }
    const k = req.headers[CABECALHO_CHAVE];
    if (k !== undefined) {
      const ip = ipDe(req);
      const espera = bloqueio(ip);
      if (espera) return { ok: false, status: 429, motivo: 'muitas tentativas', esperaMs: espera };
      if (igualSeguro(String(k), chave)) { acertou(ip); return { ok: true, via: 'chave' }; }
      errou(ip);
      return { ok: false, status: 403, motivo: 'chave errada' };
    }
    return { ok: false, status: 403, motivo: c ? 'sessão desconhecida' : 'sem sessão' };
  }

  const cookieSessao = (valor, seguro) =>
    `${COOKIE}=${valor}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessaoMs / 1000)}${seguro ? '; Secure' : ''}`;

  return { chave, chaveTrocada: trocada, novoLink, trocar, autenticar, negado, cookieSessao, arquivos: { chave: ARQ_CHAVE, link: ARQ_LINK, sessoes: ARQ_SESSOES } };
}

const PAGINA_NEGADA = (titulo, texto) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vigia</title>
<style>body{font:16px system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:34em;padding:24px}code{background:#222;padding:2px 6px;border-radius:6px}</style>
<main><h1>${titulo}</h1><p>${texto}</p>
<p>No PC do Vigia, use o link de uso único de <code>dados\\LINK-DA-PAGINA.txt</code> (vale por pouco tempo e uma vez só) ou gere um novo com <code>GERAR-LINK-DA-PAGINA.bat</code> (pasta do Vigia).
No notebook com o "Ligar o PC" instalado, abra pelo atalho <b>Vigia</b> da área de trabalho.</p></main>`;

/**
 * Handler HTTP que confere o acesso antes de chamar `tratar(req, res, url)`.
 * permitirRede=false: recusa (fecha a conexão) quem não vier de 127.0.0.1/::1, mesmo se o servidor estiver exposto por engano.
 */
export function criarPortao({ acesso, tratar, permitirRede = false }) {
  return (req, res) => {
    if (!permitirRede && !ehLoopback(req.socket.remoteAddress)) { acesso.negado(req, 'fora deste PC com o modo rede desligado'); req.socket.destroy(); return; }
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400).end(); return; }
    if (url.pathname === '/entrar') {
      const r = acesso.trocar(url.searchParams.get('t') || '', req);
      if (!r.ok) {
        acesso.negado(req, r.motivo);
        if (r.esperaMs) res.setHeader('Retry-After', String(Math.ceil(r.esperaMs / 1000)));
        res.writeHead(r.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(PAGINA_NEGADA(r.status === 429 ? 'Muitas tentativas' : 'Link inválido', r.status === 429 ? `Espere ${Math.ceil(r.esperaMs / 1000)} s e tente de novo.` : 'Este link já foi usado, venceu ou foi trocado por um mais novo.'));
        return;
      }
      // 200 + location.replace (e não 302): o link sai do histórico da aba e o cookie SameSite=Strict vale mesmo
      // se o link foi aberto a partir de outro site (WhatsApp Web etc.)
      res.writeHead(200, { 'Set-Cookie': acesso.cookieSessao(r.sessao, Boolean(req.socket.encrypted)), 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end('<!doctype html><meta charset="utf-8"><title>Vigia</title><script>location.replace("/")</script><a href="/">Abrir o Vigia</a>');
      return;
    }
    const a = acesso.autenticar(req);
    if (!a.ok) {
      acesso.negado(req, a.motivo);
      if (a.esperaMs) res.setHeader('Retry-After', String(Math.ceil(a.esperaMs / 1000)));
      const html = url.pathname === '/';
      res.writeHead(a.status, { 'Content-Type': html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(html ? PAGINA_NEGADA(a.motivo === 'sessão expirada' ? 'Sessão expirada' : 'Acesso restrito', 'Esta página precisa de um link de acesso.') : a.motivo);
      return;
    }
    tratar(req, res, url);
  };
}

/**
 * Sobe os servidores conforme o modo:
 *  '0'     → HTTP só em 127.0.0.1:porta (padrão)
 *  'https' → HTTP em 127.0.0.1:porta + HTTPS (certificado próprio) em 0.0.0.0:portaHttps para a rede
 *  'http'  → HTTP em 0.0.0.0:porta (sem criptografia; só para compatibilidade)
 * → [{ srv, protocolo, host, porta }]
 */
export function iniciarServidores({ acesso, tratar, modo = '0', porta, portaHttps, certificado, aoErro = () => {}, aoOuvir = () => {} }) {
  const lista = [];
  const subir = (srv, protocolo, host, p) => {
    srv.on('error', (e) => aoErro(e, protocolo, p));
    srv.listen(p, host, () => aoOuvir({ protocolo, host, porta: srv.address().port }));
    lista.push({ srv, protocolo, host, porta: p });
  };
  if (modo === 'http') subir(http.createServer(criarPortao({ acesso, tratar, permitirRede: true })), 'http', '0.0.0.0', porta);
  else subir(http.createServer(criarPortao({ acesso, tratar, permitirRede: false })), 'http', '127.0.0.1', porta);
  if (modo === 'https' && certificado) {
    subir(https.createServer({ key: certificado.key, cert: certificado.cert, minVersion: 'TLSv1.2' }, criarPortao({ acesso, tratar, permitirRede: true })), 'https', '0.0.0.0', portaHttps);
  }
  return lista;
}

/** IPv4 da rede local deste PC (sem o 127.0.0.1). */
export const ipsDaRede = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

/** Endereços base da página: { local, rede: [...] } (rede vazia com o modo '0'). */
export function basesDaPagina({ modo = '0', porta, portaHttps }) {
  const local = `http://localhost:${porta}`;
  const rede = modo === 'https' ? ipsDaRede().map((ip) => `https://${ip}:${portaHttps}`)
    : modo === 'http' ? ipsDaRede().map((ip) => `http://${ip}:${porta}`) : [];
  return { local, rede };
}

/** Gera um link de uso único novo (invalida o anterior) e grava dados/LINK-DA-PAGINA.txt (só para o seu usuário). */
export function gerarLinkDaPagina(acesso, pasta, bases, minutos) {
  const t = acesso.novoLink();
  const local = `${bases.local}/entrar?t=${t}`, rede = bases.rede.map((b) => `${b}/entrar?t=${t}`);
  gravarPrivado(path.join(pasta, 'LINK-DA-PAGINA.txt'),
    `Link de acesso de USO ÚNICO à página do Vigia (vale por ${minutos} min; o primeiro aparelho que abrir gasta o link).\r\n`
    + `Depois de aberto, o navegador fica com uma sessão própria e a chave não aparece mais em endereço nenhum.\r\n`
    + `Para gerar outro: GERAR-LINK-DA-PAGINA.bat (pasta do Vigia) ou Configurações > Acesso de outros aparelhos.\r\n\r\n`
    + `Neste PC:\r\n${local}\r\n`
    + (rede.length ? `\r\nEm outro aparelho da mesma rede:\r\n${rede.join('\r\n')}\r\n` : `\r\nAcesso pela rede DESLIGADO (só este PC). Para o notebook, ligue em Configurações > Página > PAGINA_REDE.\r\n`));
  return { local, rede };
}
