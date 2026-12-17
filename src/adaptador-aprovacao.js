// Vigia · Fase 1 · Adaptador SIMULADO de "aprovação exata, uma vez" sobre a guarda (src/guarda-aprovacao.js).
// MÓDULO ISOLADO: NÃO está ligado ao conector, ao WhatsApp, ao e-mail nem a nenhuma rotina. Só recebe objetos INJETADOS
// (transporte falso, interface humana falsa); não lê arquivo, rede, variável de ambiente nem credencial. Veja
// docs/aprovacao-integracao-simulada.md (mapa dos pontos de envio, riscos, origem da evidência, limites e rollout).
//
// Duas peças com capacidades SEPARADAS:
//  1) criarAdaptadorEnvio({ solicitante, transportes })  → o que o lado do MODELO/conector poderia segurar.
//     Só tem o `solicitante` da guarda: pode PEDIR (solicitar) e EXECUTAR um envio já aprovado. Nunca aprova.
//     Recusa receber um objeto com poderes de aprovação.
//  2) criarOrigemHumanaSimulada({ guarda, interfaceHumana, canal }) → o lado CONFIÁVEL (página local/voz local).
//     Só ela segura o `aprovador`. A evidência vem de `interfaceHumana.confirmar(...)` (injetada, simulando a tela/voz
//     local) e precisa ecoar o pedido (idPedido), o digest MOSTRADO e um desafio aleatório de uso único, no canal
//     confiável esperado. Texto do modelo, do remetente ou "já aprovado" dentro do envio nunca é evidência (o envio é
//     canonizado com lista fechada de campos).
//
// Invariantes:
//  - O envio é canonizado UMA vez; a MESMA cópia canônica congelada vai para a guarda (consumir) e para o transporte.
//  - A aprovação é consumida (síncrono) ANTES de chamar o transporte; o transporte é chamado na mesma tarefa, sem await no meio.
//  - Arrays do chamador (buffers) e da resposta do transporte (ids) são lidos só por descritor de dados próprio, por índice, com
//    comprimento capturado uma vez; sem map/forEach/iterador; Proxy, esparso, getter, campos extras e símbolos são recusados.
//  - Depois de consumir, nenhum erro escapa: tudo vira enviado / nao_enviado / incerto. Nada é reenviado automaticamente.
//
// Resultado de cada execução (nunca lança; nunca devolve conteúdo):
//   enviado     → o transporte confirmou (resposta validada)
//   nao_enviado → o transporte afirmou, explicitamente, que NADA saiu (a aprovação já foi gasta: peça outra)
//   incerto     → exceção, resposta inválida/malformada ou prazo estourado: pode ter saído. NUNCA reenviar automaticamente.
//   recusado    → o transporte NÃO foi chamado (código fixo: JA_USADO, NAO_APROVADO, DIGEST_DIVERGENTE, ANEXO_DIVERGENTE, ...)
import crypto from 'node:crypto';
import { types } from 'node:util';
import { ErroAprovacao, canonizar, digestDe, identidadeAnexo, CANAIS_ENVIO } from './guarda-aprovacao.js';

export const LIMITE_PADRAO_MS = 90_000;
export const LIMITE_CONFIRMACAO_PADRAO_MS = 120_000;
const LIMITE_MIN_MS = 1000;
const LIMITE_MAX_MS = 300_000;
const MAX_REGISTROS = 200;
const OPCOES_ADAPTADOR = ['solicitante', 'transportes', 'agendar', 'limiteMs', 'maxRegistros', 'log'];
const OPCOES_ORIGEM = ['guarda', 'interfaceHumana', 'canal', 'agendar', 'limiteConfirmacaoMs', 'log'];
const PODERES_DE_APROVACAO = ['aprovar', 'rejeitar', 'pendentes', 'aprovador'];
const RESULTADOS_TRANSPORTE = ['confirmado', 'nao_enviado', 'incerto'];

const congelar = (o) => Object.freeze(o);
const recusa = (codigo) => congelar({ situacao: 'recusado', codigo });
const codigoDe = (e) => (e instanceof ErroAprovacao ? e.code : 'INTERNO');

function simples(v, nome, permitidas) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError(`${nome}: objeto esperado`);
  for (const k of Reflect.ownKeys(v)) if (typeof k !== 'string' || !permitidas.includes(k)) throw new TypeError(`${nome}: opção desconhecida`);
}

function agendarPadrao(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancelar: () => clearTimeout(t) };
}

function congelarProfundo(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v) && !Buffer.isBuffer(v)) {
    for (const k of Object.keys(v)) congelarProfundo(v[k]);
    Object.freeze(v);
  }
  return v;
}

/** Cópia canônica independente e congelada (a mesma referência vai à guarda e ao transporte). */
const copiaCanonica = (canon) => congelarProfundo(structuredClone(canon));

const dadoProprio = (o, chave) => {
  const d = Object.getOwnPropertyDescriptor(o, chave);
  return d && 'value' in d && !d.get && !d.set ? d : null;
};

/**
 * Copia os buffers do chamador para um array LOCAL, com cardinalidade exata `n`. Não usa nenhum método do array do chamador
 * (map, forEach, iterador…): só descritores próprios, por índice. Recusa Proxy, protótipo diferente de Array.prototype,
 * índice ausente (esparso), getter/setter, campos extras ou símbolos (as chaves próprias têm de ser exatamente 0..n-1 e length).
 * Cada elemento tem de ser um Buffer real (não Proxy); a cópia é feita uma vez, e é ela que será conferida e entregue.
 */
function copiarBuffers(brutos, n) {
  const ruim = () => new ErroAprovacao('ANEXO_DIVERGENTE', 'buffers inválidos');
  if (!Array.isArray(brutos) || types.isProxy(brutos) || Object.getPrototypeOf(brutos) !== Array.prototype) throw ruim();
  if (Reflect.ownKeys(brutos).length !== n + 1) throw ruim(); // n índices + length; nada além disso
  const comprimento = dadoProprio(brutos, 'length');
  if (!comprimento || comprimento.value !== n) throw ruim();
  const copias = new Array(n);
  for (let i = 0; i < n; i++) {
    const d = dadoProprio(brutos, String(i));
    if (!d || !d.enumerable) throw ruim();
    const b = d.value;
    if (!Buffer.isBuffer(b) || types.isProxy(b)) throw ruim();
    copias[i] = Buffer.from(b);
  }
  return Object.freeze(copias);
}

/** Agenda um prazo validando o contrato do agendador. Devolve { esperar: Promise<null>, cancelar } ou lança (falha fechada). */
function prazoDe(agendar, ms) {
  let liberar;
  const esperar = new Promise((ok) => { liberar = ok; });
  let t;
  try {
    t = agendar(() => liberar(null), ms);
  } catch {
    throw new ErroAprovacao('SEM_PRAZO', 'agendador falhou');
  }
  if (!t || typeof t.cancelar !== 'function') throw new ErroAprovacao('SEM_PRAZO', 'agendador inválido');
  return { esperar, cancelar: () => { try { t.cancelar(); } catch { /* ok */ } } };
}

/** Lado do modelo/conector: pede e executa; NUNCA aprova. */
export function criarAdaptadorEnvio(opcoes) {
  simples(opcoes, 'opcoes', OPCOES_ADAPTADOR);
  const { solicitante, transportes, log } = opcoes;
  if (!solicitante || typeof solicitante.propor !== 'function' || typeof solicitante.consumir !== 'function' || typeof solicitante.estado !== 'function') {
    throw new TypeError('solicitante inválido');
  }
  for (const p of PODERES_DE_APROVACAO) {
    if (p in solicitante) throw new TypeError('o adaptador não pode receber poderes de aprovação');
  }
  if (!transportes || typeof transportes !== 'object' || Array.isArray(transportes)) throw new TypeError('transportes: objeto esperado');
  for (const c of Object.keys(transportes)) {
    if (!CANAIS_ENVIO.includes(c)) throw new TypeError('transportes: canal desconhecido');
    if (!transportes[c] || typeof transportes[c].enviar !== 'function') throw new TypeError('transportes: enviar() obrigatório');
  }
  if (log !== undefined && typeof log !== 'function') throw new TypeError('log deve ser função');
  const agendar = opcoes.agendar ?? agendarPadrao;
  if (typeof agendar !== 'function') throw new TypeError('agendar deve ser função');
  const limiteMs = opcoes.limiteMs ?? LIMITE_PADRAO_MS;
  if (!Number.isInteger(limiteMs) || limiteMs < LIMITE_MIN_MS || limiteMs > LIMITE_MAX_MS) throw new TypeError('limiteMs fora de 1 s..5 min');
  const maxRegistros = opcoes.maxRegistros ?? MAX_REGISTROS;
  if (!Number.isInteger(maxRegistros) || maxRegistros < 1 || maxRegistros > 1000) throw new TypeError('maxRegistros fora de 1..1000');

  const diario = new Map(); // id -> { digest, canal, estado: 'enviando'|'enviado'|'nao_enviado'|'incerto', motivo, desfechoTardio }
  const registrar = (evento, id, canal, codigo) => {
    try { log?.({ evento, id: typeof id === 'string' ? id.slice(0, 8) : undefined, canal, codigo }); } catch { /* log nunca derruba */ }
  };
  const guardar = (id, reg) => {
    diario.set(id, reg);
    while (diario.size > maxRegistros) diario.delete(diario.keys().next().value); // a guarda já esquece ids velhos: reaproveitar dá DESCONHECIDO (falha fechada)
  };
  const duplicidadeDe = (digest) => {
    let achado = null;
    for (const r of diario.values()) if (r.digest === digest && ['enviando', 'enviado', 'incerto'].includes(r.estado)) achado = r.estado;
    return achado;
  };

  /** Valida a resposta do transporte. Qualquer coisa fora do contrato (inclusive getter que lança) = incerto. */
  const classificar = (x) => {
    try {
      if (!x || x.falhou) return { estado: 'incerto', motivo: 'excecao', ids: [] };
      const r = x.r;
      if (!r || typeof r !== 'object' || Array.isArray(r) || types.isProxy(r)) return { estado: 'incerto', motivo: 'resposta-invalida', ids: [] };
      const resultado = r.resultado;
      if (typeof resultado !== 'string' || !RESULTADOS_TRANSPORTE.includes(resultado)) return { estado: 'incerto', motivo: 'resposta-invalida', ids: [] };
      if (resultado === 'nao_enviado') return { estado: 'nao_enviado', motivo: 'transporte-recusou', ids: [] };
      if (resultado === 'incerto') return { estado: 'incerto', motivo: 'transporte-incerto', ids: [] };
      const invalida = { estado: 'incerto', motivo: 'resposta-invalida', ids: [] };
      const brutos = r.ids; // lido uma vez
      if (!Array.isArray(brutos) || types.isProxy(brutos) || Object.getPrototypeOf(brutos) !== Array.prototype) return invalida;
      const comp = dadoProprio(brutos, 'length'); // comprimento capturado UMA vez (propriedade de dados própria)
      if (!comp || !Number.isInteger(comp.value) || comp.value < 1 || comp.value > 20) return invalida;
      const total = comp.value;
      if (Reflect.ownKeys(brutos).length !== total + 1) return invalida; // índices densos, sem campos extras nem símbolos
      const ids = new Array(total);
      for (let i = 0; i < total; i++) { // sem loop dependente de length/getter do chamador
        const d = dadoProprio(brutos, String(i));
        if (!d || typeof d.value !== 'string' || d.value.length === 0 || d.value.length > 200) return invalida;
        ids[i] = d.value;
      }
      return { estado: 'enviado', motivo: null, ids };
    } catch {
      return { estado: 'incerto', motivo: 'resposta-invalida', ids: [] };
    }
  };

  return congelar({
    /** Lado do modelo: PEDE aprovação. Não envia nada. → { situacao:'pendente_aprovacao', id, digest, expiraEm, alertaDuplicidade? } */
    solicitar(envio, extra) {
      try {
        const canon = copiaCanonica(canonizar(envio)); // UMA canonização: proposta e digest saem da mesma cópia
        const p = solicitante.propor(canon, { ttlMs: extra?.ttlMs, chaveIdempotencia: extra?.chaveIdempotencia });
        if (p.digest !== digestDe(canon)) return recusa('DIGEST_DIVERGENTE');
        const alerta = duplicidadeDe(p.digest);
        registrar('solicitado', p.id, canon.canal, 'OK');
        return congelar({ situacao: 'pendente_aprovacao', id: p.id, digest: p.digest, expiraEm: p.expiraEm, ...(alerta ? { alertaDuplicidade: alerta } : {}) });
      } catch (e) {
        registrar('recusado', undefined, undefined, codigoDe(e));
        return recusa(codigoDe(e));
      }
    },

    /**
     * Executa o envio EXATO já aprovado. `buffers` = bytes dos anexos, na mesma ordem (verificados contra o sha256 aprovado).
     * Ordem: valida tudo e arma o prazo SEM gastar a aprovação → consome (síncrono, MESMA cópia canônica) → chama o transporte
     * na mesma tarefa, sem `await` no meio.
     */
    async executar(id, envio, opcoesExec) {
      let canon;
      let copias;
      let prazo;
      let transporte;
      try {
        canon = copiaCanonica(canonizar(envio)); // única leitura do objeto de origem (getter/Proxy/mutação não chegam depois daqui)
        const anexosCanon = Array.isArray(canon.anexos) ? canon.anexos : []; // email-resposta não tem anexos (sem campo novo no digest)
        const n = anexosCanon.length; // cardinalidade do que foi APROVADO (cópia canônica local)
        const brutos = opcoesExec?.buffers ?? []; // lido uma vez
        copias = copiarBuffers(brutos, n); // cópia local, sem métodos do array do chamador; cardinalidade exata
        for (let i = 0; i < n; i++) { // hash e bytes de CADA índice, antes de consumir
          const r = identidadeAnexo(anexosCanon[i].nome, copias[i]);
          if (r.sha256 !== anexosCanon[i].sha256 || r.bytes !== anexosCanon[i].bytes) return recusa('ANEXO_DIVERGENTE');
        }
        transporte = transportes[canon.canal];
        if (!transporte) return recusa('SEM_TRANSPORTE');
      } catch (e) {
        return recusa(e instanceof ErroAprovacao ? e.code : 'PAYLOAD_INVALIDO');
      }
      try {
        prazo = prazoDe(agendar, limiteMs); // se o agendador falhar, nada foi consumido (falha fechada)
      } catch {
        return recusa('SEM_PRAZO');
      }

      let consumo;
      try {
        consumo = solicitante.consumir(id, canon); // MESMA cópia que o transporte receberá; atômico: a 1ª chamada válida gasta
      } catch (e) {
        prazo.cancelar();
        const reg = typeof id === 'string' ? diario.get(id) : null;
        registrar('recusado', id, canon.canal, codigoDe(e));
        return congelar({ situacao: 'recusado', codigo: codigoDe(e), ...(reg ? { anterior: reg.estado } : {}) });
      }

      // A PARTIR DAQUI a aprovação foi gasta: nenhum erro pode escapar nem causar nova tentativa.
      const reg = { digest: consumo.digest, canal: canon.canal, estado: 'enviando', motivo: null, desfechoTardio: null };
      try {
        guardar(consumo.id, reg);
        registrar('consumido', consumo.id, canon.canal, 'OK');
        const pacote = congelar({ envio: canon, idempotencia: consumo.idempotencia });
        let pendente;
        try {
          pendente = Promise.resolve(transporte.enviar(pacote, copias)); // chamado na mesma tarefa do consumo
        } catch (e) {
          pendente = Promise.reject(e);
        }
        const resultado = pendente.then((r) => ({ r }), () => ({ falhou: true }));
        const espera = await Promise.race([resultado, prazo.esperar]);
        prazo.cancelar();

        if (espera === null) { // prazo: pode ter saído. Fica incerto; o desfecho tardio só é ANOTADO, nunca reenvia
          reg.estado = 'incerto';
          reg.motivo = 'timeout';
          resultado.then((x) => { const t = classificar(x); reg.desfechoTardio = t.estado === 'enviado' ? 'confirmado' : t.estado; }).catch(() => {});
          registrar('incerto', consumo.id, canon.canal, 'TIMEOUT');
          return congelar({ situacao: 'incerto', id: consumo.id, motivo: 'timeout', aviso: 'pode ter sido enviado; não reenviar automaticamente' });
        }
        const c = classificar(espera);
        reg.estado = c.estado;
        reg.motivo = c.motivo;
        registrar(c.estado, consumo.id, canon.canal, c.motivo ?? 'OK');
        if (c.estado === 'enviado') return congelar({ situacao: 'enviado', id: consumo.id, ids: congelar(c.ids), idempotencia: consumo.idempotencia });
        if (c.estado === 'nao_enviado') return congelar({ situacao: 'nao_enviado', id: consumo.id, motivo: c.motivo, aviso: 'a aprovação foi gasta; é preciso nova aprovação' });
        return congelar({ situacao: 'incerto', id: consumo.id, motivo: c.motivo, aviso: 'pode ter sido enviado; não reenviar automaticamente' });
      } catch {
        prazo.cancelar();
        reg.estado = 'incerto';
        reg.motivo = 'interno';
        return congelar({ situacao: 'incerto', id: consumo.id, motivo: 'interno', aviso: 'pode ter sido enviado; não reenviar automaticamente' });
      }
    },

    /** Estado seguro de um pedido: { guarda, envio, motivo, desfechoTardio }. Sem conteúdo. */
    situacao(id) {
      let g = 'desconhecido';
      try { g = solicitante.estado(id); } catch { /* fica desconhecido */ }
      const r = typeof id === 'string' ? diario.get(id) : null;
      return congelar({ guarda: g, envio: r?.estado ?? null, motivo: r?.motivo ?? null, desfechoTardio: r?.desfechoTardio ?? null });
    },
  });
}

/**
 * Lado CONFIÁVEL simulado (página local / voz local). Segura a guarda COMPLETA e a interface humana INJETADA.
 * Não existe caminho em que texto do modelo vire aprovação: a decisão só vem de `interfaceHumana.confirmar`, que recebe
 * { idPedido, digest, desafio, envio } e precisa devolver { decisao:'sim', canal, idPedido, digestMostrado, desafio } idênticos.
 */
export function criarOrigemHumanaSimulada(opcoes) {
  simples(opcoes, 'opcoes', OPCOES_ORIGEM);
  const { guarda, interfaceHumana, canal, log } = opcoes;
  if (!guarda?.solicitante || !guarda?.aprovador) throw new TypeError('guarda inválida');
  if (!interfaceHumana || typeof interfaceHumana.confirmar !== 'function') throw new TypeError('interfaceHumana.confirmar obrigatório');
  if (typeof canal !== 'string' || !canal) throw new TypeError('canal obrigatório');
  if (log !== undefined && typeof log !== 'function') throw new TypeError('log deve ser função');
  const agendar = opcoes.agendar ?? agendarPadrao;
  if (typeof agendar !== 'function') throw new TypeError('agendar deve ser função');
  const limiteConfirmacaoMs = opcoes.limiteConfirmacaoMs ?? LIMITE_CONFIRMACAO_PADRAO_MS;
  if (!Number.isInteger(limiteConfirmacaoMs) || limiteConfirmacaoMs < LIMITE_MIN_MS || limiteConfirmacaoMs > LIMITE_MAX_MS) throw new TypeError('limiteConfirmacaoMs fora de 1 s..5 min');
  const registrar = (evento, codigo) => { try { log?.({ evento, codigo }); } catch { /* ok */ } };
  const emAndamento = new Set(); // ids com confirmação humana em curso (sem 2ª pergunta para o mesmo pedido)

  /**
   * Mostra o conteúdo canônico do pedido e valida a evidência. Devolve 'sim' | 'nao'; lança ErroAprovacao nos demais casos.
   * A evidência só vale para ESTE pedido (idPedido), ESTE digest e ESTE desafio aleatório de uso único.
   */
  async function pedirEvidencia(id, canon, digest) {
    const desafio = crypto.randomBytes(16).toString('hex');
    const prazo = prazoDe(agendar, limiteConfirmacaoMs);
    let r;
    try {
      const vista = copiaCanonica(canon);
      r = await Promise.race([
        Promise.resolve().then(() => interfaceHumana.confirmar({ idPedido: id, digest, desafio, envio: vista })),
        prazo.esperar,
      ]);
    } catch {
      throw new ErroAprovacao('SEM_EVIDENCIA', 'a interface humana falhou');
    } finally {
      prazo.cancelar();
    }
    let decisao, canalEvid, idEvid, digestEvid, desafioEvid;
    try {
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('x');
      ({ decisao, canal: canalEvid, idPedido: idEvid, digestMostrado: digestEvid, desafio: desafioEvid } = r);
    } catch {
      throw new ErroAprovacao('SEM_EVIDENCIA', 'sem confirmação humana');
    }
    if (decisao !== 'sim' && decisao !== 'nao') throw new ErroAprovacao('SEM_EVIDENCIA', 'sem confirmação humana');
    if (canalEvid !== canal) throw new ErroAprovacao('CANAL_NAO_CONFIAVEL', 'canal da evidência diferente do esperado');
    if (idEvid !== id) throw new ErroAprovacao('EVIDENCIA_DE_OUTRO_PEDIDO', 'a evidência é de outro pedido');
    if (digestEvid !== digest) throw new ErroAprovacao('DIGEST_DIVERGENTE', 'o digest mostrado não é o do conteúdo');
    if (desafioEvid !== desafio) throw new ErroAprovacao('EVIDENCIA_REUTILIZADA', 'o desafio não confere');
    return decisao;
  }

  /** Confirma um pedido PENDENTE (já registrado na guarda) e aprova com o digest recomputado do conteúdo mostrado. */
  async function decidir(id, canon, digest) {
    if (emAndamento.has(id)) throw new ErroAprovacao('EM_ANDAMENTO', 'já há uma confirmação em curso para este pedido');
    emAndamento.add(id);
    try {
      const decisao = await pedirEvidencia(id, canon, digest);
      if (decisao === 'nao') {
        guarda.aprovador.rejeitar({ id, canal });
        throw new ErroAprovacao('REJEITADO', 'a pessoa recusou');
      }
      guarda.aprovador.aprovar({ id, digest, canal }); // a guarda ainda confere estado pendente, prazo e digest
    } finally {
      emAndamento.delete(id);
    }
  }

  return congelar({
    /** Aprova UM pedido pendente (ex.: proposto pelo modelo): mostra o conteúdo do próprio registro da guarda, não o que alguém afirma. */
    async aprovarPendente(id) {
      try {
        const item = guarda.aprovador.pendentes().find((p) => p.id === id);
        if (!item) return recusa('DESCONHECIDO');
        const canon = canonizar(item.envio);
        const digest = digestDe(canon);
        if (digest !== item.digest) return recusa('DIGEST_DIVERGENTE');
        await decidir(id, canon, digest);
        registrar('aprovado', 'OK');
        return congelar({ situacao: 'aprovado', id, digest });
      } catch (e) {
        registrar('recusado', codigoDe(e));
        return recusa(codigoDe(e));
      }
    },

    /**
     * Fluxo de UMA confirmação (ex.: voz lê de volta e ouve "sim"): registra o pedido e pede a evidência desse pedido.
     * Com `chaveIdempotencia`, se o mesmo pedido já está APROVADO e dentro do prazo, devolve-o sem perguntar de novo;
     * se já foi consumido ou rejeitado, a guarda recusa (nova tentativa exige nova chave e nova aprovação explícita).
     */
    async aprovarEnvio(envio, extra) {
      try {
        const canon = copiaCanonica(canonizar(envio)); // UMA canonização
        const digest = digestDe(canon);
        const p = guarda.solicitante.propor(canon, { ttlMs: extra?.ttlMs, chaveIdempotencia: extra?.chaveIdempotencia });
        if (p.digest !== digest) return recusa('DIGEST_DIVERGENTE');
        if (p.estado === 'aprovado') { // já aprovado de forma confiável e ainda válido: não duplica a confirmação
          registrar('ja-aprovado', 'OK');
          return congelar({ situacao: 'aprovado', id: p.id, digest, expiraEm: p.expiraEm, jaAprovado: true });
        }
        if (p.estado !== 'pendente') return recusa('ESTADO_INVALIDO');
        await decidir(p.id, canon, digest);
        registrar('aprovado', 'OK');
        return congelar({ situacao: 'aprovado', id: p.id, digest, expiraEm: p.expiraEm });
      } catch (e) {
        registrar('recusado', codigoDe(e));
        return recusa(codigoDe(e));
      }
    },

    /** Revoga (antes do consumo): pendente ou já aprovado vira rejeitado. */
    revogar(id) {
      try {
        guarda.aprovador.rejeitar({ id, canal });
        registrar('revogado', 'OK');
        return congelar({ situacao: 'rejeitado', id });
      } catch (e) {
        return recusa(codigoDe(e));
      }
    },
  });
}
