// Vigia · Fase 1 · Normalização de número para o WhatsApp (números fictícios/reservados; sem rede).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { normalizarNumeroWhatsApp as n } from '../src/numero-telefone.js';

const ok = (entrada, numero, candidatos, explicito) => {
  const r = n(entrada);
  assert.equal(r.ok, true, `${entrada}: ${r.motivo}`);
  assert.equal(r.numero, numero, entrada);
  assert.deepEqual([...r.candidatos], candidatos, entrada);
  assert.equal(r.explicito, explicito, entrada);
};
const recusa = (entrada) => {
  const r = n(entrada);
  assert.equal(r.ok, false, `deveria recusar: ${JSON.stringify(entrada)}`);
  assert.equal(typeof r.motivo, 'string');
  assert.equal(r.numero, undefined);
};

test('+1 explícito NÃO ganha o 55 (bug do número internacional)', () => {
  for (const e of ['+1 415 555 2671', '+1 (415) 555-2671', '+14155552671', ' +1.415.555.2671 ', '+ 1 415 555 2671']) {
    ok(e, '14155552671', ['14155552671'], true);
  }
});

test('outros países explícitos passam sem alteração e sem variante de 9', () => {
  ok('+44 20 7946 0958', '442079460958', ['442079460958'], true);
  ok('+351 912 345 678', '351912345678', ['351912345678'], true);
  ok('+7 912 345 6789', '79123456789', ['79123456789'], true);
});

test('Brasil sem "+" mantém o comportamento de sempre', () => {
  ok('(31) 99999-9999', '5531999999999', ['5531999999999', '553199999999'], false);
  ok('31 99999-9999', '5531999999999', ['5531999999999', '553199999999'], false);
  ok('31 9999-9999', '553199999999', ['553199999999', '5531999999999'], false);
  ok('5531999999999', '5531999999999', ['5531999999999', '553199999999'], false);
  ok('55 31 9999-9999', '553199999999', ['553199999999', '5531999999999'], false);
  ok('031 99999-9999', '5531999999999', ['5531999999999', '553199999999'], false); // 0 de tronco
  ok('0 31 99999-9999', '5531999999999', ['5531999999999', '553199999999'], false);
  ok('55 99999-9999', '5555999999999', ['5555999999999', '555599999999'], false); // DDD 55 sem código do país (11 dígitos)
  ok('tel: 31 99999-9999', '5531999999999', ['5531999999999', '553199999999'], false);
  ok(5531999999999, '5531999999999', ['5531999999999', '553199999999'], false);
});

test('Brasil com "+55" explícito é igual ao sem "+", com as variantes do nono dígito', () => {
  ok('+55 31 99999-9999', '5531999999999', ['5531999999999', '553199999999'], true);
  ok('+55 (31) 9999-9999', '553199999999', ['553199999999', '5531999999999'], true);
  ok('+5531999999999', '5531999999999', ['5531999999999', '553199999999'], true);
});

test('prefixo explícito malformado é recusado, não reinterpretado', () => {
  for (const e of [
    '+', '+ ', '++1 415 555 2671', '+0 415 555 2671', '+00 55 31 99999-9999', '+1 415 555 267', '+1 415 555 26711', '+1 415 555 2671 ext 5',
    '+1 415 abc 2671', '+1-415-555-2671x', '1 +415 555 2671', '31 +55 99999-9999', '+55 31 9999', '+55 31 999999-99999', '+55 31 89999-9999',
    '+55 0 31 9999-9999', '+55 01 99999-9999', '+1234567', '+1234567890123456', '+\n', '+-', '+(', '+abc',
  ]) recusa(e);
});

test('sem "+": curto, vazio, longo demais e lixo continuam recusados', () => {
  for (const e of ['', '   ', null, undefined, '12345', '999999999', '0 99999-999', '0000000000', 'abc', '1234567890123456', '55 31 99999-9999 99999']) recusa(e);
});

test('resultado é imutável, determinístico e não depende de estado', () => {
  const r = n('+1 415 555 2671');
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.candidatos));
  assert.deepEqual(n('+1 415 555 2671'), r);
  assert.deepEqual(n('(31) 99999-9999'), n('(31) 99999-9999'));
});

test('o módulo é puro: sem imports e sem acesso a rede/arquivo/ambiente', () => {
  const src = fs.readFileSync(new URL('../src/numero-telefone.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^import /m);
  assert.doesNotMatch(src, /process\.|require\(|import\(|fetch\(|fs\./);
});

test('whatsapp.js usa o helper e não reaplica o 55 por conta própria', () => {
  const src = fs.readFileSync(new URL('../src/whatsapp.js', import.meta.url), 'utf8');
  const inicio = src.indexOf('export async function jidDoNumero');
  assert.ok(inicio >= 0);
  const resto = src.slice(inicio);
  const corpo = resto.slice(0, resto.search(/\r?\n\}\r?\n/)); // aceita LF e CRLF
  assert.match(src, /import \{ normalizarNumeroWhatsApp \} from '\.\/numero-telefone\.js';/);
  assert.match(corpo, /normalizarNumeroWhatsApp\(texto\)/);
  assert.doesNotMatch(corpo, /'55'\s*\+|`55\$|replace\(\/\\D/);
});
