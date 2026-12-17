// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Regras AMS puras (src/regras-ams.js) com dados FICTÍCIOS e relógio injetado: nenhuma leitura de dados reais, rede ou processo real.
// A parte final compara os wrappers (cotacoes-voz.js / cobranca-vale.js, que delegam a regras-ams.js) com um oráculo LEGADO literal,
// em cópia isolada, com relógio fixo e relógio "andando" (amostragem por item) e checando a ordem leitura-do-registro → relógio.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  situacaoDe, pendentesDe, paraCobrarDe, vencendoDe, diasAte, hojeSPDe, horaSPDe, normalizarDiasAntes,
  emailDe, fimFone, DIA, HORA_MS, JA_COBRADO_MS, DIAS_ANTES_PADRAO,
  ehPendente, cobradoRecentemente, anexarPrazo, dentroDoPrazo, completarVencendo, compararVencendo, prepararFalaCobranca, selecionarParaCobrar,
} from '../src/regras-ams.js';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGORA = Date.UTC(2026, 11, 16, 15, 0, 0); // 2026-12-16 12:00 em São Paulo
const HOJE = '2026-12-16';
const PASSO = 1_781_000; // 29 min 41 s: no relógio "andando" do teste de equivalência, cada Date.now() avança isto
const iso = (ms) => new Date(ms).toISOString();

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
function envio(id, { canal = 'email', dest = `${id}@ficticio.test`, ev = '351001', nome = `Fornecedor ${id}`, em = AGORA - 2 * DIA, extra = {}, data = {} } = {}) {
  return { enviadoEm: em, data: { id_envio: id, canal, destinatario: dest, numero_evento: ev, nome_fornecedor: nome, referencia_item: 'ITEM FICTICIO', ...data }, ...extra };
}
const dadosDe = (envios, cotacoes = {}) => ({ envios: Object.fromEntries(envios.map((e) => [e.data.id_envio, e])), cotacoes });
const sit = (envios, cotacoes, opc = {}) => situacaoDe(dadosDe(envios, cotacoes), { agora: AGORA, ...opc });
const ids = (l) => l.map((x) => x.idEnvio);

// ---------- situacaoDe ----------

test('situação: ordena por enviadoEm (estável nos empates) e devolve o formato atual', () => {
  const l = sit([envio('c', { em: AGORA - DIA }), envio('a', { em: AGORA - 3 * DIA }), envio('b', { em: AGORA - 3 * DIA })]);
  assert.deepEqual(ids(l), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(l[0]), ['idEnvio', 'assunto', 'cobranca', 'evento', 'fornecedor', 'canal', 'destinatario', 'item', 'enviadoEm', 'respondida', 'respostaEm']);
  assert.deepEqual(l[0], { idEnvio: 'a', assunto: null, cobranca: null, evento: '351001', fornecedor: 'Fornecedor a', canal: 'email', destinatario: 'a@ficticio.test',
    item: 'ITEM FICTICIO', enviadoEm: AGORA - 3 * DIA, respondida: false, respostaEm: null });
});

test('situação: janela de dias (limite inclusivo) e dias personalizado', () => {
  const dentro = envio('dentro', { em: AGORA - 15 * DIA }), fora = envio('fora', { em: AGORA - 15 * DIA - 1 });
  assert.deepEqual(ids(sit([dentro, fora])), ['dentro']);
  assert.deepEqual(ids(sit([dentro, fora], {}, { dias: 16 })), ['fora', 'dentro']);
  assert.deepEqual(ids(sit([envio('x', { em: AGORA - DIA }), envio('y', { em: AGORA - DIA - 1 })], {}, { dias: 1 })), ['x']);
});

test('situação: ignora sem evento, evento 999999 e fornecedor de teste (inclui o casamento por trecho)', () => {
  const l = sit([
    envio('v1', { ev: '' }), envio('v2', { ev: 0 }), envio('v3', { data: { numero_evento: undefined } }),
    envio('t1', { ev: '999999' }), envio('t2', { ev: 999999 }),
    envio('t3', { nome: 'Fornecedor TESTE' }), envio('t4', { nome: 'Testeira Ltda' }), // limite conhecido: qualquer trecho "teste"
    envio('ok1', { ev: 351001 }),
  ]);
  assert.deepEqual(ids(l), ['ok1']);
  assert.equal(l[0].evento, '351001');
});

test('situação: data do envio vem de enviadoEm, senão de data_hora; inválida vira 0 e sai da janela', () => {
  const semEm = { enviadoEm: undefined };
  const comHora = envio('h', { extra: semEm, data: { data_hora: iso(AGORA - 4 * DIA) } });
  const zero = envio('z', { em: 0, data: { data_hora: iso(AGORA - 5 * DIA) } });
  const ruim = envio('r', { extra: semEm, data: { data_hora: 'não é data' } });
  const l = sit([comHora, zero, ruim]);
  assert.deepEqual(ids(l), ['z', 'h']);
  assert.equal(l[0].enviadoEm, AGORA - 5 * DIA);
  assert.equal(l[1].enviadoEm, AGORA - 4 * DIA);
});

test('situação: fornecedor/item/assunto/cobranca com os mesmos valores padrão', () => {
  const cobranca = { pedidaEm: iso(AGORA - HORA_MS) };
  const l = sit([envio('f', { nome: '', data: { referencia_item: '' }, extra: { assunto: 'Assunto', cobranca } })]);
  assert.equal(l[0].fornecedor, 'f@ficticio.test');
  assert.equal(l[0].item, '');
  assert.equal(l[0].assunto, 'Assunto');
  assert.deepEqual(l[0].cobranca, cobranca);
});

test('situação: correlação por id_envio tem prioridade sobre contato e exige o evento', () => {
  const em = AGORA - 2 * DIA;
  const e = envio('env_X', { dest: 'a@forn.test', em });
  const contato = { recebidaEm: em + HORA_MS, eventos: ['351001'], endereco: 'a@forn.test' }; // vem primeiro na lista
  const correlacionada = { recebidaEm: em + 5 * HORA_MS, eventos: ['351001'], correlacao: { candidatos: [{ id_envio: 'env_X' }] } };
  assert.equal(sit([e], { r0: contato, r1: correlacionada })[0].respostaEm, em + 5 * HORA_MS);
  assert.equal(sit([e], { r0: contato })[0].respostaEm, em + HORA_MS);
  // correlação sem o evento da resposta não vale (e sem contato não há outra regra)
  const semEvento = { recebidaEm: em + HORA_MS, eventos: ['111111'], correlacao: { candidatos: [{ id_envio: 'env_X' }] } };
  assert.equal(sit([e], { r: semEvento })[0].respondida, false);
  // id_envio ausente nos dois lados nunca correlaciona
  const sem = envio('s', { data: { id_envio: undefined }, dest: 'sem@forn.test' });
  assert.equal(sit([sem], { r: { recebidaEm: em + HORA_MS, eventos: ['351001'], correlacao: { candidatos: [{}] } } })[0].respondida, false);
  // resposta correlacionada sem recebidaEm: respondida, mas respostaEm nulo
  assert.deepEqual(
    (({ respondida, respostaEm }) => ({ respondida, respostaEm }))(sit([e], { r: { eventos: ['351001'], correlacao: { candidatos: [{ id_envio: 'env_X' }] } } })[0]),
    { respondida: true, respostaEm: null });
});

test('situação: contato por e-mail (endereco ou de, caixa e formato "Nome <e@x>") e limite de 1 min antes do envio', () => {
  const em = AGORA - 2 * DIA;
  const e = envio('m', { dest: 'Vendas <VENDAS@Forn.test>', em });
  const r = (extra) => ({ eventos: ['351001'], ...extra });
  assert.equal(sit([e], { r: r({ recebidaEm: em + 1, de: 'x <vendas@forn.TEST>' }) })[0].respondida, true);
  assert.equal(sit([e], { r: r({ recebidaEm: em + 1, endereco: 'vendas@forn.test', de: 'outro@x.test' }) })[0].respondida, true); // endereco vence "de"
  assert.equal(sit([e], { r: r({ recebidaEm: em + 1, endereco: 'outro@x.test', de: 'vendas@forn.test' }) })[0].respondida, false);
  assert.equal(sit([e], { r: r({ recebidaEm: em - 60_000, endereco: 'vendas@forn.test' }) })[0].respondida, true);
  assert.equal(sit([e], { r: r({ recebidaEm: em - 60_001, endereco: 'vendas@forn.test' }) })[0].respondida, false);
  assert.equal(sit([e], { r: r({ endereco: 'vendas@forn.test' }) })[0].respondida, false); // sem recebidaEm = 0
  assert.equal(sit([e], { r: { recebidaEm: em + 1, endereco: 'vendas@forn.test' } })[0].respondida, true); // sem eventos: cai no fallback por contato
});

test('situação: contato por WhatsApp compara os 8 últimos dígitos e só vale no canal whatsapp', () => {
  const em = AGORA - 2 * DIA;
  const zap = envio('w', { canal: 'whatsapp', dest: '+55 31 90000-0001', em });
  const r = (conversa, extra = {}) => ({ recebidaEm: em + 1, eventos: ['351001'], conversa, ...extra });
  assert.equal(sit([zap], { r: r('5531900000001@s.whatsapp.net') })[0].respondida, true);
  assert.equal(sit([zap], { r: r('553100000001@s.whatsapp.net') })[0].respondida, true); // sem o 9
  assert.equal(sit([zap], { r: r('', { jid: '31900000001@s.whatsapp.net' }) })[0].respondida, true); // jid quando não há conversa
  assert.equal(sit([zap], { r: r('5531900000002@s.whatsapp.net') })[0].respondida, false);
  // limite conhecido (preservado): outro DDD/DDI com os mesmos 8 últimos dígitos casa
  assert.equal(sit([zap], { r: r('5511900000001@s.whatsapp.net') })[0].respondida, true);
  // canal e-mail não usa telefone
  const mail = envio('m2', { canal: 'email', dest: 'm2@forn.test', em });
  assert.equal(sit([mail], { r: r('5531900000001@s.whatsapp.net') })[0].respondida, false);
  assert.equal(fimFone('+55 (31) 9 0000-0001'), '00000001');
  assert.equal(emailDe('Nome <A.B+c@Dom-x.test>'), 'a.b+c@dom-x.test');
  assert.equal(emailDe(null), '');
});

test('situação: fallback por contato sem o evento (limite conhecido) e limite inclusivo no envio', () => {
  const em = AGORA - 2 * DIA;
  const e = envio('fb', { dest: 'fb@forn.test', em });
  const r = (recebidaEm, eventos) => ({ recebidaEm, eventos, endereco: 'fb@forn.test' });
  assert.equal(sit([e], { r: r(em, []) })[0].respondida, true);
  assert.equal(sit([e], { r: r(em - 1, []) })[0].respondida, false);
  // limite conhecido (preservado): resposta de OUTRO evento, do mesmo contato e depois do envio, conta como resposta
  const l = sit([e], { r: r(em + HORA_MS, ['111111']) });
  assert.deepEqual([l[0].respondida, l[0].respostaEm], [true, em + HORA_MS]);
  // e antes do envio só vale com o evento (regra 2), nunca pelo fallback
  assert.equal(sit([e], { r: r(em - 30_000, ['111111']) })[0].respondida, false);
});

test('situação: entradas vazias/padrões e sem mutação das entradas', () => {
  assert.deepEqual(situacaoDe({}, { agora: AGORA }), []);
  assert.deepEqual(situacaoDe({ envios: {}, cotacoes: {} }, { agora: AGORA }), []);
  const dados = deepFreeze(dadosDe([envio('a', { dest: 'a@forn.test' }), envio('b', { canal: 'whatsapp', dest: '+5531900000001' })],
    { r1: { recebidaEm: AGORA, eventos: ['351001'], endereco: 'a@forn.test', correlacao: { candidatos: [{ id_envio: 'zzz' }] } } }));
  const antes = JSON.stringify(dados);
  const l = situacaoDe(dados, { agora: AGORA });
  assert.equal(l.length, 2);
  assert.equal(JSON.stringify(dados), antes);
  assert.ok(Object.isFrozen(dados) && !Object.isFrozen(l)); // devolve lista nova
});

test('relógio injetado é obrigatório (sem Date.now implícito)', () => {
  for (const ruim of [undefined, NaN, Infinity, '1', null]) {
    assert.throws(() => situacaoDe({}, { agora: ruim }), TypeError);
    assert.throws(() => pendentesDe([], ruim), TypeError);
    assert.throws(() => vencendoDe({ lista: [], prazos: {}, hoje: HOJE, agora: ruim }), TypeError);
  }
  assert.throws(() => situacaoDe({}), TypeError);
});

// ---------- pendentesDe ----------

test('pendentes: só sem resposta, com minHoras inclusivo, preservando a ordem', () => {
  const lista = sit([envio('a', { em: AGORA - 20 * HORA_MS }), envio('b', { em: AGORA - 20 * HORA_MS + 1 }), envio('c', { em: AGORA - 50 * HORA_MS, dest: 'c@forn.test' }),
    envio('d', { em: AGORA - 60 * HORA_MS })], { r: { recebidaEm: AGORA, eventos: ['351001'], correlacao: { candidatos: [{ id_envio: 'd' }] } } });
  assert.deepEqual(ids(pendentesDe(lista, AGORA)), ['c', 'a', 'b']);
  assert.deepEqual(ids(pendentesDe(lista, AGORA, 20)), ['c', 'a']);
  assert.deepEqual(ids(pendentesDe(lista, AGORA, 48)), ['c']);
  assert.deepEqual(ids(pendentesDe(lista, AGORA, 51)), []);
  const congelada = deepFreeze(lista.map((x) => ({ ...x })));
  assert.equal(pendentesDe(congelada, AGORA, 0).length, 3);
});

// ---------- paraCobrarDe ----------

const P = (evento, fornecedor) => ({ evento, fornecedor });

test('paraCobrar: filtra pelo primeiro número 3xxxxx, depois pelo primeiro nome do fornecedor (sem acento)', () => {
  const pend = deepFreeze([P('351001', 'Zenite Ficticio Ltda'), P('351001', 'Alfa Bombas'), P('351002', 'Outra Empresa')]);
  assert.deepEqual(paraCobrarDe('cobra o evento 351001', pend).map((x) => x.fornecedor), ['Zenite Ficticio Ltda', 'Alfa Bombas']);
  assert.deepEqual(paraCobrarDe('Cobra o evento 351001 da ZÊNITE', pend).map((x) => x.fornecedor), ['Zenite Ficticio Ltda']);
  assert.deepEqual(paraCobrarDe('cobra o evento 351001 da alfa', pend).map((x) => x.fornecedor), ['Alfa Bombas']);
  assert.deepEqual(paraCobrarDe('cobra o evento 399999', pend), []);
  assert.deepEqual(paraCobrarDe('cobra a outra', pend).map((x) => x.evento), ['351002']);
  assert.deepEqual(paraCobrarDe('cobra os pedidos 351002 e 351001', pend).map((x) => x.evento), ['351002']); // só o primeiro número
  assert.deepEqual(paraCobrarDe('cobra 1351001', pend).length, 3); // sem fronteira de palavra: não é número de evento
  assert.deepEqual(paraCobrarDe('cobra 3510011', pend).length, 3);
  assert.deepEqual(paraCobrarDe('', pend).length, 3);
  assert.deepEqual(paraCobrarDe(undefined, [P('351001', 'Zeta')]).length, 1);
});

test('paraCobrar: limites conhecidos preservados (nome curto e espaço inicial casam demais)', () => {
  // o primeiro nome "a" aparece dentro de "cobra": casa sem a pessoa citar o fornecedor
  assert.deepEqual(paraCobrarDe('cobra tudo', [P('351001', 'A Cotacoes'), P('351002', 'Zeta')]).map((x) => x.fornecedor), ['A Cotacoes']);
  // primeiro token vazio ("  Beta") casa com qualquer fala
  assert.deepEqual(paraCobrarDe('cobra xyz', [P('351001', '  Beta'), P('351002', 'Zeta')]).map((x) => x.fornecedor), ['  Beta']);
});

// ---------- data/hora SP, diasAte e diasAntes ----------

test('data e hora de São Paulo com relógio injetado (virada às 03:00 UTC)', () => {
  const antes = Date.UTC(2026, 11, 16, 2, 59, 59), depois = Date.UTC(2026, 11, 16, 3, 0, 0);
  assert.equal(hojeSPDe(antes), '2026-12-15');
  assert.equal(horaSPDe(antes), 23);
  assert.equal(hojeSPDe(depois), '2026-12-16');
  assert.equal(horaSPDe(depois), 0);
  assert.equal(hojeSPDe(new Date(depois)), hojeSPDe(depois));
  assert.equal(horaSPDe(Date.UTC(2026, 11, 16, 9, 0, 0)), 6);
  assert.equal(horaSPDe(Date.UTC(2026, 11, 16, 22, 0, 0)), 19);
  assert.equal(hojeSPDe(Date.UTC(2026, 11, 31, 23, 0, 0)), '2026-12-31');
  assert.equal(hojeSPDe(Date.UTC(2027, 0, 1, 2, 59, 0)), '2026-12-31');
});

test('diasAte: hoje 0, amanhã 1, vencido negativo, virada de mês/ano/bissexto, inválido NaN', () => {
  assert.equal(diasAte('2026-12-16', '2026-12-16'), 0);
  assert.equal(diasAte('2026-12-17', '2026-12-16'), 1);
  assert.equal(diasAte('2026-12-15', '2026-12-16'), -1);
  assert.equal(diasAte('2027-01-01', '2026-12-31'), 1);
  assert.equal(diasAte('2028-03-01', '2028-02-29'), 1);
  assert.equal(diasAte('2026-12-25', '2026-12-16'), 9);
  assert.ok(Number.isNaN(diasAte('abc', '2026-12-16')));
  assert.ok(Number.isNaN(diasAte(undefined, '2026-12-16')));
});

test('diasAntes: mesma normalização do ambiente, sobre o valor recebido', () => {
  assert.equal(DIAS_ANTES_PADRAO, 2);
  assert.equal(normalizarDiasAntes(undefined), 2);
  assert.equal(normalizarDiasAntes(null), 2);
  assert.equal(normalizarDiasAntes('5'), 5);
  assert.equal(normalizarDiasAntes(15), 10);
  assert.equal(normalizarDiasAntes(-3), 0);
  assert.equal(normalizarDiasAntes(''), 0);
  assert.ok(Number.isNaN(normalizarDiasAntes('abc'))); // preservado: NaN não deixa nada passar
});

// ---------- vencendoDe ----------

const item = (id, evento, extra = {}) => ({ idEnvio: id, evento, fornecedor: `Fornecedor ${id}`, enviadoEm: AGORA - 2 * DIA, respondida: false, ...extra });
const mais = (n) => new Date(Date.parse(`${HOJE}T12:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const venc = (lista, prazos, extra = {}) => vencendoDe({ lista, prazos, hoje: HOJE, agora: AGORA, ...extra });

test('vencendo: filtros de prazo (sem prazo, encerrado, não encontrado, vencido, fora do limite) com limites inclusivos', () => {
  const prazos = {
    900001: { prazo: mais(0) }, 900002: { prazo: mais(2) }, 900003: { prazo: mais(3) }, 900004: { prazo: mais(-1) },
    900005: { prazo: mais(1), encerrado: true }, 900006: { prazo: mais(1), naoEncontrado: true }, 900007: {}, 900008: { prazo: '' }, 900009: { prazo: 'abc' },
  };
  const lista = Object.keys(prazos).map((ev) => item(`i${ev}`, ev)).concat(item('semprazo', '900099'));
  assert.deepEqual(venc(lista, prazos).map((x) => x.evento), ['900001', '900002']);
  assert.deepEqual(venc(lista, prazos, { diasAntes: 3 }).map((x) => x.evento), ['900001', '900002', '900003']);
  assert.deepEqual(venc(lista, prazos, { diasAntes: 0 }).map((x) => x.evento), ['900001']);
  assert.deepEqual(venc(lista, prazos, { diasAntes: NaN }), []);
});

test('vencendo: não oferece o que foi cobrado nas últimas 20 h (limite estrito; data inválida não bloqueia)', () => {
  const prazos = { 900001: { prazo: mais(1) } };
  const c = (pedidaEm) => item(`c${String(pedidaEm).slice(0, 8)}`, '900001', { cobranca: { pedidaEm } });
  const recente = iso(AGORA - JA_COBRADO_MS + 1), limite = iso(AGORA - JA_COBRADO_MS);
  assert.deepEqual(venc([c(recente)], prazos), []);
  assert.equal(venc([c(limite)], prazos).length, 1);
  assert.equal(venc([c('não é data')], prazos).length, 1);
  assert.equal(venc([c('')], prazos).length, 1);
  assert.equal(venc([item('n', '900001', { cobranca: null })], prazos).length, 1);
  assert.equal(venc([item('f', '900001', { cobranca: { pedidaEm: iso(AGORA + HORA_MS) } })], prazos).length, 0); // data futura (relógio atrasado) bloqueia
});

test('vencendo: ordena por dias, depois evento, estável; devolve campos extras p/prazo/dias', () => {
  const prazos = { 900202: { prazo: mais(0) }, 900101: { prazo: mais(2) }, 900050: { prazo: mais(2) } };
  const lista = [item('a', '900101'), item('b', '900202'), item('c', '900050'), item('d', '900101')];
  const r = venc(lista, prazos);
  assert.deepEqual(r.map((x) => `${x.idEnvio}:${x.evento}:${x.dias}`), ['b:900202:0', 'c:900050:2', 'a:900101:2', 'd:900101:2']);
  assert.deepEqual(r[0].p, prazos[900202]);
  assert.equal(r[0].prazo, mais(0));
  assert.equal(r[0].fornecedor, 'Fornecedor b');
});

test('vencendo: sem mutação das entradas', () => {
  const prazos = deepFreeze({ 900101: { prazo: mais(1) } });
  const lista = deepFreeze([item('a', '900101', { cobranca: { pedidaEm: iso(AGORA - 30 * HORA_MS) } })]);
  const antes = JSON.stringify([lista, prazos]);
  assert.equal(venc(lista, prazos).length, 1);
  assert.equal(JSON.stringify([lista, prazos]), antes);
});

test('integração simulada: situação → pendentes(20) → vencendo (cenário da cobrança Vale, dados fictícios)', () => {
  const A = envio('env_A', { ev: '900101', nome: 'Fornecedor A', dest: 'vendas@ficticio-a.test' });
  const B = envio('env_B', { ev: '900101', nome: 'Fornecedor B', canal: 'whatsapp', dest: '+5531000000001' });
  const C = envio('env_C', { ev: '900202', nome: 'Fornecedor C', dest: 'vendas@ficticio-c.test' });
  const D = envio('env_D', { ev: '900303', nome: 'Fornecedor D', dest: 'vendas@ficticio-d.test' });
  const prazos = { 900101: { prazo: mais(1) }, 900202: { encerrado: true }, 900303: { prazo: mais(9) } };
  const rodar = (cotacoes, envios = [A, B, C, D]) => vencendoDe({ lista: pendentesDe(situacaoDe(dadosDe(envios, cotacoes), { agora: AGORA }), AGORA, 20), prazos, hoje: HOJE, agora: AGORA })
    .map((x) => `${x.fornecedor}:${x.evento}:${x.dias}`);
  assert.deepEqual(rodar({}), ['Fornecedor A:900101:1', 'Fornecedor B:900101:1']);
  const respA = { recebidaEm: AGORA - HORA_MS, eventos: ['900101'], correlacao: { candidatos: [{ id_envio: 'env_A' }] } };
  assert.deepEqual(rodar({ r: respA }), ['Fornecedor B:900101:1']);
  const Bcobrado = envio('env_B', { ev: '900101', nome: 'Fornecedor B', canal: 'whatsapp', dest: '+5531000000001', extra: { cobranca: { pedidaEm: iso(AGORA - HORA_MS) } } });
  assert.deepEqual(rodar({ r: respA }, [A, Bcobrado, C, D]), []);
});

// ---------- isolamento do módulo puro ----------

test('módulo puro: sem imports, sem fs/config/processo/rede e sem relógio implícito', () => {
  const bruto = fs.readFileSync(path.join(RAIZ_REPO, 'src', 'regras-ams.js'), 'utf8');
  const codigo = bruto.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const proibido of [/\bimport\b/, /\brequire\b/, /\bprocess\b/, /\bDate\.now\b/, /new Date\(\s*\)/, /\bfetch\b/, /\bfs\b/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bMath\.random\b/, /\bglobalThis\b/, /\bconsole\b/]) {
    assert.ok(!proibido.test(codigo), String(proibido));
  }
  assert.ok(bruto.startsWith('// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026'), 'crédito/licença preservados');
  assert.equal(DIA, 86_400_000);
});

// ---------- equivalência com os wrappers atuais (cópia isolada) ----------

test('equivalência: wrappers (delegando) = oráculo legado literal, com relógio fixo e andando (cópia isolada, dados fictícios)', async (t) => {
  const raiz = await mkdtemp(path.join(tmpdir(), 'vigia-regras-ams-'));
  t.after(() => rm(raiz, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const src = path.join(raiz, 'src'), dados = path.join(raiz, 'dados');
  await mkdir(src); await mkdir(dados);
  await writeFile(path.join(raiz, 'package.json'), '{"type":"module"}');
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(raiz, 'node_modules'), 'junction').catch(() => {});
  for (const nome of ['config.js', 'eventos-cotacao.js', 'cotacoes-voz.js', 'cobranca-vale.js', 'regras-ams.js']) await cp(path.join(RAIZ_REPO, 'src', nome), path.join(src, nome));
  await writeFile(path.join(src, 'avisos.js'), 'export const log = () => {}, dizer = async () => {}, naFila = async (f) => f(), notificar = () => {};');

  const E = (id, canal, dest, ev, nome, em, extra = {}) => ({ ...(em === undefined ? {} : { enviadoEm: em }),
    data: { id_envio: id, canal, destinatario: dest, numero_evento: ev, nome_fornecedor: nome, referencia_item: 'ITEM FICTICIO', ...(extra.data || {}) }, ...(extra.raiz || {}) });
  const envios = {};
  for (const e of [
    E('env_E1', 'email', 'vendas@ficticio-a.test', '351001', 'Zenite Ficticio Ltda', AGORA - 2 * DIA, { raiz: { assunto: 'Solicitação fictícia' } }),
    E('env_E2', 'whatsapp', '+5531900000001', '351001', 'Fornecedor B', AGORA - 2 * DIA),
    E('env_E3', 'email', 'c@ficticio-c.test', '351002', 'Fornecedor C', AGORA - 3 * DIA),
    E('env_E4', 'whatsapp', '+5511999990002', '351002', 'Fornecedor D', AGORA - DIA),
    E('env_E5', 'email', 'e@ficticio-e.test', '351003', 'Fornecedor E', AGORA - 10 * DIA),
    E('env_E6', 'email', 'f@ficticio-f.test', '351004', 'Fornecedor TESTE', AGORA - DIA),
    E('env_E7', 'email', 'g@ficticio-g.test', '999999', 'Fornecedor G', AGORA - DIA),
    E('env_E8', 'email', 'h@ficticio-h.test', '351005', 'Fornecedor H', AGORA - 20 * DIA),
    E('env_E9', 'email', 'i@ficticio-i.test', '351006', 'Fornecedor I', AGORA - 5 * HORA_MS, { raiz: { cobranca: { pedidaEm: iso(AGORA - HORA_MS) } } }),
    E('env_E10', 'email', 'j@ficticio-j.test', '351007', 'Fornecedor J', undefined, { data: { data_hora: iso(AGORA - 4 * DIA) } }),
  ]) envios[e.data.id_envio] = e;
  const cotacoes = {
    r1: { recebidaEm: AGORA - 2 * DIA + HORA_MS, eventos: ['351002'], endereco: 'zzz@outro.test', correlacao: { candidatos: [{ id_envio: 'env_E3' }] } },
    r2: { recebidaEm: AGORA - DIA + HORA_MS, eventos: ['351002'], conversa: '5511999990002@s.whatsapp.net' },
    r3: { recebidaEm: AGORA - 10 * DIA + HORA_MS, eventos: [], de: 'Eduardo <E@Ficticio-E.test>' },
  };
  await writeFile(path.join(dados, 'eventos-cotacao.json'), JSON.stringify({ envios, cotacoes, emails: {}, fila: [], assinaturas: [] }));
  const prazos = { 351001: { prazo: mais(1) }, 351007: { prazo: mais(2) }, 351005: { prazo: mais(0) }, 351002: { encerrado: true } };

  // Oráculo: cópia LITERAL das regras como eram nos wrappers ANTES da extração (situacao/pendentes/paraCobrar/vencendo/hojeSP/diasAte),
  // sobre os mesmos dados. Os wrappers atuais (que delegam a regras-ams.js) precisam dar o MESMO resultado e amostrar o relógio
  // o MESMO número de vezes, com relógio fixo e com relógio "andando" (cada Date.now() avança), e ler o registro antes do relógio.
  await writeFile(path.join(raiz, 'cenario.js'), String.raw`
    const FIXO = ${AGORA}, PASSO = ${PASSO}, DIA = 86400000;
    let modo = 'fixo', chamadas = 0; const eventos = [];
    Date.now = () => { eventos.push('now'); chamadas += 1; return modo === 'fixo' ? FIXO : FIXO + (chamadas - 1) * PASSO; };
    const reset = (m) => { modo = m; chamadas = 0; eventos.length = 0; };
    const fs = (await import('node:fs')).default;
    const dados = JSON.parse(fs.readFileSync('./dados/eventos-cotacao.json', 'utf8'));
    const lerOrig = fs.readFileSync;
    fs.readFileSync = function (...a) { eventos.push('read'); return lerOrig.apply(fs, a); };
    const CV = await import('./src/cotacoes-voz.js');
    const V = await import('./src/cobranca-vale.js');
    const prazos = ${JSON.stringify(prazos)};

    // ---- oráculo (legado) ----
    const emailDe = (s) => (String(s || '').match(/[\w.+-]+@[\w.-]+\.\w+/) || [''])[0].toLowerCase();
    const digitos = (s) => String(s || '').replace(/\D/g, '');
    const fimFone = (s) => digitos(s).slice(-8);
    function situacaoLegado({ dias = 15 } = {}) {
      const { envios = {}, cotacoes = {} } = dados;
      const desde = Date.now() - dias * DIA;
      const recebidas = Object.entries(cotacoes).map(([id, c]) => ({ id, ...c }));
      const lista = [];
      for (const e of Object.values(envios)) {
        const d = e.data || {}; const em = e.enviadoEm || Date.parse(d.data_hora) || 0;
        if (!d.numero_evento || em < desde) continue;
        const mail = emailDe(d.destinatario), fone = d.canal === 'whatsapp' ? fimFone(d.destinatario) : '';
        if (String(d.numero_evento) === '999999' || /teste/i.test(d.nome_fornecedor || '')) continue;
        const resposta = recebidas.find((c) => (c.correlacao?.candidatos || []).some((k) => k.id_envio && k.id_envio === d.id_envio) && (c.eventos || []).includes(String(d.numero_evento)))
          || recebidas.find((c) => (c.eventos || []).includes(String(d.numero_evento)) && (c.recebidaEm || 0) >= em - 60_000 &&
          ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)))
          || recebidas.find((c) => (c.recebidaEm || 0) >= em && ((mail && emailDe(c.endereco || c.de) === mail) || (fone && fimFone(c.conversa || c.jid || '') === fone)));
        lista.push({ idEnvio: d.id_envio, assunto: e.assunto || null, cobranca: e.cobranca || null, evento: String(d.numero_evento), fornecedor: d.nome_fornecedor || d.destinatario, canal: d.canal, destinatario: d.destinatario,
          item: d.referencia_item || '', enviadoEm: em, respondida: Boolean(resposta), respostaEm: resposta?.recebidaEm || null });
      }
      return lista.sort((a, b) => a.enviadoEm - b.enviadoEm);
    }
    const pendentesLegado = (minHoras = 0) => situacaoLegado().filter((x) => !x.respondida && Date.now() - x.enviadoEm >= minHoras * 3600_000);
    function paraCobrarLegado(fala) {
      const num = (String(fala).match(/\b3\d{5}\b/) || [])[0];
      const s = String(fala).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      let p = pendentesLegado(0);
      if (num) p = p.filter((x) => x.evento === num);
      const porNome = p.filter((x) => s.includes(String(x.fornecedor).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/)[0]));
      return porNome.length ? porNome : p;
    }
    const partesSP = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
    const hojeLegado = (d) => { const p = partesSP(d); return p.year + '-' + p.month + '-' + p.day; };
    const diasAteLegado = (prazo, hoje) => Math.round((Date.parse(prazo + 'T12:00:00Z') - Date.parse(hoje + 'T12:00:00Z')) / DIA);
    const DIAS_LEGADO = Math.max(0, Math.min(10, Number(process.env.COBRANCA_DIAS_ANTES ?? 2)));
    function vencendoLegado(hoje, lista, p) {
      return lista.map((x) => ({ ...x, p: p[x.evento] }))
        .filter((x) => x.p?.prazo && !x.p.encerrado && !x.p.naoEncontrado && diasAteLegado(x.p.prazo, hoje) >= 0 && diasAteLegado(x.p.prazo, hoje) <= DIAS_LEGADO)
        .filter((x) => !(x.cobranca?.pedidaEm && Date.now() - Date.parse(x.cobranca.pedidaEm) < 20 * 3_600_000))
        .map((x) => ({ ...x, prazo: x.p.prazo, dias: diasAteLegado(x.p.prazo, hoje) }))
        .sort((a, b) => a.dias - b.dias || a.evento.localeCompare(b.evento));
    }

    // ---- execução ----
    const pares = {};
    async function par(nome, relogio, wrapper, legado) {
      reset(relogio); let a; try { a = { ok: await wrapper() }; } catch (e) { a = { erro: e.name }; }
      const ordem = eventos.slice(), nA = chamadas;
      reset(relogio); let b; try { b = { ok: await legado() }; } catch (e) { b = { erro: e.name }; }
      pares[nome] = { wrapper: a, legado: b, ordem, chamadasWrapper: nA, chamadasLegado: chamadas };
    }
    reset('fixo');
    const lista0 = CV.pendentes(20);
    const sint = (id, ms) => ({ ...lista0[0], idEnvio: id, cobranca: { pedidaEm: new Date(FIXO - ms).toISOString() } });
    const lista = [...lista0, sint('x1', 71_400_000), sint('x2', 71_400_000), sint('x3', 75_600_000)];
    const hostil = { toString() { throw new Error('fala-hostil'); } };
    const falas = ['cobra o evento 351001', 'cobra o evento 351001 da ZÊNITE', 'cobra tudo', 'cobra o evento 351007', 'cobra o 399998', '', 'cobra a Fornecedor J', hostil];
    for (const relogio of ['fixo', 'tick']) {
      for (const dias of [undefined, 1, 3, 15, 30]) await par('situacao_' + dias + '_' + relogio, relogio, () => (dias === undefined ? CV.situacao() : CV.situacao({ dias })), () => (dias === undefined ? situacaoLegado() : situacaoLegado({ dias })));
      for (const h of [undefined, 0, 5, 20, 48, 100]) await par('pendentes_' + h + '_' + relogio, relogio, () => (h === undefined ? CV.pendentes() : CV.pendentes(h)), () => (h === undefined ? pendentesLegado() : pendentesLegado(h)));
      for (const [i, fala] of falas.entries()) await par('cobrar_' + (fala === hostil ? 'hostil' : i) + '_' + relogio, relogio, () => CV.paraCobrar(fala), () => paraCobrarLegado(fala));
      for (const hoje of ['2026-12-16', '2026-12-15', '2026-12-17', '2026-12-18', '2027-01-01']) await par('vencendo_' + hoje + '_' + relogio, relogio, () => V.vencendo(hoje, lista, prazos), () => vencendoLegado(hoje, lista, prazos));
    }
    const instantes = [FIXO, Date.UTC(2026, 11, 16, 2, 59, 59), Date.UTC(2026, 11, 16, 3, 0, 0), Date.UTC(2026, 11, 31, 23, 0, 0), Date.UTC(2027, 0, 1, 2, 59, 0)];
    await par('hojeSP', 'fixo', () => instantes.map((i) => V.hojeSP(new Date(i))), () => instantes.map((i) => hojeLegado(new Date(i))));
    await par('hojeSP_dateInvalida', 'fixo', () => V.hojeSP(new Date('x')), () => hojeLegado(new Date('x')));
    for (const [i,d] of [null,'0','x',true,10n,Infinity,{ valueOf: () => 0 }].entries()) await par('hojeSP_compat_'+i, 'fixo', () => V.hojeSP(d), () => hojeLegado(d));
    const pz = [['2026-12-16', '2026-12-16'], ['2026-12-17', '2026-12-16'], ['2026-12-15', '2026-12-16'], ['2028-03-01', '2028-02-29'], ['abc', '2026-12-16']];
    await par('diasAte', 'fixo', () => pz.map(([p, h]) => V.diasAte(p, h)), () => pz.map(([p, h]) => diasAteLegado(p, h)));
    // A coerção antiga é mantida no wrapper; a regra pura exige instante explícito.
    reset('fixo');
    let nulo; try { nulo = V.hojeSP(null); } catch (e) { nulo = 'erro:' + e.name; }
    const diferencas = { hojeSP_null: { wrapper: nulo, legado: hojeLegado(null) }, hojeSP_padrao: /^\d{4}-\d{2}-\d{2}$/.test(V.hojeSP()) };
    console.log(JSON.stringify({ pares, diferencas }));
  `);
  const ENV_BASE = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP', 'ComSpec']) if (process.env[k] !== undefined) ENV_BASE[k] = process.env[k];
  const rodarCenario = (extra = {}) => {
    const r = spawnSync(process.execPath, ['cenario.js'], { cwd: raiz, env: { ...ENV_BASE, ...extra }, encoding: 'utf8', timeout: 90_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  };
  // COBRANCA_DIAS_ANTES: padrão, válido, inválido (NaN: nada é oferecido) e acima do teto (10)
  for (const extra of [{}, { COBRANCA_DIAS_ANTES: '1' }, { COBRANCA_DIAS_ANTES: 'abc' }, { COBRANCA_DIAS_ANTES: '99' }]) {
    const { pares, diferencas } = rodarCenario(extra);
    const rotulo = JSON.stringify(extra);
    for (const [nome, p] of Object.entries(pares)) {
      assert.equal(JSON.stringify(p.wrapper), JSON.stringify(p.legado), `${rotulo}: resultado diverge em ${nome}`); // inclui ordem das chaves e dos itens
      assert.equal(p.chamadasWrapper, p.chamadasLegado, `${rotulo}: amostragem do relógio diverge em ${nome}`);
      if (/^(situacao|pendentes)_/.test(nome) || /^cobrar_\d+_/.test(nome)) assert.equal(p.ordem[0], 'read', `${rotulo}: ${nome} deve ler o registro antes de amostrar o relógio`);
      if (/^cobrar_hostil_/.test(nome)) {
        assert.deepEqual(p.ordem, [], `${rotulo}: cálculos da fala acontecem antes de ler o registro`);
        assert.deepEqual(p.wrapper, { erro: 'Error' });
      }
    }
    assert.equal(diferencas.hojeSP_null.wrapper, '1969-12-31');
    assert.equal(diferencas.hojeSP_null.legado, '1969-12-31'); // null virava o instante 0 (1969-12-31 em São Paulo)
    assert.equal(diferencas.hojeSP_padrao, true);
    assert.deepEqual(pares.hojeSP_dateInvalida.wrapper, { erro: 'RangeError' });
    if (Object.keys(extra).length) continue;
    // o cenário não é trivial (relógio fixo, DIAS_ANTES padrão = 2)
    const ids = (nome) => pares[nome].wrapper.ok.map((x) => x.idEnvio);
    assert.equal(pares.situacao_15_fixo.wrapper.ok.length, 7);
    assert.equal(pares.situacao_30_fixo.wrapper.ok.length, 8);
    assert.equal(pares.situacao_15_fixo.wrapper.ok.filter((x) => x.respondida).length, 3);
    assert.deepEqual(ids('pendentes_20_fixo'), ['env_E10', 'env_E1', 'env_E2']);
    assert.deepEqual(pares[`vencendo_${HOJE}_fixo`].wrapper.ok.map((x) => x.fornecedor).slice(0, 3), ['Zenite Ficticio Ltda', 'Fornecedor B', 'Fornecedor J']);
    assert.deepEqual(pares.hojeSP.wrapper.ok, ['2026-12-16', '2026-12-15', '2026-12-16', '2026-12-31', '2026-12-31']);
    // sensibilidade do teste ao relógio por item: com o relógio andando, x2 passa a ser oferecido; com o relógio fixo, não
    assert.deepEqual(ids(`vencendo_${HOJE}_fixo`).filter((i) => i.startsWith('x')), ['x3']);
    assert.deepEqual(ids(`vencendo_${HOJE}_tick`).filter((i) => i.startsWith('x')), ['x2', 'x3']);
    assert.equal(pares[`vencendo_${HOJE}_tick`].chamadasWrapper, 3); // só itens com pedidaEm amostram o relógio
    assert.ok(pares.pendentes_0_tick.chamadasWrapper < 1 + pares.situacao_15_tick.wrapper.ok.length, 'respondidos não amostram o relógio');
  }
});

// ---------- predicados por item e etapas puras (amostragem de relógio preservada) ----------

test('ehPendente/cobradoRecentemente: relógio como número ou função, lido só quando o original lia', () => {
  let n = 0;
  const relogio = () => { n += 1; return AGORA; };
  assert.equal(ehPendente({ respondida: true, enviadoEm: 0 }, relogio, 0), false);
  assert.equal(n, 0, 'respondido não amostra o relógio');
  assert.equal(ehPendente({ respondida: false, enviadoEm: AGORA - 20 * HORA_MS }, relogio, 20), true);
  assert.equal(n, 1);
  assert.equal(ehPendente({ respondida: false, enviadoEm: AGORA - 20 * HORA_MS + 1 }, AGORA, 20), false);
  assert.equal(ehPendente({ respondida: false, enviadoEm: AGORA }, AGORA), true); // minHoras padrão 0
  n = 0;
  assert.equal(cobradoRecentemente({ cobranca: null }, relogio), false);
  assert.equal(cobradoRecentemente({ cobranca: { pedidaEm: '' } }, relogio), false);
  assert.equal(n, 0, 'sem pedidaEm não amostra o relógio');
  assert.equal(cobradoRecentemente({ cobranca: { pedidaEm: iso(AGORA - HORA_MS) } }, relogio), true);
  assert.equal(n, 1);
  assert.equal(cobradoRecentemente({ cobranca: { pedidaEm: iso(AGORA - JA_COBRADO_MS) } }, AGORA), false);
  assert.equal(cobradoRecentemente({ cobranca: { pedidaEm: 'x' } }, AGORA), false);
  // pendentesDe = filtro com um snapshot fixo
  const lista = [{ respondida: false, enviadoEm: AGORA - HORA_MS }, { respondida: true, enviadoEm: 0 }];
  assert.equal(pendentesDe(lista, AGORA, 1).length, 1);
});

test('etapas de vencendo e de paraCobrar compostas = funções completas', () => {
  const prazos = { 351001: { prazo: mais(1) } };
  const lista = [item('a', '351001'), item('b', '351001', { cobranca: { pedidaEm: iso(AGORA - HORA_MS) } }), item('c', '351009')];
  const emEtapas = lista.map((x) => anexarPrazo(x, prazos)).filter((x) => dentroDoPrazo(x, HOJE, 2))
    .filter((x) => !cobradoRecentemente(x, AGORA)).map((x) => completarVencendo(x, HOJE)).sort(compararVencendo);
  assert.deepEqual(emEtapas, vencendoDe({ lista, prazos, hoje: HOJE, agora: AGORA }));
  assert.deepEqual(emEtapas.map((x) => x.idEnvio), ['a']);
  const pend = [P('351001', 'Zenite Ficticio Ltda'), P('351002', 'Outra Empresa')];
  for (const fala of ['cobra o evento 351001', 'cobra a outra', 'cobra tudo', '']) {
    assert.deepEqual(selecionarParaCobrar(prepararFalaCobranca(fala), pend), paraCobrarDe(fala, pend));
  }
  assert.deepEqual(prepararFalaCobranca('Cobra o evento 351001 da ZÊNITE'), { num: '351001', s: 'cobra o evento 351001 da zenite' });
  assert.throws(() => prepararFalaCobranca({ toString() { throw new Error('hostil'); } }), /hostil/);
});

test('hojeSPDe/horaSPDe exigem Date válida ou número finito (nenhum relógio implícito)', () => {
  for (const f of [hojeSPDe, horaSPDe]) {
    for (const ruim of [undefined, null, NaN, Infinity, -Infinity, '2026-12-16', '0', {}, [], true, 10n, () => 0]) {
      assert.throws(() => f(ruim), TypeError, `${f.name} deveria rejeitar ${String(typeof ruim)}:${String(ruim)}`);
    }
    assert.throws(() => f(), TypeError);
    assert.throws(() => f(new Date('inválida')), RangeError);
    assert.throws(() => f(new Date(NaN)), RangeError);
  }
  assert.equal(hojeSPDe(new Date(Date.UTC(2026, 11, 16, 3, 0, 0))), '2026-12-16');
  assert.equal(hojeSPDe(0), '1969-12-31');
  assert.equal(horaSPDe(new Date(0)), 21);
});

// ---------- guarda do contrato dos wrappers (estático) ----------

test('wrappers delegam às regras puras e seguem sem fs/relógio nas regras', () => {
  const lerSrc = (nome) => fs.readFileSync(path.join(RAIZ_REPO, 'src', nome), 'utf8');
  assert.match(lerSrc('cotacoes-voz.js'), /from '\.\/regras-ams\.js'/);
  assert.match(lerSrc('cobranca-vale.js'), /from '\.\/regras-ams\.js'/);
  for (const exportado of ['situacao', 'pendentes', 'contextoCotacoes', 'fraseCobranca', 'paraCobrar', 'textoCobranca']) assert.match(lerSrc('cotacoes-voz.js'), new RegExp(`export (?:const|function) ${exportado}\\b`));
  for (const exportado of ['hojeSP', 'diasAte', 'vencendo', 'fraseAviso', 'ofertaAtiva', 'autorizar', 'ciclo', 'iniciarCobrancaVale']) assert.match(lerSrc('cobranca-vale.js'), new RegExp(`export (?:const|async function|function) ${exportado}\\b`));
});
