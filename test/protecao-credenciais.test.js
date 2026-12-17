// Vigia · Fase 1 · Testes do protótipo de proteção de credenciais (AES-256-GCM). Somente dados e chaves SINTÉTICOS,
// gerados em memória a cada execução. Nenhum arquivo, ambiente, rede ou credencial real é usado.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import util from 'node:util';
import { test } from 'node:test';
import * as modulo from '../src/protecao-credenciais.js';
import {
  ErroCredencial,
  MAX_ENVELOPE_CHARS,
  MAX_SEGREDO_BYTES,
  criarProtetor,
  montarAad,
} from '../src/protecao-credenciais.js';

const SEGREDO = 'senha-fictícia-ZZ-12345';
const CTX = Object.freeze({ proposito: 'email.senha', identidade: 'conta-teste-1' });
const novaChave = () => crypto.randomBytes(32);
const protetor = (idChave = 'chave-a', chave = novaChave()) => criarProtetor({ chave, idChave });
const codigo = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ErroCredencial, `esperava ErroCredencial, veio ${e?.stack || e}`);
    return e.code;
  }
  return null;
};
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const partes = (env) => env.split('.');

// implementação independente do formato (para provar que a especificação é inequívoca)
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const lp = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };
const aadManual = (kid, p, i) => Buffer.concat([Buffer.from('vigia-cred-v1', 'utf8'), lp(kid), lp(p), lp(i)]);

test('ida e volta: valores comuns, vazio, Unicode e limites de tamanho', () => {
  const p = protetor();
  const valores = ['x', SEGREDO, 'ação 🔐 日本語', '', ' espaços nas pontas ', 'linha\nnova', '\u0000nulo', 'a'.repeat(MAX_SEGREDO_BYTES), '€'.repeat(1365) + 'a'];
  for (const v of valores) assert.equal(p.abrir(p.proteger(v, CTX), CTX), v, JSON.stringify(v.slice(0, 20)));
  assert.equal(Buffer.byteLength(valores.at(-1)), MAX_SEGREDO_BYTES);
  assert.equal(codigo(() => p.proteger('a'.repeat(MAX_SEGREDO_BYTES + 1), CTX)), 'LIMITE');
  assert.equal(codigo(() => p.proteger('€'.repeat(1366), CTX)), 'LIMITE', 'limite em bytes, não em caracteres');
});

test('BOM (U+FEFF) no começo ou no meio do segredo sobrevive à ida e volta', () => {
  const p = protetor();
  // pré-condição: o decodificador com as opções padrão DESCARTARIA o BOM inicial (era o bug)
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from('﻿x', 'utf8')), 'x');
  for (const v of ['﻿', '﻿segredo', '﻿﻿x', 'a﻿b', 'fim﻿', '﻿'.repeat(1000), '﻿ação 🔐']) {
    const volta = p.abrir(p.proteger(v, CTX), CTX);
    assert.equal(volta, v, JSON.stringify(v.slice(0, 12)));
    assert.equal(volta.length, v.length);
  }
});

test('abrir zera os Buffers de texto claro (update, final e junção), inclusive quando a autenticação falha', (t) => {
  const descD = Object.getOwnPropertyDescriptor(crypto, 'createDecipheriv');
  const descC = Object.getOwnPropertyDescriptor(Buffer, 'concat');
  if (!descD?.writable || !descC?.writable) { t.skip('não é possível observar createDecipheriv/Buffer.concat neste ambiente'); return; }
  const p = protetor();
  const claro = Buffer.from(SEGREDO, 'utf8');
  const env = p.proteger(SEGREDO, CTX);
  const observar = (fn) => {
    const original = crypto.createDecipheriv;
    const concat = Buffer.concat;
    const obs = { updates: [], finals: [], juncoes: [], resultado: undefined, erro: undefined };
    crypto.createDecipheriv = (...args) => {
      const d = original.apply(crypto, args);
      const u = d.update.bind(d);
      const f = d.final.bind(d);
      d.update = (...x) => { const r = u(...x); obs.updates.push(r); return r; };
      d.final = (...x) => { const r = f(...x); obs.finals.push(r); return r; };
      return d;
    };
    Buffer.concat = (...a) => { const r = concat.apply(Buffer, a); if (r.equals(claro)) obs.juncoes.push(r); return r; };
    try {
      try { obs.resultado = fn(); } catch (e) { obs.erro = e; }
    } finally {
      crypto.createDecipheriv = original;
      Buffer.concat = concat;
    }
    return obs;
  };
  const zerado = (b) => b.length > 0 && b.every((x) => x === 0);

  const ok = observar(() => p.abrir(env, CTX));
  assert.equal(ok.resultado, SEGREDO);
  assert.equal(ok.updates.length, 1);
  assert.equal(ok.updates[0].length, claro.length, 'pré-condição: o update devolveu o texto claro');
  assert.ok(zerado(ok.updates[0]), 'update zerado');
  assert.equal(ok.juncoes.length, 1);
  assert.ok(zerado(ok.juncoes[0]), 'junção zerada');
  assert.ok(ok.finals.every((b) => b.every((x) => x === 0)), 'final zerado (vazio ou zeros)');

  // falha de autenticação: o update já devolveu bytes NÃO autenticados; precisam ser zerados também
  const [v, k, iv, ct, tag] = partes(env);
  const adulterado = [v, k, iv, ct, partes(p.proteger(SEGREDO, CTX))[4]].join('.'); // tag de outro envelope
  for (const [nome, chamada] of [
    ['contexto errado', () => p.abrir(env, { proposito: 'outro', identidade: CTX.identidade })],
    ['tag errada', () => p.abrir(adulterado, CTX)],
  ]) {
    const f = observar(chamada);
    assert.equal(f.erro?.code, 'FALHA_AUTENTICACAO', nome);
    assert.equal(f.resultado, undefined);
    assert.equal(f.updates.length, 1, nome);
    assert.equal(f.updates[0].length, claro.length, `${nome}: pré-condição (bytes não autenticados chegaram a existir)`);
    assert.ok(zerado(f.updates[0]), `${nome}: update zerado após a falha`);
    assert.equal(f.finals.length, 0, nome);
  }
  // segredo vazio: nada a zerar, e não quebra
  const vazio = p.proteger('', CTX);
  assert.equal(p.abrir(vazio, CTX), '');
});

test('formato do envelope: 5 campos, base64url canônico, tamanhos exatos e limite de tamanho', () => {
  const p = protetor('minha-chave-1');
  const env = p.proteger('abc', CTX);
  const [versao, kid, iv, cifrado, tag] = partes(env);
  assert.equal(partes(env).length, 5);
  assert.equal(versao, 'vcp1');
  assert.equal(kid, 'minha-chave-1');
  assert.equal(Buffer.from(iv, 'base64url').length, 12);
  assert.equal(iv.length, 16);
  assert.equal(Buffer.from(tag, 'base64url').length, 16);
  assert.equal(tag.length, 22);
  assert.equal(Buffer.from(cifrado, 'base64url').length, 3);
  for (const s of [iv, cifrado, tag]) assert.equal(Buffer.from(s, 'base64url').toString('base64url'), s);
  assert.doesNotMatch(env, /[=+/\s]/);
  assert.equal(partes(p.proteger('', CTX))[3], '', 'segredo vazio = cifrado vazio');
  assert.ok(p.proteger('a'.repeat(MAX_SEGREDO_BYTES), CTX).length <= MAX_ENVELOPE_CHARS);
});

test('IV novo e aleatório a cada proteção: mesmo segredo e contexto nunca repetem envelope, IV ou cifrado', () => {
  const p = protetor();
  const envs = Array.from({ length: 2000 }, () => p.proteger(SEGREDO, CTX));
  assert.equal(new Set(envs).size, 2000);
  assert.equal(new Set(envs.map((e) => partes(e)[2])).size, 2000, 'IVs únicos');
  assert.equal(new Set(envs.map((e) => partes(e)[3])).size, 2000, 'cifrados distintos');
  for (const e of envs.slice(0, 50)) assert.equal(p.abrir(e, CTX), SEGREDO);
});

test('interoperabilidade com implementação independente do formato (AAD com comprimentos explícitos)', () => {
  const chave = novaChave();
  const p = criarProtetor({ chave, idChave: 'chave-a' });
  // 1) abrir à mão um envelope produzido pelo módulo
  const [, kid, iv, cifrado, tag] = partes(p.proteger(SEGREDO, CTX));
  const d = crypto.createDecipheriv('aes-256-gcm', chave, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  d.setAAD(aadManual(kid, CTX.proposito, CTX.identidade));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  assert.equal(Buffer.concat([d.update(Buffer.from(cifrado, 'base64url')), d.final()]).toString('utf8'), SEGREDO);
  // 2) o módulo abre um envelope montado à mão
  const iv2 = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chave, iv2, { authTagLength: 16 });
  c.setAAD(aadManual('chave-a', CTX.proposito, CTX.identidade));
  const ct = Buffer.concat([c.update(Buffer.from('à mão', 'utf8')), c.final()]);
  const manual = ['vcp1', 'chave-a', iv2.toString('base64url'), ct.toString('base64url'), c.getAuthTag().toString('base64url')].join('.');
  assert.equal(p.abrir(manual, CTX), 'à mão');
  assert.deepEqual(montarAad('chave-a', CTX), aadManual('chave-a', CTX.proposito, CTX.identidade));
});

test('chave errada, contexto errado e fronteira de campos ambígua falham da mesma forma (sem oráculo)', () => {
  const chave = novaChave();
  const p = criarProtetor({ chave, idChave: 'chave-a' });
  const env = p.proteger(SEGREDO, CTX);
  assert.equal(codigo(() => criarProtetor({ chave: novaChave(), idChave: 'chave-a' }).abrir(env, CTX)), 'FALHA_AUTENTICACAO');
  for (const ctx of [
    { proposito: 'email.senhas', identidade: CTX.identidade },
    { proposito: 'outro.uso', identidade: CTX.identidade },
    { proposito: CTX.proposito, identidade: 'conta-teste-2' },
    { proposito: CTX.proposito, identidade: 'CONTA-TESTE-1' },
    { proposito: CTX.identidade.replace('-', '.'), identidade: CTX.proposito },
  ]) assert.equal(codigo(() => p.abrir(env, ctx)), 'FALHA_AUTENTICACAO', JSON.stringify(ctx));
  // "ab"|"c" e "a"|"bc" concatenados seriam iguais; com prefixo de comprimento são contextos diferentes
  const e1 = p.proteger('s', { proposito: 'ab', identidade: 'c' });
  assert.equal(codigo(() => p.abrir(e1, { proposito: 'a', identidade: 'bc' })), 'FALHA_AUTENTICACAO');
  assert.equal(p.abrir(e1, { proposito: 'ab', identidade: 'c' }), 's');
  assert.notDeepEqual(montarAad('chave-a', { proposito: 'ab', identidade: 'c' }), montarAad('chave-a', { proposito: 'a', identidade: 'bc' }));
  // o idChave também está preso ao AAD: trocar o rótulo no texto não basta
  const q = criarProtetor({ chave, idChave: 'chave-b' });
  assert.equal(codigo(() => q.abrir(env, CTX)), 'CHAVE_INCOMPATIVEL');
  const [v, , iv, ct, tag] = partes(env);
  assert.equal(codigo(() => q.abrir([v, 'chave-b', iv, ct, tag].join('.'), CTX)), 'FALHA_AUTENTICACAO');
});

test('adulteração: qualquer caractere alterado em iv/cifrado/tag é recusado; nunca devolve texto', () => {
  const p = protetor();
  const env = p.proteger(SEGREDO, CTX);
  const ps = partes(env);
  for (const idx of [2, 3, 4]) {
    for (let pos = 0; pos < ps[idx].length; pos += 1) {
      const trocado = ps[idx][pos] === 'A' ? 'B' : 'A';
      const variante = ps.map((s, i) => (i === idx ? s.slice(0, pos) + trocado + s.slice(pos + 1) : s)).join('.');
      const c = codigo(() => p.abrir(variante, CTX));
      assert.ok(c === 'FALHA_AUTENTICACAO' || c === 'ENVELOPE_INVALIDO', `${idx}:${pos} → ${c}`);
    }
  }
  assert.equal(codigo(() => p.abrir([ps[0], 'chave-z', ps[2], ps[3], ps[4]].join('.'), CTX)), 'CHAVE_INCOMPATIVEL');
  // cifrado de outro envelope + tag deste
  const outro = partes(p.proteger(SEGREDO, CTX));
  assert.equal(codigo(() => p.abrir([ps[0], ps[1], ps[2], outro[3], ps[4]].join('.'), CTX)), 'FALHA_AUTENTICACAO');
  // truncar/estender o cifrado
  assert.ok(['FALHA_AUTENTICACAO', 'ENVELOPE_INVALIDO'].includes(codigo(() => p.abrir([ps[0], ps[1], ps[2], ps[3].slice(0, -4), ps[4]].join('.'), CTX))));
  assert.ok(['FALHA_AUTENTICACAO', 'ENVELOPE_INVALIDO'].includes(codigo(() => p.abrir([ps[0], ps[1], ps[2], `${ps[3]}AAAA`, ps[4]].join('.'), CTX))));
  assert.equal(p.abrir(env, CTX), SEGREDO, 'o original continua abrindo');
});

test('envelope malformado é ENVELOPE_INVALIDO: versão, campos, codificação não canônica e tamanhos', () => {
  const p = protetor();
  const env = p.proteger(SEGREDO, CTX);
  const [v, k, iv, ct, tag] = partes(env);
  const tagNaoCanonica = tag.slice(0, -1) + B64[B64.indexOf(tag.at(-1)) ^ 1];
  assert.ok(Buffer.from(tagNaoCanonica, 'base64url').equals(Buffer.from(tag, 'base64url')), 'pré-condição: o decodificador comum aceitaria');
  const b64 = (n) => crypto.randomBytes(n).toString('base64url');
  const ruins = {
    versao2: ['vcp2', k, iv, ct, tag].join('.'),
    versaoMaiuscula: ['VCP1', k, iv, ct, tag].join('.'),
    semVersao: [k, iv, ct, tag].join('.'),
    faltaCampo: [v, k, iv, ct].join('.'),
    campoExtra: [v, k, iv, ct, tag, 'x'].join('.'),
    vazio: '',
    soPontos: '....',
    espacoNoFim: `${env} `,
    quebraDeLinha: `${env}\n`,
    espacoNoMeio: [v, k, ` ${iv}`, ct, tag].join('.'),
    comPadding: [v, k, iv, `${ct}=`, tag].join('.'),
    alfabetoBase64Comum: [v, k, iv.replace(/_/g, '/').replace(/-/g, '+') + '+', ct, tag].join('.'),
    kidMaiusculo: [v, 'CHAVE-A', iv, ct, tag].join('.'),
    kidVazio: [v, '', iv, ct, tag].join('.'),
    kidLongo: [v, 'a'.repeat(33), iv, ct, tag].join('.'),
    ivCurto: [v, k, b64(8), ct, tag].join('.'),
    ivLongo: [v, k, b64(16), ct, tag].join('.'),
    ivVazio: [v, k, '', ct, tag].join('.'),
    tagCurta: [v, k, iv, ct, b64(8)].join('.'),
    tagLonga: [v, k, iv, ct, b64(32)].join('.'),
    tagVazia: [v, k, iv, ct, ''].join('.'),
    tagNaoCanonica: [v, k, iv, ct, tagNaoCanonica].join('.'),
    cifradoTamanhoImpossivel: [v, k, iv, 'A', tag].join('.'), // 1 char de base64 não existe
    cifradoGrande: [v, k, iv, b64(MAX_SEGREDO_BYTES + 1), tag].join('.'),
    envelopeGigante: 'x'.repeat(MAX_ENVELOPE_CHARS + 1),
    naoAscii: [v, k, 'ç'.repeat(16), ct, tag].join('.'),
  };
  for (const [nome, e] of Object.entries(ruins)) assert.equal(codigo(() => p.abrir(e, CTX)), 'ENVELOPE_INVALIDO', nome);
  for (const naoTexto of [undefined, null, 5, {}, [], Buffer.from(env), true]) assert.equal(codigo(() => p.abrir(naoTexto, CTX)), 'ENVELOPE_INVALIDO');
  // o limite exato do cifrado é aceito
  const grande = p.proteger('a'.repeat(MAX_SEGREDO_BYTES), CTX);
  assert.equal(p.abrir(grande, CTX), 'a'.repeat(MAX_SEGREDO_BYTES));
});

test('chave: só Buffer de exatamente 32 bytes, não nulo; cópia interna; sem chave padrão', () => {
  for (const chave of ['x'.repeat(32), new Uint8Array(32).fill(1), Buffer.alloc(0), Buffer.alloc(16, 1), Buffer.alloc(31, 1), Buffer.alloc(33, 1), Buffer.alloc(64, 1), undefined, null, 32, {}, [], Buffer.alloc(32)]) {
    assert.equal(codigo(() => criarProtetor({ chave, idChave: 'chave-a' })), 'CHAVE_INVALIDA', util.inspect(chave).slice(0, 40));
  }
  assert.ok(criarProtetor({ chave: Buffer.alloc(32, 1), idChave: 'chave-a' }), 'chave de teste constante (não nula) é aceita: a qualidade é responsabilidade de quem fornece');
  // sem chave / sem idChave / opções desconhecidas: nenhum padrão, nenhum fallback
  for (const op of [undefined, null, {}, [], 'x', { idChave: 'chave-a' }, { chave: novaChave() }, { chave: novaChave(), idChave: 'chave-a', fallback: true },
    { chave: novaChave(), idChave: 'chave-a', chavePadrao: novaChave() }, { chave: novaChave(), idChave: 'chave-a', env: 'X' }]) {
    assert.equal(codigo(() => criarProtetor(op)), 'OPCAO_INVALIDA', util.inspect(op).slice(0, 60));
  }
  for (const idChave of ['', 'A', 'a b', 'x'.repeat(33), 5, null, '-a', 'á', 'a.b', 'a/b']) {
    assert.equal(codigo(() => criarProtetor({ chave: novaChave(), idChave })), 'OPCAO_INVALIDA', String(idChave));
  }
  assert.ok(criarProtetor({ chave: novaChave(), idChave: 'x'.repeat(32) }));
  // cópia: alterar o Buffer do chamador depois não muda o protetor
  const k = novaChave();
  const p = criarProtetor({ chave: k, idChave: 'chave-a' });
  const env = p.proteger(SEGREDO, CTX);
  k.fill(7);
  assert.equal(p.abrir(env, CTX), SEGREDO);
  assert.equal(codigo(() => criarProtetor({ chave: k, idChave: 'chave-a' }).abrir(env, CTX)), 'FALHA_AUTENTICACAO');
});

test('contexto: campos exatos, ASCII, limites; inválido falha em proteger e em abrir', () => {
  const p = protetor();
  const env = p.proteger(SEGREDO, CTX);
  const proto = JSON.parse('{"proposito":"email.senha","identidade":"x","__proto__":{"a":1}}');
  const comGetter = Object.defineProperty({ proposito: 'email.senha' }, 'identidade', { get: () => 'x', enumerable: true });
  const ruins = [
    undefined, null, {}, [], 'x', 5, { proposito: 'a' }, { identidade: 'x' }, { ...CTX, extra: 1 }, { ...CTX, proposito: 5 }, { ...CTX, identidade: ['x'] },
    { ...CTX, proposito: '' }, { ...CTX, proposito: 'Email' }, { ...CTX, proposito: '1email' }, { ...CTX, proposito: 'com espaço' }, { ...CTX, proposito: 'a'.repeat(65) },
    { ...CTX, proposito: 'é' }, { ...CTX, identidade: '' }, { ...CTX, identidade: 'com espaço' }, { ...CTX, identidade: 'acentuação' }, { ...CTX, identidade: 'a\nb' },
    { ...CTX, identidade: 'a\u0000b' }, { ...CTX, identidade: 'x'.repeat(129) }, proto, comGetter, { ...CTX, [Symbol('s')]: 1 },
    Object.create({ proposito: 'email.senha', identidade: 'x' }), Object.defineProperty({ ...CTX }, 'extra', { value: 1, enumerable: false }),
  ];
  for (const ctx of ruins) {
    assert.equal(codigo(() => p.proteger('s', ctx)), 'CONTEXTO_INVALIDO', util.inspect(ctx).slice(0, 60));
    assert.equal(codigo(() => p.abrir(env, ctx)), 'CONTEXTO_INVALIDO', util.inspect(ctx).slice(0, 60));
  }
  const limite = { proposito: `a${'b'.repeat(63)}`, identidade: '!'.repeat(128) };
  assert.equal(p.abrir(p.proteger('s', limite), limite), 's');
  assert.equal(p.abrir(p.proteger('s', { proposito: 'a_b.c-d', identidade: 'a@b.c:1/x' }), { proposito: 'a_b.c-d', identidade: 'a@b.c:1/x' }), 's');
});

test('segredo: só texto Unicode válido', () => {
  const p = protetor();
  for (const v of [Buffer.from('x'), 5, null, undefined, {}, [], true, '\ud800', 'a\udc00b']) assert.equal(codigo(() => p.proteger(v, CTX)), 'ENTRADA_INVALIDA', util.inspect(v).slice(0, 30));
});

test('erros e saída não vazam segredo, chave, envelope nem contexto; nada é escrito em console', () => {
  const metodos = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  const originais = Object.fromEntries(metodos.map((m) => [m, console[m]]));
  let chamadas = 0;
  for (const m of metodos) console[m] = () => { chamadas += 1; };
  const chave = novaChave();
  const mensagens = [];
  try {
    const p = criarProtetor({ chave, idChave: 'chave-a' });
    const env = p.proteger(SEGREDO, CTX);
    const tenta = (fn) => { try { fn(); } catch (e) { mensagens.push(e.message, e.code, e.name, JSON.stringify(e), String(e.stack).split('\n')[0]); } };
    tenta(() => criarProtetor({ chave: novaChave(), idChave: 'chave-a' }).abrir(env, CTX));
    tenta(() => p.abrir(env, { proposito: 'outro', identidade: CTX.identidade }));
    tenta(() => p.abrir(`${env}x`, CTX));
    tenta(() => p.abrir(env.replace('vcp1', 'vcp9'), CTX));
    tenta(() => p.proteger(SEGREDO + 'a'.repeat(MAX_SEGREDO_BYTES), CTX));
    tenta(() => p.proteger(SEGREDO, { proposito: SEGREDO, identidade: SEGREDO }));
    tenta(() => p.proteger(Buffer.from(SEGREDO), CTX));
    tenta(() => criarProtetor({ chave: Buffer.from(SEGREDO), idChave: 'chave-a' }));
    tenta(() => criarProtetor({ chave, idChave: SEGREDO }));
    p.descartar();
    tenta(() => p.abrir(env, CTX));
    const tudo = JSON.stringify(mensagens);
    const proibidos = [SEGREDO, chave.toString('hex'), chave.toString('base64'), chave.toString('base64url'), env, partes(env)[3], partes(env)[4], CTX.identidade, CTX.proposito];
    for (const s of proibidos) assert.ok(!tudo.includes(s), `vazou: ${s.slice(0, 12)}`);
    assert.ok(mensagens.length >= 20);
  } finally {
    for (const m of metodos) console[m] = originais[m];
  }
  assert.equal(chamadas, 0, 'o módulo não escreve em console');
});

test('API congelada, sem chave exposta; descartar é idempotente e bloqueia o uso', () => {
  const chave = novaChave();
  const p = criarProtetor({ chave, idChave: 'chave-a' });
  assert.deepEqual(Object.keys(p).sort(), ['abrir', 'descartar', 'idChave', 'proteger']);
  assert.ok(Object.isFrozen(p));
  for (const dump of [JSON.stringify(p), util.inspect(p, { showHidden: true, depth: 6 }), String(p)]) {
    assert.ok(!dump.includes(chave.toString('hex')) && !dump.includes(chave.toString('base64')) && !dump.includes(chave.toString('base64url')));
  }
  const env = p.proteger(SEGREDO, CTX);
  p.descartar();
  p.descartar();
  assert.equal(codigo(() => p.proteger(SEGREDO, CTX)), 'PROTETOR_DESCARTADO');
  assert.equal(codigo(() => p.abrir(env, CTX)), 'PROTETOR_DESCARTADO');
  assert.equal(criarProtetor({ chave, idChave: 'chave-a' }).abrir(env, CTX), SEGREDO, 'outro protetor com a mesma chave continua abrindo');
});

test('rotação: re-proteger com chave nova; envelopes de uma chave não abrem na outra', () => {
  const velha = criarProtetor({ chave: novaChave(), idChave: 'chave-2025' });
  const nova = criarProtetor({ chave: novaChave(), idChave: 'chave-2026' });
  const envVelho = velha.proteger(SEGREDO, CTX);
  assert.equal(codigo(() => nova.abrir(envVelho, CTX)), 'CHAVE_INCOMPATIVEL');
  const envNovo = nova.proteger(velha.abrir(envVelho, CTX), CTX); // migração: abre com a velha, protege com a nova
  assert.equal(nova.abrir(envNovo, CTX), SEGREDO);
  assert.equal(codigo(() => velha.abrir(envNovo, CTX)), 'CHAVE_INCOMPATIVEL');
  assert.equal(partes(envNovo)[1], 'chave-2026');
});

test('o módulo é isolado: só importa node:crypto, exporta pouco e não tem chave, ambiente, disco ou log', () => {
  const src = fs.readFileSync(new URL('../src/protecao-credenciais.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['node:crypto']);
  assert.doesNotMatch(src, /process\.|console\.|Math\.random|require\(|import\(|\bfs\b|child_process|writeFile|createCipher\(|createDecipher\(|eval\(|new Function|globalThis/);
  assert.doesNotMatch(src, /[0-9a-fA-F]{64}/, 'sem chave hexadecimal embutida');
  assert.doesNotMatch(src, /[A-Za-z0-9+/_-]{43}=?/, 'sem chave base64 embutida');
  assert.deepEqual(Object.keys(modulo).sort(), ['ErroCredencial', 'MAX_ENVELOPE_CHARS', 'MAX_SEGREDO_BYTES', 'VERSAO_ENVELOPE', 'criarProtetor', 'montarAad']);
  assert.match(src, /aes-256-gcm/);
  assert.match(src, /randomBytes\(IV_BYTES\)/);
});

test('ainda NÃO integrado: nenhum outro arquivo de src/ ou scripts/ usa o módulo (integração exige revisão e aprovação)', () => {
  const raiz = new URL('../', import.meta.url);
  for (const pasta of ['src', 'scripts']) {
    for (const nome of fs.readdirSync(new URL(`${pasta}/`, raiz))) {
      if (nome === 'protecao-credenciais.js') continue;
      const arq = new URL(`${pasta}/${nome}`, raiz);
      if (!fs.statSync(arq).isFile() || !/\.(js|mjs|ps1|vbs|html)$/.test(nome)) continue;
      assert.doesNotMatch(fs.readFileSync(arq, 'utf8'), /protecao-credenciais/, `${pasta}/${nome}`);
    }
  }
});
