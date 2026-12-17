// Vigia · Fase 1 · Reaplica a correção local do Baileys 7.0.0-rc14 (notificações do celular).
//
// Troca, em node_modules/@whiskeysockets/baileys/lib/Socket/socket.js, EXATAMENTE esta linha:
//   if (creds.me?.name !== name) {
// por:
//   if (typeof name === 'string' && name.length > 0 && creds.me?.name !== name) {
//
// Princípios:
//  - Só age na versão exata esperada e só se o trecho for o esperado (uma única ocorrência, com âncora).
//  - Idempotente: se já está corrigido, não escreve nada.
//  - Falha segura: qualquer dúvida (versão, trecho ausente/duplicado, link simbólico) = recusa, sem alterar.
//  - Altera só a linha-alvo; o resto do arquivo (inclusive outras modificações locais e CRLF/LF) é preservado.
//  - Padrão é só VERIFICAR (somente leitura). Alterar exige --aplicar explícito.
//  - Recusa link simbólico/junction em QUALQUER componente entre a raiz informada e o socket.js/package.json.
//  - Revalida caminho, versão, trecho e conteúdo imediatamente antes de gravar. Limite conhecido: ainda existe uma janela
//    mínima de corrida (TOCTOU) entre a última checagem e o rename; o script assume que ninguém altera o node_modules
//    em paralelo (rode com o Vigia parado e sem npm em execução). Não há assinatura/hash do original: reconhecemos
//    o código por versão + trecho, não por autenticidade.
//  - Não é chamado por npm install/postinstall. Rode à mão, depois de reinstalar dependências.
//
// Uso:
//   node scripts/aplicar-patch-baileys.mjs --verificar [--raiz <pasta do projeto>]
//   node scripts/aplicar-patch-baileys.mjs --aplicar   [--raiz <pasta do projeto>]
// Códigos de saída: 0 = corrigido/ok, 1 = verificar: falta aplicar, 2 = recusado (não reconhecido), 3 = erro/uso.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSAO_ESPERADA = '7.0.0-rc14';
export const LINHA_ORIGINAL = 'if (creds.me?.name !== name) {';
export const LINHA_CORRIGIDA = "if (typeof name === 'string' && name.length > 0 && creds.me?.name !== name) {";
export const ANCORA = 'const name = update.me?.name;';
export const DISTANCIA_MAX_ANCORA = 400; // caracteres entre a âncora e a linha-alvo
export const SUFIXO_COPIA = '.vigia-original';

const RAIZ_PADRAO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function caminhos(raiz) {
  const pacote = path.join(raiz, 'node_modules', '@whiskeysockets', 'baileys');
  return {
    pacote,
    pacoteJson: path.join(pacote, 'package.json'),
    socket: path.join(pacote, 'lib', 'Socket', 'socket.js'),
  };
}

function contar(texto, trecho) {
  let n = 0;
  let i = texto.indexOf(trecho);
  while (i !== -1) {
    n += 1;
    i = texto.indexOf(trecho, i + trecho.length);
  }
  return n;
}

/**
 * Percorre cada componente entre a raiz informada e o alvo (node_modules, @whiskeysockets, baileys, lib, Socket...)
 * e recusa link simbólico ou junction do Windows em qualquer um (lstat não segue links).
 * Não avalia a própria raiz nem pastas acima dela. Componente inexistente: deixa a leitura reportar.
 */
function redirecionado(raiz, alvo) {
  const segs = path.relative(raiz, alvo).split(path.sep);
  if (segs[0] === '..' || path.isAbsolute(path.relative(raiz, alvo))) return 'alvo fora da raiz informada';
  let atual = raiz;
  for (const seg of segs) {
    atual = path.join(atual, seg);
    let st;
    try {
      st = fs.lstatSync(atual);
    } catch (e) {
      return e.code === 'ENOENT' ? null : `não consegui inspecionar "${seg}" (${e.code || e.message})`;
    }
    if (st.isSymbolicLink()) return `"${seg}" é link simbólico/junction (caminho redirecionado)`;
  }
  return null;
}

function arquivoRegular(arq) {
  const st = fs.lstatSync(arq); // lstat: não segue link simbólico
  if (st.isSymbolicLink()) return 'é um link simbólico';
  if (!st.isFile()) return 'não é um arquivo regular';
  return null;
}

/**
 * Somente leitura. Estados: 'aplicado' | 'aplicavel' | 'recusado'.
 * Em 'recusado', `motivo` explica; nada é alterado em nenhum caso.
 */
export function diagnosticar(raiz = RAIZ_PADRAO) {
  const c = caminhos(raiz);
  let versao = null;
  for (const alvo of [c.pacoteJson, c.socket]) {
    const redir = redirecionado(raiz, alvo);
    if (redir) return { estado: 'recusado', motivo: `caminho inseguro: ${redir}`, versao };
  }
  try {
    const falha = arquivoRegular(c.pacoteJson);
    if (falha) return { estado: 'recusado', motivo: `package.json do Baileys ${falha}`, versao };
    versao = JSON.parse(fs.readFileSync(c.pacoteJson, 'utf8')).version ?? null;
  } catch (e) {
    return { estado: 'recusado', motivo: `não consegui ler o package.json do Baileys (${e.code || e.message})`, versao };
  }
  if (versao !== VERSAO_ESPERADA) {
    return { estado: 'recusado', motivo: `versão ${versao} não suportada (esperada exatamente ${VERSAO_ESPERADA})`, versao };
  }
  let conteudo;
  try {
    const falha = arquivoRegular(c.socket);
    if (falha) return { estado: 'recusado', motivo: `socket.js ${falha}`, versao };
    conteudo = fs.readFileSync(c.socket, 'utf8');
  } catch (e) {
    return { estado: 'recusado', motivo: `não consegui ler o socket.js (${e.code || e.message})`, versao };
  }
  const nOrig = contar(conteudo, LINHA_ORIGINAL);
  const nCorr = contar(conteudo, LINHA_CORRIGIDA);
  const nAncora = contar(conteudo, ANCORA);
  if (nAncora !== 1) {
    return { estado: 'recusado', motivo: `âncora esperada ${nAncora}x (deveria ser 1x); código-fonte não reconhecido`, versao };
  }
  if (nOrig === 0 && nCorr === 1) {
    if (!alvoPerto(conteudo, LINHA_CORRIGIDA)) {
      return { estado: 'recusado', motivo: 'linha corrigida fora do contexto esperado', versao };
    }
    return { estado: 'aplicado', motivo: 'correção já presente', versao };
  }
  if (nOrig === 1 && nCorr === 0) {
    if (!alvoPerto(conteudo, LINHA_ORIGINAL)) {
      return { estado: 'recusado', motivo: 'linha original fora do contexto esperado', versao };
    }
    return { estado: 'aplicavel', motivo: 'linha original encontrada 1x, no contexto esperado', versao };
  }
  return {
    estado: 'recusado',
    motivo: `trecho ambíguo ou ausente (original ${nOrig}x, corrigida ${nCorr}x); código-fonte não reconhecido`,
    versao,
  };
}

function alvoPerto(conteudo, linha) {
  const a = conteudo.indexOf(ANCORA);
  const t = conteudo.indexOf(linha);
  return t > a && t - a <= DISTANCIA_MAX_ANCORA;
}

/**
 * Aplica a correção só se diagnosticar() == 'aplicavel'. Retorna { alterado, estado, motivo }.
 * Lança Error se não deve/não consegue alterar (arquivo permanece como estava).
 */
export function aplicar(raiz = RAIZ_PADRAO, { gancho } = {}) {
  const d = diagnosticar(raiz);
  if (d.estado === 'aplicado') return { alterado: false, ...d };
  if (d.estado !== 'aplicavel') throw new Error(`Recusado, nada foi alterado: ${d.motivo}`);

  const { socket } = caminhos(raiz);
  const original = fs.readFileSync(socket, 'utf8');
  const i = original.indexOf(LINHA_ORIGINAL);
  const novo = original.slice(0, i) + LINHA_CORRIGIDA + original.slice(i + LINHA_ORIGINAL.length);

  // Prova de que só a linha-alvo mudou: desfazer a troca tem de devolver o texto original.
  const j = novo.indexOf(LINHA_CORRIGIDA);
  const volta = novo.slice(0, j) + LINHA_ORIGINAL + novo.slice(j + LINHA_CORRIGIDA.length);
  if (volta !== original || contar(novo, LINHA_CORRIGIDA) !== 1) {
    throw new Error('Recusado, nada foi alterado: a verificação interna da troca falhou');
  }

  // Revalida o estado ATUAL (caminho sem redirecionamento, versão/trecho reconhecidos e conteúdo idêntico ao lido)
  // imediatamente antes de cada gravação. Reduz, mas não elimina, a janela de corrida (TOCTOU) — veja o README.
  const conferirAtual = (etapa) => {
    gancho?.(etapa); // ponto de injeção usado só nos testes
    const d2 = diagnosticar(raiz);
    if (d2.estado !== 'aplicavel') throw new Error(`Recusado, nada foi alterado: o arquivo mudou antes de gravar (${d2.motivo})`);
    if (fs.readFileSync(socket, 'utf8') !== original) throw new Error('Recusado, nada foi alterado: o conteúdo do socket.js mudou antes de gravar');
  };
  const copia = socket + SUFIXO_COPIA;
  const temp = `${socket}.vigia-tmp-${process.pid}`;
  const modo = fs.statSync(socket).mode & 0o777;
  conferirAtual('antes-da-copia');
  try {
    fs.writeFileSync(copia, original, { flag: 'wx' }); // 'wx': nunca sobrescreve cópia existente
  } catch (e) {
    throw new Error(`Recusado, nada foi alterado: não consegui criar a cópia de segurança (${e.code || e.message})`);
  }
  try {
    fs.writeFileSync(temp, novo, { flag: 'wx', mode: modo });
    conferirAtual('antes-do-rename');
    fs.renameSync(temp, socket);
  } catch (e) {
    try { fs.rmSync(temp, { force: true }); } catch { /* melhor esforço */ }
    if (e.message.startsWith('Recusado')) {
      try { fs.rmSync(copia, { force: true }); } catch { /* a cópia foi criada por esta chamada */ }
      throw e;
    }
    throw new Error(`Falha ao gravar; o socket.js original foi mantido (${e.code || e.message})`);
  }
  if (fs.readFileSync(socket, 'utf8') !== novo) {
    try { fs.writeFileSync(socket, original); } catch { /* melhor esforço */ }
    throw new Error('Releitura não confere com o esperado; tentei restaurar o original, confira o arquivo');
  }
  return { alterado: true, estado: 'aplicado', motivo: 'correção aplicada', versao: VERSAO_ESPERADA, copia };
}

/** CLI testável: devolve o código de saída em vez de chamar process.exit. */
export function executar(argv, { log = console.log, erro = console.error } = {}) {
  let modo = 'verificar';
  let raiz = RAIZ_PADRAO;
  for (let k = 0; k < argv.length; k += 1) {
    const a = argv[k];
    if (a === '--verificar') modo = 'verificar';
    else if (a === '--aplicar') modo = 'aplicar';
    else if (a === '--raiz' && argv[k + 1]) raiz = path.resolve(argv[(k += 1)]);
    else {
      erro(`Argumento desconhecido: ${a}\nUso: --verificar | --aplicar [--raiz <pasta>]`);
      return 3;
    }
  }
  try {
    if (modo === 'verificar') {
      const d = diagnosticar(raiz);
      log(`[baileys-patch] ${d.estado}: ${d.motivo}`);
      return d.estado === 'aplicado' ? 0 : d.estado === 'aplicavel' ? 1 : 2;
    }
    const r = aplicar(raiz);
    log(`[baileys-patch] ${r.alterado ? 'aplicado agora (reinicie o Vigia)' : 'já estava aplicado, nada a fazer'}`);
    return 0;
  } catch (e) {
    erro(`[baileys-patch] ${e.message}`);
    return e.message.startsWith('Recusado') ? 2 : 3;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = executar(process.argv.slice(2));
}
