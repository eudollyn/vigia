// Vigia · Fase 1 · Testes sintéticos da guarda de aprovação (módulo isolado; nenhuma integração real, nenhum envio).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { ErroAprovacao, criarGuarda, digestDe, identidadeAnexo } from '../src/guarda-aprovacao.js';

const SEGREDO = 'SEGREDO-CORPO-12345';
const DEST = 'cliente.secreto@exemplo.com.br';
const ASSUNTO = 'Assunto-Confidencial-XYZ';
const humano = 'pagina-local';

const email = (x = {}) => ({ canal: 'email', para: [DEST], assunto: ASSUNTO, mensagem: `Segue ${SEGREDO}`, ...x });
const zap = (x = {}) => ({ canal: 'whatsapp', destino: '5531900000501@s.whatsapp.net', mensagem: 'Olá teste', ...x });
const anexo = (conteudo, nome = 'ficha.pdf') => identidadeAnexo(nome, Buffer.from(conteudo));

function novo(opts = {}) {
  let t = 1_000_000;
  const logs = [];
  const g = criarGuarda({ canaisConfiaveis: [humano, 'voz-local'], agora: () => t, log: (e) => logs.push(e), ...opts });
  return { ...g, guarda: g, logs, avancar: (ms) => { t += ms; }, relogio: (v) => { t = v; } };
}
const codigo = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ErroAprovacao, `esperava ErroAprovacao, veio ${e?.stack || e}`);
    return e.code;
  }
  return null;
};
// propõe e aprova como o humano faria
function aprovado(g, envio, extra) {
  const p = g.solicitante.propor(envio, extra);
  g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano });
  return p;
}

test('fluxo completo: propor → aprovar → consumir uma única vez', () => {
  const g = novo();
  const e = email();
  const p = g.solicitante.propor(e);
  assert.equal(p.estado, 'pendente');
  assert.equal(p.digest, digestDe(e));
  assert.match(p.id, /^[0-9a-f]{32}$/);
  assert.equal(g.solicitante.estado(p.id), 'pendente');
  assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'NAO_APROVADO');

  const vistos = g.aprovador.pendentes();
  assert.equal(vistos.length, 1);
  assert.equal(vistos[0].digest, p.digest);
  assert.deepEqual(vistos[0].envio.para, [DEST]); // o humano vê o conteúdo exato a aprovar
  g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano });
  assert.equal(g.solicitante.estado(p.id), 'aprovado');
  assert.equal(g.aprovador.pendentes().length, 0);

  const c = g.solicitante.consumir(p.id, e);
  assert.match(c.idempotencia, /^[0-9a-f]{32}$/);
  assert.equal(g.solicitante.estado(p.id), 'consumido');
  assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'JA_USADO');
  assert.equal(codigo(() => g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano })), 'ESTADO_INVALIDO');
});

test('uso único é atômico: duas tentativas no mesmo instante, só uma passa', async () => {
  const g = novo();
  const e = zap();
  const p = aprovado(g, e);
  const r = await Promise.allSettled([
    Promise.resolve().then(() => g.solicitante.consumir(p.id, e)),
    Promise.resolve().then(() => g.solicitante.consumir(p.id, e)),
    Promise.resolve().then(() => g.solicitante.consumir(p.id, e)),
  ]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.deepEqual(r.filter((x) => x.status === 'rejected').map((x) => x.reason.code), ['JA_USADO', 'JA_USADO']);
});

test('aprovação é presa ao conteúdo exato: qualquer mudança é recusada sem gastar a aprovação', () => {
  const g = novo();
  const a1 = anexo('PDF-1');
  const a2 = anexo('PDF-2', 'outra.pdf');
  const base = email({ cc: ['copia@exemplo.com.br'], anexos: [a1, a2] });
  const p = aprovado(g, base);
  const variacoes = {
    destinatario: { ...base, para: ['outro@exemplo.com.br'] },
    destinatarioExtra: { ...base, para: [DEST, 'extra@exemplo.com.br'] },
    cc: { ...base, cc: [] },
    assunto: { ...base, assunto: `${ASSUNTO}!` },
    mensagem: { ...base, mensagem: `${base.mensagem} ` },
    mensagemMaiuscula: { ...base, mensagem: base.mensagem.toUpperCase() },
    anexoTrocado: { ...base, anexos: [anexo('PDF-1-ALTERADO'), a2] },
    anexoRenomeado: { ...base, anexos: [{ ...a1, nome: 'x.pdf' }, a2] },
    anexoOrdem: { ...base, anexos: [a2, a1] },
    anexoRemovido: { ...base, anexos: [a1] },
    canal: { canal: 'whatsapp', destino: DEST, mensagem: base.mensagem },
  };
  for (const [nome, v] of Object.entries(variacoes)) {
    assert.equal(codigo(() => g.solicitante.consumir(p.id, v)), 'DIGEST_DIVERGENTE', nome);
  }
  assert.equal(g.solicitante.estado(p.id), 'aprovado', 'tentativa divergente não consome nem invalida');
  assert.ok(g.solicitante.consumir(p.id, base));
});

test('forma canônica: domínio sem caixa, parte local COM caixa; ordem/duplicados/espaços normalizados', () => {
  // domínio é case-insensitive; ordem, espaços nas pontas e duplicados exatos não mudam a identidade
  const a = digestDe(email({ para: ['B@Exemplo.com.br', 'a@exemplo.com.br'] }));
  const b = digestDe(email({ para: [' a@EXEMPLO.com.br ', 'B@exemplo.COM.br', 'B@Exemplo.com.br'] }));
  assert.equal(a, b);
  // parte local é preservada: TEST@ e test@ são destinatários diferentes (podem ser caixas distintas)
  const u = digestDe(email({ para: ['TEST@example.invalid'] }));
  const l = digestDe(email({ para: ['test@example.invalid'] }));
  assert.notEqual(u, l);
  assert.equal(u, digestDe(email({ para: ['TEST@EXAMPLE.INVALID'] })));
  assert.notEqual(digestDe(email({ para: ['Test@example.invalid', 'test@example.invalid'] })), l, 'não colapsa locais que só diferem na caixa');
  const g0 = novo();
  assert.deepEqual(g0.aprovador.pendentes().length, 0);
  const p0 = g0.solicitante.propor(email({ para: ['TEST@Example.INVALID'], cc: ['Cc@Example.Invalid'] }));
  assert.deepEqual(g0.aprovador.pendentes()[0].envio.para, ['TEST@example.invalid']);
  assert.deepEqual(g0.aprovador.pendentes()[0].envio.cc, ['Cc@example.invalid']);
  assert.equal(codigo(() => g0.solicitante.consumir(p0.id, email({ para: ['test@example.invalid'], cc: ['Cc@Example.Invalid'] }))), 'NAO_APROVADO');
  g0.aprovador.aprovar({ id: p0.id, digest: p0.digest, canal: humano });
  assert.equal(codigo(() => g0.solicitante.consumir(p0.id, email({ para: ['test@example.invalid'], cc: ['Cc@Example.Invalid'] }))), 'DIGEST_DIVERGENTE');
  assert.notEqual(digestDe(email({ cc: ['a@exemplo.com.br'] })), digestDe(email()));
  assert.equal(digestDe(email({ cc: undefined })), digestDe(email()), 'cc ausente = cc vazio');
  const g = novo();
  const p1 = aprovado(g, zap({ mensagem: 'um' }));
  const p2 = g.solicitante.propor(zap({ mensagem: 'dois' }));
  assert.equal(codigo(() => g.solicitante.consumir(p2.id, zap({ mensagem: 'dois' }))), 'NAO_APROVADO', 'aprovação de um não vale para outro');
  assert.equal(codigo(() => g.solicitante.consumir(p1.id, zap({ mensagem: 'dois' }))), 'DIGEST_DIVERGENTE');
});

test('whatsapp: anexo identificado pelos bytes; mensagem vazia só com anexo', () => {
  const g = novo();
  assert.equal(codigo(() => g.solicitante.propor(zap({ mensagem: '' }))), 'PAYLOAD_INVALIDO');
  assert.equal(codigo(() => g.solicitante.propor(zap({ mensagem: '   ', anexos: [] }))), 'PAYLOAD_INVALIDO');
  const so = zap({ mensagem: '', anexos: [anexo('x')] });
  assert.ok(g.solicitante.propor(so));
  assert.notEqual(digestDe(zap({ anexos: [anexo('x')] })), digestDe(zap({ anexos: [anexo('y')] })));
  assert.equal(identidadeAnexo('a', Buffer.from('abc')).sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(codigo(() => identidadeAnexo('a', 'texto')), 'PAYLOAD_INVALIDO');
});

test('resposta de e-mail inclui id original e destinatário resolvido', () => {
  const r = { canal: 'email-resposta', idOriginal: '<abc@exemplo.com.br>', para: [DEST], assunto: 'Re: x', mensagem: 'ok' };
  assert.notEqual(digestDe(r), digestDe({ ...r, idOriginal: '<def@exemplo.com.br>' }));
  assert.notEqual(digestDe(r), digestDe({ ...r, para: ['outro@exemplo.com.br'] }));
  assert.equal(codigo(() => digestDe({ ...r, anexos: [] })), 'PAYLOAD_INVALIDO', 'sem anexos nesse canal');
});

test('expiração: prazo vencido não aprova nem consome (limite exclusivo)', () => {
  const g = novo();
  const p = g.solicitante.propor(email(), { ttlMs: 1000 });
  g.avancar(999);
  assert.equal(g.solicitante.estado(p.id), 'pendente');
  g.avancar(1);
  assert.equal(g.solicitante.estado(p.id), 'expirado');
  assert.equal(g.solicitante.estado(p.id), 'desconhecido', 'registro some depois de expirar');

  const q = g.solicitante.propor(email(), { ttlMs: 1000 });
  g.avancar(1000);
  assert.equal(codigo(() => g.aprovador.aprovar({ id: q.id, digest: q.digest, canal: humano })), 'EXPIRADO');

  const e = email({ mensagem: 'outra' });
  const r = aprovado(g, e, { ttlMs: 2000 });
  g.avancar(2000);
  assert.equal(codigo(() => g.solicitante.consumir(r.id, e)), 'EXPIRADO');
  assert.equal(codigo(() => g.solicitante.consumir(r.id, e)), 'DESCONHECIDO');

  const s = aprovado(g, e);
  g.avancar(15 * 60_000);
  assert.equal(codigo(() => g.solicitante.consumir(s.id, e)), 'EXPIRADO', 'ttl padrão (5 min) já venceu');
});

test('prazo (ttl) tem limites e relógio inválido falha fechado', () => {
  const g = novo();
  for (const ttlMs of [0, 999, 15 * 60_000 + 1, 1.5, NaN, '1000', Infinity]) {
    assert.equal(codigo(() => g.solicitante.propor(email(), { ttlMs })), 'PAYLOAD_INVALIDO', String(ttlMs));
  }
  for (const v of [NaN, undefined, Infinity, 'x']) {
    let t = 5;
    const h = criarGuarda({ canaisConfiaveis: [humano], agora: () => t });
    const p = h.solicitante.propor(email());
    t = v;
    assert.equal(codigo(() => h.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano })), 'RELOGIO_INVALIDO');
    assert.equal(codigo(() => h.solicitante.consumir(p.id, email())), 'RELOGIO_INVALIDO');
    assert.equal(codigo(() => h.solicitante.propor(email())), 'RELOGIO_INVALIDO');
  }
});

test('aprovação humana só por canal confiável, com o digest visto; modelo/MCP não aprova', () => {
  const g = novo();
  const p = g.solicitante.propor(email());
  // o lado do solicitante (o que ferramentas do modelo receberiam) não tem como aprovar
  assert.deepEqual(Object.keys(g.solicitante).sort(), ['consumir', 'estado', 'propor']);
  assert.deepEqual(Object.keys(g.aprovador).sort(), ['aprovar', 'pendentes', 'rejeitar']);
  // verifica a guarda realmente devolvida por criarGuarda (g.guarda), não o invólucro do helper
  assert.ok(Object.isFrozen(g.guarda) && Object.isFrozen(g.guarda.solicitante) && Object.isFrozen(g.guarda.aprovador));
  assert.equal(g.guarda.solicitante, g.solicitante);
  assert.equal(g.guarda.aprovador, g.aprovador);
  for (const canal of ['mcp', 'gpt', 'chatgpt', 'ia', 'modelo', 'pagina-remota', '', undefined, null, 5, '__proto__', 'constructor']) {
    assert.equal(codigo(() => g.aprovador.aprovar({ id: p.id, digest: p.digest, canal })), 'CANAL_NAO_CONFIAVEL', String(canal));
  }
  assert.equal(codigo(() => g.aprovador.aprovar({ id: p.id, digest: 'a'.repeat(64), canal: humano })), 'DIGEST_DIVERGENTE');
  assert.equal(codigo(() => g.aprovador.aprovar({ id: p.id, canal: humano })), 'DIGEST_DIVERGENTE');
  assert.equal(codigo(() => g.aprovador.aprovar({ id: 'x'.repeat(32), digest: p.digest, canal: humano })), 'DESCONHECIDO');
  assert.equal(codigo(() => g.aprovador.aprovar({ id: { toString: () => p.id }, digest: p.digest, canal: humano })), 'DESCONHECIDO');
  assert.equal(g.solicitante.estado(p.id), 'pendente');
  assert.equal(codigo(() => g.solicitante.consumir(p.id, email())), 'NAO_APROVADO');
  assert.equal(codigo(() => g.aprovador.aprovar()), 'CANAL_NAO_CONFIAVEL');
});

test('criação exige canais humanos e não aceita nenhuma opção de liberar/desligar', () => {
  const ok = { canaisConfiaveis: [humano] };
  assert.ok(criarGuarda(ok));
  for (const ruim of [
    {}, { canaisConfiaveis: [] }, { canaisConfiaveis: 'pagina-local' }, { canaisConfiaveis: ['mcp'] },
    { canaisConfiaveis: ['gpt-local'] }, { canaisConfiaveis: ['Pagina'] }, { canaisConfiaveis: [humano, 'dot'] },
    { canaisConfiaveis: Array.from({ length: 9 }, (_, i) => `canal-${i}a`) },
  ]) {
    assert.equal(codigo(() => criarGuarda(ruim)), 'OPCAO_INVALIDA', JSON.stringify(ruim));
  }
  for (const extra of ['desligado', 'aprovarTudo', 'bypass', 'modo', 'liberar', 'shadow', 'enabled']) {
    assert.equal(codigo(() => criarGuarda({ ...ok, [extra]: true })), 'OPCAO_INVALIDA', extra);
  }
  for (const extra of [{ ttlMs: 10 }, { ttlMaxMs: 1e9 }, { ttlMs: 20 * 60_000 }, { maxRegistros: 0 }, { maxRegistros: 5000 }, { agora: 1 }, { log: 'x' }]) {
    assert.equal(codigo(() => criarGuarda({ ...ok, ...extra })), 'OPCAO_INVALIDA', JSON.stringify(extra));
  }
  assert.equal(codigo(() => criarGuarda(null)), 'PAYLOAD_INVALIDO');
});

test('o módulo é isolado: só importa node:crypto e não lê ambiente nem arquivos', () => {
  const src = fs.readFileSync(new URL('../src/guarda-aprovacao.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['node:crypto']);
  assert.doesNotMatch(src, /process\.env|process\.argv|require\(|import\(|globalThis|eval\(|new Function/);
});

test('rejeitar bloqueia o envio; rejeição vale também depois de aprovado', () => {
  const g = novo();
  const e = zap();
  const p = g.solicitante.propor(e);
  assert.equal(codigo(() => g.aprovador.rejeitar({ id: p.id, canal: 'mcp' })), 'CANAL_NAO_CONFIAVEL');
  g.aprovador.rejeitar({ id: p.id, canal: 'voz-local' });
  assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'REJEITADO');
  assert.equal(codigo(() => g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano })), 'ESTADO_INVALIDO');
  const q = aprovado(g, zap({ mensagem: 'outra' }));
  g.aprovador.rejeitar({ id: q.id, canal: humano });
  assert.equal(codigo(() => g.solicitante.consumir(q.id, zap({ mensagem: 'outra' }))), 'REJEITADO');
  assert.equal(codigo(() => g.aprovador.rejeitar({ id: q.id, canal: humano })), 'ESTADO_INVALIDO');
});

test('nonce/idempotência: ids e nonces únicos; mesma chave devolve o mesmo pedido', () => {
  const g = novo();
  const e = email();
  const ids = new Set();
  const nonces = new Set();
  for (let i = 0; i < 5; i += 1) {
    const p = aprovado(g, e);
    ids.add(p.id);
    nonces.add(g.solicitante.consumir(p.id, e).idempotencia);
  }
  assert.equal(ids.size, 5);
  assert.equal(nonces.size, 5);

  const chave = 'cotacao-evento-42';
  const p1 = g.solicitante.propor(e, { chaveIdempotencia: chave });
  const p2 = g.solicitante.propor(e, { chaveIdempotencia: chave });
  assert.equal(p1.id, p2.id, 'repetir a proposta não cria pedido duplicado');
  assert.equal(g.aprovador.pendentes().length, 1);
  assert.equal(codigo(() => g.solicitante.propor(email({ mensagem: 'outra' }), { chaveIdempotencia: chave })), 'CONFLITO');
  g.aprovador.aprovar({ id: p1.id, digest: p1.digest, canal: humano });
  assert.equal(g.solicitante.propor(e, { chaveIdempotencia: chave }).estado, 'aprovado');
  g.solicitante.consumir(p1.id, e);
  assert.equal(codigo(() => g.solicitante.propor(e, { chaveIdempotencia: chave })), 'JA_USADO', 'reenvio da mesma chave não gera novo pedido');
  for (const ruim of ['curta', 'x'.repeat(65), 'com espaço aqui', 5, null, '']) {
    assert.equal(codigo(() => g.solicitante.propor(e, { chaveIdempotencia: ruim })), 'PAYLOAD_INVALIDO', String(ruim));
  }
  // depois de expirar, a chave é liberada
  g.avancar(5 * 60_000);
  assert.equal(g.solicitante.propor(e, { chaveIdempotencia: chave }).estado, 'pendente');
});

test('estado limitado: passa de maxRegistros, recusa; expirados liberam espaço', () => {
  const g = novo({ maxRegistros: 3 });
  const ps = [1, 2, 3].map((i) => g.solicitante.propor(zap({ mensagem: `m${i}` })));
  assert.equal(codigo(() => g.solicitante.propor(zap({ mensagem: 'm4' }))), 'LIMITE');
  g.aprovador.aprovar({ id: ps[0].id, digest: ps[0].digest, canal: humano });
  g.solicitante.consumir(ps[0].id, zap({ mensagem: 'm1' }));
  assert.equal(codigo(() => g.solicitante.propor(zap({ mensagem: 'm4' }))), 'LIMITE', 'consumido ainda ocupa vaga até expirar (impede reuso)');
  g.avancar(5 * 60_000);
  assert.ok(g.solicitante.propor(zap({ mensagem: 'm4' })));
  assert.equal(g.aprovador.pendentes().length, 1);
});

test('payload estrito: campos extras, tipos, getters, protótipo e limites são recusados', () => {
  const g = novo();
  const ruins = {
    campoExtra: email({ bcc: ['x@exemplo.com.br'] }),
    campoExtraZap: zap({ jid: 'x' }),
    semAssunto: { canal: 'email', para: [DEST], mensagem: 'x' },
    paraVazio: email({ para: [] }),
    paraString: email({ para: DEST }),
    emailInvalido: email({ para: ['sem-arroba'] }),
    emailComNome: email({ para: ['Fulano <a@exemplo.com.br>'] }),
    emailInjecao: email({ para: ['a@exemplo.com.br\r\nBcc: x@exemplo.com.br'] }),
    assuntoQuebraLinha: email({ assunto: 'a\r\nBcc: x@exemplo.com.br' }),
    muitosDestinos: email({ para: Array.from({ length: 21 }, (_, i) => `u${i}@exemplo.com.br`) }),
    controleNoCorpo: email({ mensagem: 'a\u0000b' }),
    corpoGrande: email({ mensagem: 'x'.repeat(100001) }),
    zapGrande: zap({ mensagem: 'x'.repeat(20001) }),
    unicodeInvalido: zap({ mensagem: 'a\ud800b' }),
    canalDesconhecido: { ...zap(), canal: 'sms' },
    semCanal: { destino: 'x', mensagem: 'y' },
    anexoSemHash: zap({ anexos: [{ nome: 'a.pdf', bytes: 1 }] }),
    anexoHashRuim: zap({ anexos: [{ nome: 'a.pdf', bytes: 1, sha256: 'ABC' }] }),
    anexoCaminho: zap({ anexos: [{ nome: '../a.pdf', bytes: 1, sha256: 'a'.repeat(64) }] }),
    anexoBytesNegativo: zap({ anexos: [{ nome: 'a.pdf', bytes: -1, sha256: 'a'.repeat(64) }] }),
    anexoExtra: zap({ anexos: [{ nome: 'a.pdf', bytes: 1, sha256: 'a'.repeat(64), caminho: 'C:\\x' }] }),
    anexosDemais: zap({ anexos: Array.from({ length: 11 }, () => anexo('x')) }),
    anexosNaoLista: zap({ anexos: anexo('x') }),
    destinoVazio: zap({ destino: '' }),
    destinoNumero: zap({ destino: 5531900000501 }),
    mensagemNumero: zap({ mensagem: 5 }),
    getter: Object.defineProperty({ canal: 'whatsapp', destino: 'x' }, 'mensagem', { get: () => 'oi', enumerable: true }),
    simbolo: { ...zap(), [Symbol('x')]: 1 },
    naoEnumeravel: Object.defineProperty(zap(), 'extra', { value: 1, enumerable: false }),
    protoRuim: Object.assign(Object.create({ mensagem: 'herdada' }), { canal: 'whatsapp', destino: 'x' }),
    protoPoluido: JSON.parse('{"canal":"whatsapp","destino":"x","mensagem":"y","__proto__":{"canal":"email"}}'),
    array: [zap()],
    nulo: null,
    texto: 'whatsapp',
  };
  for (const [nome, v] of Object.entries(ruins)) {
    assert.equal(codigo(() => g.solicitante.propor(v)), 'PAYLOAD_INVALIDO', nome);
  }
  assert.equal(g.aprovador.pendentes().length, 0, 'nada foi registrado');
});

test('mutar o objeto depois de propor não burla o digest', () => {
  const g = novo();
  const e = email();
  const p = aprovado(g, e);
  e.para.push('invasor@exemplo.com.br');
  assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'DIGEST_DIVERGENTE');
  e.para.pop();
  assert.ok(g.solicitante.consumir(p.id, e));
  // o conteúdo mostrado ao humano é cópia: alterar o retorno não muda o pedido
  const q = g.solicitante.propor(zap());
  g.aprovador.pendentes()[0].envio.destino = 'trocado';
  assert.equal(g.aprovador.pendentes()[0].envio.destino, zap().destino);
  assert.ok(q);
});

test('logs e erros nunca trazem texto, destinatário, assunto ou anexos', () => {
  const g = novo();
  const e = email({ anexos: [anexo('x', 'proposta-secreta.pdf')] });
  const mensagens = [];
  const tenta = (fn) => { try { fn(); } catch (err) { mensagens.push(err.message, err.code); } };
  const p = g.solicitante.propor(e);
  tenta(() => g.solicitante.consumir(p.id, e)); // não aprovado
  tenta(() => g.aprovador.aprovar({ id: p.id, digest: 'f'.repeat(64), canal: humano }));
  tenta(() => g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: 'mcp' }));
  g.aprovador.aprovar({ id: p.id, digest: p.digest, canal: humano });
  tenta(() => g.solicitante.consumir(p.id, { ...e, mensagem: 'mudou' }));
  g.solicitante.consumir(p.id, e);
  tenta(() => g.solicitante.consumir(p.id, e));
  tenta(() => g.solicitante.propor({ ...e, para: [`${SEGREDO}@@`] }));
  const tudo = JSON.stringify([g.logs, mensagens]);
  for (const s of [SEGREDO, DEST, ASSUNTO, 'proposta-secreta', 'exemplo.com.br']) assert.ok(!tudo.includes(s), `vazou: ${s}`);
  assert.ok(g.logs.length >= 5);
  for (const l of g.logs) {
    assert.ok(Object.keys(l).every((k) => ['evento', 'id', 'digest', 'canal', 'codigo'].includes(k)));
    assert.ok(l.id === undefined || l.id.length === 8);
    assert.ok(l.digest === undefined || l.digest.length === 12);
  }
});

test('falha no log não derruba nem libera: a decisão é a mesma', () => {
  const g = novo({ log: () => { throw new Error('log quebrado'); } });
  const e = zap();
  const p = aprovado(g, e);
  assert.ok(g.solicitante.consumir(p.id, e));
  assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'JA_USADO');
});

test('erro inesperado vira INTERNO (falha fechada), sem vazar detalhes', () => {
  const g = novo();
  const p = aprovado(g, zap());
  const hostil = new Proxy({}, { ownKeys() { throw new Error(`detalhe-interno-${SEGREDO}`); } });
  let erro = null;
  try { g.solicitante.consumir(p.id, hostil); } catch (e) { erro = e; }
  assert.ok(erro instanceof ErroAprovacao);
  assert.ok(['INTERNO', 'PAYLOAD_INVALIDO'].includes(erro.code));
  assert.ok(!erro.message.includes(SEGREDO));
  assert.equal(g.solicitante.estado(p.id), 'aprovado', 'aprovação não foi gasta nem liberada');
});

test('não existe aprovação permanente: toda aprovação é de uso único e vence', () => {
  const g = novo();
  const e = zap();
  for (let i = 0; i < 3; i += 1) {
    const p = aprovado(g, e);
    assert.ok(g.solicitante.consumir(p.id, e));
    // o mesmo conteúdo exato exige NOVA proposta e NOVA aprovação a cada envio
    assert.equal(codigo(() => g.solicitante.consumir(p.id, e)), 'JA_USADO');
    const q = g.solicitante.propor(e);
    assert.equal(codigo(() => g.solicitante.consumir(q.id, e)), 'NAO_APROVADO');
    g.aprovador.rejeitar({ id: q.id, canal: humano });
  }
});
