// Vigia · Fase 1 · Guarda de aprovação para envios (WhatsApp / e-mail). MÓDULO ISOLADO: ainda NÃO está ligado a nada.
// Veja docs/guarda-aprovacao.md (pontos de integração, migração e limites).
//
// Ideia: um envio só sai se um humano aprovou EXATAMENTE aquele conteúdo, uma única vez, dentro do prazo.
//  - Identidade do envio = canal + destinatário(s) + assunto + texto + anexos (nome, sha256, bytes), por digest SHA-256 canônico.
//  - Duas capacidades separadas: `solicitante` (propor, consultar estado, consumir) e `aprovador` (listar, aprovar, rejeitar).
//    Só o código de confiança (página local autenticada / voz local) deve receber o `aprovador`; ferramentas do modelo/MCP,
//    NUNCA. Isso é separação de capacidade: o JS não impede, dentro do mesmo processo, quem já tem a referência.
//  - `aprovar` exige o digest que o humano viu e um canal nomeado na lista de confiança (nunca "ia", "gpt", "mcp"...).
//  - Uso único e atômico no processo: `consumir` é síncrono; o estado muda para "consumido" antes de devolver.
//  - Falha fechada: qualquer dúvida/erro lança ErroAprovacao; não existe modo "desligado" nem opção de liberar tudo.
//  - Estado limitado em memória (maxRegistros); registros somem ao expirar. Sem disco, sem rede, sem variáveis de ambiente.
//  - Logs só com códigos, prefixos do id/digest e canal: nunca texto, destinatário, assunto ou anexos.
import crypto from 'node:crypto';

const VERSAO = 'vigia-aprovacao-v1';
export const CANAIS_ENVIO = Object.freeze(['whatsapp', 'email', 'email-resposta']);
const CANAL_HUMANO = /^[a-z][a-z0-9-]{1,31}$/;
const CANAL_DE_MODELO = /^(ia|gpt|chatgpt|mcp|modelo|model|llm|claude|agente|dot)(-.*)?$/;
const OPCOES = ['canaisConfiaveis', 'ttlMs', 'ttlMaxMs', 'maxRegistros', 'agora', 'log'];
const CTRL = /[\u0000-\u001f\u007f]/;
const CTRL_CORPO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const EMAIL = /^[^\s@<>(),;:"\\]{1,64}@[^\s@<>(),;:"\\]{1,190}\.[^\s@<>(),;:"\\]{2,}$/;
const HEX64 = /^[0-9a-f]{64}$/;

export class ErroAprovacao extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroAprovacao';
    this.code = codigo;
  }
}
const falha = (codigo, msg) => new ErroAprovacao(codigo, msg);

// ---------- identidade canônica ----------
function objetoSimples(v, campo) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw falha('PAYLOAD_INVALIDO', `${campo}: objeto esperado`);
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) throw falha('PAYLOAD_INVALIDO', `${campo}: objeto simples esperado`);
  const copia = Object.create(null); // sem protótipo: uma chave "__proto__" vira campo comum (e será recusada como desconhecida)
  for (const k of Reflect.ownKeys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (typeof k !== 'string' || !d.enumerable || !('value' in d)) throw falha('PAYLOAD_INVALIDO', `${campo}: propriedade não permitida`);
    copia[k] = d.value; // lido UMA vez: getters/proxies não mudam o conteúdo entre propor e consumir
  }
  return copia;
}

function exigirChaves(o, permitidas, obrigatorias, campo) {
  for (const k of Object.keys(o)) if (!permitidas.includes(k)) throw falha('PAYLOAD_INVALIDO', `${campo}: campo desconhecido "${k.slice(0, 30)}"`);
  for (const k of obrigatorias) if (!(k in o)) throw falha('PAYLOAD_INVALIDO', `${campo}: falta "${k}"`);
}

function texto(v, campo, { max, corpo = false, vazioOk = false }) {
  if (typeof v !== 'string') throw falha('PAYLOAD_INVALIDO', `${campo}: texto esperado`);
  if (v.length > max) throw falha('PAYLOAD_INVALIDO', `${campo}: passa de ${max} caracteres`);
  if ((corpo ? CTRL_CORPO : CTRL).test(v)) throw falha('PAYLOAD_INVALIDO', `${campo}: caractere de controle`);
  if (!vazioOk && v.trim() === '') throw falha('PAYLOAD_INVALIDO', `${campo}: vazio`);
  if (!v.isWellFormed()) throw falha('PAYLOAD_INVALIDO', `${campo}: Unicode inválido`);
  return v; // exato, sem normalizar: o que foi aprovado é o que será enviado
}

function emails(v, campo, { obrigatorio }) {
  if (v === undefined && !obrigatorio) return [];
  if (!Array.isArray(v) || v.length > 20 || (obrigatorio && v.length === 0)) throw falha('PAYLOAD_INVALIDO', `${campo}: lista de e-mails inválida`);
  const out = new Set();
  for (const e of v) {
    if (typeof e !== 'string') throw falha('PAYLOAD_INVALIDO', `${campo}: e-mail inválido`);
    const n = e.trim();
    if (n.length > 254 || !EMAIL.test(n)) throw falha('PAYLOAD_INVALIDO', `${campo}: e-mail inválido`);
    const i = n.lastIndexOf('@');
    out.add(`${n.slice(0, i)}@${n.slice(i + 1).toLowerCase()}`); // parte local preserva maiúsculas (pode ser sensível); só o domínio é case-insensitive
  }
  return [...out].sort();
}

function anexos(v) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 10) throw falha('PAYLOAD_INVALIDO', 'anexos: lista inválida');
  return v.map((a, i) => {
    const o = objetoSimples(a, `anexos[${i}]`);
    exigirChaves(o, ['nome', 'sha256', 'bytes'], ['nome', 'sha256', 'bytes'], `anexos[${i}]`);
    const nome = texto(o.nome, `anexos[${i}].nome`, { max: 200 });
    if (/[\\/]/.test(nome) || nome === '.' || nome === '..') throw falha('PAYLOAD_INVALIDO', `anexos[${i}].nome: sem caminho`);
    if (typeof o.sha256 !== 'string' || !HEX64.test(o.sha256)) throw falha('PAYLOAD_INVALIDO', `anexos[${i}].sha256 inválido`);
    if (!Number.isSafeInteger(o.bytes) || o.bytes < 0) throw falha('PAYLOAD_INVALIDO', `anexos[${i}].bytes inválido`);
    return { nome, sha256: o.sha256, bytes: o.bytes };
  }); // a ordem dos anexos faz parte da identidade
}

/** Forma canônica (campos em ordem fixa) de um envio. Lança ErroAprovacao se algo estiver fora do contrato. */
export function canonizar(envio) {
  const o = objetoSimples(envio, 'envio');
  const canal = o.canal;
  if (!CANAIS_ENVIO.includes(canal)) throw falha('PAYLOAD_INVALIDO', 'canal desconhecido');
  if (canal === 'whatsapp') {
    exigirChaves(o, ['canal', 'destino', 'mensagem', 'anexos'], ['canal', 'destino', 'mensagem'], 'envio');
    const a = anexos(o.anexos);
    const mensagem = texto(o.mensagem, 'mensagem', { max: 20000, corpo: true, vazioOk: a.length > 0 });
    return { canal, destino: texto(o.destino, 'destino', { max: 200 }), mensagem, anexos: a }; // destino = identificador JÁ resolvido (jid/número)
  }
  if (canal === 'email') {
    exigirChaves(o, ['canal', 'para', 'cc', 'assunto', 'mensagem', 'anexos'], ['canal', 'para', 'assunto', 'mensagem'], 'envio');
    return {
      canal,
      para: emails(o.para, 'para', { obrigatorio: true }),
      cc: emails(o.cc, 'cc', { obrigatorio: false }),
      assunto: texto(o.assunto, 'assunto', { max: 500 }),
      mensagem: texto(o.mensagem, 'mensagem', { max: 100000, corpo: true }),
      anexos: anexos(o.anexos),
    };
  }
  exigirChaves(o, ['canal', 'idOriginal', 'para', 'assunto', 'mensagem'], ['canal', 'idOriginal', 'para', 'assunto', 'mensagem'], 'envio');
  return {
    canal,
    idOriginal: texto(o.idOriginal, 'idOriginal', { max: 500 }),
    para: emails(o.para, 'para', { obrigatorio: true }), // destinatário JÁ resolvido (Reply-To/remetente)
    assunto: texto(o.assunto, 'assunto', { max: 500 }),
    mensagem: texto(o.mensagem, 'mensagem', { max: 100000, corpo: true }),
  };
}

export function digestDe(envio) {
  return crypto.createHash('sha256').update(`${VERSAO}\n${JSON.stringify(canonizar(envio))}`).digest('hex');
}

/** Identidade de um anexo a partir dos bytes que serão realmente enviados. */
export function identidadeAnexo(nome, buffer) {
  if (!Buffer.isBuffer(buffer)) throw falha('PAYLOAD_INVALIDO', 'anexo: Buffer esperado');
  return { nome, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length };
}

// ---------- guarda ----------
export function criarGuarda(opcoes = {}) {
  const o = objetoSimples(opcoes, 'opcoes');
  for (const k of Object.keys(o)) if (!OPCOES.includes(k)) throw falha('OPCAO_INVALIDA', `opção desconhecida "${k.slice(0, 30)}" (não há modo de liberar/desligar a guarda)`);
  const confiaveis = o.canaisConfiaveis;
  if (!Array.isArray(confiaveis) || confiaveis.length === 0 || confiaveis.length > 8) {
    throw falha('OPCAO_INVALIDA', 'canaisConfiaveis: informe 1 a 8 canais humanos');
  }
  for (const c of confiaveis) {
    if (typeof c !== 'string' || !CANAL_HUMANO.test(c) || CANAL_DE_MODELO.test(c)) throw falha('OPCAO_INVALIDA', 'canaisConfiaveis: nome inválido ou de modelo/MCP');
  }
  const canaisOk = new Set(confiaveis);
  const ttlMaxMs = o.ttlMaxMs ?? 15 * 60_000;
  const ttlPadrao = o.ttlMs ?? 5 * 60_000;
  const maxRegistros = o.maxRegistros ?? 100;
  const agora = o.agora ?? Date.now;
  const log = o.log ?? (() => {});
  if (!Number.isSafeInteger(ttlMaxMs) || ttlMaxMs < 1000 || ttlMaxMs > 60 * 60_000) throw falha('OPCAO_INVALIDA', 'ttlMaxMs fora de 1 s..60 min');
  if (!Number.isSafeInteger(ttlPadrao) || ttlPadrao < 1000 || ttlPadrao > ttlMaxMs) throw falha('OPCAO_INVALIDA', 'ttlMs fora de 1 s..ttlMaxMs');
  if (!Number.isSafeInteger(maxRegistros) || maxRegistros < 1 || maxRegistros > 1000) throw falha('OPCAO_INVALIDA', 'maxRegistros fora de 1..1000');
  if (typeof agora !== 'function' || typeof log !== 'function') throw falha('OPCAO_INVALIDA', 'agora/log devem ser funções');

  const registros = new Map(); // id -> registro (todos os estados; some quando expira)
  const porChave = new Map(); // chave de idempotência -> id

  const relogio = () => {
    const t = agora();
    if (!Number.isFinite(t)) throw falha('RELOGIO_INVALIDO', 'relógio inválido');
    return t;
  };
  const emitir = (evento, r, codigo) => {
    try {
      log({ evento, id: r?.id?.slice(0, 8), digest: r?.digest?.slice(0, 12), canal: r?.canon?.canal, codigo });
    } catch { /* log nunca derruba nem libera a guarda */ }
  };
  const remover = (r) => {
    registros.delete(r.id);
    if (r.chave) porChave.delete(r.chave);
  };
  const purgar = (t) => {
    for (const r of registros.values()) if (t >= r.expiraEm) remover(r);
  };
  const seguro = (fn) => (...args) => {
    try {
      return fn(...args);
    } catch (e) {
      if (e instanceof ErroAprovacao) throw e;
      emitir('erro-interno', null, 'INTERNO');
      throw falha('INTERNO', 'falha interna; envio não autorizado');
    }
  };
  const buscar = (id, t) => {
    if (typeof id !== 'string') throw falha('DESCONHECIDO', 'id desconhecido');
    const r = registros.get(id);
    if (!r) throw falha('DESCONHECIDO', 'id desconhecido ou já expirado');
    if (t >= r.expiraEm) {
      remover(r);
      emitir('expirou', r, 'EXPIRADO');
      throw falha('EXPIRADO', 'aprovação expirada');
    }
    return r;
  };
  const exigirCanal = (canal) => {
    if (typeof canal !== 'string' || !canaisOk.has(canal)) throw falha('CANAL_NAO_CONFIAVEL', 'canal de aprovação não é confiável');
  };

  const solicitante = Object.freeze({
    /** Registra um pedido de aprovação. Devolve { id, digest, expiraEm, estado } (sem o conteúdo). */
    propor: seguro((envio, { ttlMs, chaveIdempotencia } = {}) => {
      const canon = canonizar(envio);
      const digest = crypto.createHash('sha256').update(`${VERSAO}\n${JSON.stringify(canon)}`).digest('hex');
      const t = relogio();
      purgar(t);
      if (chaveIdempotencia !== undefined && (typeof chaveIdempotencia !== 'string' || !/^[A-Za-z0-9._:-]{8,64}$/.test(chaveIdempotencia))) {
        throw falha('PAYLOAD_INVALIDO', 'chaveIdempotencia inválida');
      }
      if (chaveIdempotencia && porChave.has(chaveIdempotencia)) {
        const antigo = registros.get(porChave.get(chaveIdempotencia));
        if (antigo.digest !== digest) throw falha('CONFLITO', 'chave de idempotência já usada com outro conteúdo');
        if (antigo.estado === 'consumido') throw falha('JA_USADO', 'este envio já foi realizado');
        if (antigo.estado === 'rejeitado') throw falha('REJEITADO', 'este envio foi rejeitado');
        return Object.freeze({ id: antigo.id, digest, expiraEm: antigo.expiraEm, estado: antigo.estado });
      }
      const ttl = ttlMs ?? ttlPadrao;
      if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > ttlMaxMs) throw falha('PAYLOAD_INVALIDO', 'ttlMs fora do limite');
      if (registros.size >= maxRegistros) throw falha('LIMITE', 'muitos pedidos pendentes; envio não autorizado');
      const r = {
        id: crypto.randomBytes(16).toString('hex'),
        nonce: crypto.randomBytes(16).toString('hex'),
        digest, canon, estado: 'pendente', criadoEm: t, expiraEm: t + ttl, chave: chaveIdempotencia || null,
      };
      registros.set(r.id, r);
      if (r.chave) porChave.set(r.chave, r.id);
      emitir('proposto', r, 'OK');
      return Object.freeze({ id: r.id, digest, expiraEm: r.expiraEm, estado: r.estado });
    }),

    /** 'pendente' | 'aprovado' | 'consumido' | 'rejeitado' | 'expirado' | 'desconhecido'. Não revela conteúdo. */
    estado: seguro((id) => {
      const t = relogio();
      const r = typeof id === 'string' ? registros.get(id) : null;
      if (!r) return 'desconhecido';
      if (t >= r.expiraEm) { remover(r); return 'expirado'; }
      return r.estado;
    }),

    /**
     * Portão do envio. Chame IMEDIATAMENTE antes de enviar, com o payload EXATO que será enviado, sem `await` entre
     * consumir e o envio. Síncrono e atômico: a primeira chamada válida consome; qualquer outra falha com JA_USADO.
     * Se o envio falhar depois, a aprovação já foi gasta: peça outra (falha fechada).
     */
    consumir: seguro((id, envio) => {
      const digest = digestDe(envio);
      const t = relogio();
      const r = buscar(id, t);
      if (r.estado === 'consumido') { emitir('recusado', r, 'JA_USADO'); throw falha('JA_USADO', 'aprovação já usada'); }
      if (r.estado === 'rejeitado') { emitir('recusado', r, 'REJEITADO'); throw falha('REJEITADO', 'envio rejeitado pelo humano'); }
      if (r.estado !== 'aprovado') { emitir('recusado', r, 'NAO_APROVADO'); throw falha('NAO_APROVADO', 'aguardando aprovação humana'); }
      if (digest !== r.digest) { emitir('recusado', r, 'DIGEST_DIVERGENTE'); throw falha('DIGEST_DIVERGENTE', 'o conteúdo a enviar difere do aprovado'); }
      r.estado = 'consumido';
      r.consumidoEm = t;
      emitir('consumido', r, 'OK');
      return Object.freeze({ id: r.id, digest: r.digest, idempotencia: r.nonce });
    }),
  });

  const aprovador = Object.freeze({
    /** Pedidos aguardando decisão, com o conteúdo canônico para o humano CONFERIR. */
    pendentes: seguro(() => {
      const t = relogio();
      purgar(t);
      return [...registros.values()].filter((r) => r.estado === 'pendente')
        .map((r) => ({ id: r.id, digest: r.digest, expiraEm: r.expiraEm, envio: structuredClone(r.canon) }));
    }),

    /** Aprova UM pedido. `digest` é o que a pessoa viu; `canal` precisa estar em canaisConfiaveis. */
    aprovar: seguro(({ id, digest, canal } = {}) => {
      exigirCanal(canal);
      const r = buscar(id, relogio());
      if (r.estado !== 'pendente') throw falha('ESTADO_INVALIDO', `pedido não está pendente (${r.estado})`);
      if (digest !== r.digest) { emitir('recusado', r, 'DIGEST_DIVERGENTE'); throw falha('DIGEST_DIVERGENTE', 'digest informado não é o do pedido'); }
      r.estado = 'aprovado';
      r.aprovadoPor = canal;
      emitir('aprovado', r, 'OK');
      return Object.freeze({ id: r.id, estado: r.estado, expiraEm: r.expiraEm });
    }),

    rejeitar: seguro(({ id, canal } = {}) => {
      exigirCanal(canal);
      const r = buscar(id, relogio());
      if (r.estado !== 'pendente' && r.estado !== 'aprovado') throw falha('ESTADO_INVALIDO', `não dá para rejeitar (${r.estado})`);
      r.estado = 'rejeitado';
      emitir('rejeitado', r, 'OK');
      return Object.freeze({ id: r.id, estado: r.estado });
    }),
  });

  return Object.freeze({ solicitante, aprovador });
}
