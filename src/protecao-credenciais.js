// Vigia · Fase 1 · PROTÓTIPO de proteção de credenciais em repouso (envelope AES-256-GCM). MÓDULO ISOLADO: NÃO está ligado a nada.
// Veja docs/protecao-credenciais.md (o que é, o que falta, onde guardar a chave, rotação, migração para DPAPI/ACL).
//
// O que faz: transforma um segredo (texto) num envelope de texto autenticado, preso a um CONTEXTO (para quê e de quem é).
// Só abre com a MESMA chave e o MESMO contexto; qualquer outra coisa falha fechada, com erro genérico (sem oráculo).
//  - Chave: Buffer de exatamente 32 bytes, INJETADA por quem chama (este módulo não gera, não lê, não guarda e não tem chave
//    padrão/compartilhada/embutida). É copiada para um KeyObject do Node; a cópia do chamador continua sendo dele.
//  - IV: 96 bits aleatórios novos (crypto.randomBytes) em CADA proteção; nunca contador, nunca reaproveitado.
//  - Tag: 128 bits, tamanho exigido na abertura (authTagLength) para barrar tag truncada.
//  - AAD sem ambiguidade: rótulo fixo + (id da chave, propósito, identidade), cada um com prefixo de comprimento de 4 bytes.
//  - Envelope: `vcp1.<idChave>.<iv>.<cifrado>.<tag>`, base64url SEM padding e CANÔNICO (recodificar tem de dar o mesmo
//    texto), 5 campos exatos, tamanhos limitados. Qualquer desvio = ENVELOPE_INVALIDO.
//  - Não escreve em disco, não lê ambiente, não faz log e não exporta chave. Os erros nunca contêm segredo, chave ou envelope.
// NÃO faz: guardar a chave; proteger contra malware do mesmo usuário; apagar strings da memória do V8 (strings JS são imutáveis
// e podem ficar na memória/swap/dump); esconder o TAMANHO do segredo; impedir reuso de um envelope antigo válido (sem
// versão/contador na identidade); limitar quantas mensagens uma mesma chave cifra (aleatório de 96 bits: troque a chave
// bem antes de 2^32 proteções; veja a doc).
import crypto from 'node:crypto';

export const VERSAO_ENVELOPE = 'vcp1';
export const MAX_SEGREDO_BYTES = 4096;
export const MAX_ENVELOPE_CHARS = 6000;
const CHAVE_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const ROTULO_AAD = Buffer.from('vigia-cred-v1', 'utf8');
const RE_ID_CHAVE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RE_PROPOSITO = /^[a-z][a-z0-9_.-]{0,63}$/;
const RE_IDENTIDADE = /^[\x21-\x7e]{1,128}$/; // ASCII imprimível sem espaço: nada de normalização Unicode ambígua
const RE_B64URL = /^[A-Za-z0-9_-]*$/;
const MAX_CIFRADO_CHARS = Math.ceil((MAX_SEGREDO_BYTES * 4) / 3);

export class ErroCredencial extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroCredencial';
    this.code = codigo;
  }
}
const falha = (codigo, msg) => new ErroCredencial(codigo, msg);

/** Cópia rasa de um objeto simples (sem getters, símbolos, protótipo alheio nem campos fora da lista). */
function lerObjeto(v, permitidas, codigo, papel) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw falha(codigo, `${papel}: objeto esperado`);
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) throw falha(codigo, `${papel}: objeto simples esperado`);
  const out = Object.create(null);
  for (const k of Reflect.ownKeys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (typeof k !== 'string' || !permitidas.includes(k) || !d.enumerable || !('value' in d)) throw falha(codigo, `${papel}: campo não permitido`);
    out[k] = d.value;
  }
  for (const k of permitidas) if (!(k in out)) throw falha(codigo, `${papel}: falta "${k}"`);
  return out;
}

function lerContexto(contexto) {
  const c = lerObjeto(contexto, ['proposito', 'identidade'], 'CONTEXTO_INVALIDO', 'contexto');
  if (typeof c.proposito !== 'string' || !RE_PROPOSITO.test(c.proposito)) throw falha('CONTEXTO_INVALIDO', 'contexto: propósito inválido');
  if (typeof c.identidade !== 'string' || !RE_IDENTIDADE.test(c.identidade)) throw falha('CONTEXTO_INVALIDO', 'contexto: identidade inválida');
  return { proposito: c.proposito, identidade: c.identidade };
}

const prefixado = (texto) => {
  const b = Buffer.from(texto, 'utf8');
  const n = Buffer.alloc(4);
  n.writeUInt32BE(b.length);
  return Buffer.concat([n, b]);
};
/** AAD = rótulo fixo ‖ lp(idChave) ‖ lp(propósito) ‖ lp(identidade), lp(x) = comprimento(4 bytes, big-endian) ‖ bytes. */
export function montarAad(idChave, { proposito, identidade }) {
  return Buffer.concat([ROTULO_AAD, prefixado(idChave), prefixado(proposito), prefixado(identidade)]);
}

/** Decodifica base64url estrito e canônico, com tamanho exato (bytes) ou máximo (chars). */
function decodificar(texto, { bytes, maxChars }) {
  if (typeof texto !== 'string' || !RE_B64URL.test(texto)) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  if (maxChars !== undefined && texto.length > maxChars) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  const buf = Buffer.from(texto, 'base64url');
  if (buf.toString('base64url') !== texto) throw falha('ENVELOPE_INVALIDO', 'envelope inválido'); // codificação não canônica
  if (bytes !== undefined && buf.length !== bytes) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  return buf;
}

function analisar(envelope) {
  if (typeof envelope !== 'string' || envelope.length === 0 || envelope.length > MAX_ENVELOPE_CHARS) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  const partes = envelope.split('.');
  if (partes.length !== 5 || partes[0] !== VERSAO_ENVELOPE || !RE_ID_CHAVE.test(partes[1])) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  const iv = decodificar(partes[2], { bytes: IV_BYTES });
  const cifrado = decodificar(partes[3], { maxChars: MAX_CIFRADO_CHARS });
  const tag = decodificar(partes[4], { bytes: TAG_BYTES });
  if (cifrado.length > MAX_SEGREDO_BYTES) throw falha('ENVELOPE_INVALIDO', 'envelope inválido');
  return { idChave: partes[1], iv, cifrado, tag };
}

/**
 * Cria um protetor ligado a UMA chave injetada. `chave`: Buffer de 32 bytes (não nulo). `idChave`: rótulo público da chave
 * (para rotação; entra no AAD). Devolve um objeto congelado { idChave, proteger, abrir, descartar }; a chave não é exposta.
 */
export function criarProtetor(opcoes) {
  const o = lerObjeto(opcoes, ['chave', 'idChave'], 'OPCAO_INVALIDA', 'opcoes');
  if (typeof o.idChave !== 'string' || !RE_ID_CHAVE.test(o.idChave)) throw falha('OPCAO_INVALIDA', 'idChave inválido');
  if (!Buffer.isBuffer(o.chave) || o.chave.length !== CHAVE_BYTES) throw falha('CHAVE_INVALIDA', 'a chave deve ser um Buffer de exatamente 32 bytes');
  if (o.chave.every((b) => b === 0)) throw falha('CHAVE_INVALIDA', 'chave nula recusada');
  let chave = crypto.createSecretKey(o.chave); // cópia interna; a do chamador não é tocada
  const idChave = o.idChave;

  const vivo = () => {
    if (!chave) throw falha('PROTETOR_DESCARTADO', 'protetor descartado');
  };
  const seguro = (fn) => (...args) => {
    try {
      return fn(...args);
    } catch (e) {
      if (e instanceof ErroCredencial) throw e;
      throw falha('INTERNO', 'falha interna; nada foi protegido/aberto');
    }
  };

  const proteger = seguro((segredo, contexto) => {
    vivo();
    const ctx = lerContexto(contexto);
    if (typeof segredo !== 'string' || !segredo.isWellFormed()) throw falha('ENTRADA_INVALIDA', 'o segredo deve ser um texto Unicode válido');
    if (Buffer.byteLength(segredo, 'utf8') > MAX_SEGREDO_BYTES) throw falha('LIMITE', `o segredo passa de ${MAX_SEGREDO_BYTES} bytes`);
    const claro = Buffer.from(segredo, 'utf8');
    try {
      const iv = crypto.randomBytes(IV_BYTES); // novo a cada chamada
      const cifra = crypto.createCipheriv('aes-256-gcm', chave, iv, { authTagLength: TAG_BYTES });
      cifra.setAAD(montarAad(idChave, ctx));
      const cifrado = Buffer.concat([cifra.update(claro), cifra.final()]);
      const tag = cifra.getAuthTag();
      return [VERSAO_ENVELOPE, idChave, iv.toString('base64url'), cifrado.toString('base64url'), tag.toString('base64url')].join('.');
    } finally {
      claro.fill(0); // zera só a nossa cópia em Buffer (a string original do chamador não pode ser apagada)
    }
  });

  const abrir = seguro((envelope, contexto) => {
    vivo();
    const ctx = lerContexto(contexto);
    const p = analisar(envelope);
    if (p.idChave !== idChave) throw falha('CHAVE_INCOMPATIVEL', 'o envelope é de outra chave (idChave diferente)');
    // Os Buffers de texto claro (update, final e a junção) são retidos aqui para serem zerados no finally, MESMO quando a
    // autenticação falha em final() (o update já devolveu bytes ainda não autenticados). Só cobre estes Buffers: a string
    // devolvida e qualquer cópia no V8 não podem ser apagadas.
    let parteUpdate = null;
    let parteFinal = null;
    let claro = null;
    try {
      const decifra = crypto.createDecipheriv('aes-256-gcm', chave, p.iv, { authTagLength: TAG_BYTES });
      decifra.setAAD(montarAad(idChave, ctx));
      decifra.setAuthTag(p.tag);
      parteUpdate = decifra.update(p.cifrado);
      parteFinal = decifra.final(); // lança se a autenticação falhar
      claro = Buffer.concat([parteUpdate, parteFinal]);
      // ignoreBOM: true mantém um U+FEFF inicial legítimo no segredo (o padrão o descartaria e o round-trip mudaria)
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(claro);
    } catch {
      throw falha('FALHA_AUTENTICACAO', 'não foi possível abrir (chave, contexto ou envelope não conferem)'); // mesma resposta para tudo
    } finally {
      parteUpdate?.fill(0);
      parteFinal?.fill(0);
      claro?.fill(0);
    }
  });

  const descartar = () => { chave = null; }; // solta a referência à chave; idempotente. Não há garantia sobre a memória do V8.

  return Object.freeze({ idChave, proteger, abrir, descartar });
}
