// Vigia · Fase 1 · Testes do script que reaplica a correção local do Baileys rc14.
// Só usa fixtures sintéticas em pasta temporária; nunca toca no node_modules real.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ANCORA,
  LINHA_CORRIGIDA,
  LINHA_ORIGINAL,
  SUFIXO_COPIA,
  VERSAO_ESPERADA,
  aplicar,
  caminhos,
  diagnosticar,
  executar,
} from '../scripts/aplicar-patch-baileys.mjs';

function trecho(linha, eol = '\n') {
  return [
    "import x from 'y';",
    '// modificação local que NÃO pode ser desfeita',
    'const LOCAL = 42;',
    "    ev.on('creds.update', update => {",
    `        ${ANCORA}`,
    '        // if name has just been received',
    `        ${linha}`,
    "            logger.debug({ name }, 'updated pushName');",
    '        }',
    '    });',
    '',
  ].join(eol);
}

function criarFixture(t, { versao = VERSAO_ESPERADA, fonte = trecho(LINHA_ORIGINAL) } = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-patch-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const c = caminhos(raiz);
  fs.mkdirSync(path.dirname(c.socket), { recursive: true });
  fs.writeFileSync(c.pacoteJson, JSON.stringify({ name: '@whiskeysockets/baileys', version: versao }));
  if (fonte !== null) fs.writeFileSync(c.socket, fonte);
  return { raiz, c };
}

const ler = (c) => fs.readFileSync(c.socket, 'utf8');

test('diagnostica fonte original como aplicável, sem escrever', (t) => {
  const { raiz, c } = criarFixture(t);
  const antes = ler(c);
  const d = diagnosticar(raiz);
  assert.equal(d.estado, 'aplicavel');
  assert.equal(ler(c), antes);
  assert.equal(fs.existsSync(c.socket + SUFIXO_COPIA), false);
});

test('aplica só a linha-alvo e preserva o resto', (t) => {
  const { raiz, c } = criarFixture(t);
  const antes = ler(c);
  const r = aplicar(raiz);
  assert.equal(r.alterado, true);
  const depois = ler(c);
  assert.equal(depois, antes.replace(LINHA_ORIGINAL, LINHA_CORRIGIDA));
  assert.ok(depois.includes('const LOCAL = 42;'));
  assert.equal(diagnosticar(raiz).estado, 'aplicado');
  assert.equal(fs.readFileSync(c.socket + SUFIXO_COPIA, 'utf8'), antes, 'cópia de segurança igual ao original');
  assert.deepEqual(fs.readdirSync(path.dirname(c.socket)).sort(), ['socket.js', 'socket.js' + SUFIXO_COPIA].sort());
});

test('é idempotente: segunda execução não altera nada', (t) => {
  const { raiz, c } = criarFixture(t);
  aplicar(raiz);
  const uma = ler(c);
  const r2 = aplicar(raiz);
  assert.equal(r2.alterado, false);
  assert.equal(ler(c), uma);
});

test('fonte já corrigida (sem cópia) é aceita e não é tocada', (t) => {
  const { raiz, c } = criarFixture(t, { fonte: trecho(LINHA_CORRIGIDA) });
  const antes = ler(c);
  assert.equal(diagnosticar(raiz).estado, 'aplicado');
  assert.equal(aplicar(raiz).alterado, false);
  assert.equal(ler(c), antes);
  assert.equal(fs.existsSync(c.socket + SUFIXO_COPIA), false);
});

test('preserva finais de linha CRLF', (t) => {
  const { raiz, c } = criarFixture(t, { fonte: trecho(LINHA_ORIGINAL, '\r\n') });
  const antes = ler(c);
  aplicar(raiz);
  const depois = ler(c);
  assert.equal(depois, antes.replace(LINHA_ORIGINAL, LINHA_CORRIGIDA));
  assert.equal(depois.split('\n').length, depois.split('\r\n').length, 'continua tudo CRLF');
});

test('recusa versão diferente sem alterar', (t) => {
  for (const versao of ['7.0.0-rc13', '7.0.0-rc15', '7.0.0', '']) {
    const { raiz, c } = criarFixture(t, { versao });
    const antes = ler(c);
    assert.equal(diagnosticar(raiz).estado, 'recusado', versao);
    assert.throws(() => aplicar(raiz), /Recusado/);
    assert.equal(ler(c), antes);
  }
});

test('recusa fonte não reconhecida sem alterar', (t) => {
  const casos = {
    'sem a linha': trecho('if (outraCoisa) {'),
    'linha duplicada': trecho(LINHA_ORIGINAL) + trecho(LINHA_ORIGINAL).replace(ANCORA, '// x'),
    'sem âncora': trecho(LINHA_ORIGINAL).replace(ANCORA, 'const name = outro;'),
    'âncora duplicada': trecho(LINHA_ORIGINAL) + `${ANCORA}\n`,
    'original e corrigida juntas': trecho(LINHA_ORIGINAL) + `// ${LINHA_CORRIGIDA}\n`,
    'linha longe da âncora': trecho(LINHA_ORIGINAL).replace('// if name has', `// ${'x'.repeat(600)}`),
    vazio: '',
  };
  for (const [nome, fonte] of Object.entries(casos)) {
    const { raiz, c } = criarFixture(t, { fonte });
    assert.equal(diagnosticar(raiz).estado, 'recusado', nome);
    assert.throws(() => aplicar(raiz), /Recusado/, nome);
    assert.equal(ler(c), fonte, nome);
    assert.equal(fs.existsSync(c.socket + SUFIXO_COPIA), false, nome);
  }
});

test('recusa quando socket.js ou package.json faltam', (t) => {
  const a = criarFixture(t, { fonte: null });
  assert.equal(diagnosticar(a.raiz).estado, 'recusado');
  const b = criarFixture(t);
  fs.rmSync(b.c.pacoteJson);
  assert.equal(diagnosticar(b.raiz).estado, 'recusado');
  const vazia = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-patch-vazia-'));
  t.after(() => fs.rmSync(vazia, { recursive: true, force: true }));
  assert.equal(diagnosticar(vazia).estado, 'recusado');
});

test('não sobrescreve cópia de segurança existente e não altera o socket.js', (t) => {
  const { raiz, c } = criarFixture(t);
  fs.writeFileSync(c.socket + SUFIXO_COPIA, 'cópia antiga');
  const antes = ler(c);
  assert.throws(() => aplicar(raiz), /cópia de segurança/);
  assert.equal(ler(c), antes);
  assert.equal(fs.readFileSync(c.socket + SUFIXO_COPIA, 'utf8'), 'cópia antiga');
});

test('recusa socket.js que é link simbólico de arquivo (pula se o SO negar)', (t) => {
  const { raiz, c } = criarFixture(t);
  const alvo = path.join(path.dirname(c.socket), 'alvo.js');
  fs.renameSync(c.socket, alvo);
  try {
    fs.symlinkSync(alvo, c.socket, 'file');
  } catch {
    t.skip('o SO negou link simbólico de arquivo (não peço privilégio de administrador)');
    return;
  }
  const antes = fs.readFileSync(alvo, 'utf8');
  assert.equal(diagnosticar(raiz).estado, 'recusado');
  assert.throws(() => aplicar(raiz), /Recusado/);
  assert.equal(fs.readFileSync(alvo, 'utf8'), antes);
});

// Move uma pasta do fixture para fora de node_modules (ainda dentro da raiz) e deixa uma junction/link de pasta no lugar.
function redirecionarPasta(t, raiz, pasta) {
  const externo = path.join(raiz, `externo-${path.basename(pasta)}`);
  fs.renameSync(pasta, externo);
  try {
    fs.symlinkSync(externo, pasta, 'junction'); // junction no Windows (sem privilégio); link de pasta nos demais
  } catch {
    t.skip('não foi possível criar junction/link de pasta neste ambiente');
    return null;
  }
  return externo;
}

test('recusa ancestral redirecionado por junction/link de pasta (baileys, lib, Socket, node_modules)', (t) => {
  for (const nivel of ['baileys', 'lib', 'Socket', '@whiskeysockets', 'node_modules']) {
    const { raiz, c } = criarFixture(t);
    const pasta = {
      baileys: c.pacote,
      lib: path.join(c.pacote, 'lib'),
      Socket: path.join(c.pacote, 'lib', 'Socket'),
      '@whiskeysockets': path.dirname(c.pacote),
      node_modules: path.join(raiz, 'node_modules'),
    }[nivel];
    const externo = redirecionarPasta(t, raiz, pasta);
    if (!externo) return;
    const real = path.join(externo, path.relative(pasta, c.socket));
    const antes = fs.readFileSync(real, 'utf8');
    const d = diagnosticar(raiz);
    assert.equal(d.estado, 'recusado', nivel);
    assert.match(d.motivo, /inseguro|redirecionado|junction/, nivel);
    assert.throws(() => aplicar(raiz), /Recusado/, nivel);
    assert.equal(executar(['--aplicar', '--raiz', raiz], { log() {}, erro() {} }), 2, nivel);
    assert.equal(fs.readFileSync(real, 'utf8'), antes, `${nivel}: arquivo real intacto`);
    assert.equal(fs.existsSync(real + SUFIXO_COPIA), false, nivel);
  }
});

test('revalida imediatamente antes de gravar: conteúdo trocado no meio não é sobrescrito', (t) => {
  for (const etapa of ['antes-da-copia', 'antes-do-rename']) {
    const { raiz, c } = criarFixture(t);
    const outro = trecho(LINHA_ORIGINAL) + '// alteração concorrente\n';
    const r = () => aplicar(raiz, { gancho: (e) => { if (e === etapa) fs.writeFileSync(c.socket, outro); } });
    assert.throws(r, /Recusado.*mudou/, etapa);
    assert.equal(ler(c), outro, `${etapa}: alteração concorrente preservada`);
    assert.deepEqual(fs.readdirSync(path.dirname(c.socket)), ['socket.js'], `${etapa}: sem cópia/temp sobrando`);
  }
});

test('revalida imediatamente antes de gravar: pasta virar junction no meio é recusado', (t) => {
  const { raiz, c } = criarFixture(t);
  let externo = null;
  let erro = null;
  try {
    aplicar(raiz, { gancho: (e) => { if (e === 'antes-da-copia') externo = redirecionarPasta(t, raiz, path.join(c.pacote, 'lib')); } });
  } catch (e) {
    erro = e;
  }
  if (!externo) return; // o SO negou a junction; redirecionarPasta já chamou t.skip
  assert.match(erro?.message ?? '(não lançou)', /Recusado/);
  assert.equal(fs.readFileSync(path.join(externo, 'Socket', 'socket.js'), 'utf8'), trecho(LINHA_ORIGINAL));
  assert.deepEqual(fs.readdirSync(path.join(externo, 'Socket')), ['socket.js']);
});

test('CLI: --verificar é somente leitura e usa códigos de saída', (t) => {
  const saidas = [];
  const io = { log: (m) => saidas.push(m), erro: (m) => saidas.push(m) };
  const { raiz, c } = criarFixture(t);
  const antes = ler(c);
  assert.equal(executar(['--raiz', raiz], io), 1, 'padrão = verificar; falta aplicar');
  assert.equal(executar(['--verificar', '--raiz', raiz], io), 1);
  assert.equal(ler(c), antes);
  assert.equal(executar(['--aplicar', '--raiz', raiz], io), 0);
  assert.equal(executar(['--verificar', '--raiz', raiz], io), 0);
  assert.equal(executar(['--aplicar', '--raiz', raiz], io), 0, 'idempotente');
  assert.equal(executar(['--qualquer'], io), 3);
  const ruim = criarFixture(t, { versao: '1.0.0' });
  assert.equal(executar(['--verificar', '--raiz', ruim.raiz], io), 2);
  assert.equal(executar(['--aplicar', '--raiz', ruim.raiz], io), 2);
  assert.ok(saidas.every((s) => typeof s === 'string'));
});

test('npm: comandos start/test preservados e nada roda sozinho no install', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.start, 'node src/index.js');
  assert.equal(pkg.scripts.test, 'node --test test/*.test.js');
  for (const gancho of ['preinstall', 'install', 'postinstall', 'prepare', 'prestart', 'pretest']) {
    assert.equal(pkg.scripts[gancho], undefined, gancho);
  }
  assert.equal(pkg.dependencies['@whiskeysockets/baileys'], '7.0.0-rc14', 'versão fixada sem ^');
});
