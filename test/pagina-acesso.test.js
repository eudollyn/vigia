// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Página do Vigia: link de uso único → sessão, chave fora da URL, limite de tentativas e modo rede (dados fictícios, pasta temporária).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { criarAcesso, criarPortao, iniciarServidores, igualSeguro, ipsDaRede, gerarLinkDaPagina, COOKIE } from '../src/pagina-acesso.js';
import { garantirCertificado } from '../src/certificado.js';

const pastaTemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-pagina-'));
const tratar = (req, res, url) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok ' + url.pathname);

/** Sobe a página (modo '0') numa porta livre. → { base, acesso, logs, relogio, fechar } */
async function subir(opcoes = {}) {
  const logs = [], relogio = { t: Date.now() };
  const acesso = criarAcesso({ pasta: pastaTemp(), agora: () => relogio.t, log: (l) => logs.push(l), ...opcoes });
  const ouvindo = [];
  const pronto = new Promise((ok) => {
    const lista = iniciarServidores({ acesso, tratar, modo: '0', porta: 0, aoOuvir: (o) => { ouvindo.push(o); ok(); } });
    ouvindo.lista = lista;
  });
  await pronto;
  const { porta } = ouvindo[0];
  return {
    base: `http://127.0.0.1:${porta}`, porta, acesso, logs, relogio, servidores: ouvindo.lista,
    fechar: () => Promise.all(ouvindo.lista.map((s) => new Promise((ok) => { s.srv.closeAllConnections?.(); s.srv.close(ok); }))),
  };
}
const cookieDe = (r) => (r.headers.get('set-cookie') || '').split(';')[0];

test('acesso sem chave nem sessão retorna 403 (página, eventos, comandos, música)', async (t) => {
  const p = await subir(); t.after(p.fechar);
  for (const [caminho, metodo] of [['/', 'GET'], ['/eventos', 'GET'], ['/comando?c=cancela', 'POST'], ['/musica/notebook', 'POST'], ['/status', 'GET']]) {
    const r = await fetch(p.base + caminho, { method: metodo });
    assert.equal(r.status, 403, caminho);
  }
  // a chave antiga na URL (?k=) não vale mais nada
  assert.equal((await fetch(`${p.base}/?k=${p.acesso.chave}`)).status, 403);
  // a chave do aparelho no cabeçalho vale (programas do notebook)
  assert.equal((await fetch(`${p.base}/status`, { headers: { 'X-Vigia-Chave': p.acesso.chave } })).status, 200);
  assert.ok(p.logs.some((l) => /acesso negado \(sem sessão\) de 127\.0\.0\.1 em \/$/.test(l)));
  assert.ok(p.logs.every((l) => !l.includes(p.acesso.chave) && !l.includes('?')), 'log sem chave e sem query');
});

test('chave errada repetida é limitada com atraso progressivo (429), e o log não grava a chave tentada', async (t) => {
  const p = await subir(); t.after(p.fechar);
  const errada = 'x'.repeat(43);
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`${p.base}/status`, { headers: { 'X-Vigia-Chave': errada } })).status, 403);
  // bloqueado: nem a chave certa passa até o tempo acabar
  let r = await fetch(`${p.base}/status`, { headers: { 'X-Vigia-Chave': p.acesso.chave } });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '1');
  p.relogio.t += 1100;
  assert.equal((await fetch(`${p.base}/status`, { headers: { 'X-Vigia-Chave': errada } })).status, 403);
  r = await fetch(`${p.base}/status`, { headers: { 'X-Vigia-Chave': errada } });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '2', 'o atraso dobra');
  // depois de 1 h sem errar o contador zera; links de uso único errados também contam
  p.relogio.t += 3601_000;
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`${p.base}/entrar?t=chute${i}`)).status, 403);
  assert.equal((await fetch(`${p.base}/entrar?t=chute`)).status, 429);
  assert.ok(p.logs.some((l) => /chave errada/.test(l)) && p.logs.some((l) => /muitas tentativas/.test(l)));
  assert.ok(p.logs.every((l) => !l.includes(errada) && !l.includes('chute') && !l.includes(p.acesso.chave)));
});

test('link de uso único vira cookie HttpOnly; vale uma vez; link novo invalida o anterior; sessão expirada é recusada', async (t) => {
  const p = await subir({ sessaoMs: 60_000 }); t.after(p.fechar);
  const t1 = p.acesso.novoLink();
  const t2 = p.acesso.novoLink(); // invalida t1
  assert.equal((await fetch(`${p.base}/entrar?t=${t1}`)).status, 403);
  const r = await fetch(`${p.base}/entrar?t=${t2}`);
  assert.equal(r.status, 200);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43};`));
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Max-Age=60/);
  assert.doesNotMatch(sc, /Secure/, 'HTTP local: sem Secure');
  assert.doesNotMatch(await r.text(), new RegExp(t2), 'a resposta não repete o link');
  assert.equal((await fetch(`${p.base}/entrar?t=${t2}`)).status, 403, 'uso único');
  const cookie = cookieDe(r);
  assert.equal((await fetch(`${p.base}/`, { headers: { cookie } })).status, 200);
  // sessões guardadas só como hash
  assert.ok(!fs.readFileSync(p.acesso.arquivos.sessoes, 'utf8').includes(cookie.split('=')[1]));
  p.relogio.t += 61_000;
  const exp = await fetch(`${p.base}/`, { headers: { cookie } });
  assert.equal(exp.status, 403);
  assert.match(await exp.text(), /Sessão expirada/);
  assert.equal((await fetch(`${p.base}/eventos`, { headers: { cookie } })).status, 403);
});

test('link vencido é recusado', async (t) => {
  const p = await subir({ linkMs: 1000 }); t.after(p.fechar);
  const tk = p.acesso.novoLink();
  p.relogio.t += 2000;
  assert.equal((await fetch(`${p.base}/entrar?t=${tk}`)).status, 403);
});

test('com o modo rede desligado, a página só escuta em 127.0.0.1 e recusa outros endereços', async (t) => {
  const p = await subir(); t.after(p.fechar);
  assert.equal(p.servidores.length, 1);
  assert.equal(p.servidores[0].srv.address().address, '127.0.0.1');
  for (const ip of ipsDaRede()) {
    const erro = await new Promise((ok) => {
      const s = net.connect({ host: ip, port: p.porta, timeout: 1500 });
      s.on('connect', () => { s.destroy(); ok(null); });
      s.on('timeout', () => { s.destroy(); ok('timeout'); });
      s.on('error', (e) => ok(e.code));
    });
    assert.notEqual(erro, null, `não podia conectar por ${ip}`);
  }
  // defesa extra: mesmo exposto por engano, o portão derruba quem não é 127.0.0.1/::1
  const portao = criarPortao({ acesso: p.acesso, tratar, permitirRede: false });
  let derrubou = false, respondeu = false;
  portao({ url: '/', headers: { 'x-vigia-chave': p.acesso.chave }, socket: { remoteAddress: '::ffff:192.168.0.50', destroy: () => { derrubou = true; } } },
    { setHeader() {}, writeHead() { respondeu = true; return this; }, end() {} });
  assert.ok(derrubou && !respondeu);
  assert.ok(p.logs.some((l) => /fora deste PC/.test(l)));
});

test('chave do aparelho: 32 bytes, 0o600, a antiga curta é trocada; comparação aguenta tamanhos diferentes', () => {
  const pasta = pastaTemp();
  fs.writeFileSync(path.join(pasta, 'alto-falante-chave.txt'), 'curtinha123');
  const a = criarAcesso({ pasta });
  assert.equal(a.chaveTrocada, true);
  assert.equal(Buffer.from(a.chave, 'base64url').length, 32);
  if (process.platform !== 'win32') assert.equal(fs.statSync(a.arquivos.chave).mode & 0o777, 0o600);
  assert.equal(criarAcesso({ pasta }).chave, a.chave, 'mantém a nova');
  assert.equal(igualSeguro('abc', 'abc'), true);
  assert.equal(igualSeguro('abc', 'abcd'), false);
  assert.equal(igualSeguro('', a.chave), false);
  assert.equal(igualSeguro(undefined, a.chave), false);
  // o arquivo de link tem o link, nunca a chave do aparelho
  const l = gerarLinkDaPagina(a, pasta, { local: 'http://localhost:1', rede: [] }, 60);
  const txt = fs.readFileSync(path.join(pasta, 'LINK-DA-PAGINA.txt'), 'utf8');
  assert.ok(txt.includes(l.local) && !txt.includes(a.chave));
  assert.ok(!fs.readFileSync(a.arquivos.link, 'utf8').includes(l.local.split('t=')[1]), 'link pendente guardado só como hash');
});

test('modo https: certificado próprio com o IP, HTTP continua só local e o cookie sai com Secure', async (t) => {
  const pasta = pastaTemp();
  const cert = garantirCertificado(path.join(pasta, 'https'), ['127.0.0.1']);
  const acesso = criarAcesso({ pasta });
  const ouvindo = [];
  await new Promise((ok) => {
    ouvindo.lista = iniciarServidores({ acesso, tratar, modo: 'https', porta: 0, portaHttps: 0, certificado: cert, aoOuvir: (o) => { ouvindo.push(o); if (ouvindo.length === 2) ok(); } });
  });
  t.after(() => Promise.all(ouvindo.lista.map((s) => new Promise((ok) => { s.srv.closeAllConnections?.(); s.srv.close(ok); }))));
  const h = ouvindo.find((o) => o.protocolo === 'http'), s = ouvindo.find((o) => o.protocolo === 'https');
  assert.equal(h.host, '127.0.0.1'); assert.equal(s.host, '0.0.0.0');
  const pedir = (caminho, headers = {}) => new Promise((ok, erro) => {
    https.get({ host: '127.0.0.1', port: s.porta, path: caminho, ca: cert.cert, headers }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, corpo: b })); }).on('error', erro);
  });
  assert.equal((await pedir('/')).status, 403);
  const r = await pedir(`/entrar?t=${acesso.novoLink()}`);
  assert.equal(r.status, 200);
  assert.match(r.headers['set-cookie'][0], /; Secure/);
  assert.equal((await pedir('/', { cookie: r.headers['set-cookie'][0].split(';')[0] })).status, 200);
  assert.equal(garantirCertificado(path.join(pasta, 'https'), ['127.0.0.1']).novo, false, 'reaproveita o certificado');
  assert.equal(garantirCertificado(path.join(pasta, 'https'), ['127.0.0.1', '10.9.8.7']).impressao, cert.impressao, 'IP novo: mesmo par de chaves');
});
