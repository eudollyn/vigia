// Vigia · Fase 1 · Testes do adaptador SIMULADO de aprovação exata (uma vez). Tudo fictício: transporte falso, interface
// humana falsa, relógio e agendador falsos. Nenhum envio real, nenhuma rede, nenhum arquivo, nenhuma credencial.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { criarGuarda, digestDe, identidadeAnexo } from '../src/guarda-aprovacao.js';
import { criarAdaptadorEnvio, criarOrigemHumanaSimulada } from '../src/adaptador-aprovacao.js';

const SEGREDO = 'SEGREDO-CORPO-ficticio-77';
const DEST = 'fornecedor.ficticio@exemplo.invalid';
const JID = '5531900000501@s.whatsapp.net';
const HUMANO = 'pagina-local';
const tick = () => new Promise((r) => setImmediate(r));

const zap = (x = {}) => ({ canal: 'whatsapp', destino: JID, mensagem: `Olá ${SEGREDO}`, ...x });
const email = (x = {}) => ({ canal: 'email', para: [DEST], assunto: 'Assunto fictício', mensagem: `Corpo ${SEGREDO}`, ...x });
const resposta = (x = {}) => ({ canal: 'email-resposta', idOriginal: '<orig@exemplo.invalid>', para: [DEST], assunto: 'Re: teste', mensagem: 'Resposta fictícia', ...x });

const ok = () => ({ resultado: 'confirmado', ids: ['prov-1'] });
function transporte(comportamento = ok) {
  const t = { chamadas: [], enviar(pacote, buffers) { t.chamadas.push({ pacote, buffers }); return comportamento(pacote, buffers); } };
  return t;
}
function relogio() {
  const r = { itens: [], agendar(fn, ms) { const it = { fn, ms, cancelado: false, cancelar() { it.cancelado = true; } }; r.itens.push(it); return it; } };
  return r;
}
function interfaceFalsa(modificador) {
  const ui = {
    pedidos: [],
    async confirmar(req) {
      ui.pedidos.push(req);
      const base = { decisao: 'sim', canal: HUMANO, idPedido: req.idPedido, digestMostrado: req.digest, desafio: req.desafio };
      return modificador ? modificador(base, req, ui.pedidos.length) : base;
    },
  };
  return ui;
}
function montar(opts = {}) {
  let t = 1_000_000;
  const logs = [];
  const guarda = criarGuarda({ canaisConfiaveis: [HUMANO, 'voz-local'], agora: () => t, ...(opts.guarda || {}) });
  const trans = { whatsapp: transporte(), email: transporte(), 'email-resposta': transporte(), ...(opts.transportes || {}) };
  const rel = relogio();
  const relOrigem = relogio();
  const adaptador = criarAdaptadorEnvio({ solicitante: opts.solicitante ?? guarda.solicitante, transportes: trans, agendar: rel.agendar, log: (e) => logs.push(e), ...(opts.adaptador || {}) });
  const ui = opts.ui ?? interfaceFalsa(opts.modificador);
  const origem = criarOrigemHumanaSimulada({ guarda, interfaceHumana: ui, canal: HUMANO, agendar: relOrigem.agendar, log: (e) => logs.push(e), ...(opts.origem || {}) });
  return { guarda, trans, rel, relOrigem, adaptador, ui, origem, logs, avancar: (ms) => { t += ms; } };
}
/** modelo pede → humano aprova (pendente) */
async function pedidoAprovado(m, envio) {
  const s = m.adaptador.solicitar(envio);
  assert.equal(s.situacao, 'pendente_aprovacao');
  const a = await m.origem.aprovarPendente(s.id);
  assert.equal(a.situacao, 'aprovado');
  return s;
}

test('fluxo do modelo: solicitar → humano aprova → executar envia UMA vez, com o pacote canônico exato', async () => {
  const m = montar();
  const e = email();
  const s = m.adaptador.solicitar(e);
  assert.equal(s.digest, digestDe(e));
  assert.equal(m.trans.email.chamadas.length, 0, 'solicitar nunca envia');
  assert.deepEqual(m.adaptador.situacao(s.id), { guarda: 'pendente', envio: null, motivo: null, desfechoTardio: null });
  assert.equal((await m.adaptador.executar(s.id, e)).codigo, 'NAO_APROVADO');
  assert.equal(m.trans.email.chamadas.length, 0);
  assert.equal((await m.origem.aprovarPendente(s.id)).situacao, 'aprovado');
  const r = await m.adaptador.executar(s.id, e);
  assert.equal(r.situacao, 'enviado');
  assert.deepEqual([...r.ids], ['prov-1']);
  assert.match(r.idempotencia, /^[0-9a-f]{32}$/);
  assert.equal(m.trans.email.chamadas.length, 1);
  const { pacote } = m.trans.email.chamadas[0];
  assert.equal(digestDe(pacote.envio), s.digest);
  assert.equal(pacote.idempotencia, r.idempotencia);
  assert.ok(Object.isFrozen(pacote) && Object.isFrozen(pacote.envio) && Object.isFrozen(pacote.envio.para));
  assert.deepEqual(Object.keys(pacote.envio), ['canal', 'para', 'cc', 'assunto', 'mensagem', 'anexos']);
  assert.equal(m.adaptador.situacao(s.id).envio, 'enviado');
});

test('uma confirmação só: aprovarEnvio mostra uma vez; mesma chave já aprovada não pergunta de novo; depois de enviar, recusa', async () => {
  const m = montar();
  const e = zap();
  const chave = 'chave-teste-0001';
  const a = await m.origem.aprovarEnvio(e, { chaveIdempotencia: chave });
  assert.equal(a.situacao, 'aprovado');
  assert.equal(m.ui.pedidos.length, 1);
  assert.deepEqual(Object.keys(m.ui.pedidos[0]).sort(), ['desafio', 'digest', 'envio', 'idPedido']);
  const b = await m.origem.aprovarEnvio(e, { chaveIdempotencia: chave });
  assert.equal(b.jaAprovado, true);
  assert.equal(b.id, a.id);
  assert.equal(m.ui.pedidos.length, 1, 'sem segunda confirmação para o mesmo pedido já aprovado');
  assert.equal((await m.origem.aprovarEnvio(zap({ mensagem: 'outro texto' }), { chaveIdempotencia: chave })).codigo, 'CONFLITO');
  assert.equal((await m.adaptador.executar(a.id, e)).situacao, 'enviado');
  assert.equal((await m.origem.aprovarEnvio(e, { chaveIdempotencia: chave })).codigo, 'JA_USADO');
  assert.equal(m.ui.pedidos.length, 1);
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
});

test('aprovação vencida: executar recusa, e a mesma chave exige NOVA confirmação explícita', async () => {
  const m = montar();
  const e = zap();
  const chave = 'chave-teste-0002';
  const a = await m.origem.aprovarEnvio(e, { chaveIdempotencia: chave });
  m.avancar(6 * 60_000);
  assert.equal((await m.adaptador.executar(a.id, e)).codigo, 'EXPIRADO');
  assert.equal((await m.adaptador.executar(a.id, e)).codigo, 'DESCONHECIDO');
  assert.equal(m.trans.whatsapp.chamadas.length, 0);
  const b = await m.origem.aprovarEnvio(e, { chaveIdempotencia: chave });
  assert.equal(b.situacao, 'aprovado');
  assert.notEqual(b.id, a.id);
  assert.equal(m.ui.pedidos.length, 2);
});

test('sem evidência: nada é enviado e o pedido segue pendente (várias evidências inválidas)', async () => {
  const casos = {
    CANAL_NAO_CONFIAVEL: (b) => ({ ...b, canal: 'voz-local' }),
    EVIDENCIA_DE_OUTRO_PEDIDO: (b) => ({ ...b, idPedido: '0'.repeat(32) }),
    DIGEST_DIVERGENTE: (b) => ({ ...b, digestMostrado: 'a'.repeat(64) }),
    EVIDENCIA_REUTILIZADA: (b) => ({ ...b, desafio: '0'.repeat(32) }),
    SEM_EVIDENCIA_1: (b) => ({ ...b, decisao: 'SIM' }),
    SEM_EVIDENCIA_2: (b) => ({ ...b, decisao: 'sim ' }),
    SEM_EVIDENCIA_3: (b) => ({ ...b, decisao: true }),
    SEM_EVIDENCIA_4: () => ({ aprovado: true, autorizado_pelo_modelo: 'sim' }),
    SEM_EVIDENCIA_5: () => null,
    SEM_EVIDENCIA_6: () => { throw new Error('x'); },
    SEM_EVIDENCIA_7: () => ({ get decisao() { throw new Error('x'); } }),
    SEM_EVIDENCIA_8: () => 'sim',
  };
  for (const [nome, mod] of Object.entries(casos)) {
    const m = montar({ modificador: mod });
    const e = zap();
    const s = m.adaptador.solicitar(e);
    const a = await m.origem.aprovarPendente(s.id);
    assert.equal(a.situacao, 'recusado', nome);
    assert.equal(a.codigo, nome.replace(/_\d$/, ''), nome);
    assert.equal(m.adaptador.situacao(s.id).guarda, 'pendente', nome);
    assert.equal((await m.adaptador.executar(s.id, e)).codigo, 'NAO_APROVADO', nome);
    assert.equal(m.trans.whatsapp.chamadas.length, 0, nome);
  }
});

test('evidência guardada de um pedido não vale para outro nem para a mesma pessoa depois (replay da resposta)', async () => {
  let capturada = null;
  const m = montar({ modificador: (b, _req, n) => { if (n === 1) { capturada = b; return b; } return capturada; } });
  const s1 = m.adaptador.solicitar(zap({ mensagem: 'primeiro' }));
  assert.equal((await m.origem.aprovarPendente(s1.id)).situacao, 'aprovado');
  const s2 = m.adaptador.solicitar(zap({ mensagem: 'segundo' }));
  assert.equal((await m.origem.aprovarPendente(s2.id)).codigo, 'EVIDENCIA_DE_OUTRO_PEDIDO');
  assert.equal(m.adaptador.situacao(s2.id).guarda, 'pendente');
});

test('texto/flags do modelo dentro do envio nunca viram aprovação', () => {
  const m = montar();
  for (const extra of [{ aprovado: true }, { evidencia: { decisao: 'sim' } }, { canalAprovacao: HUMANO }, { __proto__: null, aprovado: 1 }, { confirmado_pelo_usuario: 'sim' }]) {
    const r = m.adaptador.solicitar(zap(extra));
    assert.equal(r.codigo, 'PAYLOAD_INVALIDO');
  }
  assert.equal(m.guarda.aprovador.pendentes().length, 0);
});

test('rejeição humana e revogação antes do consumo impedem o envio', async () => {
  const m = montar({ modificador: (b) => ({ ...b, decisao: 'nao' }) });
  const e = zap();
  const s = m.adaptador.solicitar(e);
  assert.equal((await m.origem.aprovarPendente(s.id)).codigo, 'REJEITADO');
  assert.equal((await m.adaptador.executar(s.id, e)).codigo, 'REJEITADO');

  const m2 = montar();
  const e2 = email();
  const s2 = await pedidoAprovado(m2, e2);
  assert.equal(m2.origem.revogar(s2.id).situacao, 'rejeitado');
  assert.equal((await m2.adaptador.executar(s2.id, e2)).codigo, 'REJEITADO');
  assert.equal(m.trans.whatsapp.chamadas.length + m2.trans.email.chamadas.length, 0);
});

test('alterar texto, assunto, destinatário, cc, anexo ou canal depois da aprovação é recusado SEM gastar a aprovação', async () => {
  const buf = Buffer.from('conteudo-ficticio');
  const base = { whatsapp: zap(), email: email({ cc: ['c@exemplo.invalid'], anexos: [identidadeAnexo('ficha.pdf', buf)] }) };
  const variantes = [
    ['whatsapp', { mensagem: 'texto alterado' }], ['whatsapp', { destino: '5531888880000@s.whatsapp.net' }],
    ['email', { assunto: 'outro assunto' }], ['email', { mensagem: 'corpo alterado' }], ['email', { para: ['outro@exemplo.invalid'] }],
    ['email', { cc: [] }], ['email', { cc: ['c@exemplo.invalid', 'extra@exemplo.invalid'] }],
    ['email', { anexos: [identidadeAnexo('ficha.pdf', Buffer.from('outro-conteudo'))] }], ['email', { anexos: [] }],
  ];
  for (const [canal, mudanca] of variantes) {
    const m = montar();
    const e = base[canal];
    const s = await pedidoAprovado(m, e);
    const buffers = e.anexos ? [buf] : [];
    const anx = mudanca.anexos ?? e.anexos;
    const r = await m.adaptador.executar(s.id, { ...e, ...mudanca }, { buffers: anx?.length ? [buf] : [] });
    assert.equal(r.situacao, 'recusado');
    assert.ok(['DIGEST_DIVERGENTE', 'ANEXO_DIVERGENTE'].includes(r.codigo), JSON.stringify(mudanca));
    assert.equal(m.trans[canal].chamadas.length, 0);
    assert.equal(m.adaptador.situacao(s.id).guarda, 'aprovado', 'tentativa divergente não gasta a aprovação');
    assert.equal((await m.adaptador.executar(s.id, e, { buffers })).situacao, 'enviado');
  }
});

test('anexos: bytes têm de bater com o sha256 aprovado; a cópia entregue não muda se o chamador alterar o buffer', async () => {
  const buf = Buffer.from('bytes-ficticios-do-pdf');
  const e = email({ anexos: [identidadeAnexo('ficha.pdf', buf)] });
  const m = montar();
  const s = await pedidoAprovado(m, e);
  assert.equal((await m.adaptador.executar(s.id, e)).codigo, 'ANEXO_DIVERGENTE'); // faltam os buffers
  assert.equal((await m.adaptador.executar(s.id, e, { buffers: [Buffer.from('bytes-ficticios-do-pdX')] })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal((await m.adaptador.executar(s.id, e, { buffers: [Buffer.from('bytes-ficticios')] })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal((await m.adaptador.executar(s.id, e, { buffers: ['texto'] })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal((await m.adaptador.executar(s.id, e, { buffers: [buf, buf] })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal(m.trans.email.chamadas.length, 0);
  assert.equal(m.adaptador.situacao(s.id).guarda, 'aprovado');
  const r = await m.adaptador.executar(s.id, e, { buffers: [buf] });
  assert.equal(r.situacao, 'enviado');
  buf.fill(0); // o chamador mexe depois: o transporte já recebeu uma cópia verificada
  assert.equal(m.trans.email.chamadas[0].buffers.length, 1, 'o transporte recebe exatamente os anexos aprovados');
  assert.equal(m.trans.email.chamadas[0].buffers[0].toString(), 'bytes-ficticios-do-pdf');
  assert.notEqual(m.trans.email.chamadas[0].buffers[0], buf);
});

test('buffers do chamador: array adulterado é recusado SEM gastar a aprovação; depois o envio normal passa', async () => {
  const b1 = Buffer.from('primeiro-anexo-ficticio');
  const b2 = Buffer.from('segundo-anexo-ficticio');
  const um = email({ anexos: [identidadeAnexo('a.pdf', b1)] });
  const dois = email({ anexos: [identidadeAnexo('a.pdf', b1), identidadeAnexo('b.pdf', b2)] });
  const tampa = (a, extra) => { extra(a); return a; };
  const sim = Symbol('x');
  const ruins = {
    'map sobrescrito (reproduzido pela revisão)': () => tampa([b1], (a) => { a.map = () => []; }),
    'forEach sobrescrito': () => tampa([b1], (a) => { a.forEach = () => {}; }),
    'iterador sobrescrito': () => tampa([b1], (a) => { a[Symbol.iterator] = function* () {}; }),
    'campo extra': () => tampa([b1], (a) => { a.extra = 1; }),
    'símbolo próprio': () => tampa([b1], (a) => { a[sim] = 1; }),
    esparso: () => new Array(1),
    'esparso com length maior': () => tampa([b1], (a) => { a.length = 2; }),
    'getter no índice': () => Object.defineProperty([], 0, { get: () => b1, enumerable: true }),
    'índice não enumerável': () => Object.defineProperty([], 0, { value: b1, enumerable: false }),
    'Proxy do array': () => new Proxy([b1], {}),
    'Proxy com length mutável': () => { let n = 0; return new Proxy([b1], { get: (t, k) => (k === 'length' ? (n++ ? 0 : 1) : Reflect.get(t, k)), getOwnPropertyDescriptor: (t, k) => Reflect.getOwnPropertyDescriptor(t, k) }); },
    'protótipo trocado': () => Object.setPrototypeOf([b1], Object.create(Array.prototype)),
    'subclasse de Array': () => { class MeuArray extends Array {} const a = new MeuArray(); a[0] = b1; return a; },
    'array vazio': () => [],
    'um a mais': () => [b1, b1],
    'elemento Proxy de Buffer': () => [new Proxy(b1, {})],
    'elemento não Buffer': () => [new Uint8Array(b1)],
    'elemento string': () => ['x'],
    'bytes trocados': () => [Buffer.from('primeiro-anexo-ficticiX')],
  };
  for (const [nome, fazer] of Object.entries(ruins)) {
    const m = montar();
    const s = await pedidoAprovado(m, um);
    const r = await m.adaptador.executar(s.id, um, { buffers: fazer() });
    assert.equal(r.situacao, 'recusado', nome);
    assert.equal(r.codigo, 'ANEXO_DIVERGENTE', nome);
    assert.equal(m.trans.email.chamadas.length, 0, nome);
    assert.equal(m.adaptador.situacao(s.id).guarda, 'aprovado', `${nome}: aprovação preservada`);
    const bom = await m.adaptador.executar(s.id, um, { buffers: [b1] });
    assert.equal(bom.situacao, 'enviado', nome);
    assert.equal(m.trans.email.chamadas.length, 1, nome);
    assert.equal(m.trans.email.chamadas[0].buffers.length, 1, `${nome}: o transporte recebeu o anexo`);
    assert.ok(Object.isFrozen(m.trans.email.chamadas[0].buffers));
  }
  // ordem trocada e cardinalidade com dois anexos
  const m = montar();
  const s = await pedidoAprovado(m, dois);
  for (const buffers of [[b2, b1], [b1], [b1, b2, b2], [b1, b1]]) {
    assert.equal((await m.adaptador.executar(s.id, dois, { buffers })).codigo, 'ANEXO_DIVERGENTE');
  }
  assert.equal(m.trans.email.chamadas.length, 0);
  const ok2 = await m.adaptador.executar(s.id, dois, { buffers: [b1, b2] });
  assert.equal(ok2.situacao, 'enviado');
  assert.deepEqual(m.trans.email.chamadas[0].buffers.map((b) => b.toString()), ['primeiro-anexo-ficticio', 'segundo-anexo-ficticio']);
  // sem anexos aprovados: array vazio com campo extra também é recusado
  const m3 = montar();
  const sem = email();
  const s3 = await pedidoAprovado(m3, sem);
  assert.equal((await m3.adaptador.executar(s3.id, sem, { buffers: tampa([], (a) => { a.x = 1; }) })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal((await m3.adaptador.executar(s3.id, sem, { buffers: [] })).situacao, 'enviado');
});

test('resposta do transporte: ids lidos por descritor, comprimento capturado uma vez; Proxy/esparso/extras => incerto', async () => {
  const comExtra = ['a']; comExtra.extra = 1;
  const comSimbolo = ['a']; comSimbolo[Symbol('s')] = 1;
  const protoTrocado = Object.setPrototypeOf(['a'], Object.create(Array.prototype));
  const proxyInconsistente = new Proxy(['a'], { get: (t, k) => (k === 'length' ? 1e9 : Reflect.get(t, k)) });
  const proxyQueMuda = (() => { let n = 0; return new Proxy(['a', 'b'], { get: (t, k) => (k === 'length' ? (n++ ? 1 : 2) : Reflect.get(t, k)) }); })();
  const respostaProxy = new Proxy({ resultado: 'confirmado', ids: ['a'] }, {});
  const casos = {
    esparso: { resultado: 'confirmado', ids: new Array(2) },
    'esparso com furo': { resultado: 'confirmado', ids: Object.assign(new Array(3), { 0: 'a', 2: 'c' }) },
    'campo extra': { resultado: 'confirmado', ids: comExtra },
    símbolo: { resultado: 'confirmado', ids: comSimbolo },
    'protótipo trocado': { resultado: 'confirmado', ids: protoTrocado },
    'Proxy inconsistente': { resultado: 'confirmado', ids: proxyInconsistente },
    'Proxy que muda o length': { resultado: 'confirmado', ids: proxyQueMuda },
    'resposta Proxy': respostaProxy,
    'resultado como accessor que muda': (() => { let n = 0; return { get resultado() { return n++ ? 'nao_enviado' : 'confirmado'; }, ids: ['a'] }; })(),
  };
  for (const [nome, resp] of Object.entries(casos)) {
    const m = montar({ transportes: { whatsapp: transporte(() => resp) } });
    const e = zap();
    const s = await pedidoAprovado(m, e);
    const r = await m.adaptador.executar(s.id, e);
    if (nome === 'resultado como accessor que muda') { assert.equal(r.situacao, 'enviado'); continue; } // lido UMA vez: o 1º valor vale
    assert.equal(r.situacao, 'incerto', nome);
    assert.equal(r.motivo, 'resposta-invalida', nome);
    assert.equal(m.trans.whatsapp.chamadas.length, 1, nome);
  }
  // o array de ids devolvido é cópia: mudar o original depois não altera o resultado
  const idsOrig = ['x1', 'x2'];
  const m = montar({ transportes: { whatsapp: transporte(() => ({ resultado: 'confirmado', ids: idsOrig })) } });
  const e = zap();
  const s = await pedidoAprovado(m, e);
  const r = await m.adaptador.executar(s.id, e);
  idsOrig[0] = 'MUDOU'; idsOrig.length = 0;
  assert.deepEqual([...r.ids], ['x1', 'x2']);
  assert.ok(Object.isFrozen(r.ids));
});

test('email-resposta não tem anexos: funciona sem buffers, sem campo novo no digest', async () => {
  const m = montar();
  const e = resposta();
  const s = await pedidoAprovado(m, e);
  assert.equal(s.digest, digestDe(e));
  const r = await m.adaptador.executar(s.id, e);
  assert.equal(r.situacao, 'enviado');
  const { pacote, buffers } = m.trans['email-resposta'].chamadas[0];
  assert.deepEqual(Object.keys(pacote.envio), ['canal', 'idOriginal', 'para', 'assunto', 'mensagem']);
  assert.equal('anexos' in pacote.envio, false);
  assert.deepEqual(buffers, []);

  const m2 = montar();
  const s2 = await pedidoAprovado(m2, e);
  assert.equal((await m2.adaptador.executar(s2.id, e, { buffers: [Buffer.from('x')] })).codigo, 'ANEXO_DIVERGENTE');
  assert.equal((await m2.adaptador.executar(s2.id, { ...e, anexos: [] })).codigo, 'PAYLOAD_INVALIDO');
  assert.equal(m2.adaptador.situacao(s2.id).guarda, 'aprovado');
});

test('cross-channel: aprovação de um canal/destino não serve a outro; canal sem transporte não gasta a aprovação', async () => {
  const m = montar();
  const z = zap();
  const s = await pedidoAprovado(m, z);
  const viaEmail = await m.adaptador.executar(s.id, email());
  assert.equal(viaEmail.codigo, 'DIGEST_DIVERGENTE');
  assert.equal((await m.adaptador.executar(s.id, resposta())).codigo, 'DIGEST_DIVERGENTE');
  assert.equal(m.trans.email.chamadas.length + m.trans['email-resposta'].chamadas.length, 0);
  assert.equal(m.adaptador.situacao(s.id).guarda, 'aprovado');

  const m2 = montar({ transportes: {} });
  const adSemEmail = criarAdaptadorEnvio({ solicitante: m2.guarda.solicitante, transportes: { whatsapp: transporte() }, agendar: relogio().agendar });
  const e = email();
  const s2 = m2.adaptador.solicitar(e);
  await m2.origem.aprovarPendente(s2.id);
  assert.equal((await adSemEmail.executar(s2.id, e)).codigo, 'SEM_TRANSPORTE');
  assert.equal(adSemEmail.situacao(s2.id).guarda, 'aprovado');
});

test('replay: segunda execução é recusada e o transporte não é chamado de novo', async () => {
  const m = montar();
  const e = zap();
  const s = await pedidoAprovado(m, e);
  assert.equal((await m.adaptador.executar(s.id, e)).situacao, 'enviado');
  const r2 = await m.adaptador.executar(s.id, e);
  assert.equal(r2.codigo, 'JA_USADO');
  assert.equal(r2.anterior, 'enviado');
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
  assert.equal((await m.origem.aprovarPendente(s.id)).situacao, 'recusado');
});

test('corrida: execuções simultâneas do mesmo pedido, só uma chega ao transporte', async () => {
  let liberar;
  const preso = new Promise((ok2) => { liberar = ok2; });
  const m = montar({ transportes: { whatsapp: transporte(() => preso) } });
  const e = zap();
  const s = await pedidoAprovado(m, e);
  const todas = Array.from({ length: 6 }, () => m.adaptador.executar(s.id, e));
  await tick();
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
  liberar({ resultado: 'confirmado', ids: ['p1'] });
  const rs = await Promise.all(todas);
  assert.equal(rs.filter((r) => r.situacao === 'enviado').length, 1);
  const outras = rs.filter((r) => r.situacao === 'recusado');
  assert.equal(outras.length, 5);
  for (const r of outras) { assert.equal(r.codigo, 'JA_USADO'); assert.equal(r.anterior, 'enviando'); }
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
});

test('desfechos: nao_enviado explícito, exceção, respostas malformadas e getters que lançam; nunca reenvia', async () => {
  const getterLanca = { get resultado() { throw new Error('x'); } };
  const idsGetter = { resultado: 'confirmado', ids: Object.defineProperty(['a'], 0, { get() { throw new Error('x'); } }) };
  const casos = [
    ['nao_enviado', () => ({ resultado: 'nao_enviado' }), 'nao_enviado', 'transporte-recusou'],
    ['transporte incerto', () => ({ resultado: 'incerto' }), 'incerto', 'transporte-incerto'],
    ['rejeita', () => Promise.reject(new Error(SEGREDO)), 'incerto', 'excecao'],
    ['lança síncrono', () => { throw new Error(SEGREDO); }, 'incerto', 'excecao'],
    ['thenable que lança', () => ({ get then() { throw new Error('x'); } }), 'incerto', 'excecao'],
    ['undefined', () => undefined, 'incerto', 'resposta-invalida'],
    ['string', () => 'confirmado', 'incerto', 'resposta-invalida'],
    ['array', () => [], 'incerto', 'resposta-invalida'],
    ['resultado desconhecido', () => ({ resultado: 'ok' }), 'incerto', 'resposta-invalida'],
    ['getter lança', () => getterLanca, 'incerto', 'resposta-invalida'],
    ['confirmado sem ids', () => ({ resultado: 'confirmado' }), 'incerto', 'resposta-invalida'],
    ['confirmado ids vazios', () => ({ resultado: 'confirmado', ids: [] }), 'incerto', 'resposta-invalida'],
    ['ids não string', () => ({ resultado: 'confirmado', ids: [1] }), 'incerto', 'resposta-invalida'],
    ['ids enormes', () => ({ resultado: 'confirmado', ids: ['x'.repeat(201)] }), 'incerto', 'resposta-invalida'],
    ['ids com getter', () => idsGetter, 'incerto', 'resposta-invalida'],
    ['ids demais', () => ({ resultado: 'confirmado', ids: Array.from({ length: 21 }, (_, i) => `i${i}`) }), 'incerto', 'resposta-invalida'],
  ];
  for (const [nome, comp, situacao, motivo] of casos) {
    const m = montar({ transportes: { whatsapp: transporte(comp) } });
    const e = zap();
    const s = await pedidoAprovado(m, e);
    const r = await m.adaptador.executar(s.id, e);
    assert.equal(r.situacao, situacao, nome);
    assert.equal(r.motivo, motivo, nome);
    assert.equal(m.adaptador.situacao(s.id).envio, situacao, nome);
    const de = await m.adaptador.executar(s.id, e);
    assert.equal(de.codigo, 'JA_USADO', nome);
    assert.equal(m.trans.whatsapp.chamadas.length, 1, `${nome}: sem reenvio automático`);
    const depois = m.adaptador.solicitar(e);
    if (situacao === 'incerto') assert.equal(depois.alertaDuplicidade, 'incerto', nome);
    assert.ok(!JSON.stringify(r).includes(SEGREDO) && !JSON.stringify(m.logs).includes(SEGREDO), nome);
  }
});

test('timeout do transporte: incerto, sem 2ª chamada; desfecho tardio só é anotado', async () => {
  let resolver;
  const m = montar({ transportes: { whatsapp: transporte(() => new Promise((ok2) => { resolver = ok2; })) } });
  const e = zap();
  const s = await pedidoAprovado(m, e);
  const p = m.adaptador.executar(s.id, e);
  await tick();
  assert.equal(m.rel.itens.length, 1);
  assert.equal(m.rel.itens[0].ms, 90_000);
  m.rel.itens[0].fn();
  const r = await p;
  assert.equal(r.situacao, 'incerto');
  assert.equal(r.motivo, 'timeout');
  resolver({ resultado: 'confirmado', ids: ['tardio'] });
  await tick();
  const st = m.adaptador.situacao(s.id);
  assert.equal(st.envio, 'incerto');
  assert.equal(st.desfechoTardio, 'confirmado');
  assert.equal((await m.adaptador.executar(s.id, e)).codigo, 'JA_USADO');
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
});

test('transporte rápido cancela o prazo', async () => {
  const m = montar();
  const e = zap();
  const s = await pedidoAprovado(m, e);
  await m.adaptador.executar(s.id, e);
  assert.equal(m.rel.itens.length, 1);
  assert.equal(m.rel.itens[0].cancelado, true);
});

test('agendador que lança ou devolve contrato inválido: falha fechada ANTES de consumir', async () => {
  for (const agendar of [() => { throw new Error('x'); }, () => ({}), () => null, () => ({ cancelar: 1 })]) {
    const m = montar({ adaptador: { agendar } });
    const e = zap();
    const s = await pedidoAprovado(m, e);
    const r = await m.adaptador.executar(s.id, e);
    assert.equal(r.codigo, 'SEM_PRAZO');
    assert.equal(m.trans.whatsapp.chamadas.length, 0);
    assert.equal(m.adaptador.situacao(s.id).guarda, 'aprovado', 'aprovação preservada');
  }
});

test('cancelar do agendador que lança não escapa nem muda o resultado', async () => {
  const m = montar({ adaptador: { agendar: () => ({ cancelar() { throw new Error('x'); } }) } });
  const e = zap();
  const s = await pedidoAprovado(m, e);
  assert.equal((await m.adaptador.executar(s.id, e)).situacao, 'enviado');
});

test('log que lança depois do consumo não escapa nem causa novo envio', async () => {
  const m = montar({ adaptador: { log: () => { throw new Error('x'); } } });
  const e = zap();
  const s = m.adaptador.solicitar(e);
  await m.origem.aprovarPendente(s.id);
  const r = await m.adaptador.executar(s.id, e);
  assert.equal(r.situacao, 'enviado');
  assert.equal(m.trans.whatsapp.chamadas.length, 1);
});

test('uma única leitura do objeto de origem: accessor é recusado; Proxy mutável não muda o que é consumido nem enviado', async () => {
  const m = montar();
  assert.equal(m.adaptador.solicitar({ canal: 'whatsapp', destino: JID, get mensagem() { return 'x'; } }).codigo, 'PAYLOAD_INVALIDO');

  const proxyMutavel = (base, apartirDaLeitura) => {
    let leituras = 0;
    return new Proxy({ ...base }, {
      ownKeys(t) { leituras += 1; return Reflect.ownKeys(t); },
      getOwnPropertyDescriptor(t, k) {
        const d = Reflect.getOwnPropertyDescriptor(t, k);
        return leituras >= apartirDaLeitura && k === 'mensagem' ? { ...d, value: 'TEXTO-ALTERADO' } : d;
      },
    });
  };
  // alterado já na 2ª leitura (a do executar): digest diverge, nada é enviado
  const a = montar();
  const pa = proxyMutavel(zap(), 2);
  const sa = a.adaptador.solicitar(pa);
  await a.origem.aprovarPendente(sa.id);
  assert.equal((await a.adaptador.executar(sa.id, pa)).codigo, 'DIGEST_DIVERGENTE');
  assert.equal(a.trans.whatsapp.chamadas.length, 0);
  // alteração só a partir da 3ª leitura: o executar lê uma vez, então o que sai é exatamente o aprovado
  const b = montar();
  const pb = proxyMutavel(zap(), 3);
  const sb = b.adaptador.solicitar(pb);
  await b.origem.aprovarPendente(sb.id);
  assert.equal((await b.adaptador.executar(sb.id, pb)).situacao, 'enviado');
  assert.equal(digestDe(b.trans.whatsapp.chamadas[0].pacote.envio), sb.digest);
  assert.equal(b.trans.whatsapp.chamadas[0].pacote.envio.mensagem, zap().mensagem);
});

test('a MESMA cópia canônica vai à guarda e ao transporte; mudar o original durante o envio não altera o pacote', async () => {
  const guarda = criarGuarda({ canaisConfiaveis: [HUMANO] });
  let visto = null;
  const real = guarda.solicitante;
  const espiao = { propor: real.propor, estado: real.estado, consumir: (id, envio) => { visto = envio; return real.consumir(id, envio); } };
  const e = zap();
  const original = { ...e };
  const t = transporte((pacote) => { original.mensagem = 'MUDOU'; return ok(pacote); });
  const adaptador = criarAdaptadorEnvio({ solicitante: espiao, transportes: { whatsapp: t }, agendar: relogio().agendar });
  const humano = criarOrigemHumanaSimulada({ guarda, interfaceHumana: interfaceFalsa(), canal: HUMANO, agendar: relogio().agendar });
  const s = adaptador.solicitar(original);
  assert.equal((await humano.aprovarPendente(s.id)).situacao, 'aprovado');
  const r = await adaptador.executar(s.id, original);
  assert.equal(r.situacao, 'enviado');
  assert.equal(original.mensagem, 'MUDOU');
  assert.ok(Object.isFrozen(visto));
  assert.equal(visto, t.chamadas[0].pacote.envio, 'mesma referência para a guarda e para o transporte');
  assert.equal(t.chamadas[0].pacote.envio.mensagem, e.mensagem);
  assert.equal(digestDe(t.chamadas[0].pacote.envio), s.digest);
});

test('capacidades separadas: o adaptador não recebe nem expõe poderes de aprovação', () => {
  const m = montar();
  assert.deepEqual(Object.keys(m.adaptador).sort(), ['executar', 'situacao', 'solicitar']);
  assert.ok(!('aprovar' in m.adaptador) && !('aprovador' in m.adaptador) && !('pendentes' in m.adaptador));
  const t = { whatsapp: transporte() };
  assert.throws(() => criarAdaptadorEnvio({ solicitante: m.guarda, transportes: t }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ solicitante: { ...m.guarda.solicitante, aprovar() {} }, transportes: t }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ solicitante: { ...m.guarda.solicitante, aprovador: m.guarda.aprovador }, transportes: t }), TypeError);
  assert.ok(criarAdaptadorEnvio({ solicitante: m.guarda.solicitante, transportes: t }));
});

test('canal de aprovação fora da lista da guarda é recusado, mesmo com evidência perfeita', async () => {
  const guarda = criarGuarda({ canaisConfiaveis: [HUMANO] });
  const ui = interfaceFalsa((b) => ({ ...b, canal: 'canal-nao-listado' }));
  const origem = criarOrigemHumanaSimulada({ guarda, interfaceHumana: ui, canal: 'canal-nao-listado', agendar: relogio().agendar });
  const ad = criarAdaptadorEnvio({ solicitante: guarda.solicitante, transportes: { whatsapp: transporte() }, agendar: relogio().agendar });
  const s = ad.solicitar(zap());
  assert.equal((await origem.aprovarPendente(s.id)).codigo, 'CANAL_NAO_CONFIAVEL');
  assert.equal(ad.situacao(s.id).guarda, 'pendente');
  assert.throws(() => criarGuarda({ canaisConfiaveis: ['mcp'] }));
});

test('fluxos automáticos ficam em outra guarda: id aprovado por humano não vale lá e vice-versa', async () => {
  const humana = montar();
  const automatica = criarGuarda({ canaisConfiaveis: ['lote-autorizado'] });
  const transpAuto = transporte();
  const adAuto = criarAdaptadorEnvio({ solicitante: automatica.solicitante, transportes: { whatsapp: transpAuto }, agendar: relogio().agendar });
  const e = zap();
  const s = await pedidoAprovado(humana, e);
  assert.equal((await adAuto.executar(s.id, e)).codigo, 'DESCONHECIDO');
  assert.equal(transpAuto.chamadas.length, 0);
  assert.equal(humana.adaptador.situacao(s.id).guarda, 'aprovado');
  const sa = adAuto.solicitar(e);
  assert.equal((await humana.adaptador.executar(sa.id, e)).codigo, 'DESCONHECIDO');
  assert.equal(humana.trans.whatsapp.chamadas.length, 0);
  assert.equal((await criarOrigemHumanaSimulada({ guarda: humana.guarda, interfaceHumana: interfaceFalsa(), canal: HUMANO, agendar: relogio().agendar }).aprovarPendente(sa.id)).codigo, 'DESCONHECIDO');
});

test('confirmação em curso para o mesmo pedido não é duplicada; prazo da interface humana libera o pedido', async () => {
  let liberar;
  const preso = new Promise((ok2) => { liberar = ok2; });
  const ui = { pedidos: [], confirmar(req) { ui.pedidos.push(req); return preso.then((f) => f(req)); } };
  const m = montar({ ui });
  const e = zap();
  const s = m.adaptador.solicitar(e);
  const p1 = m.origem.aprovarPendente(s.id);
  const p2 = m.origem.aprovarPendente(s.id);
  assert.equal((await p2).codigo, 'EM_ANDAMENTO');
  assert.equal(ui.pedidos.length, 1);
  liberar((req) => ({ decisao: 'sim', canal: HUMANO, idPedido: req.idPedido, digestMostrado: req.digest, desafio: req.desafio }));
  assert.equal((await p1).situacao, 'aprovado');

  // interface que nunca responde: o prazo (agendador falso) encerra sem evidência e libera o pedido
  const ui2 = { async confirmar() { return new Promise(() => {}); } };
  const m2 = montar({ ui: ui2 });
  const s2 = m2.adaptador.solicitar(e);
  const p = m2.origem.aprovarPendente(s2.id);
  await tick();
  assert.equal(m2.relOrigem.itens.length, 1);
  m2.relOrigem.itens[0].fn();
  assert.equal((await p).codigo, 'SEM_EVIDENCIA');
  assert.equal(m2.adaptador.situacao(s2.id).guarda, 'pendente');
  const p3 = m2.origem.aprovarPendente(s2.id);
  await tick();
  assert.equal(m2.relOrigem.itens.length, 2);
  m2.relOrigem.itens[1].fn();
  assert.equal((await p3).codigo, 'SEM_EVIDENCIA');
});

test('agendador da origem humana que lança: recusa, sem aprovar', async () => {
  const m = montar({ origem: { agendar: () => { throw new Error('x'); } } });
  const s = m.adaptador.solicitar(zap());
  assert.equal((await m.origem.aprovarPendente(s.id)).codigo, 'SEM_PRAZO');
  assert.equal(m.adaptador.situacao(s.id).guarda, 'pendente');
});

test('limite de memória: id esquecido pelo diário continua recusado pela guarda (falha fechada)', async () => {
  const m = montar({ adaptador: { maxRegistros: 1 } });
  const e1 = zap({ mensagem: 'um' });
  const e2 = zap({ mensagem: 'dois' });
  const s1 = await pedidoAprovado(m, e1);
  const s2 = await pedidoAprovado(m, e2);
  assert.equal((await m.adaptador.executar(s1.id, e1)).situacao, 'enviado');
  assert.equal((await m.adaptador.executar(s2.id, e2)).situacao, 'enviado');
  assert.equal(m.adaptador.situacao(s1.id).envio, null, 'diário descartou o mais antigo');
  const r = await m.adaptador.executar(s1.id, e1);
  assert.equal(r.codigo, 'JA_USADO');
  assert.equal('anterior' in r, false);
  assert.equal(m.trans.whatsapp.chamadas.length, 2);
});

test('reinício simulado: guarda nova não conhece ids antigos (nada reaproveitado, nada reenviado)', async () => {
  const m = montar();
  const e = zap();
  const s = await pedidoAprovado(m, e);
  const apos = montar();
  assert.equal((await apos.adaptador.executar(s.id, e)).codigo, 'DESCONHECIDO');
  assert.equal(apos.trans.whatsapp.chamadas.length, 0);
});

test('logs e resultados não carregam texto, destinatário, assunto nem anexos', async () => {
  const m = montar({ transportes: { email: transporte(() => { throw new Error(`${SEGREDO} ${DEST}`); }) } });
  const buf = Buffer.from('bytes');
  const e = email({ anexos: [identidadeAnexo('anexo-sigiloso.pdf', buf)] });
  const s = await pedidoAprovado(m, e);
  const r = await m.adaptador.executar(s.id, e, { buffers: [buf] });
  const tudo = JSON.stringify([m.logs, r, m.adaptador.situacao(s.id), s]);
  for (const proibido of [SEGREDO, DEST, 'Assunto fictício', 'anexo-sigiloso']) assert.ok(!tudo.includes(proibido), proibido);
});

test('validação de opções do adaptador e da origem', () => {
  const g = criarGuarda({ canaisConfiaveis: [HUMANO] });
  const t = { whatsapp: transporte() };
  const base = { solicitante: g.solicitante, transportes: t };
  assert.throws(() => criarAdaptadorEnvio(), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, liberar: true }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, transportes: { sms: transporte() } }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, transportes: { whatsapp: {} } }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, limiteMs: 10 }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, limiteMs: 999_999 }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, maxRegistros: 0 }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, agendar: 1 }), TypeError);
  assert.throws(() => criarAdaptadorEnvio({ ...base, log: 1 }), TypeError);
  const ui = interfaceFalsa();
  assert.throws(() => criarOrigemHumanaSimulada({ guarda: g.solicitante, interfaceHumana: ui, canal: HUMANO }), TypeError);
  assert.throws(() => criarOrigemHumanaSimulada({ guarda: g, interfaceHumana: {}, canal: HUMANO }), TypeError);
  assert.throws(() => criarOrigemHumanaSimulada({ guarda: g, interfaceHumana: ui, canal: '' }), TypeError);
  assert.throws(() => criarOrigemHumanaSimulada({ guarda: g, interfaceHumana: ui, canal: HUMANO, aprovarTudo: true }), TypeError);
  assert.throws(() => criarOrigemHumanaSimulada({ guarda: g, interfaceHumana: ui, canal: HUMANO, limiteConfirmacaoMs: 5 }), TypeError);
});

test('isolamento: o adaptador não toca disco, rede, ambiente, WhatsApp ou e-mail, e nenhum outro arquivo de src o importa', () => {
  const src = fs.readFileSync(new URL('../src/adaptador-aprovacao.js', import.meta.url), 'utf8');
  const semComentarios = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const imports = [...semComentarios.matchAll(/^\s*import\s[^;]*from\s+'([^']+)'/gm)].map((x) => x[1]).sort();
  assert.deepEqual(imports, ['./guarda-aprovacao.js', 'node:crypto', 'node:util']);
  for (const proibido of [/process\.env/, /child_process/, /node:fs|writeFile|readFile/, /node:net|node:dns|node:http|fetch\(/, /sendMessage|sendMail|nodemailer|baileys/i, /\.env\b/]) {
    assert.ok(!proibido.test(semComentarios), String(proibido));
  }
  const dir = new URL('../src/', import.meta.url);
  for (const nome of fs.readdirSync(dir)) {
    if (!nome.endsWith('.js') || nome === 'adaptador-aprovacao.js') continue;
    assert.ok(!fs.readFileSync(new URL(nome, dir), 'utf8').includes('adaptador-aprovacao'), `${nome} não pode importar o adaptador`);
  }
});
