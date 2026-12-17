import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  verificarDependencias, classificarResolved, integridadeSha512Valida, nomeNpmValido,
  GRAVIDADE, PACOTES_COM_SCRIPT_CONHECIDOS, LIMITE_ACHADOS,
} from '../src/verificacao-dependencias.js';
import { VERSAO_ESPERADA } from '../scripts/aplicar-patch-baileys.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Digest canônico fictício: sha512-<base64 de 64 bytes>.
const INTEGRIDADE = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
// Segredo fictício com maiúsculas/símbolos: nunca é nome npm válido, então jamais pode aparecer na saída.
const SEGREDO = 'SEGREDO-Ficticio_9F3A';
const reg = (n, v) => `https://registry.npmjs.org/${n}/-/${n.split('/').pop()}-${v}.tgz`;

function fixture() {
  const manifesto = {
    name: 'ficticio', private: true, engines: { node: '>=22.13' },
    scripts: { test: 'node --test', 'baileys-patch:aplicar': 'node scripts/aplicar-patch-baileys.mjs --aplicar' },
    dependencies: { '@whiskeysockets/baileys': VERSAO_ESPERADA, pino: '9.14.0' },
  };
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': { name: 'ficticio', engines: { node: '>=22.13' }, dependencies: { ...manifesto.dependencies } },
      'node_modules/@whiskeysockets/baileys': { version: VERSAO_ESPERADA, resolved: reg('@whiskeysockets/baileys', VERSAO_ESPERADA), integrity: INTEGRIDADE, hasInstallScript: true, license: 'MIT' },
      'node_modules/pino': { version: '9.14.0', resolved: reg('pino', '9.14.0'), integrity: INTEGRIDADE, license: 'MIT' },
    },
  };
  return { manifesto, lock };
}
const codigos = (r) => [...r.erros, ...r.avisos].map((a) => a.codigo);
const rodar = (m, l) => verificarDependencias(m, l, { versaoPatch: VERSAO_ESPERADA });
function semSegredo(r, rotulo) {
  const saida = JSON.stringify(r);
  for (const proibido of [SEGREDO, 'privado.interno', 'espelho.exemplo', 'senha-fake', 'usuario', 'registry.npmjs.org', 'http://', 'https://']) {
    assert.ok(!saida.includes(proibido), `${rotulo} vazou ${proibido}`);
  }
}

test('fixture limpa: sem erros nem avisos', () => {
  const { manifesto, lock } = fixture();
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, true);
  assert.deepEqual(codigos(r), []);
  assert.equal(r.resumo.entradas, 2);
});

test('integridade: só sha512 canônico de 64 bytes', () => {
  assert.equal(integridadeSha512Valida(INTEGRIDADE), true);
  const b64 = INTEGRIDADE.slice(7);
  const invalidos = [
    'sha512-A', 'sha512-', 'sha512-AAAA', `sha512-${'A'.repeat(86)}=`, `sha512-${'A'.repeat(88)}`,
    `sha512-${b64.slice(0, 85)}==`, // curto
    `sha512-${b64}AA`, // longo
    `sha512-${'A'.repeat(85)}B==`, // não canônico (bits residuais)
    INTEGRIDADE.replace('sha512-', 'sha256-'), INTEGRIDADE.replace('sha512-', 'SHA512-'),
    ` ${INTEGRIDADE}`, `${INTEGRIDADE} `, `${INTEGRIDADE}\n`, `${INTEGRIDADE} ${INTEGRIDADE}`,
    `sha512-${b64.slice(0, 40)}!${b64.slice(41)}`, `sha512-${b64.replace(/[A-Za-z]/, '-')}`,
    null, 7, {}, [], undefined,
  ];
  for (const v of invalidos) assert.equal(integridadeSha512Valida(v), false, String(typeof v === 'string' ? v.slice(0, 20) : typeof v));
  // Reprovado na verificação completa também.
  for (const integrity of ['sha512-A', `sha512-${'A'.repeat(85)}B==`, 'sha1-abc=', '']) {
    const { manifesto, lock } = fixture();
    lock.packages['node_modules/pino'].integrity = integrity;
    const r = rodar(manifesto, lock);
    assert.equal(r.ok, false, integrity);
    assert.ok(codigos(r).some((c) => c.startsWith('INTEGRITY_')), integrity);
  }
  const { manifesto, lock } = fixture();
  delete lock.packages['node_modules/pino'].integrity;
  assert.ok(codigos(rodar(manifesto, lock)).includes('INTEGRITY_AUSENTE'));
});

test('recusa pin em faixa (^, ~, *, latest, build metadata)', () => {
  for (const faixa of ['^9.14.0', '~9.14.0', '*', 'latest', '>=9', '9.14.0+meta', 'git+https://x/y']) {
    const { manifesto, lock } = fixture();
    manifesto.dependencies.pino = faixa;
    lock.packages[''].dependencies.pino = faixa;
    const r = rodar(manifesto, lock);
    assert.equal(r.ok, false, faixa);
    assert.ok(codigos(r).includes('DEP_SEM_PIN_EXATO'), faixa);
  }
});

test('recusa descompasso manifesto x raiz do lock x versão instalada', () => {
  let { manifesto, lock } = fixture();
  lock.packages[''].dependencies.pino = '9.13.0';
  assert.ok(codigos(rodar(manifesto, lock)).includes('DESCOMPASSO_MANIFESTO_LOCK'));
  ({ manifesto, lock } = fixture());
  lock.packages['node_modules/pino'].version = '9.15.0';
  assert.ok(codigos(rodar(manifesto, lock)).includes('VERSAO_INSTALADA_DIVERGE'));
  ({ manifesto, lock } = fixture());
  lock.packages[''].dependencies.extra = '1.0.0';
  assert.ok(codigos(rodar(manifesto, lock)).includes('DESCOMPASSO_MANIFESTO_LOCK'));
  ({ manifesto, lock } = fixture());
  delete lock.packages['node_modules/pino'];
  assert.ok(codigos(rodar(manifesto, lock)).includes('DEP_FORA_DO_LOCK'));
});

test('Baileys deve coincidir com a versão exigida pelo patch (manifesto e lock)', () => {
  let { manifesto, lock } = fixture();
  manifesto.dependencies['@whiskeysockets/baileys'] = '7.0.0-rc15';
  lock.packages[''].dependencies['@whiskeysockets/baileys'] = '7.0.0-rc15';
  lock.packages['node_modules/@whiskeysockets/baileys'].version = '7.0.0-rc15';
  lock.packages['node_modules/@whiskeysockets/baileys'].resolved = reg('@whiskeysockets/baileys', '7.0.0-rc15');
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, false);
  assert.ok(codigos(r).includes('BAILEYS_DIFERE_DO_PATCH'));
  ({ manifesto, lock } = fixture());
  delete manifesto.dependencies['@whiskeysockets/baileys'];
  delete lock.packages[''].dependencies['@whiskeysockets/baileys'];
  assert.ok(codigos(rodar(manifesto, lock)).includes('BAILEYS_AUSENTE'));
  ({ manifesto, lock } = fixture());
  const inv = verificarDependencias(manifesto, lock, { versaoPatch: SEGREDO });
  assert.ok(codigos(inv).includes('OPCAO_PATCH_INVALIDA'));
  semSegredo(inv, 'versaoPatch');
});

test('patch automático ou script de ciclo de vida no projeto é erro; updates em scripts é aviso', () => {
  for (const nome of ['postinstall', 'preinstall', 'prepare', 'install']) {
    const { manifesto, lock } = fixture();
    manifesto.scripts[nome] = 'node scripts/aplicar-patch-baileys.mjs --aplicar';
    const r = rodar(manifesto, lock);
    assert.equal(r.ok, false, nome);
    assert.ok(codigos(r).includes('PATCH_AUTOMATICO_NO_CICLO_DE_VIDA'), nome);
  }
  let { manifesto, lock } = fixture();
  manifesto.scripts.postinstall = 'echo oi';
  assert.ok(codigos(rodar(manifesto, lock)).includes('SCRIPT_CICLO_DE_VIDA_NO_PROJETO'));
  ({ manifesto, lock } = fixture());
  manifesto.scripts.atualizar = 'npm update';
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, true);
  assert.ok(codigos(r).includes('SCRIPT_INSTALA_OU_ATUALIZA'));
});

test('resolved: só a URL exata do registro; qualquer outra falha sem ecoar fragmento', () => {
  const casos = {
    'git+ssh://user:SEGREDO-Ficticio_9F3A@privado.interno/x.git': 'git',
    'file:../local': 'local',
    'http://registry.npmjs.org/pino/-/pino-9.14.0.tgz': 'http-sem-tls',
    'ssh://git@privado.interno/x': 'ssh',
    'https://usuario:senha-fake@registry.npmjs.org/pino/-/pino-9.14.0.tgz': 'credencial-embutida',
    'https://espelho.exemplo.invalid/pino/-/pino-9.14.0.tgz': 'host-externo',
    'nao é url SEGREDO-Ficticio_9F3A': 'invalido',
    // host do registro, mas fora do padrão:
    'https://registry.npmjs.org/pino/-/pino-9.14.0.tgz?token=SEGREDO-Ficticio_9F3A': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/pino/-/pino-9.14.0.tgz#SEGREDO-Ficticio_9F3A': 'registro-fora-do-padrao',
    'https://registry.npmjs.org:8443/pino/-/pino-9.14.0.tgz': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/outro/-/outro-9.14.0.tgz': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/pino/-/pino-9.14.1.tgz': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/pino/../x/-/pino-9.14.0.tgz': 'registro-fora-do-padrao',
    'https://registry.npmjs.org//pino/-/pino-9.14.0.tgz': 'registro-fora-do-padrao',
    'https://REGISTRY.npmjs.org/pino/-/pino-9.14.0.tgz': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/pino/-/pino-9.14.0.tgz/': 'registro-fora-do-padrao',
    'https://registry.npmjs.org/pino/-/pino-9.14.0.tgz ': 'registro-fora-do-padrao',
  };
  for (const [resolved, tipo] of Object.entries(casos)) {
    assert.equal(classificarResolved(resolved, 'pino', '9.14.0'), tipo, tipo);
    const { manifesto, lock } = fixture();
    lock.packages['node_modules/pino'].resolved = resolved;
    const r = rodar(manifesto, lock);
    assert.equal(r.ok, false, resolved.slice(0, 20));
    assert.ok(codigos(r).includes('RESOLVED_FORA_DO_REGISTRO'), tipo);
    semSegredo(r, tipo);
  }
  assert.equal(classificarResolved(reg('pino', '9.14.0'), 'pino', '9.14.0'), 'registro');
  assert.equal(classificarResolved(reg('@a/b', '1.0.0'), '@a/b', '1.0.0'), 'registro');
  assert.equal(classificarResolved(undefined), 'ausente');
  assert.equal(classificarResolved(reg('pino', '9.14.0'), 'Pino', '9.14.0'), 'registro-fora-do-padrao');
  const { manifesto, lock } = fixture();
  lock.packages['node_modules/pino'] = { version: '9.14.0', link: true, resolved: '../x' };
  assert.ok(codigos(rodar(manifesto, lock)).includes('ENTRADA_LINK_LOCAL'));
  delete lock.packages['node_modules/pino'].link;
  assert.ok(codigos(rodar(manifesto, lock)).includes('RESOLVED_FORA_DO_REGISTRO'));
  delete lock.packages['node_modules/pino'].resolved;
  assert.ok(codigos(rodar(manifesto, lock)).includes('RESOLVED_AUSENTE'));
});

test('avisos: script de instalação não catalogado, deprecated, copyleft, duplicados, engines', () => {
  const { manifesto, lock } = fixture();
  const e = (n, v, extra = {}) => ({ version: v, resolved: reg(n, v), integrity: INTEGRIDADE, ...extra });
  lock.packages['node_modules/nativo'] = e('nativo', '1.0.0', { hasInstallScript: true });
  lock.packages['node_modules/velho'] = e('velho', '1.0.0', { deprecated: 'renomeado' });
  lock.packages['node_modules/gpl'] = e('gpl', '1.0.0', { license: 'GPL-3.0' });
  lock.packages['node_modules/lgpl'] = e('lgpl', '1.0.0', { license: 'LGPL-3.0' });
  lock.packages['node_modules/a/node_modules/pino'] = e('pino', '10.0.0');
  lock.packages[''].engines.node = '>=20';
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, true, 'avisos não derrubam');
  const c = codigos(r);
  for (const esperado of ['SCRIPT_DE_INSTALACAO_NAO_CATALOGADO', 'PACOTE_DEPRECADO', 'LICENCA_COPYLEFT', 'VERSOES_DUPLICADAS', 'ENGINES_DIVERGENTE']) {
    assert.ok(c.includes(esperado), esperado);
  }
  assert.equal(r.avisos.filter((a) => a.codigo === 'LICENCA_COPYLEFT').length, 1, 'LGPL não conta');
  assert.ok(r.avisos.every((a) => a.gravidade === GRAVIDADE.AVISO));
});

test('seções malformadas e entradas malformadas falham fechado (não são ignoradas)', () => {
  const alvos = [
    (m) => { m.dependencies = 'texto'; },
    (m) => { m.devDependencies = ['x']; },
    (m) => { m.optionalDependencies = null; },
    (m, l) => { l.packages[''].dependencies = SEGREDO; },
    (m, l) => { l.packages[''].devDependencies = [SEGREDO]; },
    (m) => { m.scripts = SEGREDO; },
    (m) => { m.scripts.test = { x: SEGREDO }; },
    (m) => { m.scripts.test = 42; },
    (m, l) => { l.packages['node_modules/pino'] = SEGREDO; },
    (m, l) => { l.packages['node_modules/estranho'] = null; },
    (m, l) => { l.packages['node_modules/estranho'] = [SEGREDO]; },
    (m, l) => { l.packages['node_modules/estranho'] = 7; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: '1.0.0', name: SEGREDO, resolved: reg('x', '1.0.0'), integrity: INTEGRIDADE }; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: 1, resolved: reg('estranho', '1.0.0'), integrity: INTEGRIDADE }; },
    (m, l) => { l.packages['node_modules/estranho'] = { resolved: reg('estranho', '1.0.0'), integrity: INTEGRIDADE }; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: SEGREDO, resolved: reg('estranho', '1.0.0'), integrity: INTEGRIDADE }; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: '1.0.0', resolved: { u: SEGREDO }, integrity: INTEGRIDADE }; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: '1.0.0', resolved: reg('estranho', '1.0.0'), integrity: { i: SEGREDO } }; },
    (m, l) => { l.packages['node_modules/estranho'] = { version: '1.0.0', resolved: reg('estranho', '1.0.0'), integrity: INTEGRIDADE, link: SEGREDO }; },
    (m, l) => { l.packages[SEGREDO] = { version: '1.0.0' }; },
    (m, l) => { l.packages[`node_modules/${SEGREDO}`] = { version: '1.0.0' }; },
    (m, l) => { l.packages['node_modules/a/node_modules/'] = {}; },
    (m, l) => { l.packages['node_modules/../x'] = {}; },
    (m, l) => { l.packages[`node_modules/${'a'.repeat(300)}`] = {}; },
    (m) => { m.dependencies[SEGREDO] = '1.0.0'; },
    (m) => { m.dependencies.pino = { v: SEGREDO }; },
    (m) => { m.dependencies.pino = SEGREDO; },
    (m, l) => { l.packages[''].dependencies.pino = SEGREDO; },
    (m, l) => { l.lockfileVersion = SEGREDO; },
    (m, l) => { l.lockfileVersion = 2; },
    (m, l) => { delete l.lockfileVersion; },
  ];
  alvos.forEach((mut, i) => {
    const { manifesto, lock } = fixture();
    mut(manifesto, lock);
    let r;
    assert.doesNotThrow(() => { r = rodar(manifesto, lock); }, `alvo ${i}`);
    assert.equal(r.ok, false, `alvo ${i} deveria falhar fechado`);
    semSegredo(r, `alvo ${i}`);
    for (const a of [...r.erros, ...r.avisos]) {
      assert.ok(a.pacote === null || nomeNpmValido(a.pacote), `alvo ${i}: pacote inválido ecoado`);
      assert.equal(typeof a.detalhe, 'string');
    }
  });
});

test('lock sem raiz, sem packages ou inválido: erro e sem vazamento', () => {
  let { manifesto, lock } = fixture();
  delete lock.packages[''];
  let r = rodar(manifesto, lock);
  assert.equal(r.ok, false);
  assert.ok(codigos(r).includes('LOCK_SEM_RAIZ'));
  ({ manifesto, lock } = fixture());
  lock.packages[''] = SEGREDO;
  r = rodar(manifesto, lock);
  assert.ok(codigos(r).includes('LOCK_SEM_RAIZ'));
  semSegredo(r, 'raiz string');
  for (const [m, l] of [[null, null], [{}, {}], [{}, { lockfileVersion: 2, packages: {} }], [fixture().manifesto, { lockfileVersion: 3, packages: [] }],
    [fixture().manifesto, { lockfileVersion: 3, packages: SEGREDO }], [SEGREDO, SEGREDO], [[], []]]) {
    const x = verificarDependencias(m, l, { versaoPatch: VERSAO_ESPERADA });
    assert.equal(x.ok, false);
    semSegredo(x, 'invalido');
  }
});

test('versões/engines/license/lockfileVersion arbitrários não são ecoados', () => {
  const { manifesto, lock } = fixture();
  manifesto.engines.node = `>=${SEGREDO}`;
  lock.packages[''].engines.node = SEGREDO;
  lock.lockfileVersion = SEGREDO;
  lock.packages['node_modules/pino'].license = `GPL-${SEGREDO}`;
  lock.packages['node_modules/pino'].deprecated = SEGREDO;
  lock.packages['node_modules/pino'].version = SEGREDO;
  manifesto.scripts[`${SEGREDO}-npx`] = 'npx fazer';
  manifesto.scripts.postinstall = `echo ${SEGREDO}`;
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, false);
  semSegredo(r, 'campos arbitrários');
  for (const a of [...r.erros, ...r.avisos]) assert.ok(Object.values(a).every((v) => v === null || typeof v === 'string'));
});

test('nome npm: validação estrita e limite', () => {
  for (const ok of ['pino', '@a/b', 'a.b_c-d~e', 'a'.repeat(214)]) assert.equal(nomeNpmValido(ok), true, ok.slice(0, 10));
  for (const ruim of ['', 'Pino', '_x', '.x', '@a', '@/b', 'a/b', 'a b', 'a?b', 'a#b', '../x', 'a'.repeat(215), SEGREDO, null, 3, undefined, {}]) {
    assert.equal(nomeNpmValido(ruim), false, String(typeof ruim === 'string' ? ruim.slice(0, 10) : typeof ruim));
  }
});

test('excesso de achados é truncado e vira erro', () => {
  const { manifesto, lock } = fixture();
  for (let i = 0; i < LIMITE_ACHADOS + 50; i += 1) lock.packages[`node_modules/dep${i}`] = { version: '1.0.0' };
  const r = rodar(manifesto, lock);
  assert.equal(r.ok, false);
  assert.equal(r.resumo.truncado, true);
  assert.ok(codigos(r).includes('ACHADOS_EXCEDERAM_LIMITE'));
  assert.ok(r.erros.length + r.avisos.length <= LIMITE_ACHADOS + 1);
});

test('chaves __proto__/constructor em JSON não confundem a verificação', () => {
  const m = JSON.parse('{"dependencies":{"__proto__":"1.0.0","constructor":"1.0.0","pino":"9.14.0"}}');
  const l = JSON.parse(`{"lockfileVersion":3,"packages":{"":{"dependencies":{"constructor":"1.0.0","pino":"9.14.0"}},"node_modules/__proto__":{"version":"1.0.0"},"node_modules/pino":{"version":"9.14.0"}}}`);
  let r;
  assert.doesNotThrow(() => { r = verificarDependencias(m, l); });
  assert.equal(r.ok, false);
  semSegredo(r, 'proto');
  assert.equal(Object.getPrototypeOf(r.resumo), Object.prototype);
});

test('verificação não altera as entradas (somente leitura)', () => {
  const { manifesto, lock } = fixture();
  const antes = JSON.stringify([manifesto, lock]);
  rodar(manifesto, lock);
  assert.equal(JSON.stringify([manifesto, lock]), antes);
});

test('repositório real (somente leitura): sem erros e Baileys = patch', () => {
  const manifesto = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package-lock.json'), 'utf8'));
  const r = rodar(manifesto, lock);
  assert.deepEqual(r.erros.map((e) => `${e.codigo}:${e.pacote}`), []);
  assert.ok(r.resumo.entradas > 100);
  semSegredo(r, 'repo real');
  const comScript = Object.entries(lock.packages)
    .filter(([k, e]) => k && e.hasInstallScript === true)
    .map(([k]) => k.slice('node_modules/'.length)).sort();
  assert.deepEqual(comScript, [...PACOTES_COM_SCRIPT_CONHECIDOS].sort());
  for (const nome of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(manifesto.scripts?.[nome], undefined, nome);
  }
});

test('módulo isolado: nada em src/ importa a verificação; ela não tem imports', () => {
  const dir = path.join(RAIZ, 'src');
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.js') || f === 'verificacao-dependencias.js') continue;
    assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('verificacao-dependencias'), f);
  }
  const proprio = fs.readFileSync(path.join(dir, 'verificacao-dependencias.js'), 'utf8');
  assert.ok(!/^\s*import\s/m.test(proprio), 'sem imports (puro, sem fs/rede/processos)');
});


test('recusa alias inesperado, nome/versao com newline e flag de script nao booleana', () => {
  const mutacoes = [
    (m,l) => { const e = l.packages['node_modules/pino']; e.name='outro'; e.resolved=reg('outro', e.version); },
    (m,l) => { const e = l.packages['node_modules/@whiskeysockets/baileys']; e.name='outro'; e.resolved=reg('outro',e.version); },
    (m,l) => { l.packages['node_modules/pino'].hasInstallScript='true'; },
    (m,l) => { l.packages['node_modules/pino'].version='9.14.0\n'; },
    (m,l) => { l.packages['node_modules/'+'a'.repeat(215)]={version:'1.0.0',resolved:reg('a'.repeat(215),'1.0.0'),integrity:INTEGRIDADE}; },
  ];
  assert.equal(nomeNpmValido('pino\n'), false);
  for (const mudar of mutacoes) {
    const {manifesto,lock}=fixture(); mudar(manifesto,lock); assert.equal(rodar(manifesto,lock).ok,false);
  }
});
