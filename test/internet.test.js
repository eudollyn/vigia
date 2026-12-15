// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Reconexão esperta: com a internet fora, quando ela volta a reconexão acontece na hora (sem esperar os 5 min).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconectarEm, temInternet, _zerar } from '../src/internet.js';

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

test('internet fora e depois volta: reconecta antes do prazo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  _zerar();
  let rede = false, chamou = 0;
  reconectarEm(() => chamou++, 300_000, 'WhatsApp', async () => rede);
  await t.mock.timers.tickAsync?.(0); await Promise.resolve();
  t.mock.timers.tick(10_000); await Promise.resolve(); await Promise.resolve();
  assert.equal(chamou, 0, 'sem internet: continua esperando');
  rede = true;
  t.mock.timers.tick(10_000); await Promise.resolve(); await Promise.resolve();
  assert.equal(chamou, 1, 'internet voltou: reconectou na hora');
  t.mock.timers.tick(300_000);
  assert.equal(chamou, 1, 'não reconecta de novo no fim do prazo');
  _zerar();
});

test('internet sempre ligada (servidor fora): espera o prazo normal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  _zerar();
  let chamou = 0;
  reconectarEm(() => chamou++, 60_000, 'e-mail', async () => true);
  await Promise.resolve();
  t.mock.timers.tick(50_000); await Promise.resolve();
  assert.equal(chamou, 0);
  t.mock.timers.tick(10_000);
  assert.equal(chamou, 1);
  _zerar();
});

test('temInternet: um nome que resolve basta; nenhum resolve = false', async () => {
  assert.equal(await temInternet(['a', 'b'], async (n) => { if (n === 'a') throw new Error('ENOTFOUND'); }), true);
  assert.equal(await temInternet(['a'], async () => { throw new Error('ENOTFOUND'); }), false);
  await dormir(0);
});
