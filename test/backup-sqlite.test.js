// Vigia · Fase 1 · Testes do protótipo de backup SQLite consistente (bancos 100% sintéticos, só em pasta temporária).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ErroBackup } from '../src/backup-verificacao.js';
import {
  ARQ_BACKUP,
  ARQ_RESTAURADO,
  ESQUEMA_SINTETICO,
  LIMITES_PADRAO,
  MARCADOR_DB,
  NOME_MANIFESTO_SQLITE,
  criarBackupSqlite,
  restaurarBackupSqlite,
  verificarBackupSqlite,
} from '../src/backup-sqlite.js';
import { sha256 } from '../src/backup-verificacao.js';

function ambiente(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-sqlite-test-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  return raiz;
}

/** Cria um banco sintético; devolve a conexão ABERTA (quem chama fecha). */
function criarBanco(arq, { wal = false, contatos = 3, mensagens = 5 } = {}) {
  const db = new DatabaseSync(arq);
  if (wal) db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
  db.exec(ESQUEMA_SINTETICO);
  db.prepare('INSERT INTO vigia_sintetico (marcador) VALUES (?)').run(MARCADOR_DB);
  inserir(db, contatos, mensagens);
  return db;
}
function inserir(db, contatos, mensagens, base = 0) {
  const c = db.prepare('INSERT INTO contatos_sinteticos (nome, telefone) VALUES (?, ?)');
  const m = db.prepare('INSERT INTO mensagens_sinteticas (contato_id, texto, ts) VALUES (?, ?, ?)');
  for (let i = 0; i < contatos; i += 1) c.run(`Contato Sintético ${base + i}`, `+000000${base + i}`);
  for (let i = 0; i < mensagens; i += 1) m.run(1, `mensagem fictícia ${base + i} ação`, 1_700_000_000 + base + i);
}
function contar(arq, tabela) {
  const db = new DatabaseSync(arq, { readOnly: true });
  try { return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get().n); } finally { db.close(); }
}
const codigo = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ErroBackup, `esperava ErroBackup, veio ${e?.stack || e}`);
    return e.code;
  }
  return null;
};
const hashArq = (arq) => sha256(fs.readFileSync(arq));
const lista = (pasta) => fs.readdirSync(pasta).sort();

test('ciclo completo (banco comum): cria, verifica e restaura numa pasta nova, sem alterar a origem', (t) => {
  const raiz = ambiente(t);
  const origem = path.join(raiz, 'origem.vsdb');
  criarBanco(origem, { contatos: 4, mensagens: 7 }).close();
  const antes = hashArq(origem);

  const m = criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp1', agora: new Date('2026-01-02T03:04:05Z') });
  assert.equal(m.criadoEm, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(m.tabelas.map((x) => [x.nome, x.linhas]), [['vigia_sintetico', 1], ['contatos_sinteticos', 4], ['mensagens_sinteticas', 7]]);
  assert.deepEqual(lista(path.join(raiz, 'bkp1')), [ARQ_BACKUP, NOME_MANIFESTO_SQLITE].sort());
  assert.equal(m.arquivo.sha256, hashArq(path.join(raiz, 'bkp1', ARQ_BACKUP)));
  assert.equal(hashArq(origem), antes, 'origem intacta');
  assert.deepEqual(lista(raiz), ['bkp1', 'origem.vsdb']);

  const v = verificarBackupSqlite({ raiz, backup: 'bkp1' });
  assert.equal(v.ok, true, v.erros.join());

  restaurarBackupSqlite({ raiz, backup: 'bkp1', destino: 'rest1' });
  assert.deepEqual(lista(path.join(raiz, 'rest1')), [ARQ_RESTAURADO]);
  const rest = path.join(raiz, 'rest1', ARQ_RESTAURADO);
  assert.equal(contar(rest, 'contatos_sinteticos'), 4);
  assert.equal(contar(rest, 'mensagens_sinteticas'), 7);
  const db = new DatabaseSync(rest, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT texto FROM mensagens_sinteticas WHERE id = 1').get().texto, 'mensagem fictícia 0 ação');
    assert.equal(db.prepare('SELECT marcador FROM vigia_sintetico').get().marcador, MARCADOR_DB);
  } finally { db.close(); }
  // a pasta restaurada pode ser, ela mesma, backupada de novo (renomeada para a origem sintética)
  fs.renameSync(rest, path.join(raiz, 'de-novo.vsdb'));
  assert.ok(criarBackupSqlite({ raiz, origem: 'de-novo.vsdb', destino: 'bkp2' }));
});

test('banco em WAL com escritor aberto: backup consistente, só committed, sem copiar -wal/-shm', (t) => {
  const raiz = ambiente(t);
  const origem = path.join(raiz, 'origem.vsdb');
  const db = criarBanco(origem, { wal: true, contatos: 2, mensagens: 3 });
  try {
    inserir(db, 5, 10, 100); // com wal_autocheckpoint=0, estas linhas ficam só no -wal
    assert.ok(fs.existsSync(`${origem}-wal`) && fs.statSync(`${origem}-wal`).size > 0, 'pré-condição: dados no -wal');
    db.exec('BEGIN'); // transação ainda não confirmada: NÃO pode entrar no backup
    inserir(db, 1, 1, 900);

    const m = criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-wal' });
    assert.deepEqual(m.tabelas.map((x) => x.linhas), [1, 7, 13]);
    assert.deepEqual(lista(path.join(raiz, 'bkp-wal')), [ARQ_BACKUP, NOME_MANIFESTO_SQLITE].sort(), 'nenhum -wal/-shm/-journal no backup');
    db.exec('ROLLBACK');

    // Demonstração do risco que o método evita: copiar só o arquivo principal perde o que está no -wal.
    const ingenua = path.join(raiz, 'copia-ingenua.vsdb');
    fs.copyFileSync(origem, ingenua);
    let linhasIngenuas = 0;
    try { linhasIngenuas = contar(ingenua, 'contatos_sinteticos'); } catch { /* sem tabelas: 0 linhas */ }
    assert.ok(linhasIngenuas < 7, `cópia ingênua tinha ${linhasIngenuas} linhas, o backup tem 7`);

    // O backup é um retrato: escritas posteriores na origem não o alteram.
    inserir(db, 2, 2, 500);
    const v = verificarBackupSqlite({ raiz, backup: 'bkp-wal' });
    assert.equal(v.ok, true, v.erros.join());
    assert.deepEqual(v.manifesto.tabelas.map((x) => x.linhas), [1, 7, 13]);

    restaurarBackupSqlite({ raiz, backup: 'bkp-wal', destino: 'rest-wal' });
    assert.equal(contar(path.join(raiz, 'rest-wal', ARQ_RESTAURADO), 'mensagens_sinteticas'), 13);
    assert.deepEqual(lista(path.join(raiz, 'rest-wal')), [ARQ_RESTAURADO]);
  } finally {
    db.close();
  }
});

test('nunca sobrescreve destino existente (backup e restauração)', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp' });
  fs.mkdirSync(path.join(raiz, 'ocupado'));
  fs.writeFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'não mexer');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp' })), 'JA_EXISTE');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'ocupado' })), 'JA_EXISTE');
  assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: 'bkp', destino: 'ocupado' })), 'JA_EXISTE');
  assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: 'bkp', destino: 'origem.vsdb' })), 'JA_EXISTE');
  assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: 'bkp', destino: 'bkp/dentro' })), 'SOBREPOSTO');
  assert.deepEqual(lista(path.join(raiz, 'ocupado')), ['x.txt']);
  assert.equal(fs.readFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'utf8'), 'não mexer');
});

test('recusa banco que não é o esquema sintético, sem gerar nenhuma cópia', (t) => {
  const raiz = ambiente(t);
  const tentar = (nome, preparar, esperado) => {
    const arq = path.join(raiz, `${nome}.vsdb`);
    const db = criarBanco(arq);
    try { preparar(db); } finally { db.close(); }
    assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: `${nome}.vsdb`, destino: `bkp-${nome}` })), esperado, nome);
    assert.equal(fs.existsSync(path.join(raiz, `bkp-${nome}`)), false, `${nome}: nada criado`);
  };
  tentar('tabela-extra', (db) => db.exec('CREATE TABLE mensagens (id INTEGER PRIMARY KEY, texto TEXT)'), 'NAO_SINTETICO');
  tentar('coluna-extra', (db) => db.exec('ALTER TABLE contatos_sinteticos ADD COLUMN email TEXT'), 'NAO_SINTETICO');
  tentar('visao', (db) => db.exec('CREATE VIEW v AS SELECT * FROM contatos_sinteticos'), 'NAO_SINTETICO');
  tentar('gatilho', (db) => db.exec('CREATE TRIGGER g AFTER INSERT ON contatos_sinteticos BEGIN SELECT 1; END'), 'NAO_SINTETICO');
  tentar('indice-extra', (db) => db.exec('CREATE INDEX ix ON contatos_sinteticos (nome)'), 'NAO_SINTETICO');
  tentar('sem-marcador', (db) => db.exec("UPDATE vigia_sintetico SET marcador = 'outro'"), 'SEM_MARCADOR');
  tentar('marcador-duplo', (db) => db.exec("INSERT INTO vigia_sintetico VALUES ('x')"), 'SEM_MARCADOR');

  // "banco real" renomeado: esquema parecido com o de mensagens, sem o esquema sintético
  const real = new DatabaseSync(path.join(raiz, 'real-renomeado.vsdb'));
  try { real.exec('CREATE TABLE mensagens (msg_id TEXT, texto TEXT); INSERT INTO mensagens VALUES (\'a\', \'dado fictício\')'); } finally { real.close(); }
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'real-renomeado.vsdb', destino: 'bkp-real' })), 'NAO_SINTETICO');

  // não é SQLite / vazio
  fs.writeFileSync(path.join(raiz, 'texto.vsdb'), 'isto não é um banco SQLite, mas tem mais de dezesseis bytes');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'texto.vsdb', destino: 'bkp-texto' })), 'SQLITE_INVALIDO');
  fs.writeFileSync(path.join(raiz, 'vazio.vsdb'), '');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'vazio.vsdb', destino: 'bkp-vazio' })), 'SQLITE_INVALIDO');
  for (const n of ['bkp-real', 'bkp-texto', 'bkp-vazio']) assert.equal(fs.existsSync(path.join(raiz, n)), false, n);
});

test('recusa caminhos de banco real: extensão .db/.sqlite, pasta dados/, sessão, arquivo ausente ou pasta', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  fs.mkdirSync(path.join(raiz, 'dados'));
  criarBanco(path.join(raiz, 'dados', 'x.vsdb')).close();
  fs.copyFileSync(path.join(raiz, 'origem.vsdb'), path.join(raiz, 'whatsapp-mensagens.db'));
  fs.copyFileSync(path.join(raiz, 'origem.vsdb'), path.join(raiz, 'a.sqlite'));
  fs.copyFileSync(path.join(raiz, 'origem.vsdb'), path.join(raiz, 'sem-extensao-certa.bin'));
  for (const [origem, esperado] of [
    ['whatsapp-mensagens.db', 'CAMINHO_PROIBIDO'], ['a.sqlite', 'CAMINHO_PROIBIDO'], ['dados/x.vsdb', 'CAMINHO_PROIBIDO'],
    ['sem-extensao-certa.bin', 'CAMINHO_INVALIDO'], ['nao-existe.vsdb', 'NAO_EXISTE'], ['../fora.vsdb', 'CAMINHO_INVALIDO'], ['.', 'CAMINHO_INVALIDO'],
  ]) assert.equal(codigo(() => criarBackupSqlite({ raiz, origem, destino: 'novo' })), esperado, origem);
  fs.mkdirSync(path.join(raiz, 'pasta.vsdb'));
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'pasta.vsdb', destino: 'novo' })), 'CAMINHO_INVALIDO');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'dados' })), 'CAMINHO_PROIBIDO');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'x.db' })), 'CAMINHO_PROIBIDO');
  assert.equal(fs.existsSync(path.join(raiz, 'novo')), false);
});

test('detecta backup adulterado, extra, ausente ou com manifesto inválido', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  const novo = (nome) => { criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: nome }); return path.join(raiz, nome); };
  const erros = (nome) => verificarBackupSqlite({ raiz, backup: nome });
  const lerM = (b) => JSON.parse(fs.readFileSync(path.join(b, NOME_MANIFESTO_SQLITE), 'utf8'));
  const gravarM = (b, m) => fs.writeFileSync(path.join(b, NOME_MANIFESTO_SQLITE), typeof m === 'string' ? m : JSON.stringify(m));
  const atualizarHash = (b) => { // refaz bytes/sha256 do arquivo no manifesto (simula quem altera tudo junto)
    const buf = fs.readFileSync(path.join(b, ARQ_BACKUP));
    const m = lerM(b);
    m.arquivo.bytes = buf.length;
    m.arquivo.sha256 = sha256(buf);
    gravarM(b, m);
  };

  let b = novo('b1');
  fs.appendFileSync(path.join(b, ARQ_BACKUP), Buffer.from([0]));
  assert.match(erros('b1').erros[0], /HASH_DIVERGENTE/);

  b = novo('b2'); // conteúdo lógico mudou e o hash do arquivo foi refeito: o resumo lógico por tabela pega
  const db = new DatabaseSync(path.join(b, ARQ_BACKUP));
  try { db.exec('DELETE FROM mensagens_sinteticas WHERE id = 1'); } finally { db.close(); }
  atualizarHash(b);
  assert.match(erros('b2').erros[0], /HASH_DIVERGENTE.*conteúdo lógico/);

  b = novo('b3'); // arquivo trocado por não-SQLite, com hash refeito
  fs.writeFileSync(path.join(b, ARQ_BACKUP), Buffer.from('não é sqlite, mas tem tamanho suficiente para o cabeçalho'));
  atualizarHash(b);
  assert.match(erros('b3').erros[0], /SQLITE_INVALIDO/);

  b = novo('b4');
  fs.writeFileSync(path.join(b, `${ARQ_BACKUP}-wal`), 'x');
  assert.match(erros('b4').erros[0], /ARQUIVO_NAO_PERMITIDO/);

  b = novo('b5');
  fs.rmSync(path.join(b, NOME_MANIFESTO_SQLITE));
  assert.match(erros('b5').erros[0], /ARQUIVO_AUSENTE/);

  b = novo('b6');
  fs.rmSync(path.join(b, ARQ_BACKUP));
  assert.match(erros('b6').erros[0], /ARQUIVO_AUSENTE/);

  const ref = lerM(novo('ref'));
  const variantes = {
    json: '{não',
    array: '[]',
    formato: { ...ref, formato: 'outro' },
    chaveExtra: { ...ref, extra: 1 },
    semTabelas: { ...ref, tabelas: ref.tabelas.slice(1) },
    ordemTabelas: { ...ref, tabelas: [ref.tabelas[1], ref.tabelas[0], ref.tabelas[2]] },
    nomeArquivo: { ...ref, arquivo: { ...ref.arquivo, nome: '../fora.vsdb' } },
    hashRuim: { ...ref, arquivo: { ...ref.arquivo, sha256: 'XYZ' } },
    linhasNeg: { ...ref, tabelas: [{ ...ref.tabelas[0], linhas: -1 }, ref.tabelas[1], ref.tabelas[2]] },
    versao: { ...ref, versaoSqlite: 5 },
  };
  for (const [nome, v] of Object.entries(variantes)) {
    b = novo(`m-${nome}`);
    gravarM(b, v);
    const r = erros(`m-${nome}`);
    assert.equal(r.ok, false, nome);
    assert.match(r.erros[0], /MANIFESTO_INVALIDO/, nome);
  }

  for (const n of ['b1', 'b2', 'b3']) assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: n, destino: `r-${n}` })) !== null, true, n);
  for (const n of ['b1', 'b2', 'b3']) assert.equal(fs.existsSync(path.join(raiz, `r-${n}`)), false, `${n}: restauração recusada não cria destino`);
  assert.equal(verificarBackupSqlite({ raiz, backup: 'nao-existe' }).ok, false);
});

test('alterar só o conteúdo do banco do backup (sem refazer o manifesto) é detectado', (t) => {
  // Limite documentado: quem refaz arquivo E manifesto (inclusive os resumos por tabela) não é detectado, pois não há assinatura.
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp' });
  const db = new DatabaseSync(path.join(raiz, 'bkp', ARQ_BACKUP));
  try { db.exec("UPDATE mensagens_sinteticas SET texto = 'adulterado' WHERE id = 1"); } finally { db.close(); }
  const v = verificarBackupSqlite({ raiz, backup: 'bkp' });
  assert.equal(v.ok, false);
  assert.match(v.erros[0], /HASH_DIVERGENTE/);
});

test('junction/link de pasta no caminho da origem ou do destino é recusado (pula se o SO negar)', (t) => {
  const raiz = ambiente(t);
  fs.mkdirSync(path.join(raiz, 'real'));
  criarBanco(path.join(raiz, 'real', 'origem.vsdb')).close();
  try {
    fs.symlinkSync(path.join(raiz, 'real'), path.join(raiz, 'elo'), 'junction');
  } catch {
    t.skip('não foi possível criar junction/link de pasta neste ambiente');
    return;
  }
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'elo/origem.vsdb', destino: 'x1' })), 'LINK_SIMBOLICO');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'real/origem.vsdb', destino: 'elo/x2' })), 'LINK_SIMBOLICO');
  assert.deepEqual(lista(path.join(raiz, 'real')), ['origem.vsdb']);
  criarBackupSqlite({ raiz, origem: 'real/origem.vsdb', destino: 'bkp' });
  fs.symlinkSync(path.join(raiz, 'bkp'), path.join(raiz, 'elo-bkp'), 'junction');
  assert.match(verificarBackupSqlite({ raiz, backup: 'elo-bkp' }).erros[0], /LINK_SIMBOLICO/);
  assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: 'elo-bkp', destino: 'r' })), 'LINK_SIMBOLICO');
});

test('link simbólico de ARQUIVO como origem é recusado (pula se o SO negar)', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'alvo.vsdb')).close();
  try {
    fs.symlinkSync(path.join(raiz, 'alvo.vsdb'), path.join(raiz, 'elo.vsdb'), 'file');
  } catch {
    t.skip('o SO negou link simbólico de arquivo (não peço privilégio de administrador)');
    return;
  }
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'elo.vsdb', destino: 'x' })), 'LINK_SIMBOLICO');
  assert.equal(fs.existsSync(path.join(raiz, 'x')), false);
});

test('o protótipo nunca copia arquivos de banco: sem copyFile/cp/rename e só importa o esperado', () => {
  const src = fs.readFileSync(new URL('../src/backup-sqlite.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['node:crypto', 'node:fs', 'node:path', 'node:sqlite', './backup-verificacao.js']);
  assert.doesNotMatch(src, /copyFile|cpSync|\.cp\(|renameSync|createReadStream|process\.env|child_process|fetch\(/);
  assert.match(src, /VACUUM INTO/);
  // auxiliares (-wal/-shm/-journal) só são medidos com lstat: nenhuma linha que usa o sufixo lê, abre ou copia
  const linhasSufixo = src.split('\n').filter((l) => /\bsuf\b/.test(l) && !l.trim().startsWith('//'));
  assert.ok(linhasSufixo.length >= 2);
  for (const l of linhasSufixo) assert.doesNotMatch(l, /readFileSync|openSync|writeFileSync|readSync/, l);
  // o tamanho é conferido ANTES de ler o arquivo para a memória (cópia gerada e backup verificado)
  assert.ok(src.indexOf("lerRegular(copia, 'cópia', lim);") < src.indexOf('fs.readFileSync(copia)'));
  assert.ok(src.indexOf("lerRegular(arq, 'backup', lim);") < src.indexOf('fs.readFileSync(arq)'));
});

// ---------- endurecimento: limites, esquema exato, sidecars, troca de esquema ----------
const V = 'CREATE TABLE vigia_sintetico (marcador TEXT PRIMARY KEY);';
const C = 'CREATE TABLE contatos_sinteticos (id INTEGER PRIMARY KEY, nome TEXT, telefone TEXT);';
const M = 'CREATE TABLE mensagens_sinteticas (id INTEGER PRIMARY KEY, contato_id INTEGER, texto TEXT, ts INTEGER);';
function criarBancoCustom(arq, ddl) {
  const db = new DatabaseSync(arq);
  try {
    db.exec(ddl);
    db.prepare('INSERT INTO vigia_sintetico (marcador) VALUES (?)').run(MARCADOR_DB);
  } finally { db.close(); }
}
function recusado(raiz, nome, esperado, extra = {}) {
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: `${nome}.vsdb`, destino: `bkp-${nome}`, ...extra })), esperado, nome);
  assert.equal(fs.existsSync(path.join(raiz, `bkp-${nome}`)), false, `${nome}: nada criado`);
}

test('esquema exato: PK, tipos declarados, NOT NULL, DEFAULT, ordem, chave estrangeira e WITHOUT ROWID são recusados', (t) => {
  const raiz = ambiente(t);
  const variantes = {
    semPk: [V, C.replace('id INTEGER PRIMARY KEY', 'id INTEGER'), M],
    tipoBlob: [V, C.replace('nome TEXT', 'nome BLOB'), M],
    tipoNumerico: [V, C, M.replace('ts INTEGER', 'ts NUMERIC')],
    notNull: [V, C.replace('nome TEXT', 'nome TEXT NOT NULL'), M],
    padrao: [V, C.replace('telefone TEXT', "telefone TEXT DEFAULT 'x'"), M],
    ordem: [V, 'CREATE TABLE contatos_sinteticos (nome TEXT, id INTEGER PRIMARY KEY, telefone TEXT);', M],
    chaveEstrangeira: [V, C, M.replace('contato_id INTEGER', 'contato_id INTEGER REFERENCES contatos_sinteticos(id)')],
    semRowid: ['CREATE TABLE vigia_sintetico (marcador TEXT PRIMARY KEY) WITHOUT ROWID;', C, M],
    pkNoMarcador: ['CREATE TABLE vigia_sintetico (marcador TEXT);', C, M],
  };
  for (const [nome, ddl] of Object.entries(variantes)) {
    criarBancoCustom(path.join(raiz, `${nome}.vsdb`), ddl.join('\n'));
    recusado(raiz, nome, 'NAO_SINTETICO');
  }
  // o esquema exato continua aceito
  criarBancoCustom(path.join(raiz, 'ok.vsdb'), [V, C, M].join('\n'));
  assert.ok(criarBackupSqlite({ raiz, origem: 'ok.vsdb', destino: 'bkp-ok' }));
});

test('tipos dos valores: BLOB/inteiro/real onde só texto é aceito são recusados; NULL em colunas anuláveis é aceito', (t) => {
  const raiz = ambiente(t);
  const casos = {
    blobNome: ['UPDATE contatos_sinteticos SET nome = x\'0102\' WHERE id = 1', 'NAO_SINTETICO'],
    blobTelefone: ['UPDATE contatos_sinteticos SET telefone = x\'35\' WHERE id = 1', 'NAO_SINTETICO'], // BLOB não sofre coerção: continua BLOB
    textoContatoId: ["UPDATE mensagens_sinteticas SET contato_id = 'abc' WHERE id = 1", 'NAO_SINTETICO'],
    realTs: ['UPDATE mensagens_sinteticas SET ts = 1.5 WHERE id = 1', 'NAO_SINTETICO'],
    blobMensagem: ['UPDATE mensagens_sinteticas SET texto = x\'ff\' WHERE id = 1', 'NAO_SINTETICO'],
    marcadorBlob: ['UPDATE vigia_sintetico SET marcador = x\'00\'', 'SEM_MARCADOR'],
  };
  for (const [nome, [sql, esperado]] of Object.entries(casos)) {
    const db = criarBanco(path.join(raiz, `${nome}.vsdb`));
    try { db.exec(sql); } finally { db.close(); }
    recusado(raiz, nome, esperado);
  }
  const db = criarBanco(path.join(raiz, 'nulos.vsdb'));
  try { db.exec('UPDATE contatos_sinteticos SET nome = NULL, telefone = NULL; UPDATE mensagens_sinteticas SET texto = NULL, ts = NULL, contato_id = NULL'); } finally { db.close(); }
  assert.ok(criarBackupSqlite({ raiz, origem: 'nulos.vsdb', destino: 'bkp-nulos' }));
});

test('afinidade TEXT: número inserido vira texto ao gravar (coerção do SQLite); o guarda valida o tipo ARMAZENADO', (t) => {
  const raiz = ambiente(t);
  const db = criarBanco(path.join(raiz, 'coagido.vsdb'));
  const tipos = (sql) => db.prepare(sql).get();
  try {
    db.exec('UPDATE contatos_sinteticos SET telefone = 5 WHERE id = 1; UPDATE contatos_sinteticos SET telefone = 1.5 WHERE id = 2');
    // pré-condição do contrato: o literal numérico original NÃO sobrevive; o que fica armazenado é TEXT
    assert.deepEqual({ ...tipos('SELECT typeof(telefone) AS t, telefone FROM contatos_sinteticos WHERE id = 1') }, { t: 'text', telefone: '5' });
    assert.deepEqual({ ...tipos('SELECT typeof(telefone) AS t, telefone FROM contatos_sinteticos WHERE id = 2') }, { t: 'text', telefone: '1.5' });
  } finally { db.close(); }
  // já é texto armazenado: aceito (não há como — nem motivo — detectar o literal numérico original)
  const m = criarBackupSqlite({ raiz, origem: 'coagido.vsdb', destino: 'bkp-coagido' });
  assert.equal(m.tabelas[1].linhas, 3);
  restaurarBackupSqlite({ raiz, backup: 'bkp-coagido', destino: 'rest-coagido' });
  const r = new DatabaseSync(path.join(raiz, 'rest-coagido', ARQ_RESTAURADO), { readOnly: true });
  try { assert.equal(r.prepare('SELECT telefone FROM contatos_sinteticos WHERE id = 1').get().telefone, '5'); } finally { r.close(); }

  // BLOB armazenado nunca é coagido e é recusado (telefone e nome); real em coluna INTEGER também
  for (const [nome, sql] of [
    ['blob-telefone', "UPDATE contatos_sinteticos SET telefone = x'0035' WHERE id = 1"],
    ['blob-nome', "UPDATE contatos_sinteticos SET nome = x'00' WHERE id = 1"],
    ['blob-texto', "UPDATE mensagens_sinteticas SET texto = x'' WHERE id = 1"],
    ['blob-contato-id', "UPDATE mensagens_sinteticas SET contato_id = x'01' WHERE id = 1"],
    ['real-ts', 'UPDATE mensagens_sinteticas SET ts = 2.5 WHERE id = 1'],
  ]) {
    const d = criarBanco(path.join(raiz, `${nome}.vsdb`));
    try { d.exec(sql); } finally { d.close(); }
    recusado(raiz, nome, 'NAO_SINTETICO');
  }
  // INTEGER aceita real com valor inteiro (o SQLite converte 2.0 para 2): armazenado é integer
  const ok = criarBanco(path.join(raiz, 'real-inteiro.vsdb'));
  try {
    ok.exec('UPDATE mensagens_sinteticas SET ts = 2.0 WHERE id = 1');
    assert.equal(ok.prepare('SELECT typeof(ts) AS t FROM mensagens_sinteticas WHERE id = 1').get().t, 'integer');
  } finally { ok.close(); }
  assert.ok(criarBackupSqlite({ raiz, origem: 'real-inteiro.vsdb', destino: 'bkp-real-inteiro' }));
});

test('limites: arquivo, linhas e célula acima do limite são recusados antes do VACUUM; limites só podem diminuir', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb'), { contatos: 3, mensagens: 5 }).close();
  const tam = fs.statSync(path.join(raiz, 'origem.vsdb')).size;
  assert.ok(tam > 4096);
  recusado(raiz, 'origem', 'ARQUIVO_GRANDE', { limites: { tamanhoMaxDb: 4096 } });
  recusado(raiz, 'origem', 'LIMITE', { limites: { linhasMax: 2 } });
  recusado(raiz, 'origem', 'LIMITE', { limites: { celulaMax: 5 } });
  assert.ok(criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-ok', limites: { tamanhoMaxDb: tam + 8192, linhasMax: 5, celulaMax: 100 } }), 'linhas no limite exato passam');
  for (const ruim of [{ tamanhoMaxDb: 17 * 1024 * 1024 }, { linhasMax: 10_001 }, { celulaMax: 0 }, { linhasMax: 1.5 }, { linhasMax: '5' }, { desconhecido: 1 }, 'x', null, []]) {
    assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-x', limites: ruim })), 'OPCAO_INVALIDA', JSON.stringify(ruim));
    assert.equal(codigo(() => restaurarBackupSqlite({ raiz, backup: 'bkp-ok', destino: 'r-x', limites: ruim })), 'OPCAO_INVALIDA', JSON.stringify(ruim));
  }
  assert.equal(fs.existsSync(path.join(raiz, 'bkp-x')) || fs.existsSync(path.join(raiz, 'r-x')), false);
});

test('limites: objeto simples com campos próprios conhecidos; herdados, especiais, getters e símbolos são recusados', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  const getter = Object.defineProperty({}, 'linhasMax', { get: () => 5, enumerable: true });
  const oculto = Object.defineProperty({}, 'linhasMax', { value: 5, enumerable: false });
  class Limites { constructor() { this.linhasMax = 5; } }
  const ruins = {
    prototype: { prototype: 1 },
    toString: { toString: 1 },
    constructor: { constructor: 1 },
    hasOwnProperty: { hasOwnProperty: 1 },
    protoJson: JSON.parse('{"__proto__": {"linhasMax": 5}}'),
    protoJsonNumero: JSON.parse('{"__proto__": 5}'),
    herdado: Object.create({ linhasMax: 5 }),
    herdadoComPropria: Object.assign(Object.create({ celulaMax: 5 }), { linhasMax: 5 }),
    instanciaDeClasse: new Limites(),
    simbolo: { linhasMax: 5, [Symbol('x')]: 1 },
    getter,
    naoEnumeravel: oculto,
    desconhecidoJuntoComValido: { linhasMax: 5, outro: 1 },
    maiusculas: { LinhasMax: 5 },
    valorFuncao: { linhasMax: () => 5 },
    valorBigint: { linhasMax: 5n },
    valorNaN: { linhasMax: NaN },
    valorInfinito: { tamanhoMaxDb: Infinity },
    mapa: new Map([['linhasMax', 5]]),
    funcao: Object.assign(() => 5, { linhasMax: 5 }),
  };
  for (const [nome, limites] of Object.entries(ruins)) {
    assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: `bkp-${nome}`, limites })), 'OPCAO_INVALIDA', nome);
    assert.equal(fs.existsSync(path.join(raiz, `bkp-${nome}`)), false, `${nome}: nada criado`);
  }
  assert.match(verificarBackupSqlite({ raiz, backup: 'qualquer', limites: { toString: 1 } }).erros[0], /OPCAO_INVALIDA/);
  // aceitos: objeto simples, sem protótipo, vazio, e valores nos tetos exatos (nunca acima)
  const semProto = Object.assign(Object.create(null), { linhasMax: 10_000, celulaMax: 10_000 });
  assert.ok(criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-sem-proto', limites: semProto }));
  assert.ok(criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-vazio', limites: {} }));
  assert.ok(criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-teto', limites: { tamanhoMaxDb: 16 * 1024 * 1024, totalOrigemMax: 32 * 1024 * 1024, linhasMax: 10_000, celulaMax: 10_000 } }));
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-acima', limites: { totalOrigemMax: 32 * 1024 * 1024 + 1 } })), 'OPCAO_INVALIDA');
  // o objeto passado não é alterado e os tetos padrão não mudam
  const entrada = { linhasMax: 7 };
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp-entrada', limites: entrada });
  assert.deepEqual(entrada, { linhasMax: 7 });
  assert.equal(LIMITES_PADRAO.linhasMax, 10_000);
  assert.ok(Object.isFrozen(LIMITES_PADRAO));
});

test('célula grande é recusada antes de copiar (texto acima do limite)', (t) => {
  const raiz = ambiente(t);
  const db = criarBanco(path.join(raiz, 'grande.vsdb'));
  try { db.prepare('UPDATE mensagens_sinteticas SET texto = ? WHERE id = 1').run('x'.repeat(10_001)); } finally { db.close(); }
  recusado(raiz, 'grande', 'LIMITE');
  const db2 = criarBanco(path.join(raiz, 'limite-exato.vsdb'));
  try { db2.prepare('UPDATE mensagens_sinteticas SET texto = ? WHERE id = 1').run('x'.repeat(10_000)); } finally { db2.close(); }
  assert.ok(criarBackupSqlite({ raiz, origem: 'limite-exato.vsdb', destino: 'bkp-ok' }));
});

test('verificação respeita limites menores e confere o tamanho do arquivo antes de lê-lo', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bkp' });
  assert.match(verificarBackupSqlite({ raiz, backup: 'bkp', limites: { tamanhoMaxDb: 100 } }).erros[0], /MANIFESTO_INVALIDO/);
  assert.match(verificarBackupSqlite({ raiz, backup: 'bkp', limites: { linhasMax: 1 } }).erros[0], /MANIFESTO_INVALIDO/);
  assert.equal(verificarBackupSqlite({ raiz, backup: 'bkp' }).ok, true);
  // manifesto "mente" sobre o tamanho (10 bytes) e o arquivo real passa do limite: recusa por tamanho, sem hash/leitura
  const mf = path.join(raiz, 'bkp', NOME_MANIFESTO_SQLITE);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.arquivo.bytes = 10;
  fs.writeFileSync(mf, JSON.stringify(m));
  assert.match(verificarBackupSqlite({ raiz, backup: 'bkp', limites: { tamanhoMaxDb: 1000 } }).erros[0], /ARQUIVO_GRANDE/);
  assert.match(verificarBackupSqlite({ raiz, backup: 'bkp' }).erros[0], /HASH_DIVERGENTE/);
});

test('auxiliares da origem: pasta no lugar de -wal/-shm/-journal e tamanho total acima do limite são recusados', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  const principal = path.join(raiz, 'origem.vsdb');
  const tam = fs.statSync(principal).size;
  for (const suf of ['-wal', '-shm', '-journal']) {
    fs.mkdirSync(`${principal}${suf}`);
    recusado(raiz, 'origem', 'ARQUIVO_INVALIDO');
    fs.rmdirSync(`${principal}${suf}`);
  }
  fs.writeFileSync(`${principal}-wal`, Buffer.alloc(1000));
  recusado(raiz, 'origem', 'ARQUIVO_GRANDE', { limites: { totalOrigemMax: tam + 500 } });
  fs.writeFileSync(`${principal}-shm`, Buffer.alloc(1000));
  recusado(raiz, 'origem', 'ARQUIVO_GRANDE', { limites: { totalOrigemMax: tam + 1500 } }); // 1000 + 1000 + principal
  assert.equal(fs.readFileSync(`${principal}-wal`).length, 1000, 'auxiliar não foi tocado');
});

test('auxiliar da origem que é link simbólico de arquivo é recusado (pula se o SO negar)', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  fs.writeFileSync(path.join(raiz, 'alvo-falso.bin'), 'x');
  try {
    fs.symlinkSync(path.join(raiz, 'alvo-falso.bin'), path.join(raiz, 'origem.vsdb-wal'), 'file');
  } catch {
    t.skip('o SO negou link simbólico de arquivo (não peço privilégio de administrador)');
    return;
  }
  recusado(raiz, 'origem', 'LINK_SIMBOLICO');
});

test('esquema que muda entre a checagem e o VACUUM (ou durante ele) é recusado e a pasta criada é removida', (t) => {
  const raiz = ambiente(t);
  const origem = path.join(raiz, 'origem.vsdb');
  criarBanco(origem).close();
  const intruso = () => {
    const w = new DatabaseSync(origem);
    try { w.exec('CREATE TABLE intruso (segredo TEXT)'); } finally { w.close(); }
  };
  const antes = criarBackupSqlite; // mesma função; só para clareza dos cenários
  // 1) mudou antes do VACUUM: nada é copiado (pasta nem chega a ser criada)
  assert.equal(codigo(() => antes({ raiz, origem: 'origem.vsdb', destino: 'bkp-a', gancho: (e) => { if (e === 'antes-da-rechecagem') intruso(); } })), 'SCHEMA_MUDOU');
  assert.equal(fs.existsSync(path.join(raiz, 'bkp-a')), false);
  // o banco agora tem a tabela intrusa: continua recusado por esquema (e não gera cópia)
  assert.equal(codigo(() => antes({ raiz, origem: 'origem.vsdb', destino: 'bkp-b' })), 'NAO_SINTETICO');
  assert.equal(fs.existsSync(path.join(raiz, 'bkp-b')), false);

  // 2) mudou durante/depois do VACUUM: cópia descartada
  const origem2 = path.join(raiz, 'origem2.vsdb');
  criarBanco(origem2).close();
  const intruso2 = () => {
    const w = new DatabaseSync(origem2);
    try { w.exec('CREATE TABLE intruso (segredo TEXT)'); } finally { w.close(); }
  };
  assert.equal(codigo(() => antes({ raiz, origem: 'origem2.vsdb', destino: 'bkp-c', gancho: (e) => { if (e === 'depois-do-vacuum') intruso2(); } })), 'SCHEMA_MUDOU');
  assert.equal(fs.existsSync(path.join(raiz, 'bkp-c')), false, 'cópia descartada');
});

test('pasta de destino pré-existente (inclusive criada numa corrida) nunca é apagada pela falha', (t) => {
  const raiz = ambiente(t);
  criarBanco(path.join(raiz, 'origem.vsdb')).close();
  fs.mkdirSync(path.join(raiz, 'ocupado'));
  fs.writeFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'não mexer');
  assert.equal(codigo(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'ocupado' })), 'JA_EXISTE');
  // corrida simulada: a pasta aparece depois da resolução e antes do mkdir (gancho) — não pode ser removida na falha
  assert.equal(codigo(() => criarBackupSqlite({
    raiz, origem: 'origem.vsdb', destino: 'corrida',
    gancho: (e) => { if (e === 'antes-da-rechecagem') { fs.mkdirSync(path.join(raiz, 'corrida')); fs.writeFileSync(path.join(raiz, 'corrida', 'y.txt'), 'meu'); } },
  })), 'JA_EXISTE');
  assert.equal(fs.readFileSync(path.join(raiz, 'ocupado', 'x.txt'), 'utf8'), 'não mexer');
  assert.equal(fs.readFileSync(path.join(raiz, 'corrida', 'y.txt'), 'utf8'), 'meu', 'pasta que não foi criada por nós permanece');
});
