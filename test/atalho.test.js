// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Atalho de teclado que corta a fala: leitura da combinação e o PowerShell que registra a tecla no Windows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { lerAtalho } from '../src/atalho.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOREPEAT = 0x4000;

test('lerAtalho entende a combinação do .env', () => {
  assert.deepEqual(lerAtalho('Ctrl+Alt+Espaço'), { mods: 0x2 | 0x1 | NOREPEAT, vk: 0x20, texto: 'Ctrl+Alt+Espaço' });
  assert.equal(lerAtalho('ctrl + alt + space').vk, 0x20);
  assert.equal(lerAtalho('Ctrl+Shift+F12').vk, 0x7b);
  assert.equal(lerAtalho('Ctrl+Shift+F12').mods, 0x2 | 0x4 | NOREPEAT);
  assert.equal(lerAtalho('Win+Alt+M').vk, 'M'.charCodeAt(0));
  assert.equal(lerAtalho('Ctrl+Alt+Pause').vk, 0x13);
});

test('lerAtalho aceita sozinhas só as teclas pouco usadas', () => {
  assert.deepEqual(lerAtalho('PageDown'), { mods: NOREPEAT, vk: 0x22, texto: 'PageDown' });
  assert.equal(lerAtalho('Page Down').vk, 0x22);
  assert.equal(lerAtalho('PgDn').vk, 0x22);
  assert.equal(lerAtalho('Pause').vk, 0x13);
  assert.equal(lerAtalho('F9').vk, 0x78);
  for (const v of ['A', '1', 'Espaço', 'Enter', 'Esc', 'End', 'Delete']) assert.equal(lerAtalho(v), null, v);
});

test('lerAtalho recusa o que não é combinação (ou desligado)', () => {
  for (const v of ['', '0', 'off', 'não', 'Espaço', 'Esc', 'Ctrl+Alt', 'Ctrl+A+B', 'Ctrl+Alt+Batata', 'A+B', undefined, null]) {
    assert.equal(lerAtalho(v), null, String(v));
  }
});

test('o script registra a tecla e sai sozinho quando o Vigia fecha', { skip: process.platform !== 'win32' }, async () => {
  // combinação improvável (não conflita com um Vigia rodando) e um "pai" que não existe → deve sair em ~1 s
  const a = lerAtalho('Ctrl+Alt+Shift+F24');
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(RAIZ, 'scripts', 'atalho-cancelar.ps1'), '-Modificadores', String(a.mods), '-Tecla', String(a.vk), '-Pai', '999999'],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let saida = '', err = '';
  p.stdout.on('data', (d) => (saida += d));
  p.stderr.on('data', (d) => (err += d));
  const t = setTimeout(() => p.kill(), 30_000);
  const codigo = await new Promise((ok) => p.on('close', ok));
  clearTimeout(t);
  assert.equal(err.trim(), '');
  assert.match(saida, /pronto/);
  assert.equal(codigo, 0);
});
