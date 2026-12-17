// Vigia · Fase 1 · PROTÓTIPO de backup consistente de SQLite — SOMENTE para bancos SINTÉTICOS de teste.
//
// Método: `VACUUM INTO 'arquivo-novo'` (SQL do próprio SQLite, disponível no `node:sqlite` já usado pelo projeto).
// Gera, a partir de uma leitura consistente (snapshot) do banco, UM arquivo novo, completo e sem -wal/-shm.
// NUNCA duplicamos o .db, -wal ou -shm como arquivos comuns (isso, num banco em uso, pode dar cópia inconsistente).
// Os arquivos auxiliares (-wal/-shm/-journal) da origem só são MEDIDOS com lstat (nunca lidos nem copiados por nós):
// quem os lê é o próprio SQLite, ao abrir o banco em modo somente leitura.
//
// Escopo (deliberadamente estreito; ver README):
//  - Só aceita um banco com o esquema sintético EXATO: 3 tabelas, colunas/tipos declarados/chave primária/NOT NULL/DEFAULT
//    idênticos, sem chave estrangeira, sem coluna gerada, sem WITHOUT ROWID, sem view/trigger/índice extra, valores com o
//    tipo esperado (typeof) e a linha-marcador `MARCADOR_DB`. Qualquer divergência = recusa (NAO_SINTETICO).
//    Extensão obrigatória `.vsdb` (nomes .db/.sqlite já são bloqueados pelo validador de caminhos).
//    NÃO verificamos expressões CHECK nem o texto do DDL (não alteram o que é lido); só a estrutura acima.
//    O `typeof` conferido é o tipo ARMAZENADO. Colunas TEXT têm afinidade TEXT: número inserido (5, 1.5) é convertido
//    pelo SQLite para texto ('5', '1.5') ao gravar, então esse literal numérico original NÃO é detectável depois (e
//    não é perigoso: já é texto). BLOB armazenado em coluna TEXT/INTEGER não sofre conversão e é recusado.
//    Colunas INTEGER: texto não numérico ('abc') e real não inteiro (1.5) ficam como estão e são recusados.
//  - Limites (mais baixos podem ser passados em `limites`; nunca mais altos): arquivo principal, tamanho TOTAL
//    principal+auxiliares, linhas por tabela, bytes por célula. Conferidos ANTES do VACUUM (origem) e DEPOIS (cópia).
//    O tamanho da cópia é conferido (lstat) ANTES de lê-la para a memória.
//  - Mesmos limites de caminho do backup de arquivos: relativo à `raiz`, sem link/junction, nomes reservados recusados,
//    NUNCA sobrescreve (destino precisa não existir). Sem agendamento, sem chamada pelo Vigia, sem banco vivo.
//  - Verificação: SHA-256 do arquivo + PRAGMA integrity_check + esquema exato + resumo lógico (hash das linhas por tabela).
//  - Restauração só para um caminho NOVO, também via VACUUM INTO a partir do backup já verificado, e reverificada.
// Esquema mudando entre a checagem e o VACUUM: a origem é aberta UMA vez (somente leitura); lemos `PRAGMA schema_version`
// após a checagem, de novo imediatamente antes do VACUUM INTO e de novo depois. Se mudou, recusa e remove a pasta criada
// (SCHEMA_MUDOU). Isso REDUZ a janela mas NÃO a elimina: o VACUUM INTO e as checagens são instruções separadas (VACUUM não
// roda dentro de transação), então uma troca de esquema exatamente entre a releitura e o VACUUM só é pega DEPOIS, pela
// releitura posterior e pela revalidação da cópia (que fica momentaneamente dentro da pasta de backup, e é apagada).
// Limites conhecidos: ver README (TOCTOU entre hash e abertura; hash sem autenticação; protótipo não testado contra
// banco em produção; `VACUUM INTO` exige SQLite >= 3.27, que o Node >= 22.13 embute, mas só os testes confirmam no seu Node).
// Isto NÃO protege contra um usuário malicioso com escrita na raiz ou no banco; é proteção contra erro e contra engano.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ErroBackup, dentroDe, resolver, sha256 } from './backup-verificacao.js';

export const FORMATO_SQLITE = 'vigia-backup-sqlite-sintetico-v1';
export const MARCADOR_DB = 'VIGIA-SQLITE-SINTETICO-v1';
export const EXTENSAO = '.vsdb';
export const ARQ_BACKUP = `copia${EXTENSAO}`;
export const ARQ_RESTAURADO = `restaurado${EXTENSAO}`;
export const NOME_MANIFESTO_SQLITE = 'manifest.json';
export const TAMANHO_MAX_DB = 16 * 1024 * 1024;
export const TOTAL_ORIGEM_MAX = 32 * 1024 * 1024; // principal + -wal + -shm + -journal
export const LINHAS_MAX = 10_000;
export const CELULA_MAX = 10_000; // bytes por célula de texto
export const LIMITES_PADRAO = Object.freeze({ tamanhoMaxDb: TAMANHO_MAX_DB, totalOrigemMax: TOTAL_ORIGEM_MAX, linhasMax: LINHAS_MAX, celulaMax: CELULA_MAX });
const TAMANHO_MAX_MANIFESTO = 64 * 1024;
const SUFIXOS_AUXILIARES =Object.freeze(['-wal', '-shm', '-journal']);

const INT = ['integer'];
const INT_OU_NULO = ['integer', 'null'];
const TEXTO_OU_NULO = ['text', 'null'];
const TABELAS = Object.freeze([
  { nome: 'vigia_sintetico', colunas: [{ nome: 'marcador', tipo: 'TEXT', pk: 1, aceita: ['text'], texto: true, max: 100 }] },
  {
    nome: 'contatos_sinteticos',
    colunas: [
      { nome: 'id', tipo: 'INTEGER', pk: 1, aceita: INT },
      { nome: 'nome', tipo: 'TEXT', pk: 0, aceita: TEXTO_OU_NULO, texto: true },
      { nome: 'telefone', tipo: 'TEXT', pk: 0, aceita: TEXTO_OU_NULO, texto: true },
    ],
  },
  {
    nome: 'mensagens_sinteticas',
    colunas: [
      { nome: 'id', tipo: 'INTEGER', pk: 1, aceita: INT },
      { nome: 'contato_id', tipo: 'INTEGER', pk: 0, aceita: INT_OU_NULO },
      { nome: 'texto', tipo: 'TEXT', pk: 0, aceita: TEXTO_OU_NULO, texto: true },
      { nome: 'ts', tipo: 'INTEGER', pk: 0, aceita: INT_OU_NULO },
    ],
  },
]);
/** Esquema que bancos sintéticos de teste devem ter (os testes usam este mesmo SQL). */
export const ESQUEMA_SINTETICO = `
CREATE TABLE vigia_sintetico (marcador TEXT PRIMARY KEY);
CREATE TABLE contatos_sinteticos (id INTEGER PRIMARY KEY, nome TEXT, telefone TEXT);
CREATE TABLE mensagens_sinteticas (id INTEGER PRIMARY KEY, contato_id INTEGER, texto TEXT, ts INTEGER);
`;
const CABECALHO = Buffer.from('SQLite format 3\0', 'latin1');
const HEX64 = /^[0-9a-f]{64}$/;

const erro = (codigo, msg) => new ErroBackup(codigo, msg);

/** Limites efetivos: padrão, ou valores MENORES informados pelo chamador. Nunca aceita aumentar. */
function limitesEfetivos(entrada) {
  if (entrada === undefined) return LIMITES_PADRAO;
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) throw erro('OPCAO_INVALIDA', 'limites: objeto esperado');
  const proto = Object.getPrototypeOf(entrada);
  if (proto !== Object.prototype && proto !== null) throw erro('OPCAO_INVALIDA', 'limites: objeto simples esperado');
  const lim = { ...LIMITES_PADRAO };
  for (const k of Reflect.ownKeys(entrada)) { // próprias, inclusive não enumeráveis e símbolos: nada passa despercebido
    const d = Object.getOwnPropertyDescriptor(entrada, k);
    if (typeof k !== 'string' || !Object.hasOwn(LIMITES_PADRAO, k)) throw erro('OPCAO_INVALIDA', 'limites: campo desconhecido');
    if (!d.enumerable || !('value' in d)) throw erro('OPCAO_INVALIDA', `limites.${k}: valor simples esperado`); // sem getters
    const v = d.value;
    if (!Number.isSafeInteger(v) || v < 1 || v > LIMITES_PADRAO[k]) throw erro('OPCAO_INVALIDA', `limites.${k}: inteiro de 1 até ${LIMITES_PADRAO[k]}`);
    lim[k] = v;
  }
  return Object.freeze(lim);
}

/** Abre, executa e SEMPRE fecha. Erros do SQLite viram ErroBackup curto. */
function comBanco(abs, { somenteLeitura = true } = {}, fn) {
  let db;
  try {
    db = somenteLeitura ? new DatabaseSync(abs, { readOnly: true }) : new DatabaseSync(abs);
    return fn(db);
  } catch (e) {
    if (e instanceof ErroBackup) throw e;
    throw erro('SQLITE_INVALIDO', `falha ao usar o SQLite (${e.code || e.errstr || e.message})`);
  } finally {
    try { db?.close(); } catch { /* já fechado */ }
  }
}

function cabecalhoOk(bufOuCaminho) {
  let ini;
  if (Buffer.isBuffer(bufOuCaminho)) ini = bufOuCaminho.subarray(0, 16);
  else {
    const fd = fs.openSync(bufOuCaminho, 'r');
    try {
      ini = Buffer.alloc(16);
      fs.readSync(fd, ini, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
  }
  return ini.length === 16 && ini.equals(CABECALHO);
}

function integridade(db, papel) {
  const linhas = db.prepare('PRAGMA integrity_check').all();
  if (linhas.length !== 1 || Object.values(linhas[0])[0] !== 'ok') throw erro('INTEGRIDADE', `${papel}: PRAGMA integrity_check não retornou "ok"`);
}

const schemaVersion = (db) => Number(db.prepare('PRAGMA schema_version').get().schema_version);

/** Esquema exato; com `completo`, também marcador, número de linhas, tipos e tamanho das células. */
function validarSintetico(db, papel, { completo, lim }) {
  const mestre = db.prepare('SELECT type, name FROM sqlite_master').all();
  const vistas = new Set();
  for (const { type, name } of mestre) {
    if (type === 'table' && TABELAS.some((t) => t.nome === name)) vistas.add(name);
    else if (type === 'index' && typeof name === 'string' && name.startsWith('sqlite_autoindex_')) continue;
    else throw erro('NAO_SINTETICO', `${papel}: objeto "${String(name).slice(0, 40)}" (${type}) não faz parte do esquema sintético`);
  }
  if (vistas.size !== TABELAS.length) throw erro('NAO_SINTETICO', `${papel}: faltam tabelas do esquema sintético`);
  for (const t of TABELAS) {
    const info = db.prepare(`PRAGMA table_xinfo(${t.nome})`).all();
    const ruim = info.length !== t.colunas.length || info.some((c, i) => {
      const e = t.colunas[i];
      return c.name !== e.nome || c.type !== e.tipo || Number(c.notnull) !== 0 || c.dflt_value !== null || Number(c.pk) !== e.pk || Number(c.hidden) !== 0;
    });
    if (ruim) throw erro('NAO_SINTETICO', `${papel}: estrutura de ${t.nome} difere do esquema sintético (colunas, tipos, chave, NOT NULL ou DEFAULT)`);
    if (db.prepare(`PRAGMA foreign_key_list(${t.nome})`).all().length) throw erro('NAO_SINTETICO', `${papel}: ${t.nome} tem chave estrangeira`);
    try {
      db.prepare(`SELECT rowid FROM ${t.nome} LIMIT 0`);
    } catch {
      throw erro('NAO_SINTETICO', `${papel}: ${t.nome} não é uma tabela com rowid (WITHOUT ROWID não é aceito)`);
    }
  }
  const marcas = db.prepare('SELECT marcador FROM vigia_sintetico').all();
  if (marcas.length !== 1 || marcas[0].marcador !== MARCADOR_DB) throw erro('SEM_MARCADOR', `${papel}: marcador de banco sintético ausente ou diferente`);
  if (!completo) return;
  for (const t of TABELAS) {
    const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t.nome}`).get().n);
    if (n > lim.linhasMax) throw erro('LIMITE', `${papel}: ${t.nome} passa de ${lim.linhasMax} linhas`);
  }
  for (const t of TABELAS) {
    for (const c of t.colunas) {
      const tipos = c.aceita.map((x) => `'${x}'`).join(',');
      const fora = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t.nome} WHERE typeof(${c.nome}) NOT IN (${tipos})`).get().n);
      if (fora) throw erro('NAO_SINTETICO', `${papel}: ${t.nome}.${c.nome} tem valor de tipo inesperado`);
      if (c.texto) {
        const max = c.max ?? lim.celulaMax; // o marcador tem teto próprio fixo; as demais células usam o limite (padrão ou menor)
        const grandes = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t.nome} WHERE length(CAST(${c.nome} AS BLOB)) > ?`).get(max).n);
        if (grandes) throw erro('LIMITE', `${papel}: ${t.nome}.${c.nome} tem célula acima de ${max} bytes`);
      }
    }
  }
}

/** Hash lógico por tabela, na ordem do rowid: independe do layout de bytes do arquivo. */
function resumoLogico(db) {
  return TABELAS.map((t) => {
    const h = crypto.createHash('sha256');
    const linhas = db.prepare(`SELECT * FROM ${t.nome} ORDER BY rowid`).all();
    for (const l of linhas) h.update(`${JSON.stringify(Object.values(l))}\n`);
    return { nome: t.nome, linhas: linhas.length, sha256: h.digest('hex') };
  });
}

function vacuumInto(db, destinoAbs) {
  db.exec(`VACUUM INTO '${destinoAbs.replace(/'/g, "''")}'`); // caminho já validado; aspas dobradas por segurança
}

/** Deixa o arquivo copiado em modo de journal comum (sem -wal/-shm) e confere que não sobrou nada além do esperado. */
function fixarSemWal(arquivo, nomeEsperado) {
  comBanco(arquivo, { somenteLeitura: false }, (db) => { db.exec('PRAGMA journal_mode=DELETE'); });
  const nomes = fs.readdirSync(path.dirname(arquivo));
  if (SUFIXOS_AUXILIARES.some((s) => nomes.includes(`${nomeEsperado}${s}`))) {
    throw erro('ARQUIVO_NAO_PERMITIDO', 'sobraram arquivos auxiliares do SQLite ao lado da cópia');
  }
}

function lerRegular(arq, papel, lim) {
  let st;
  try { st = fs.lstatSync(arq); } catch { throw erro('ARQUIVO_AUSENTE', `${papel}: arquivo ausente`); }
  if (st.isSymbolicLink()) throw erro('LINK_SIMBOLICO', `${papel}: link simbólico recusado`);
  if (!st.isFile()) throw erro('ARQUIVO_INVALIDO', `${papel}: não é arquivo regular`);
  if (st.size > lim.tamanhoMaxDb) throw erro('ARQUIVO_GRANDE', `${papel}: passa de ${lim.tamanhoMaxDb} bytes`);
  return st;
}

/**
 * Mede a origem SEM ler os auxiliares: principal regular dentro do limite e, somando -wal/-shm/-journal (se existirem),
 * total dentro do limite. Auxiliar que seja link simbólico ou não seja arquivo regular = recusa.
 */
function medirOrigem(o, lim) {
  let total = lerRegular(o, 'origem', lim).size;
  for (const suf of SUFIXOS_AUXILIARES) {
    let st;
    try {
      st = fs.lstatSync(o + suf);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw erro('ERRO_FS', `origem${suf}: ${e.code || e.message}`);
    }
    if (st.isSymbolicLink()) throw erro('LINK_SIMBOLICO', `origem${suf}: link simbólico recusado`);
    if (!st.isFile()) throw erro('ARQUIVO_INVALIDO', `origem${suf}: não é arquivo regular`);
    total += st.size;
  }
  if (total > lim.totalOrigemMax) throw erro('ARQUIVO_GRANDE', `origem: tamanho total com auxiliares passa de ${lim.totalOrigemMax} bytes`);
}

function validarManifesto(texto, lim) {
  let m;
  try { m = JSON.parse(texto); } catch { throw erro('MANIFESTO_INVALIDO', 'manifesto não é JSON válido'); }
  const ruim = (msg) => erro('MANIFESTO_INVALIDO', `manifesto: ${msg}`);
  const chaves = (o, esperado) => JSON.stringify(Object.keys(o).sort()) === JSON.stringify(esperado);
  if (!m || typeof m !== 'object' || Array.isArray(m) || !chaves(m, ['arquivo', 'criadoEm', 'formato', 'tabelas', 'versaoSqlite'])) throw ruim('chaves inesperadas');
  if (m.formato !== FORMATO_SQLITE) throw ruim('formato/versão desconhecido');
  if (typeof m.criadoEm !== 'string' || Number.isNaN(Date.parse(m.criadoEm))) throw ruim('criadoEm inválido');
  if (typeof m.versaoSqlite !== 'string' || m.versaoSqlite.length > 32) throw ruim('versaoSqlite inválida');
  const a = m.arquivo;
  if (!a || typeof a !== 'object' || !chaves(a, ['bytes', 'nome', 'sha256'])) throw ruim('arquivo inválido');
  if (a.nome !== ARQ_BACKUP || !Number.isInteger(a.bytes) || a.bytes < 0 || a.bytes > lim.tamanhoMaxDb || !HEX64.test(a.sha256 ?? '')) throw ruim('dados do arquivo inválidos');
  if (!Array.isArray(m.tabelas) || m.tabelas.length !== TABELAS.length) throw ruim('lista de tabelas inesperada');
  m.tabelas.forEach((t, i) => {
    if (!t || typeof t !== 'object' || !chaves(t, ['linhas', 'nome', 'sha256']) || t.nome !== TABELAS[i].nome
      || !Number.isInteger(t.linhas) || t.linhas < 0 || t.linhas > lim.linhasMax || !HEX64.test(t.sha256 ?? '')) throw ruim(`tabela inválida (#${i})`);
  });
  return m;
}

function igualResumo(a, b) {
  return JSON.stringify(a.map(({ nome, linhas, sha256: h }) => [nome, linhas, h])) === JSON.stringify(b.map(({ nome, linhas, sha256: h }) => [nome, linhas, h]));
}

/** Confere o backup inteiro. Lança ErroBackup; devolve o manifesto se tudo bate. */
function carregarVerificado(raiz, backup, lim) {
  const b = resolver(raiz, backup, 'backup', true);
  const nomes = fs.readdirSync(b).sort();
  for (const n of nomes) if (n !== ARQ_BACKUP && n !== NOME_MANIFESTO_SQLITE) throw erro('ARQUIVO_NAO_PERMITIDO', `backup: "${n.slice(0, 40)}" fora da lista permitida`);
  for (const n of [ARQ_BACKUP, NOME_MANIFESTO_SQLITE]) if (!nomes.includes(n)) throw erro('ARQUIVO_AUSENTE', `backup: falta ${n}`);
  lerRegular(path.join(b, NOME_MANIFESTO_SQLITE), 'manifesto', { tamanhoMaxDb: TAMANHO_MAX_MANIFESTO }); // teto próprio, não o do banco
  const manifesto = validarManifesto(fs.readFileSync(path.join(b, NOME_MANIFESTO_SQLITE), 'utf8'), lim);
  const arq = path.join(b, ARQ_BACKUP);
  lerRegular(arq, 'backup', lim); // tamanho conferido ANTES de ler para a memória
  const buf = fs.readFileSync(arq);
  if (buf.length !== manifesto.arquivo.bytes || sha256(buf) !== manifesto.arquivo.sha256) throw erro('HASH_DIVERGENTE', 'backup corrompido ou alterado: arquivo difere do manifesto');
  if (!cabecalhoOk(buf)) throw erro('SQLITE_INVALIDO', 'backup: cabeçalho não é de um banco SQLite');
  comBanco(arq, { somenteLeitura: true }, (db) => {
    integridade(db, 'backup');
    validarSintetico(db, 'backup', { completo: true, lim });
    if (!igualResumo(resumoLogico(db), manifesto.tabelas)) throw erro('HASH_DIVERGENTE', 'backup: conteúdo lógico difere do manifesto');
  });
  return manifesto;
}

function criarPastaNova(d) {
  try {
    fs.mkdirSync(d); // sem recursive: falha se já existir
  } catch (e) {
    throw erro(e.code === 'EEXIST' ? 'JA_EXISTE' : 'ERRO_FS', `destino: não consegui criar a pasta (${e.code || e.message})`);
  }
}

/**
 * Cria backup consistente do banco sintético `origem` (arquivo .vsdb) na pasta nova `destino`. Devolve o manifesto.
 * `limites` (opcional) só pode ser MAIS RESTRITIVO que LIMITES_PADRAO. `gancho` é ponto de injeção só para testes.
 */
export function criarBackupSqlite({ raiz, origem, destino, agora = new Date(), limites, gancho } = {}) {
  const lim = limitesEfetivos(limites);
  const o = resolver(raiz, origem, 'origem', true, 'arquivo');
  if (!String(origem).toLowerCase().endsWith(EXTENSAO)) throw erro('CAMINHO_INVALIDO', `origem: extensão ${EXTENSAO} obrigatória`);
  const d = resolver(raiz, destino, 'destino', false);
  medirOrigem(o, lim);
  if (!cabecalhoOk(o)) throw erro('SQLITE_INVALIDO', 'origem: cabeçalho não é de um banco SQLite');
  const copia = path.join(d, ARQ_BACKUP);
  let pastaCriada = false;
  try {
    // Uma única conexão somente leitura: checagem completa → releitura do schema_version → VACUUM INTO → releitura.
    const versaoSqlite = comBanco(o, { somenteLeitura: true }, (db) => {
      validarSintetico(db, 'origem', { completo: true, lim }); // esquema exato + limites ANTES de copiar qualquer coisa
      const sv = schemaVersion(db);
      const versao = String(db.prepare('SELECT sqlite_version() AS v').get().v).slice(0, 32);
      gancho?.('antes-da-rechecagem');
      if (schemaVersion(db) !== sv) throw erro('SCHEMA_MUDOU', 'origem: o esquema mudou antes do VACUUM; nada foi copiado');
      criarPastaNova(d);
      pastaCriada = true;
      vacuumInto(db, copia); // snapshot consistente (inclui o que está no -wal), arquivo novo
      gancho?.('depois-do-vacuum');
      if (schemaVersion(db) !== sv) throw erro('SCHEMA_MUDOU', 'origem: o esquema mudou durante o VACUUM; cópia descartada');
      return versao;
    });
    lerRegular(copia, 'cópia', lim); // tamanho da cópia ANTES de qualquer leitura/abertura adicional
    fixarSemWal(copia, ARQ_BACKUP);
    const tabelas = comBanco(copia, { somenteLeitura: true }, (db) => {
      integridade(db, 'cópia');
      validarSintetico(db, 'cópia', { completo: true, lim }); // esquema exato + limites DEPOIS do snapshot
      return resumoLogico(db);
    });
    const tamanhoFinal = lerRegular(copia, 'cópia', lim).size; // confere de novo imediatamente antes de ler para a memória
    const buf = fs.readFileSync(copia);
    if (buf.length !== tamanhoFinal) throw erro('HASH_DIVERGENTE', 'cópia mudou de tamanho durante a leitura');
    const manifesto = {
      formato: FORMATO_SQLITE,
      criadoEm: agora.toISOString(),
      versaoSqlite,
      arquivo: { nome: ARQ_BACKUP, bytes: buf.length, sha256: sha256(buf) },
      tabelas,
    };
    fs.writeFileSync(path.join(d, NOME_MANIFESTO_SQLITE), `${JSON.stringify(manifesto, null, 2)}\n`, { flag: 'wx' });
    carregarVerificado(raiz, destino, lim); // verificação ponta a ponta do que acabou de ser gravado
    return manifesto;
  } catch (e) {
    if (pastaCriada) fs.rmSync(d, { recursive: true, force: true }); // só a pasta criada por esta chamada
    throw e instanceof ErroBackup ? e : erro('ERRO_FS', `falha ao criar o backup (${e.code || e.message})`);
  }
}

/** Somente leitura. Nunca lança por backup ruim: devolve { ok, erros, manifesto? }. */
export function verificarBackupSqlite({ raiz, backup, limites } = {}) {
  try {
    const lim = limitesEfetivos(limites);
    return { ok: true, erros: [], manifesto: carregarVerificado(raiz, backup, lim) };
  } catch (e) {
    if (!(e instanceof ErroBackup)) throw e;
    return { ok: false, erros: [`${e.code}: ${e.message}`] };
  }
}

/** Verifica o backup e o restaura numa pasta NOVA (`destino/restaurado.vsdb`). Nunca sobrescreve. Devolve o manifesto. */
export function restaurarBackupSqlite({ raiz, backup, destino, limites } = {}) {
  const lim = limitesEfetivos(limites);
  const b = resolver(raiz, backup, 'backup', true);
  const d = resolver(raiz, destino, 'destino', false);
  if (dentroDe(b, d) || dentroDe(d, b)) throw erro('SOBREPOSTO', 'backup e destino não podem se sobrepor');
  const manifesto = carregarVerificado(raiz, backup, lim); // tudo conferido ANTES de criar o destino
  let pastaCriada = false;
  try {
    criarPastaNova(d);
    pastaCriada = true;
    const arqRestaurado = path.join(d, ARQ_RESTAURADO);
    comBanco(path.join(b, ARQ_BACKUP), { somenteLeitura: true }, (db) => vacuumInto(db, arqRestaurado));
    lerRegular(arqRestaurado, 'restauração', lim);
    fixarSemWal(arqRestaurado, ARQ_RESTAURADO);
    comBanco(arqRestaurado, { somenteLeitura: true }, (db) => {
      integridade(db, 'restauração');
      validarSintetico(db, 'restauração', { completo: true, lim });
      if (!igualResumo(resumoLogico(db), manifesto.tabelas)) throw erro('HASH_DIVERGENTE', 'restauração: conteúdo difere do manifesto');
    });
    if (fs.readdirSync(d).join() !== ARQ_RESTAURADO) throw erro('ARQUIVO_NAO_PERMITIDO', 'restauração: arquivos inesperados na pasta de destino');
    return manifesto;
  } catch (e) {
    if (pastaCriada) fs.rmSync(d, { recursive: true, force: true }); // pasta criada por esta chamada
    throw e instanceof ErroBackup ? e : erro('ERRO_FS', `falha na restauração (${e.code || e.message})`);
  }
}
