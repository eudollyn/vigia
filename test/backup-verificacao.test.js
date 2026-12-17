// Vigia · Fase 1 · Testes da verificação de backup/restauração (dados 100% sintéticos, só em pasta temporária).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ARQUIVOS_PERMITIDOS,
  ErroBackup,
  MARCADOR,
  MARCADOR_TEXTO,
  NOME_MANIFESTO,
  criarBackup,
  restaurarBackup,
  verificarBackup,
} from '../src/backup-verificacao.js';

function ambiente(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-bkp-test-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const origem = path.join(raiz, 'origem');
  fs.mkdirSync(origem);
  const conteudos = {
    [MARCADOR]: MARCADOR_TEXTO,
    'contatos-sinteticos.json': JSON.stringify([{ nome: 'Fulano de Teste', tel: '000' }]),
    'mensagens-sinteticas.jsonl': '{"de":"Fulano de Teste","texto":"olá sintético"}\n',
    'config-sintetica.txt': 'CHAVE_FALSA=nao-e-segredo\n',
  };
  for (const [n, c] of Object.entries(conteudos)) fs.writeFileSync(path.join(origem, n), c);
  return { raiz, origem, conteudos };
}

const codigo = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ErroBackup, `esperava ErroBackup, veio ${e}`);
    return e.code;
  }
  return null;
};

test('ciclo completo: cria, verifica e restaura com conteúdo idêntico', (t) => {
  const { raiz, conteudos } = ambiente(t);
  const m = criarBackup({ raiz, origem: 'origem', destino: 'copia1', agora: new Date('2026-01-02T03:04:05Z') });
  assert.equal(m.criadoEm, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(m.arquivos.map((a) => a.nome), [...ARQUIVOS_PERMITIDOS]);
  assert.ok(fs.existsSync(path.join(raiz, 'copia1', NOME_MANIFESTO)));

  const v = verificarBackup({ raiz, backup: 'copia1' });
  assert.equal(v.ok, true, v.erros.join());

  restaurarBackup({ raiz, backup: 'copia1', destino: 'restaurado' });
  for (const [n, c] of Object.entries(conteudos)) {
    assert.equal(fs.readFileSync(path.join(raiz, 'restaurado', n), 'utf8'), c);
  }
  assert.deepEqual(fs.readdirSync(path.join(raiz, 'restaurado')).sort(), [...ARQUIVOS_PERMITIDOS].sort());
  // A pasta restaurada é, ela própria, um conjunto sintético válido.
  assert.equal(verificarBackup({ raiz, backup: 'copia1' }).ok, true);
  criarBackup({ raiz, origem: 'restaurado', destino: 'copia2' });
});

test('nunca sobrescreve destino existente (backup e restauração)', (t) => {
  const { raiz } = ambiente(t);
  criarBackup({ raiz, origem: 'origem', destino: 'copia' });
  fs.mkdirSync(path.join(raiz, 'ocupado'));
  fs.writeFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'não mexer');
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'copia' })), 'JA_EXISTE');
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'ocupado' })), 'JA_EXISTE');
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'copia', destino: 'origem' })), 'JA_EXISTE');
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'copia', destino: 'ocupado' })), 'JA_EXISTE');
  assert.equal(fs.readFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'utf8'), 'não mexer');
  assert.deepEqual(fs.readdirSync(path.join(raiz, 'ocupado')), ['x.txt']);
});

test('detecta arquivo alterado, truncado, ausente, extra ou manifesto adulterado', (t) => {
  const { raiz } = ambiente(t);
  const novo = (nome) => {
    criarBackup({ raiz, origem: 'origem', destino: nome });
    return path.join(raiz, nome);
  };

  let b = novo('b1');
  fs.appendFileSync(path.join(b, 'contatos-sinteticos.json'), ' ');
  let v = verificarBackup({ raiz, backup: 'b1' });
  assert.equal(v.ok, false);
  assert.match(v.erros[0], /HASH_DIVERGENTE/);

  b = novo('b2');
  fs.writeFileSync(path.join(b, 'config-sintetica.txt'), '');
  assert.equal(verificarBackup({ raiz, backup: 'b2' }).ok, false);

  b = novo('b3');
  fs.rmSync(path.join(b, 'mensagens-sinteticas.jsonl'));
  assert.match(verificarBackup({ raiz, backup: 'b3' }).erros[0], /ARQUIVO_AUSENTE/);

  b = novo('b4');
  fs.writeFileSync(path.join(b, 'extra.txt'), 'x');
  assert.match(verificarBackup({ raiz, backup: 'b4' }).erros[0], /ARQUIVO_NAO_PERMITIDO/);

  b = novo('b5');
  const mf = path.join(b, NOME_MANIFESTO);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.arquivos[1].sha256 = 'a'.repeat(64);
  fs.writeFileSync(mf, JSON.stringify(m));
  assert.match(verificarBackup({ raiz, backup: 'b5' }).erros[0], /HASH_DIVERGENTE/);

  for (const [i, ruim] of [
    '{não é json',
    '[]',
    JSON.stringify({ ...m, formato: 'outro' }),
    JSON.stringify({ ...m, extra: 1 }),
    JSON.stringify({ ...m, arquivos: m.arquivos.slice(1) }),
    JSON.stringify({ ...m, arquivos: [{ ...m.arquivos[0], nome: '../fora.txt' }, ...m.arquivos.slice(1)] }),
    JSON.stringify({ ...m, arquivos: [{ ...m.arquivos[0], sha256: 'XYZ' }, ...m.arquivos.slice(1)] }),
    JSON.stringify({ ...m, arquivos: [m.arquivos[0], m.arquivos[0], ...m.arquivos.slice(2)] }),
  ].entries()) {
    b = novo(`m${i}`);
    fs.writeFileSync(path.join(b, NOME_MANIFESTO), ruim);
    v = verificarBackup({ raiz, backup: `m${i}` });
    assert.equal(v.ok, false, `manifesto ruim #${i}`);
    assert.match(v.erros[0], /MANIFESTO_INVALIDO/, `manifesto ruim #${i}`);
  }

  // Restauração de backup adulterado não grava nada.
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'b1', destino: 'r1' })), 'HASH_DIVERGENTE');
  assert.equal(fs.existsSync(path.join(raiz, 'r1')), false);
});

test('backup inexistente é reportado sem lançar', (t) => {
  const { raiz } = ambiente(t);
  const v = verificarBackup({ raiz, backup: 'nao-existe' });
  assert.equal(v.ok, false);
  assert.match(v.erros[0], /NAO_EXISTE/);
});

test('recusa caminhos fora da raiz, absolutos e traversal', (t) => {
  const { raiz } = ambiente(t);
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-bkp-fora-'));
  t.after(() => fs.rmSync(fora, { recursive: true, force: true }));
  const ruins = ['../fora', '..\\fora', 'a/../b', fora, 'C:\\x', 'C:x', '\\\\srv\\share\\x', '/etc/x', '', '.', 'a//b', 'x\0y', 'con:x', 'a/', 'nome.', 'a<b'];
  for (const r of ruins) {
    assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: r })), 'CAMINHO_INVALIDO', JSON.stringify(r));
    assert.equal(codigo(() => criarBackup({ raiz, origem: r, destino: 'novo' })), 'CAMINHO_INVALIDO', JSON.stringify(r));
  }
  assert.equal(codigo(() => criarBackup({ raiz, origem: 123, destino: 'novo' })), 'CAMINHO_INVALIDO');
  assert.deepEqual(fs.readdirSync(fora), []);
  assert.equal(codigo(() => criarBackup({ raiz: 'relativa', origem: 'origem', destino: 'n' })), 'RAIZ_INVALIDA');
  assert.equal(codigo(() => criarBackup({ raiz: path.join(raiz, 'nada'), origem: 'origem', destino: 'n' })), 'RAIZ_INVALIDA');
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'sem-pai/filho' })), 'PAI_INEXISTENTE');
});

test('recusa nomes que parecem dados reais ou segredos', (t) => {
  const { raiz } = ambiente(t);
  for (const nome of ['dados', 'Dados', '.env', '.env.local', 'whatsapp-sessao', 'auth_info_x', 'session-1', 'x.db', 'x.sqlite', 'x.sqlite3', 'x.db-wal', 'k.pem', 'k.key', 'c.pfx', 'node_modules', '.git']) {
    assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: nome })), 'CAMINHO_PROIBIDO', nome);
    assert.equal(codigo(() => criarBackup({ raiz, origem: nome, destino: 'novo' })), 'CAMINHO_PROIBIDO', nome);
    assert.equal(codigo(() => criarBackup({ raiz, origem: `origem/${nome}`, destino: 'novo' })), 'CAMINHO_PROIBIDO', nome);
  }
});

test('recusa origem com arquivo sensível, extra, ausente, subpasta ou sem marcador', (t) => {
  const { raiz, origem } = ambiente(t);
  const tentar = (prep, esperado) => {
    const pasta = fs.mkdtempSync(path.join(raiz, 'o-'));
    for (const n of ARQUIVOS_PERMITIDOS) fs.copyFileSync(path.join(origem, n), path.join(pasta, n));
    prep(pasta);
    const rel = path.basename(pasta);
    assert.equal(codigo(() => criarBackup({ raiz, origem: rel, destino: `d-${rel}` })), esperado);
    assert.equal(fs.existsSync(path.join(raiz, `d-${rel}`)), false, 'nada criado');
  };
  tentar((p) => fs.writeFileSync(path.join(p, '.env'), 'EMAIL_SENHA=x'), 'ARQUIVO_NAO_PERMITIDO');
  tentar((p) => fs.writeFileSync(path.join(p, 'vigia.db'), 'x'), 'ARQUIVO_NAO_PERMITIDO');
  tentar((p) => fs.mkdirSync(path.join(p, 'whatsapp-sessao')), 'ARQUIVO_NAO_PERMITIDO');
  tentar((p) => fs.mkdirSync(path.join(p, 'sub')), 'ARQUIVO_NAO_PERMITIDO');
  tentar((p) => fs.rmSync(path.join(p, 'config-sintetica.txt')), 'ARQUIVO_AUSENTE');
  tentar((p) => fs.writeFileSync(path.join(p, MARCADOR), 'outro texto'), 'SEM_MARCADOR');
  tentar((p) => fs.writeFileSync(path.join(p, 'contatos-sinteticos.json'), 'x'.repeat(1024 * 1024 + 1)), 'ARQUIVO_GRANDE');
});

test('recusa origem e destino sobrepostos', (t) => {
  const { raiz } = ambiente(t);
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'origem/filho' })), 'SOBREPOSTO');
  criarBackup({ raiz, origem: 'origem', destino: 'copia' });
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'copia', destino: 'copia/dentro' })), 'SOBREPOSTO');
});

// junction (Windows, sem privilégio) / link de pasta (demais SOs). Se mesmo isso for negado, pula.
function elo(t, alvo, caminho) {
  try {
    fs.symlinkSync(alvo, caminho, 'junction');
    return true;
  } catch {
    t.skip('não foi possível criar junction/link de pasta neste ambiente');
    return false;
  }
}

test('junction/link de pasta: recusa origem, destino e backup redirecionados', (t) => {
  const { raiz, origem } = ambiente(t);
  if (!elo(t, origem, path.join(raiz, 'elo-origem'))) return;
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'elo-origem', destino: 'x1' })), 'LINK_SIMBOLICO');
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'elo-origem/..', destino: 'x2' })), 'CAMINHO_INVALIDO');
  assert.equal(fs.existsSync(path.join(raiz, 'x1')), false);

  // componente do destino é junction: nada pode ser gravado na pasta apontada
  fs.mkdirSync(path.join(raiz, 'real'));
  assert.ok(elo(t, path.join(raiz, 'real'), path.join(raiz, 'elo-destino')));
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'elo-destino/novo' })), 'LINK_SIMBOLICO');
  assert.deepEqual(fs.readdirSync(path.join(raiz, 'real')), []);

  // backup e restauração por junction
  criarBackup({ raiz, origem: 'origem', destino: 'copia' });
  assert.ok(elo(t, path.join(raiz, 'copia'), path.join(raiz, 'elo-copia')));
  assert.match(verificarBackup({ raiz, backup: 'elo-copia' }).erros[0], /LINK_SIMBOLICO/);
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'elo-copia', destino: 'r1' })), 'LINK_SIMBOLICO');
  assert.equal(codigo(() => restaurarBackup({ raiz, backup: 'copia', destino: 'elo-destino/r2' })), 'LINK_SIMBOLICO');
  assert.deepEqual(fs.readdirSync(path.join(raiz, 'real')), []);
  assert.equal(fs.existsSync(path.join(raiz, 'r1')), false);
});

test('junction/link de pasta na própria raiz é recusada', (t) => {
  const { raiz } = ambiente(t);
  const eloRaiz = path.join(os.tmpdir(), `vigia-bkp-eloraiz-${process.pid}-${Date.now()}`);
  if (!elo(t, raiz, eloRaiz)) return;
  t.after(() => { // remove só o link (nunca recursivo, para não tocar no alvo)
    try { fs.unlinkSync(eloRaiz); } catch { try { fs.rmdirSync(eloRaiz); } catch { /* o ambiente temporário é limpo pelo SO */ } }
  });
  assert.equal(codigo(() => criarBackup({ raiz: eloRaiz, origem: 'origem', destino: 'x' })), 'RAIZ_INVALIDA');
  assert.equal(verificarBackup({ raiz: eloRaiz, backup: 'origem' }).ok, false);
  assert.equal(codigo(() => restaurarBackup({ raiz: eloRaiz, backup: 'origem', destino: 'y' })), 'RAIZ_INVALIDA');
  assert.equal(fs.existsSync(path.join(raiz, 'x')), false);
});

test('link simbólico de ARQUIVO na origem é recusado (pula se o SO negar)', (t) => {
  const { raiz, origem } = ambiente(t);
  const segredo = path.join(raiz, 'segredo-falso.txt');
  fs.writeFileSync(segredo, 'SEGREDO FALSO');
  const alvo = path.join(origem, 'config-sintetica.txt');
  fs.rmSync(alvo);
  try {
    fs.symlinkSync(segredo, alvo, 'file');
  } catch {
    t.skip('o SO negou link simbólico de arquivo (não peço privilégio de administrador)');
    return;
  }
  assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: 'x3' })), 'LINK_SIMBOLICO');
  assert.equal(fs.existsSync(path.join(raiz, 'x3')), false);
});

test('recusa nomes reservados do Windows e nomes curtos 8.3 em qualquer SO', (t) => {
  const { raiz } = ambiente(t);
  for (const nome of ['con', 'CON', 'nul', 'aux', 'prn', 'com1', 'COM9', 'lpt1', 'LPT9', 'con.txt', 'NUL.tar.gz', 'conin$', 'CONOUT$', 'PROGRA~1', 'a~1.txt', 'x\u0001y', 'fim ', 'a|b', 'a?b', 'a*b']) {
    assert.equal(codigo(() => criarBackup({ raiz, origem: 'origem', destino: nome })), 'CAMINHO_INVALIDO', JSON.stringify(nome));
    assert.equal(codigo(() => criarBackup({ raiz, origem: `origem/${nome}`, destino: 'novo' })), 'CAMINHO_INVALIDO', JSON.stringify(nome));
  }
  assert.deepEqual(fs.readdirSync(raiz), ['origem']);
});

test('não altera a origem ao criar backup', (t) => {
  const { raiz, origem, conteudos } = ambiente(t);
  criarBackup({ raiz, origem: 'origem', destino: 'copia' });
  assert.deepEqual(fs.readdirSync(origem).sort(), [...ARQUIVOS_PERMITIDOS].sort());
  for (const [n, c] of Object.entries(conteudos)) assert.equal(fs.readFileSync(path.join(origem, n), 'utf8'), c);
});
