// Vigia · Fase 1 · Verificação de backup/restauração SOMENTE de um conjunto de dados SINTÉTICO.
//
// Escopo deliberadamente estreito:
//  - Só aceita uma lista fixa de arquivos sintéticos (ARQUIVOS_PERMITIDOS), com marcador obrigatório.
//  - Qualquer outro arquivo, pasta ou nome sensível (.env, dados/, whatsapp-sessao, *.db, chaves) é recusado.
//  - Todos os caminhos são relativos a uma `raiz` informada por quem chama (nos testes, uma pasta temporária).
//  - Nunca sobrescreve: destino de backup/restauração precisa não existir. Nunca segue link simbólico.
//  - Não copia banco de dados real nem pasta `dados/`. Cópia consistente de SQLite exige outro desenho (a revisar).
//  - Não é chamado pelo Vigia e não agenda nada. Só Node embutido.
// Limites conhecidos:
//  - TOCTOU: a checagem de links (lstat) e a leitura/gravação são passos separados; alguém com acesso de escrita à
//    `raiz` rodando em paralelo poderia trocar um componente entre eles. Mitigado com 'wx', mkdir sem recursive e
//    leitura única em memória, mas não eliminado. Use uma raiz que só este processo escreve.
//  - Hash sem autenticação: o manifesto está na mesma pasta do backup. Detecta corrupção/erro, NÃO adulteração
//    deliberada (quem altera os arquivos também pode refazer o manifesto). Não há assinatura nem HMAC.
//  - Pastas acima da `raiz` não são inspecionadas; só a própria raiz e tudo abaixo dela.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FORMATO = 'vigia-backup-sintetico-v1';
export const MARCADOR = 'LEIA-ME-SINTETICO.txt';
export const MARCADOR_TEXTO = 'VIGIA-DADOS-SINTETICOS-v1: apenas dados de teste, sem informação real.\n';
export const ARQUIVOS_PERMITIDOS = Object.freeze([
  MARCADOR,
  'contatos-sinteticos.json',
  'mensagens-sinteticas.jsonl',
  'config-sintetica.txt',
]);
export const NOME_MANIFESTO = 'manifest.json';
export const TAMANHO_MAX = 1024 * 1024; // 1 MiB por arquivo

const SEGMENTO_PROIBIDO = /^(\.env.*|dados|whatsapp-sessao|auth_info.*|session.*|node_modules|\.git|.*\.(db|sqlite3?|pem|key|pfx|p12)(-.*)?)$/i;

export class ErroBackup extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroBackup';
    this.code = codigo;
  }
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Valida um caminho RELATIVO e devolve seus segmentos. */
function segmentosSeguros(rel, papel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0')) {
    throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: caminho vazio ou inválido`);
  }
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\') || rel.includes(':')) {
    throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: só caminhos relativos à raiz são aceitos`);
  }
  const segs = rel.split(/[\\/]/);
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') {
      throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: segmento inválido ("${s}")`);
    }
    if (/[<>"|?*\u0000-\u001f]/.test(s) || /[. ]$/.test(s)) {
      throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: nome de segmento inválido`);
    }
    // Nomes reservados do Windows (com ou sem extensão: "con", "NUL.txt", "COM1", "lpt9.log") e nomes curtos 8.3 ("PROGRA~1")
    if (/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(s) || /~\d/.test(s)) {
      throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: nome reservado/inseguro no Windows ("${s.slice(0, 20)}")`);
    }
    if (SEGMENTO_PROIBIDO.test(s)) {
      throw new ErroBackup('CAMINHO_PROIBIDO', `${papel}: "${s}" parece dado real/segredo e é recusado`);
    }
  }
  return segs;
}

function baseReal(raiz) {
  if (typeof raiz !== 'string' || !path.isAbsolute(raiz)) {
    throw new ErroBackup('RAIZ_INVALIDA', 'raiz precisa ser um caminho absoluto');
  }
  const base = path.resolve(raiz);
  let st;
  try {
    st = fs.lstatSync(base); // lstat: não segue link simbólico/junction na própria raiz
  } catch {
    throw new ErroBackup('RAIZ_INVALIDA', 'raiz inexistente');
  }
  if (st.isSymbolicLink()) throw new ErroBackup('RAIZ_INVALIDA', 'raiz é link simbólico/junction; recusada');
  if (!st.isDirectory()) throw new ErroBackup('RAIZ_INVALIDA', 'raiz não é uma pasta');
  return base; // pastas ACIMA da raiz não são verificadas: escolha uma raiz que você controla
}

/**
 * Resolve `rel` dentro da raiz. Recusa link simbólico em qualquer componente já existente.
 * `deveExistir`: true = precisa existir; false = precisa NÃO existir (nunca sobrescreve).
 */
export function resolver(raiz, rel, papel, deveExistir, tipo = 'pasta') {
  const base = baseReal(raiz);
  const segs = segmentosSeguros(rel, papel);
  let atual = base;
  for (let k = 0; k < segs.length; k += 1) {
    atual = path.join(atual, segs[k]);
    let st = null;
    try {
      st = fs.lstatSync(atual);
    } catch (e) {
      if (e.code !== 'ENOENT') throw new ErroBackup('ERRO_FS', `${papel}: ${e.code || e.message}`);
    }
    if (st && st.isSymbolicLink()) throw new ErroBackup('LINK_SIMBOLICO', `${papel}: link simbólico recusado`);
    const ultimo = k === segs.length - 1;
    if (!st && !ultimo) throw new ErroBackup('PAI_INEXISTENTE', `${papel}: pasta pai inexistente`);
    if (st && !ultimo && !st.isDirectory()) throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: componente não é pasta`);
    if (ultimo) {
      if (deveExistir && !st) throw new ErroBackup('NAO_EXISTE', `${papel}: não existe`);
      if (deveExistir && tipo === 'pasta' && !st.isDirectory()) throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: não é pasta`);
      if (deveExistir && tipo === 'arquivo' && !st.isFile()) throw new ErroBackup('CAMINHO_INVALIDO', `${papel}: não é arquivo regular`);
      if (!deveExistir && st) throw new ErroBackup('JA_EXISTE', `${papel}: já existe; não sobrescrevo`);
    }
  }
  return atual;
}

export function dentroDe(pai, filho) {
  const r = path.relative(pai, filho);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

function lerArquivoRegular(pasta, nome, papel) {
  const arq = path.join(pasta, nome);
  let st;
  try {
    st = fs.lstatSync(arq);
  } catch {
    throw new ErroBackup('ARQUIVO_AUSENTE', `${papel}: falta ${nome}`);
  }
  if (st.isSymbolicLink()) throw new ErroBackup('LINK_SIMBOLICO', `${papel}: ${nome} é link simbólico`);
  if (!st.isFile()) throw new ErroBackup('ARQUIVO_INVALIDO', `${papel}: ${nome} não é arquivo regular`);
  if (st.size > TAMANHO_MAX) throw new ErroBackup('ARQUIVO_GRANDE', `${papel}: ${nome} passa de ${TAMANHO_MAX} bytes`);
  return fs.readFileSync(arq);
}

/** A pasta precisa conter EXATAMENTE os arquivos permitidos (e mais nada). */
function listarExato(pasta, papel, extrasOk = []) {
  const nomes = fs.readdirSync(pasta);
  for (const n of nomes) {
    if (!ARQUIVOS_PERMITIDOS.includes(n) && !extrasOk.includes(n)) {
      const motivo = SEGMENTO_PROIBIDO.test(n) ? 'nome sensível' : 'fora da lista permitida';
      throw new ErroBackup('ARQUIVO_NAO_PERMITIDO', `${papel}: "${n}" (${motivo})`);
    }
  }
  for (const n of ARQUIVOS_PERMITIDOS) {
    if (!nomes.includes(n)) throw new ErroBackup('ARQUIVO_AUSENTE', `${papel}: falta ${n}`);
  }
}

function lerConjunto(pasta, papel) {
  const dados = new Map();
  for (const nome of ARQUIVOS_PERMITIDOS) dados.set(nome, lerArquivoRegular(pasta, nome, papel));
  if (dados.get(MARCADOR).toString('utf8') !== MARCADOR_TEXTO) {
    throw new ErroBackup('SEM_MARCADOR', `${papel}: marcador de dados sintéticos ausente ou diferente`);
  }
  return dados;
}

function gravarPasta(destinoAbs, dados, papel) {
  fs.mkdirSync(destinoAbs); // sem recursive: falha se já existir (corrida)
  try {
    for (const [nome, buf] of dados) fs.writeFileSync(path.join(destinoAbs, nome), buf, { flag: 'wx' });
  } catch (e) {
    fs.rmSync(destinoAbs, { recursive: true, force: true }); // só a pasta que esta chamada acabou de criar
    throw new ErroBackup('ERRO_FS', `${papel}: falha ao gravar (${e.code || e.message})`);
  }
}

function montarManifesto(dados, agora) {
  return {
    formato: FORMATO,
    criadoEm: agora.toISOString(),
    arquivos: ARQUIVOS_PERMITIDOS.map((nome) => ({ nome, bytes: dados.get(nome).length, sha256: sha256(dados.get(nome)) })),
  };
}

/** Cria backup da pasta sintética `origem` em `destino` (novo). Devolve o manifesto. */
export function criarBackup({ raiz, origem, destino, agora = new Date() }) {
  const o = resolver(raiz, origem, 'origem', true);
  const d = resolver(raiz, destino, 'destino', false);
  if (dentroDe(o, d) || dentroDe(d, o)) throw new ErroBackup('SOBREPOSTO', 'origem e destino não podem se sobrepor');
  listarExato(o, 'origem');
  const dados = lerConjunto(o, 'origem');
  const manifesto = montarManifesto(dados, agora);
  const todos = new Map(dados);
  todos.set(NOME_MANIFESTO, Buffer.from(`${JSON.stringify(manifesto, null, 2)}\n`));
  gravarPasta(d, todos, 'destino');
  return manifesto;
}

function validarManifesto(texto) {
  let m;
  try {
    m = JSON.parse(texto);
  } catch {
    throw new ErroBackup('MANIFESTO_INVALIDO', 'manifesto não é JSON válido');
  }
  const ruim = (msg) => new ErroBackup('MANIFESTO_INVALIDO', `manifesto: ${msg}`);
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw ruim('formato inesperado');
  if (JSON.stringify(Object.keys(m).sort()) !== JSON.stringify(['arquivos', 'criadoEm', 'formato'])) throw ruim('chaves inesperadas');
  if (m.formato !== FORMATO) throw ruim('formato/versão desconhecido');
  if (typeof m.criadoEm !== 'string' || Number.isNaN(Date.parse(m.criadoEm))) throw ruim('criadoEm inválido');
  if (!Array.isArray(m.arquivos) || m.arquivos.length !== ARQUIVOS_PERMITIDOS.length) throw ruim('lista de arquivos inesperada');
  const vistos = new Set();
  for (const a of m.arquivos) {
    if (!a || typeof a !== 'object' || JSON.stringify(Object.keys(a).sort()) !== JSON.stringify(['bytes', 'nome', 'sha256'])) {
      throw ruim('entrada inválida');
    }
    if (!ARQUIVOS_PERMITIDOS.includes(a.nome) || vistos.has(a.nome)) throw ruim(`nome não permitido ou repetido: ${a.nome}`);
    vistos.add(a.nome);
    if (!Number.isInteger(a.bytes) || a.bytes < 0 || a.bytes > TAMANHO_MAX) throw ruim(`bytes inválido em ${a.nome}`);
    if (typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) throw ruim(`sha256 inválido em ${a.nome}`);
  }
  return m;
}

/** Lê e confere o backup. Lança ErroBackup em problema estrutural; devolve { manifesto, dados } se tudo confere. */
function carregarVerificado(raiz, backup) {
  const b = resolver(raiz, backup, 'backup', true);
  listarExato(b, 'backup', [NOME_MANIFESTO]);
  const manifesto = validarManifesto(lerArquivoRegular(b, NOME_MANIFESTO, 'backup').toString('utf8'));
  const dados = lerConjunto(b, 'backup');
  const divergencias = [];
  for (const a of manifesto.arquivos) {
    const buf = dados.get(a.nome);
    if (buf.length !== a.bytes) divergencias.push(`${a.nome}: tamanho difere`);
    if (sha256(buf) !== a.sha256) divergencias.push(`${a.nome}: hash difere`);
  }
  if (divergencias.length) throw new ErroBackup('HASH_DIVERGENTE', `backup corrompido ou alterado: ${divergencias.join('; ')}`);
  return { manifesto, dados };
}

/** Somente leitura. Nunca lança por backup ruim: devolve { ok, erros }. */
export function verificarBackup({ raiz, backup }) {
  try {
    const { manifesto } = carregarVerificado(raiz, backup);
    return { ok: true, erros: [], manifesto };
  } catch (e) {
    if (!(e instanceof ErroBackup)) throw e;
    return { ok: false, erros: [`${e.code}: ${e.message}`] };
  }
}

/** Verifica o backup e o restaura em `destino` (novo). Nunca sobrescreve. Devolve o manifesto. */
export function restaurarBackup({ raiz, backup, destino }) {
  const b = resolver(raiz, backup, 'backup', true);
  const d = resolver(raiz, destino, 'destino', false);
  if (dentroDe(b, d) || dentroDe(d, b)) throw new ErroBackup('SOBREPOSTO', 'backup e destino não podem se sobrepor');
  const { manifesto, dados } = carregarVerificado(raiz, backup); // hash conferido ANTES de gravar qualquer coisa
  gravarPasta(d, dados, 'destino');
  // Conferência final do que foi gravado, contra o manifesto.
  try {
    const gravado = lerConjunto(d, 'restauração');
    for (const a of manifesto.arquivos) {
      if (sha256(gravado.get(a.nome)) !== a.sha256) throw new ErroBackup('HASH_DIVERGENTE', `restauração: ${a.nome} difere`);
    }
  } catch (e) {
    fs.rmSync(d, { recursive: true, force: true }); // pasta criada por esta chamada
    throw e;
  }
  return manifesto;
}
