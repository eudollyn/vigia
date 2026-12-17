// Verificação defensiva e OFFLINE de package.json + package-lock.json.
// Função pura sobre objetos já parseados: não lê disco, não usa rede, não executa npm,
// não consulta base de vulnerabilidades (não afirma ausência de CVE).
// Nada em src/ importa este módulo.
//
// Saída sanitizada (contrato): cada achado tem { gravidade, codigo, pacote, detalhe }.
//  - `codigo` e `detalhe` vêm de tabelas FIXAS; nenhum valor do manifesto/lock é ecoado
//    (nem versões, engines, licenças, lockfileVersion, hosts, URLs, nomes de scripts).
//  - `pacote` só é preenchido se o nome passar na validação estrita de nome npm
//    (minúsculas, até 214 caracteres); caso contrário é null.
//  - Entradas ou seções malformadas viram ERRO (fail closed), nunca são ignoradas.

export const GRAVIDADE = Object.freeze({ ERRO: 'erro', AVISO: 'aviso' });

export const PACOTES_COM_SCRIPT_CONHECIDOS = Object.freeze([
  '@whiskeysockets/baileys',
  'msedge-tts',
  'protobufjs',
]);

export const SCRIPTS_CICLO_DE_VIDA = Object.freeze([
  'preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly',
]);

export const LIMITE_ACHADOS = 500;
const LIMITE_CHAVE = 1024;
const SECOES_DEPS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const SEGMENTO_NOME = '(?:@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*';
const NOME_NPM = new RegExp(`^${SEGMENTO_NOME}$`);
const CHAVE_LOCK = new RegExp(`^node_modules/${SEGMENTO_NOME}(?:/node_modules/${SEGMENTO_NOME})*$`);
const VERSAO = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REGISTRO = 'registry.npmjs.org';

const DETALHES = Object.freeze({
  MANIFESTO_INVALIDO: 'package.json não é um objeto',
  LOCK_INVALIDO: 'lock não é um objeto',
  LOCK_VERSAO_NAO_SUPORTADA: 'lockfileVersion ausente ou diferente de 3',
  LOCK_SEM_PACOTES: 'campo packages ausente ou malformado',
  LOCK_SEM_RAIZ: 'entrada raiz do lock ausente ou malformada',
  SECAO_DEPS_MALFORMADA: 'seção de dependências malformada',
  SCRIPTS_MALFORMADO: 'seção scripts malformada',
  SCRIPT_MALFORMADO: 'script com valor que não é texto',
  DEP_NOME_INVALIDO: 'nome de dependência fora do formato npm',
  DEP_SEM_PIN_EXATO: 'dependência direta sem versão exata',
  DESCOMPASSO_MANIFESTO_LOCK: 'manifesto e raiz do lock divergem',
  DEP_FORA_DO_LOCK: 'dependência direta sem entrada no lock',
  VERSAO_INSTALADA_DIVERGE: 'versão do lock difere do pin do manifesto',
  OPCAO_PATCH_INVALIDA: 'versão do patch informada é inválida',
  BAILEYS_AUSENTE: 'Baileys não é dependência direta',
  BAILEYS_DIFERE_DO_PATCH: 'versão do Baileys difere da exigida pelo patch',
  ENGINES_DIVERGENTE: 'engines.node do lock difere do manifesto',
  PATCH_AUTOMATICO_NO_CICLO_DE_VIDA: 'script de ciclo de vida aplica o patch automaticamente',
  SCRIPT_CICLO_DE_VIDA_NO_PROJETO: 'script de ciclo de vida presente no projeto',
  SCRIPT_INSTALA_OU_ATUALIZA: 'script do projeto instala ou atualiza dependências',
  ENTRADA_CHAVE_INVALIDA: 'chave de entrada do lock fora do formato esperado',
  ENTRADA_MALFORMADA: 'entrada do lock malformada',
  VERSAO_ENTRADA_INVALIDA: 'versão da entrada do lock inválida ou ausente',
  ENTRADA_LINK_LOCAL: 'entrada do lock é link local',
  RESOLVED_AUSENTE: 'resolved ausente',
  RESOLVED_FORA_DO_REGISTRO: 'resolved fora do padrão do registro público',
  INTEGRITY_AUSENTE: 'integrity ausente',
  INTEGRITY_NAO_SHA512: 'integrity não é sha512 canônico de 64 bytes',
  SCRIPT_DE_INSTALACAO_NAO_CATALOGADO: 'hasInstallScript fora da lista conhecida',
  PACOTE_DEPRECADO: 'pacote marcado como deprecated',
  LICENCA_COPYLEFT: 'licença GPL/AGPL declarada',
  VERSOES_DUPLICADAS: 'mais de uma versão do pacote no lock',
  ACHADOS_EXCEDERAM_LIMITE: 'limite de achados excedido; lista truncada',
});

const ERROS_FIXOS = new Set([
  'MANIFESTO_INVALIDO', 'LOCK_INVALIDO', 'LOCK_VERSAO_NAO_SUPORTADA', 'LOCK_SEM_PACOTES', 'LOCK_SEM_RAIZ',
  'SECAO_DEPS_MALFORMADA', 'SCRIPTS_MALFORMADO', 'SCRIPT_MALFORMADO', 'DEP_NOME_INVALIDO', 'DEP_SEM_PIN_EXATO',
  'DESCOMPASSO_MANIFESTO_LOCK', 'DEP_FORA_DO_LOCK', 'VERSAO_INSTALADA_DIVERGE', 'OPCAO_PATCH_INVALIDA',
  'BAILEYS_AUSENTE', 'BAILEYS_DIFERE_DO_PATCH', 'PATCH_AUTOMATICO_NO_CICLO_DE_VIDA',
  'SCRIPT_CICLO_DE_VIDA_NO_PROJETO', 'ENTRADA_CHAVE_INVALIDA', 'ENTRADA_MALFORMADA', 'VERSAO_ENTRADA_INVALIDA',
  'ENTRADA_LINK_LOCAL', 'RESOLVED_AUSENTE', 'RESOLVED_FORA_DO_REGISTRO', 'INTEGRITY_AUSENTE',
  'INTEGRITY_NAO_SHA512', 'ACHADOS_EXCEDERAM_LIMITE',
]);

export function nomeNpmValido(nome) {
  return typeof nome === 'string' && nome.length > 0 && nome.length <= 214 && !/[\r\n]/.test(nome) && NOME_NPM.test(nome);
}

function versaoValida(v) {
  return typeof v === 'string' && v.length <= 64 && !/[\r\n]/.test(v) && VERSAO.test(v);
}

function ehObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function propria(obj, chave) {
  return Object.prototype.hasOwnProperty.call(obj, chave);
}

// sha512 canônico: "sha512-" + base64 de EXATAMENTE 64 bytes (86 chars + "=="), re-codificação idêntica.
export function integridadeSha512Valida(s) {
  if (typeof s !== 'string' || s.length !== 95 || !s.startsWith('sha512-')) return false;
  const b64 = s.slice(7);
  if (!/^[A-Za-z0-9+/]{86}==$/.test(b64)) return false;
  const bytes = Buffer.from(b64, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === b64;
}

function resolvedEsperado(nome, versao) {
  if (!nomeNpmValido(nome) || !versaoValida(versao)) return null;
  const base = nome.slice(nome.lastIndexOf('/') + 1);
  return `https://${REGISTRO}/${nome}/-/${base}-${versao}.tgz`;
}

// Retorna somente um tipo FIXO; nunca host, URL, porta, caminho ou credencial.
export function classificarResolved(resolved, nome, versao) {
  if (typeof resolved !== 'string' || resolved === '') return 'ausente';
  let url;
  try { url = new URL(resolved); } catch { return 'invalido'; }
  const p = url.protocol;
  if (p === 'https:') {
    if (url.username || url.password) return 'credencial-embutida';
    if (url.hostname !== REGISTRO) return 'host-externo';
    const esperado = resolvedEsperado(nome, versao);
    return esperado !== null && resolved === esperado ? 'registro' : 'registro-fora-do-padrao';
  }
  if (p === 'http:') return 'http-sem-tls';
  if (p === 'file:') return 'local';
  if (p.startsWith('git')) return 'git';
  if (p === 'ssh:') return 'ssh';
  return 'protocolo-incomum';
}

/**
 * @param {unknown} manifesto package.json parseado
 * @param {unknown} lock package-lock.json parseado (lockfileVersion 3)
 * @param {{versaoPatch?: string, permitidosComScript?: string[]}} [opcoes]
 */
export function verificarDependencias(manifesto, lock, opcoes = {}) {
  const achados = [];
  let truncado = false;
  const add = (codigo, pacote = null) => {
    if (achados.length >= LIMITE_ACHADOS) { truncado = true; return; }
    const gravidade = ERROS_FIXOS.has(codigo) ? GRAVIDADE.ERRO : GRAVIDADE.AVISO;
    achados.push(Object.freeze({
      gravidade, codigo, pacote: nomeNpmValido(pacote) ? pacote : null, detalhe: DETALHES[codigo],
    }));
  };

  const permitidos = new Set(
    (Array.isArray(opcoes?.permitidosComScript) ? opcoes.permitidosComScript : PACOTES_COM_SCRIPT_CONHECIDOS)
      .filter(nomeNpmValido),
  );

  if (!ehObjeto(manifesto)) add('MANIFESTO_INVALIDO');
  if (!ehObjeto(lock)) add('LOCK_INVALIDO');
  if (!ehObjeto(manifesto) || !ehObjeto(lock)) return fechar(achados, truncado, {});

  if (lock.lockfileVersion !== 3) add('LOCK_VERSAO_NAO_SUPORTADA');
  const pacotes = ehObjeto(lock.packages) ? lock.packages : null;
  if (!pacotes) {
    add('LOCK_SEM_PACOTES');
    return fechar(achados, truncado, {});
  }
  const raiz = propria(pacotes, '') && ehObjeto(pacotes['']) ? pacotes[''] : null;
  if (!raiz) add('LOCK_SEM_RAIZ');

  // 1) Pins diretos.
  const diretas = new Map();
  for (const secao of SECOES_DEPS) {
    const dep = propria(manifesto, secao) ? manifesto[secao] : undefined;
    if (dep === undefined) continue;
    if (!ehObjeto(dep)) { add('SECAO_DEPS_MALFORMADA'); continue; }
    const depRaiz = raiz && propria(raiz, secao) ? raiz[secao] : undefined;
    for (const nome of Object.keys(dep)) {
      if (!nomeNpmValido(nome)) { add('DEP_NOME_INVALIDO'); continue; }
      const faixa = dep[nome];
      diretas.set(nome, faixa);
      if (!versaoValida(faixa) || /\+/.test(faixa)) { add('DEP_SEM_PIN_EXATO', nome); continue; }
      const naRaiz = ehObjeto(depRaiz) && propria(depRaiz, nome) ? depRaiz[nome] : undefined;
      if (naRaiz !== faixa) add('DESCOMPASSO_MANIFESTO_LOCK', nome);
      const chave = `node_modules/${nome}`;
      const entrada = propria(pacotes, chave) ? pacotes[chave] : undefined;
      if (!ehObjeto(entrada)) add('DEP_FORA_DO_LOCK', nome);
      else if (entrada.version !== faixa) add('VERSAO_INSTALADA_DIVERGE', nome);
    }
  }
  if (raiz) {
    for (const secao of SECOES_DEPS) {
      const depRaiz = propria(raiz, secao) ? raiz[secao] : undefined;
      if (depRaiz === undefined) continue;
      if (!ehObjeto(depRaiz)) { add('SECAO_DEPS_MALFORMADA'); continue; }
      const dep = propria(manifesto, secao) ? manifesto[secao] : undefined;
      for (const nome of Object.keys(depRaiz)) {
        if (!ehObjeto(dep) || !propria(dep, nome)) add('DESCOMPASSO_MANIFESTO_LOCK', nome);
      }
    }
    const em = ehObjeto(manifesto.engines) ? manifesto.engines.node : undefined;
    const el = ehObjeto(raiz.engines) ? raiz.engines.node : undefined;
    if (typeof em !== 'string' || typeof el !== 'string' || em !== el) add('ENGINES_DIVERGENTE');
  }

  // 2) Baileys x patch.
  if (opcoes?.versaoPatch !== undefined) {
    if (!versaoValida(opcoes.versaoPatch)) {
      add('OPCAO_PATCH_INVALIDA');
    } else {
      const b = diretas.get('@whiskeysockets/baileys');
      if (b === undefined) add('BAILEYS_AUSENTE', '@whiskeysockets/baileys');
      else if (b !== opcoes.versaoPatch) add('BAILEYS_DIFERE_DO_PATCH', '@whiskeysockets/baileys');
      const e = propria(pacotes, 'node_modules/@whiskeysockets/baileys') ? pacotes['node_modules/@whiskeysockets/baileys'] : undefined;
      if (ehObjeto(e) && e.version !== opcoes.versaoPatch) add('BAILEYS_DIFERE_DO_PATCH', '@whiskeysockets/baileys');
    }
  }

  // 3) Scripts do projeto (nomes e comandos nunca são ecoados).
  if (propria(manifesto, 'scripts') && manifesto.scripts !== undefined) {
    if (!ehObjeto(manifesto.scripts)) {
      add('SCRIPTS_MALFORMADO');
    } else {
      for (const nome of Object.keys(manifesto.scripts)) {
        const cmd = manifesto.scripts[nome];
        if (typeof cmd !== 'string') { add('SCRIPT_MALFORMADO'); continue; }
        if (SCRIPTS_CICLO_DE_VIDA.includes(nome)) {
          add(/baileys-patch|aplicar-patch-baileys/.test(cmd) ? 'PATCH_AUTOMATICO_NO_CICLO_DE_VIDA' : 'SCRIPT_CICLO_DE_VIDA_NO_PROJETO');
        } else if (/\bnpm\s+(install|i|update|up|ci|audit\s+fix)\b|\bnpx\b/.test(cmd)) {
          add('SCRIPT_INSTALA_OU_ATUALIZA');
        }
      }
    }
  }

  // 4) Entradas do lock.
  let total = 0;
  const versoesPorNome = new Map();
  for (const chave of Object.keys(pacotes)) {
    if (chave === '') continue;
    total += 1;
    if (chave.length > LIMITE_CHAVE || !CHAVE_LOCK.test(chave)) { add('ENTRADA_CHAVE_INVALIDA'); continue; }
    const nome = chave.slice(chave.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (!nomeNpmValido(nome)) { add('ENTRADA_CHAVE_INVALIDA'); continue; }
    const e = pacotes[chave];
    if (!ehObjeto(e)) { add('ENTRADA_MALFORMADA', nome); continue; }
    if (e.link !== undefined && e.link !== false) { add('ENTRADA_LINK_LOCAL', nome); continue; }

    let nomeReal = nome;
    if (e.name !== undefined) {
      if (!nomeNpmValido(e.name) || e.name !== nome) { add('ENTRADA_MALFORMADA', nome); continue; }
      nomeReal = e.name;
    }
    const versaoOk = versaoValida(e.version);
    if (!versaoOk) add('VERSAO_ENTRADA_INVALIDA', nome);

    const tipo = classificarResolved(e.resolved, nomeReal, e.version);
    if (tipo === 'ausente') add('RESOLVED_AUSENTE', nome);
    else if (tipo !== 'registro') add('RESOLVED_FORA_DO_REGISTRO', nome);

    if (e.integrity === undefined || e.integrity === '') add('INTEGRITY_AUSENTE', nome);
    else if (!integridadeSha512Valida(e.integrity)) add('INTEGRITY_NAO_SHA512', nome);

    if (e.hasInstallScript !== undefined && typeof e.hasInstallScript !== 'boolean') add('ENTRADA_MALFORMADA', nome);
    if (e.hasInstallScript === true && !permitidos.has(nome)) add('SCRIPT_DE_INSTALACAO_NAO_CATALOGADO', nome);
    if (typeof e.deprecated === 'string') add('PACOTE_DEPRECADO', nome);
    if (typeof e.license === 'string' && e.license.length <= 200 && /GPL/i.test(e.license) && !/LGPL/i.test(e.license)) add('LICENCA_COPYLEFT', nome);
    if (versaoOk) {
      const s = versoesPorNome.get(nome) ?? new Set();
      s.add(e.version);
      versoesPorNome.set(nome, s);
    }
  }
  for (const [nome, v] of versoesPorNome) {
    if (v.size > 1) add('VERSOES_DUPLICADAS', nome);
  }

  return fechar(achados, truncado, { entradas: total, diretas: diretas.size });
}

function fechar(achados, truncado, extra) {
  if (truncado) {
    // Garante o erro de truncamento mesmo com a lista cheia.
    achados.push(Object.freeze({
      gravidade: GRAVIDADE.ERRO, codigo: 'ACHADOS_EXCEDERAM_LIMITE', pacote: null, detalhe: DETALHES.ACHADOS_EXCEDERAM_LIMITE,
    }));
  }
  const erros = achados.filter((a) => a.gravidade === GRAVIDADE.ERRO);
  const avisos = achados.filter((a) => a.gravidade === GRAVIDADE.AVISO);
  return { ok: erros.length === 0, erros, avisos, resumo: { ...extra, erros: erros.length, avisos: avisos.length, truncado } };
}
