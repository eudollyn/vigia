// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Fase 1 · REGRESSÃO INTEGRADA SIMULADA (somente DEV). Cenários de ponta a ponta entre os módulos já validados:
//   regras AMS → guarda/adaptador de aprovação (transporte FALSO) → watchdog + controlador do túnel (forward FALSO)
//   backup/restauração SQLite sintéticos + proteção de credenciais (chave FICTÍCIA e separada) → verificação de dependências + patch Baileys.
// Tudo no MESMO processo, com relógio e agendador CONTROLADOS (nenhum timer real), fixtures fictícias e pastas temporárias sintéticas
// (limpas ao fim). Sem subprocesso, sem rede, sem cliente de WhatsApp/e-mail, sem ngrok real, sem ler .env/dados/sessões.
//
// LIMITES DA INTEGRAÇÃO (deliberadamente explícitos, em vez de fingir):
//  - cotacoes-voz.js / cobranca-vale.js NÃO são importados aqui: importam config.js, que lê .env e cria a pasta de dados. A regra AMS é
//    exercitada pelo módulo puro (regras-ams.js); o texto da cobrança é uma RÉPLICA de fixture (textoCobranca de cotacoes-voz.js).
//  - O fluxo real de cobrança ("cobra" → evento do Dot) AINDA NÃO passa pela guarda/adaptador: aqui só o desenho simulado.
//  - O controlador do ngrok só cuida da PARTIDA; a recuperação do túnel usada aqui (parar + novo controlador) e o verificador que traduz o
//    status do controlador em estado do watchdog são COLA DE TESTE do desenho documentado, não código operacional.
//  - Guarda, diário e watchdog vivem em memória: reinício do processo zera tudo (não há persistência).
//  - "Marcar como cobrado" (cobranca.pedidaEm) é feito pelo teste, como o fluxo real faria; a política de marcar após "incerto" é do chamador.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { situacaoDe, pendentesDe, vencendoDe, hojeSPDe } from '../src/regras-ams.js';
import { criarGuarda, canonizar } from '../src/guarda-aprovacao.js';
import { criarAdaptadorEnvio, criarOrigemHumanaSimulada } from '../src/adaptador-aprovacao.js';
import { criarWatchdog } from '../src/watchdog-simulado.js';
import { criarControladorTunel } from '../src/tunel-ngrok.js';
import { ErroBackup, sha256 } from '../src/backup-verificacao.js';
import {
  ARQ_BACKUP, ARQ_RESTAURADO, ESQUEMA_SINTETICO, MARCADOR_DB, NOME_MANIFESTO_SQLITE,
  criarBackupSqlite, restaurarBackupSqlite, verificarBackupSqlite,
} from '../src/backup-sqlite.js';
import { criarProtetor } from '../src/protecao-credenciais.js';
import { verificarDependencias } from '../src/verificacao-dependencias.js';
import {
  ANCORA, LINHA_CORRIGIDA, LINHA_ORIGINAL, SUFIXO_COPIA, VERSAO_ESPERADA, aplicar, caminhos, diagnosticar, executar,
} from '../scripts/aplicar-patch-baileys.mjs';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGORA = Date.UTC(2026, 11, 17, 15, 0, 0); // 2026-12-17 12:00 em São Paulo (relógio controlado)
const HOJE = '2026-12-17';
const H = 3_600_000;
const DIA = 86_400_000;
const maisDias = (n) => new Date(Date.parse(`${HOJE}T12:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();

// ---------- infraestrutura de teste ----------

function temporario(t, rotulo) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vigia-f1-${rotulo}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

/** Relógio + agendador controlados. Nenhum timer real: só `avancar` dispara tarefas, em ordem de instante e de criação. */
function criarRelogio(inicio) {
  let agora = inicio;
  let seq = 0;
  const timers = new Map();
  const agendar = (fn, ms) => {
    seq += 1;
    const id = seq;
    timers.set(id, { id, em: agora + Math.max(0, ms), fn });
    return { cancelar: () => { timers.delete(id); } };
  };
  const drenar = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r)); };
  const avancar = async (ms) => {
    const alvo = agora + ms;
    await drenar();
    for (let guarda = 0; guarda < 10_000; guarda += 1) {
      const prox = [...timers.values()].filter((x) => x.em <= alvo).sort((a, b) => a.em - b.em || a.id - b.id)[0];
      if (!prox) break;
      timers.delete(prox.id);
      agora = Math.max(agora, prox.em);
      prox.fn();
      await drenar();
    }
    agora = alvo;
    await drenar();
  };
  return { agora: () => agora, agendar, avancar, drenar, pendentes: () => timers.size };
}

// ---------- fixtures AMS (fictícias) ----------

const envioAms = (id, { canal = 'email', dest, ev, nome, em, extra = {} }) => ({
  enviadoEm: em,
  data: { id_envio: id, canal, destinatario: dest, numero_evento: ev, nome_fornecedor: nome, referencia_item: 'ITEM FICTICIO 1' },
  ...extra,
});
function dadosAms() {
  const lista = [
    envioAms('env_A', { dest: 'compras@forn-ficticio-a.example', ev: '352001', nome: 'Fornecedor Ficticio A', em: AGORA - 2 * DIA, extra: { assunto: 'Solicitação de cotação fictícia 352001' } }),
    envioAms('env_B', { canal: 'whatsapp', dest: '5500000000011', ev: '352001', nome: 'Fornecedor Ficticio B', em: AGORA - 2 * DIA }),
    envioAms('env_C', { dest: 'c@forn-ficticio-c.example', ev: '352002', nome: 'Fornecedor Ficticio C', em: AGORA - 2 * DIA }), // respondido (correlação)
    envioAms('env_D', { dest: 'd@forn-ficticio-d.example', ev: '352003', nome: 'Fornecedor Ficticio D', em: AGORA - 2 * DIA }), // prazo longe
  ];
  return {
    envios: Object.fromEntries(lista.map((e) => [e.data.id_envio, e])),
    cotacoes: { r1: { recebidaEm: AGORA - DIA, eventos: ['352002'], correlacao: { candidatos: [{ id_envio: 'env_C' }] } } },
  };
}
const PRAZOS = { 352001: { prazo: maisDias(1) }, 352002: { prazo: maisDias(1) }, 352003: { prazo: maisDias(9) } };

// RÉPLICA de fixture do texto de cotacoes-voz.js (não importável aqui sem config.js/.env): só dá conteúdo realista à proposta.
const textoCobranca = (x) => `Bom dia! Tudo bem? Passando para saber se conseguiu ver a solicitação de cotação do evento ${x.evento}${x.item ? ` (item ${x.item})` : ''}. Fico no aguardo, obrigado!`;
function envioDe(x) {
  if (x.canal === 'whatsapp') return { canal: 'whatsapp', destino: x.destinatario, mensagem: textoCobranca(x) };
  return { canal: 'email', para: [x.destinatario], assunto: `Re: ${x.assunto ?? `Cotação ${x.evento}`}`, mensagem: textoCobranca(x) };
}
/** Cadeia AMS completa: situação → pendentes (≥ 20 h) → vencendo → proposta de envio por item. */
function propostasDe(dados, agora) {
  const pend = pendentesDe(situacaoDe(dados, { agora }), agora, 20);
  return vencendoDe({ lista: pend, prazos: PRAZOS, hoje: hojeSPDe(agora), agora }).map((item) => ({ item, envio: envioDe(item), chave: `cob:${item.idEnvio}:${hojeSPDe(agora)}` }));
}
const comCobranca = (dados, id, quando) => {
  const d = structuredClone(dados);
  d.envios[id].cobranca = { pedidaEm: iso(quando) };
  return d;
};

// ---------- transporte e humano FALSOS ----------

const OK = () => ({ resultado: 'confirmado', ids: ['msg-ficticia-1'] });
function transporte(comportamento = OK) {
  const chamadas = [];
  return {
    chamadas,
    enviar(pacote, buffers) {
      chamadas.push({ envio: pacote.envio, idempotencia: pacote.idempotencia, anexos: buffers.length });
      return comportamento(chamadas.length, pacote);
    },
  };
}
/** Interface humana FALSA: ecoa a evidência pedida (id, digest mostrado, desafio, canal) — `transformar` simula evidência forjada. */
function criarHumana(transformar = (eco) => eco) {
  const vistos = [];
  return {
    vistos,
    async confirmar({ idPedido, digest, desafio, envio }) {
      vistos.push({ idPedido, digest, envio });
      return transformar({ decisao: 'sim', canal: 'pagina-local', idPedido, digestMostrado: digest, desafio });
    },
  };
}
function montarAprovacao({ comportamento, humana = criarHumana(), relogio = criarRelogio(AGORA), transportes } = {}) {
  const logs = [];
  const log = (e) => logs.push(e);
  const guarda = criarGuarda({ canaisConfiaveis: ['pagina-local'], agora: relogio.agora, log });
  const t = transportes ?? { whatsapp: transporte(comportamento), email: transporte(comportamento) };
  const adaptador = criarAdaptadorEnvio({ solicitante: guarda.solicitante, transportes: t, agendar: relogio.agendar, log });
  const origem = criarOrigemHumanaSimulada({ guarda, interfaceHumana: humana, canal: 'pagina-local', agendar: relogio.agendar, log });
  return { relogio, guarda, adaptador, origem, t, humana, logs };
}
const totalChamadas = (amb) => amb.t.whatsapp.chamadas.length + amb.t.email.chamadas.length;

// =====================================================================================================================
// 1. AMS → proposta → aprovação exata → transporte falso UMA vez
// =====================================================================================================================

test('AMS → proposta → aprovação exata → envio uma vez; sem aprovação, adulteração, canal cruzado e replay são recusados', async () => {
  const dados = dadosAms();
  const props = propostasDe(dados, AGORA);
  assert.deepEqual(props.map((p) => p.item.idEnvio), ['env_A', 'env_B'], 'só os vencendo e sem resposta viram proposta (C respondido, D prazo longe)');
  const [pA, pB] = props;
  const amb = montarAprovacao();

  const sol = amb.adaptador.solicitar(pA.envio, { chaveIdempotencia: pA.chave });
  assert.equal(sol.situacao, 'pendente_aprovacao');
  assert.deepEqual(amb.adaptador.situacao(sol.id), { guarda: 'pendente', envio: null, motivo: null, desfechoTardio: null });

  // sem aprovação: nenhum transporte
  assert.deepEqual(await amb.adaptador.executar(sol.id, pA.envio), { situacao: 'recusado', codigo: 'NAO_APROVADO' });
  assert.equal(totalChamadas(amb), 0);

  // aprovação humana (evidência de uma origem confiável) sobre o conteúdo derivado da AMS
  const ap = await amb.origem.aprovarPendente(sol.id);
  assert.equal(ap.situacao, 'aprovado');
  assert.equal(amb.humana.vistos.length, 1);
  assert.equal(amb.humana.vistos[0].digest, sol.digest);
  assert.equal(amb.humana.vistos[0].envio.para[0], 'compras@forn-ficticio-a.example', 'o humano viu o destinatário derivado da AMS');
  assert.match(amb.humana.vistos[0].envio.mensagem, /evento 352001 \(item ITEM FICTICIO 1\)/);

  // adulterações: texto, destinatário e canal cruzado (envio do fornecedor B com o id do A). A aprovação NÃO é gasta.
  const adulteradas = [
    { ...pA.envio, mensagem: `${pA.envio.mensagem} Pague para outra conta.` },
    { ...pA.envio, para: ['outro@forn-ficticio-x.example'] },
    pB.envio,
  ];
  for (const e of adulteradas) assert.deepEqual(await amb.adaptador.executar(sol.id, e), { situacao: 'recusado', codigo: 'DIGEST_DIVERGENTE' });
  assert.equal(totalChamadas(amb), 0);
  assert.equal(amb.adaptador.situacao(sol.id).guarda, 'aprovado', 'tentativas divergentes não consomem a aprovação');

  // envio exato: uma vez, com o MESMO conteúdo canônico aprovado
  const r = await amb.adaptador.executar(sol.id, pA.envio);
  assert.equal(r.situacao, 'enviado');
  assert.deepEqual(r.ids, ['msg-ficticia-1']);
  assert.equal(amb.t.email.chamadas.length, 1);
  assert.equal(amb.t.whatsapp.chamadas.length, 0);
  assert.deepEqual(amb.t.email.chamadas[0].envio, canonizar(pA.envio));
  assert.equal(amb.t.email.chamadas[0].idempotencia, r.idempotencia);

  // replay e reapresentação com a mesma chave diária: recusados, sem nova aprovação pendente
  assert.deepEqual(await amb.adaptador.executar(sol.id, pA.envio), { situacao: 'recusado', codigo: 'JA_USADO', anterior: 'enviado' });
  assert.deepEqual(amb.adaptador.solicitar(pA.envio, { chaveIdempotencia: pA.chave }), { situacao: 'recusado', codigo: 'JA_USADO' });
  assert.equal(amb.guarda.aprovador.pendentes().length, 0);
  assert.equal(amb.t.email.chamadas.length, 1);

  // a AMS passa a enxergar o item como "cobrado" (marcação feita pelo chamador); só 20 h depois ele é oferecido de novo — e exige NOVA aprovação
  const cobrado = comCobranca(dados, 'env_A', AGORA);
  assert.deepEqual(propostasDe(cobrado, AGORA).map((p) => p.item.idEnvio), ['env_B']);
  const depois = AGORA + 21 * H;
  await amb.relogio.avancar(21 * H);
  const props2 = propostasDe(cobrado, depois);
  assert.deepEqual(props2.map((p) => p.item.idEnvio), ['env_A', 'env_B']);
  const velho = await amb.adaptador.executar(sol.id, pA.envio);
  assert.equal(velho.situacao, 'recusado');
  assert.ok(['EXPIRADO', 'DESCONHECIDO'].includes(velho.codigo), `aprovação antiga não vale: ${velho.codigo}`);
  const nova = amb.adaptador.solicitar(props2[0].envio, { chaveIdempotencia: props2[0].chave });
  assert.equal(nova.situacao, 'pendente_aprovacao');
  assert.deepEqual(await amb.adaptador.executar(nova.id, props2[0].envio), { situacao: 'recusado', codigo: 'NAO_APROVADO' });
  assert.equal(amb.t.email.chamadas.length, 1, 'nada saiu sem a nova aprovação');

  // logs sem conteúdo, destinatário ou assunto
  const saida = JSON.stringify(amb.logs);
  for (const proibido of ['compras@', 'forn-ficticio', 'Fico no aguardo', 'ITEM FICTICIO', 'Solicitação de cotação', '5500000000011']) assert.ok(!saida.includes(proibido), `log vazou ${proibido}`);
});

test('falhas, incerteza e resposta malformada do transporte: nunca há reenvio automático; nova tentativa exige nova aprovação humana', async () => {
  const casos = [
    ['exceção', (n) => { if (n === 1) throw new Error('falha ficticia'); return OK(); }, 'incerto', 'excecao', true],
    ['resposta malformada', (n) => (n === 1 ? { resultado: 'confirmado', ids: [] } : OK()), 'incerto', 'resposta-invalida', true],
    ['transporte incerto', (n) => (n === 1 ? { resultado: 'incerto' } : OK()), 'incerto', 'transporte-incerto', true],
    ['não enviado', (n) => (n === 1 ? { resultado: 'nao_enviado' } : OK()), 'nao_enviado', 'transporte-recusou', false],
  ];
  const pB = propostasDe(dadosAms(), AGORA)[1];
  for (const [nome, comportamento, situacao, motivo, alertaEsperado] of casos) {
    const amb = montarAprovacao({ comportamento });
    const sol = amb.adaptador.solicitar(pB.envio);
    await amb.origem.aprovarPendente(sol.id);
    const r = await amb.adaptador.executar(sol.id, pB.envio);
    assert.equal(r.situacao, situacao, nome);
    assert.equal(r.motivo, motivo, nome);
    assert.equal(amb.t.whatsapp.chamadas.length, 1, nome);
    // replay imediato: recusado, transporte não é chamado de novo
    assert.deepEqual(await amb.adaptador.executar(sol.id, pB.envio), { situacao: 'recusado', codigo: 'JA_USADO', anterior: situacao }, nome);
    assert.equal(amb.t.whatsapp.chamadas.length, 1, nome);
    // reapresentar o mesmo conteúdo: só um pedido PENDENTE (com alerta se o anterior pode ter saído); nada é enviado sem aprovar
    const sol2 = amb.adaptador.solicitar(pB.envio);
    assert.equal(sol2.situacao, 'pendente_aprovacao', nome);
    assert.equal(sol2.alertaDuplicidade, alertaEsperado ? 'incerto' : undefined, nome);
    assert.deepEqual(await amb.adaptador.executar(sol2.id, pB.envio), { situacao: 'recusado', codigo: 'NAO_APROVADO' }, nome);
    assert.equal(amb.t.whatsapp.chamadas.length, 1, nome);
    // só uma decisão humana explícita libera um novo envio (e é UM novo envio, com outra idempotência)
    assert.equal((await amb.origem.aprovarPendente(sol2.id)).situacao, 'aprovado', nome);
    const r2 = await amb.adaptador.executar(sol2.id, pB.envio);
    assert.equal(r2.situacao, 'enviado', nome);
    assert.equal(amb.t.whatsapp.chamadas.length, 2, nome);
    assert.notEqual(amb.t.whatsapp.chamadas[0].idempotencia, amb.t.whatsapp.chamadas[1].idempotencia, nome);
  }
});

test('transporte que não responde no prazo: incerto; o desfecho tardio só é anotado e nunca reenvia', async () => {
  let liberar;
  const pendurado = () => new Promise((ok) => { liberar = ok; });
  const amb = montarAprovacao({ comportamento: pendurado });
  const pB = propostasDe(dadosAms(), AGORA)[1];
  const sol = amb.adaptador.solicitar(pB.envio);
  await amb.origem.aprovarPendente(sol.id);
  const p = amb.adaptador.executar(sol.id, pB.envio);
  await amb.relogio.drenar();
  assert.equal(amb.adaptador.situacao(sol.id).envio, 'enviando');
  await amb.relogio.avancar(90_000); // limite padrão do adaptador
  const r = await p;
  assert.equal(r.situacao, 'incerto');
  assert.equal(r.motivo, 'timeout');
  liberar({ resultado: 'confirmado', ids: ['msg-tardia'] });
  await amb.relogio.drenar();
  assert.deepEqual(amb.adaptador.situacao(sol.id), { guarda: 'consumido', envio: 'incerto', motivo: 'timeout', desfechoTardio: 'confirmado' });
  assert.deepEqual(await amb.adaptador.executar(sol.id, pB.envio), { situacao: 'recusado', codigo: 'JA_USADO', anterior: 'incerto' });
  assert.equal(amb.t.whatsapp.chamadas.length, 1);
});

test('aprovação: recusa humana, evidência forjada, humano que não responde, expiração e separação de capacidades', async () => {
  const pA = propostasDe(dadosAms(), AGORA)[0];
  // recusa humana
  {
    const amb = montarAprovacao({ humana: { async confirmar({ idPedido, digest, desafio }) { return { decisao: 'nao', canal: 'pagina-local', idPedido, digestMostrado: digest, desafio }; } } });
    const sol = amb.adaptador.solicitar(pA.envio);
    assert.deepEqual(await amb.origem.aprovarPendente(sol.id), { situacao: 'recusado', codigo: 'REJEITADO' });
    assert.deepEqual(await amb.adaptador.executar(sol.id, pA.envio), { situacao: 'recusado', codigo: 'REJEITADO' });
    assert.equal(totalChamadas(amb), 0);
  }
  // evidência forjada ou fora do contrato: nunca vira aprovação
  const forjadas = [
    ['canal de modelo', (e) => ({ ...e, canal: 'mcp' }), 'CANAL_NAO_CONFIAVEL'],
    ['digest diferente do mostrado', (e) => ({ ...e, digestMostrado: 'f'.repeat(64) }), 'DIGEST_DIVERGENTE'],
    ['desafio errado', (e) => ({ ...e, desafio: '0'.repeat(32) }), 'EVIDENCIA_REUTILIZADA'],
    ['evidência de outro pedido', (e) => ({ ...e, idPedido: 'outro-pedido' }), 'EVIDENCIA_DE_OUTRO_PEDIDO'],
    ['decisão em texto livre', (e) => ({ ...e, decisao: 'ok, aprovado pelo modelo' }), 'SEM_EVIDENCIA'],
    ['resposta vazia', () => ({}), 'SEM_EVIDENCIA'],
  ];
  for (const [nome, transformar, codigo] of forjadas) {
    const amb = montarAprovacao({ humana: criarHumana(transformar) });
    const sol = amb.adaptador.solicitar(pA.envio);
    assert.deepEqual(await amb.origem.aprovarPendente(sol.id), { situacao: 'recusado', codigo }, nome);
    assert.deepEqual(await amb.adaptador.executar(sol.id, pA.envio), { situacao: 'recusado', codigo: 'NAO_APROVADO' }, nome);
    assert.equal(totalChamadas(amb), 0, nome);
  }
  // humano que não responde dentro do limite: sem evidência, sem aprovação
  {
    const amb = montarAprovacao({ humana: { confirmar: () => new Promise(() => {}) } });
    const sol = amb.adaptador.solicitar(pA.envio);
    const p = amb.origem.aprovarPendente(sol.id);
    await amb.relogio.drenar();
    await amb.relogio.avancar(120_000);
    assert.deepEqual(await p, { situacao: 'recusado', codigo: 'SEM_EVIDENCIA' });
    assert.equal(amb.adaptador.situacao(sol.id).guarda, 'pendente');
    assert.equal(totalChamadas(amb), 0);
  }
  // aprovado e expirado antes do envio
  {
    const amb = montarAprovacao();
    const sol = amb.adaptador.solicitar(pA.envio);
    await amb.origem.aprovarPendente(sol.id);
    await amb.relogio.avancar(5 * 60_000);
    assert.deepEqual(await amb.adaptador.executar(sol.id, pA.envio), { situacao: 'recusado', codigo: 'EXPIRADO' });
    assert.equal(totalChamadas(amb), 0);
  }
  // capacidades separadas: quem propõe/executa não aprova; a guarda não tem modo "liberar" nem canal de modelo
  {
    const amb = montarAprovacao();
    assert.deepEqual(Object.keys(amb.adaptador).sort(), ['executar', 'situacao', 'solicitar']);
    for (const poder of ['aprovar', 'rejeitar', 'pendentes', 'aprovador']) assert.equal(poder in amb.guarda.solicitante, false, poder);
    assert.throws(() => criarAdaptadorEnvio({ solicitante: amb.guarda, transportes: amb.t }), TypeError);
    assert.throws(() => criarAdaptadorEnvio({ solicitante: { ...amb.guarda.solicitante, aprovar() {} }, transportes: amb.t }), TypeError);
    assert.throws(() => criarGuarda({ canaisConfiaveis: ['mcp'] }), (e) => e.code === 'OPCAO_INVALIDA');
    assert.throws(() => criarGuarda({ canaisConfiaveis: ['pagina-local'], liberarTudo: true }), (e) => e.code === 'OPCAO_INVALIDA');
  }
});

// =====================================================================================================================
// 2. Watchdog + túnel (mocks): queda após sucesso, reconexão, falha de reconexão e bloqueio — sem tocar em envio nem aprovar nada
// =====================================================================================================================

function criarMundoTunel(relogio) {
  const mundo = { whatsapp: 'saudavel', mcp: 'saudavel', tunelVivo: true, forwards: 0, fechados: 0, roteiro: [], ctl: null, logs: [] };
  const novoListener = () => ({ url: () => 'https://tunel-ficticio.example', close: async () => { mundo.fechados += 1; mundo.tunelVivo = false; } });
  mundo.forward = async () => {
    mundo.forwards += 1;
    const passo = mundo.roteiro.shift() ?? 'ok';
    if (passo === 'ok') { mundo.tunelVivo = true; return novoListener(); }
    throw passo; // erro simulado do SDK (objeto Error)
  };
  mundo.novoCtl = () => criarControladorTunel({ forward: () => mundo.forward(), agendar: relogio.agendar, aleatorio: () => 0, agora: relogio.agora });
  return mundo;
}
const erroRede = () => Object.assign(new Error('falha de rede ficticia'), { code: 'ECONNREFUSED' });
const SEGREDO_TOKEN = 'TOKEN-FICTICIO-NAO-REAL-987';
const erroToken = () => Object.assign(new Error(`ERR_NGROK_105 token recusado ${SEGREDO_TOKEN}`), { code: 'ERR_NGROK_105' });

function montarWatchdog(relogio, mundo) {
  const simples = (estado) => (estado === 'saudavel' ? { estado } : { estado, motivo: 'sem_resposta' });
  // COLA DE TESTE do desenho documentado (docs/watchdog-simulado.md §5): o verificador do túnel traduz o status do controlador.
  const verificarTunel = () => {
    const s = mundo.ctl.status();
    if (s.estado === 'bloqueado') return { estado: 'config_bloqueada', motivo: 'sem_resposta' };
    if (['conectando', 'aguardando', 'liquidando'].includes(s.estado)) return { estado: 'desconhecido', motivo: 'sem_resposta' }; // quem recupera a partida é o controlador
    if (s.estado === 'conectado') return mundo.tunelVivo ? { estado: 'saudavel' } : { estado: 'indisponivel', motivo: 'sem_resposta' };
    return { estado: 'desconhecido', motivo: 'indefinido' };
  };
  const recuperarTunel = async () => { // operação DO TÚNEL (nunca do processo): fecha o listener e chama um controlador novo
    await mundo.ctl.parar();
    mundo.ctl = mundo.novoCtl();
    await mundo.ctl.iniciar();
    return { resultado: mundo.ctl.status().estado === 'conectado' ? 'ok' : 'falhou' };
  };
  return criarWatchdog({
    componentes: {
      whatsapp: { verificar: () => simples(mundo.whatsapp) }, // sem recuperador: só reporta
      'mcp-local': { verificar: () => simples(mundo.mcp) },
      tunel: { verificar: verificarTunel, recuperar: recuperarTunel },
    },
    agendar: relogio.agendar,
    agora: relogio.agora,
    aleatorio: () => 0.5,
    log: (e) => mundo.logs.push(e),
    intervaloMs: 10_000,
    limiteVerificacaoMs: 5_000,
    limiteRecuperacaoMs: 20_000,
    confirmarFalhas: 2,
    provaMs: 2_000,
    maxTentativas: 3,
  });
}
const comp = (wd, nome) => wd.status().componentes[nome];

/** Prepara um envio "incerto" já consumido e um pedido pendente, para provar que nada disso muda durante o watchdog. */
async function prepararEstadoDeEnvio() {
  const amb = montarAprovacao({ comportamento: () => { throw new Error('queda no meio do envio'); } });
  const [, pB] = propostasDe(dadosAms(), AGORA);
  const incerta = amb.adaptador.solicitar(pB.envio);
  await amb.origem.aprovarPendente(incerta.id);
  assert.equal((await amb.adaptador.executar(incerta.id, pB.envio)).situacao, 'incerto');
  const pendente = amb.adaptador.solicitar(propostasDe(dadosAms(), AGORA)[0].envio); // proposta aguardando humano
  return { amb, pB, incerta, pendente, foto: () => JSON.stringify([amb.adaptador.situacao(incerta.id), amb.adaptador.situacao(pendente.id), totalChamadas(amb), amb.guarda.aprovador.pendentes().map((p) => p.id)]) };
}

test('watchdog + túnel: queda após conexão → prova do MCP local → recuperação do túnel → prova de saúde; WhatsApp fora não aciona nada; nenhum envio é refeito ou aprovado', async (t) => {
  const { amb, pB, incerta, pendente, foto } = await prepararEstadoDeEnvio();
  const antes = foto();
  const mundo = criarMundoTunel(amb.relogio);
  mundo.ctl = mundo.novoCtl();
  await mundo.ctl.iniciar();
  assert.equal(mundo.ctl.status().estado, 'conectado');
  const wd = montarWatchdog(amb.relogio, mundo);
  t.after(async () => { wd.parar(); await mundo.ctl.parar(); });

  wd.iniciar();
  await amb.relogio.avancar(0);
  for (const n of ['whatsapp', 'mcp-local', 'tunel']) assert.equal(comp(wd, n).estado, 'saudavel', n);

  // o túnel cai DEPOIS de conectado (o controlador não percebe: limite documentado) e o WhatsApp também fica fora
  mundo.tunelVivo = false;
  mundo.whatsapp = 'indisponivel';
  await amb.relogio.avancar(10_000);
  assert.equal(comp(wd, 'tunel').estado, 'indisponivel');
  assert.equal(comp(wd, 'tunel').falhasConsecutivas, 1);
  assert.equal(comp(wd, 'tunel').recuperacoes, 0, 'uma falha isolada não recupera (falso positivo)');
  await amb.relogio.avancar(10_000); // 2ª falha seguida: queda confirmada; MCP local provou saúde agora há pouco
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.equal(comp(wd, 'tunel').fase, 'aguardando_prova', '"ok" do recuperador não é saúde');
  assert.equal(mundo.forwards, 2);
  assert.equal(mundo.fechados, 1);
  await amb.relogio.avancar(2_000); // prova de saúde
  assert.equal(comp(wd, 'tunel').estado, 'saudavel');
  assert.equal(comp(wd, 'tunel').tentativasRecuperacao, 0);
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.equal(mundo.ctl.status().estado, 'conectado');

  // WhatsApp fora: monitorado e reportado, mas sem recuperador e sem efeito nos demais
  assert.equal(comp(wd, 'whatsapp').estado, 'indisponivel');
  assert.ok(comp(wd, 'whatsapp').falhasConsecutivas >= 2);
  assert.equal(comp(wd, 'whatsapp').recuperacoes, 0);
  assert.equal(comp(wd, 'mcp-local').recuperacoes, 0);
  assert.equal(wd.status().recuperacaoGlobalEmCurso, null);

  // NADA de envio mudou: transporte, diário, guarda, aprovações pendentes (o watchdog não tem capacidade de aprovar/enviar)
  assert.equal(foto(), antes);
  assert.deepEqual(await amb.adaptador.executar(incerta.id, pB.envio), { situacao: 'recusado', codigo: 'JA_USADO', anterior: 'incerto' });
  assert.equal(amb.adaptador.situacao(pendente.id).guarda, 'pendente');
  assert.equal(totalChamadas(amb), 1);

  // exportação e logs sem URL/token/conteúdo
  const saida = wd.exportar() + JSON.stringify(mundo.logs);
  for (const proibido of ['tunel-ficticio', 'https://', 'compras@', 'Fico no aguardo']) assert.ok(!saida.includes(proibido), `vazou ${proibido}`);
});

test('watchdog + túnel: reconexão que falha é do CONTROLADOR (backoff próprio); o watchdog espera, não compete e conclui com saúde comprovada', async (t) => {
  const { amb, foto } = await prepararEstadoDeEnvio();
  const antes = foto();
  const mundo = criarMundoTunel(amb.relogio);
  mundo.roteiro = ['ok', erroRede(), erroRede(), 'ok']; // partida; reconexão do watchdog falha; 1ª retentativa do controlador falha; 2ª funciona
  mundo.ctl = mundo.novoCtl();
  await mundo.ctl.iniciar();
  const wd = montarWatchdog(amb.relogio, mundo);
  t.after(async () => { wd.parar(); await mundo.ctl.parar(); });
  wd.iniciar();
  await amb.relogio.avancar(0);
  mundo.tunelVivo = false;
  await amb.relogio.avancar(20_000); // 2 falhas seguidas → recuperação (a nova partida falha por rede)
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.equal(mundo.ctl.status().estado, 'aguardando');
  assert.equal(comp(wd, 'tunel').fase, 'aguardando_backoff');

  await amb.relogio.avancar(10_000); // o controlador tenta de novo (falha); o watchdog só vê "desconhecido"
  assert.equal(comp(wd, 'tunel').estado, 'desconhecido');
  assert.equal(comp(wd, 'tunel').recuperacoes, 1, 'o watchdog não inicia outra recuperação enquanto o controlador cuida da partida');
  assert.equal(comp(wd, 'tunel').bloqueado, false);
  await amb.relogio.avancar(10_000);
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.equal(mundo.forwards, 3);

  await amb.relogio.avancar(10_000); // 2ª retentativa do controlador funciona; o watchdog comprova a saúde
  assert.equal(mundo.forwards, 4);
  assert.equal(mundo.ctl.status().estado, 'conectado');
  assert.equal(comp(wd, 'tunel').estado, 'saudavel');
  assert.equal(comp(wd, 'tunel').tentativasRecuperacao, 0);
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.equal(foto(), antes, 'estado de aprovação/envio intacto');
});

test('watchdog + túnel: erro permanente (token/domínio) bloqueia com ação humana, não tenta de novo e não vaza o segredo', async (t) => {
  const { amb, foto } = await prepararEstadoDeEnvio();
  const antes = foto();
  const mundo = criarMundoTunel(amb.relogio);
  mundo.roteiro = ['ok', erroToken()];
  mundo.ctl = mundo.novoCtl();
  await mundo.ctl.iniciar();
  const wd = montarWatchdog(amb.relogio, mundo);
  t.after(async () => { wd.parar(); await mundo.ctl.parar(); });
  wd.iniciar();
  await amb.relogio.avancar(0);
  mundo.tunelVivo = false;
  await amb.relogio.avancar(30_000); // queda confirmada (20 s), recuperação falha com token recusado, depois o verificador vê config bloqueada
  assert.equal(mundo.ctl.status().estado, 'bloqueado');
  assert.equal(mundo.ctl.status().classe, 'TOKEN');
  assert.equal(comp(wd, 'tunel').estado, 'config_bloqueada');
  assert.equal(comp(wd, 'tunel').bloqueado, true);
  assert.equal(comp(wd, 'tunel').acaoHumana, 'verificar_configuracao_ou_credenciais');
  const forwards = mundo.forwards;
  const verificacoes = comp(wd, 'tunel').verificacoes;
  await amb.relogio.avancar(60_000);
  assert.equal(mundo.forwards, forwards, 'nenhuma nova tentativa automática');
  assert.equal(comp(wd, 'tunel').recuperacoes, 1);
  assert.ok(comp(wd, 'tunel').verificacoes > verificacoes, 'o monitoramento continua');
  const saida = wd.exportar() + JSON.stringify(mundo.ctl.status()) + JSON.stringify(mundo.logs);
  assert.ok(!saida.includes(SEGREDO_TOKEN), 'o segredo do erro não aparece em status, exportação nem logs');
  assert.equal(foto(), antes);
});

// =====================================================================================================================
// 3. Backup SQLite sintético → restauração → verificação; credenciais AES-GCM com chave fictícia e separada
// =====================================================================================================================

const SEGREDO = 'segredo-ficticio-nao-real-123';
const CONTEXTO = { proposito: 'teste.integracao', identidade: 'contato-ficticio-1' };

function criarBancoSintetico(arq, envelope) {
  const db = new DatabaseSync(arq);
  try {
    db.exec(ESQUEMA_SINTETICO);
    db.prepare('INSERT INTO vigia_sintetico (marcador) VALUES (?)').run(MARCADOR_DB);
    const c = db.prepare('INSERT INTO contatos_sinteticos (nome, telefone) VALUES (?, ?)');
    c.run('Contato Ficticio 1', '5500000000001');
    c.run('Contato Ficticio 2', '5500000000002');
    const m = db.prepare('INSERT INTO mensagens_sinteticas (contato_id, texto, ts) VALUES (?, ?, ?)');
    m.run(1, envelope, 1_800_000_000);
    m.run(2, 'mensagem ficticia sem segredo', 1_800_000_001);
  } finally { db.close(); }
}
function linhas(arq, tabela) {
  const db = new DatabaseSync(arq, { readOnly: true });
  try { return JSON.parse(JSON.stringify(db.prepare(`SELECT * FROM ${tabela} ORDER BY rowid`).all())); } finally { db.close(); }
}
const arquivosDe = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? arquivosDe(path.join(dir, e.name)) : [path.join(dir, e.name)]));
function adulterarEnvelope(env) {
  const p = env.split('.');
  const bytes = Buffer.from(p[3], 'base64url');
  bytes[0] ^= 0x01;
  p[3] = bytes.toString('base64url');
  return p.join('.');
}
const codigoBackup = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ErroBackup, String(e?.stack || e)); return e.code; } return null; };

test('cadeia backup → verificação → restauração com credencial protegida: dado idêntico, chave ausente do backup, e só a MESMA chave/contexto abre', (t) => {
  const raiz = temporario(t, 'bk');
  const chave = crypto.randomBytes(32); // chave FICTÍCIA, gerada só em memória e NUNCA gravada
  const protetor = criarProtetor({ chave, idChave: 'chave-teste-1' });
  t.after(() => protetor.descartar());
  const envelope = protetor.proteger(SEGREDO, CONTEXTO);
  assert.ok(!envelope.includes(SEGREDO));
  const origem = path.join(raiz, 'origem.vsdb');
  criarBancoSintetico(origem, envelope);
  const hashOrigem = sha256(fs.readFileSync(origem));

  const manifesto = criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bk-ok', agora: new Date(AGORA) });
  assert.equal(manifesto.criadoEm, iso(AGORA));
  assert.equal(manifesto.arquivo.sha256, sha256(fs.readFileSync(path.join(raiz, 'bk-ok', ARQ_BACKUP))));
  assert.deepEqual(fs.readdirSync(path.join(raiz, 'bk-ok')).sort(), [ARQ_BACKUP, NOME_MANIFESTO_SQLITE].sort());
  assert.equal(sha256(fs.readFileSync(origem)), hashOrigem, 'origem intacta');
  assert.deepEqual(verificarBackupSqlite({ raiz, backup: 'bk-ok' }).ok, true);

  const m2 = restaurarBackupSqlite({ raiz, backup: 'bk-ok', destino: 'rest-ok' });
  assert.deepEqual(m2.tabelas, manifesto.tabelas);
  const restaurado = path.join(raiz, 'rest-ok', ARQ_RESTAURADO);
  for (const tabela of ['vigia_sintetico', 'contatos_sinteticos', 'mensagens_sinteticas']) assert.deepEqual(linhas(restaurado, tabela), linhas(origem, tabela), tabela);

  // a credencial restaurada abre com a mesma chave e contexto; e SÓ com eles
  const envRestaurado = linhas(restaurado, 'mensagens_sinteticas')[0].texto;
  assert.equal(envRestaurado, envelope);
  assert.equal(protetor.abrir(envRestaurado, CONTEXTO), SEGREDO);
  const codigoCred = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
  const outraChave = criarProtetor({ chave: crypto.randomBytes(32), idChave: 'chave-teste-1' });
  t.after(() => outraChave.descartar());
  assert.equal(codigoCred(() => outraChave.abrir(envRestaurado, CONTEXTO)), 'FALHA_AUTENTICACAO');
  assert.equal(codigoCred(() => protetor.abrir(envRestaurado, { ...CONTEXTO, identidade: 'contato-ficticio-2' })), 'FALHA_AUTENTICACAO');
  const rotacionada = criarProtetor({ chave: crypto.randomBytes(32), idChave: 'chave-teste-2' });
  t.after(() => rotacionada.descartar());
  assert.equal(codigoCred(() => rotacionada.abrir(envRestaurado, CONTEXTO)), 'CHAVE_INCOMPATIVEL');

  // a chave e o texto claro nunca estão em nenhum arquivo da raiz (backup, manifesto, restauração, origem)
  const claro = Buffer.from(SEGREDO);
  for (const arq of arquivosDe(raiz)) {
    const buf = fs.readFileSync(arq);
    assert.ok(!buf.includes(chave) && !buf.includes(chave.toString('hex')) && !buf.includes(chave.toString('base64')), `chave em ${path.basename(arq)}`);
    assert.ok(!buf.includes(claro), `texto claro em ${path.basename(arq)}`);
  }

  // nunca sobrescreve
  assert.equal(codigoBackup(() => restaurarBackupSqlite({ raiz, backup: 'bk-ok', destino: 'rest-ok' })), 'JA_EXISTE');
  assert.equal(codigoBackup(() => criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bk-ok' })), 'JA_EXISTE');
  assert.equal(sha256(fs.readFileSync(path.join(raiz, 'bk-ok', ARQ_BACKUP))), manifesto.arquivo.sha256, 'backup existente não foi tocado');
});

test('adulteração: arquivo ou manifesto alterados são detectados e nada é restaurado; adulteração DENTRO do segredo passa no backup (sem autenticação) mas é barrada pela credencial', (t) => {
  const raiz = temporario(t, 'adulterar');
  const protetor = criarProtetor({ chave: crypto.randomBytes(32), idChave: 'chave-teste-1' });
  t.after(() => protetor.descartar());
  const envelope = protetor.proteger(SEGREDO, CONTEXTO);
  criarBancoSintetico(path.join(raiz, 'origem.vsdb'), envelope);

  // 1) byte alterado no arquivo do backup
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bk-a' });
  const copia = path.join(raiz, 'bk-a', ARQ_BACKUP);
  const buf = fs.readFileSync(copia);
  buf[Math.floor(buf.length / 2)] ^= 0xff;
  fs.writeFileSync(copia, buf);
  const v = verificarBackupSqlite({ raiz, backup: 'bk-a' });
  assert.equal(v.ok, false);
  assert.match(v.erros[0], /^HASH_DIVERGENTE/);
  assert.equal(codigoBackup(() => restaurarBackupSqlite({ raiz, backup: 'bk-a', destino: 'rest-a' })), 'HASH_DIVERGENTE');
  assert.equal(fs.existsSync(path.join(raiz, 'rest-a')), false, 'nada foi criado no destino');

  // 2) manifesto com hash trocado
  criarBackupSqlite({ raiz, origem: 'origem.vsdb', destino: 'bk-b' });
  const arqManifesto = path.join(raiz, 'bk-b', NOME_MANIFESTO_SQLITE);
  const man = JSON.parse(fs.readFileSync(arqManifesto, 'utf8'));
  man.arquivo.sha256 = '0'.repeat(64);
  fs.writeFileSync(arqManifesto, JSON.stringify(man));
  assert.equal(verificarBackupSqlite({ raiz, backup: 'bk-b' }).ok, false);
  assert.equal(codigoBackup(() => restaurarBackupSqlite({ raiz, backup: 'bk-b', destino: 'rest-b' })), 'HASH_DIVERGENTE');

  // 3) quem adultera o ENVELOPE antes do backup gera um backup "válido" (hash sem autenticação: limite documentado)…
  criarBancoSintetico(path.join(raiz, 'adulterado.vsdb'), adulterarEnvelope(envelope));
  criarBackupSqlite({ raiz, origem: 'adulterado.vsdb', destino: 'bk-c' });
  assert.equal(verificarBackupSqlite({ raiz, backup: 'bk-c' }).ok, true, 'o backup só prova integridade/consistência, não autoria');
  restaurarBackupSqlite({ raiz, backup: 'bk-c', destino: 'rest-c' });
  const env = linhas(path.join(raiz, 'rest-c', ARQ_RESTAURADO), 'mensagens_sinteticas')[0].texto;
  // …mas o segredo protegido não abre (AES-GCM autentica o conteúdo): a defesa em camadas fecha a lacuna do backup
  assert.throws(() => protetor.abrir(env, CONTEXTO), (e) => e.code === 'FALHA_AUTENTICACAO');
});

// =====================================================================================================================
// 4. Dependências + patch Baileys: manifesto/lock coerentes com o patch, ON/OFF e desvio de versão
// =====================================================================================================================

const DIGESTO = `sha512-${Buffer.alloc(64, 9).toString('base64')}`;
function manifestoELock(versaoBaileys = VERSAO_ESPERADA, extraScripts = {}) {
  const url = (n, v) => `https://registry.npmjs.org/${n}/-/${n.split('/').pop()}-${v}.tgz`;
  const deps = { '@whiskeysockets/baileys': versaoBaileys, pino: '9.14.0' };
  const manifesto = { name: 'ficticio', private: true, engines: { node: '>=22.13' }, scripts: { test: 'node --test', 'baileys-patch:aplicar': 'node scripts/aplicar-patch-baileys.mjs --aplicar', ...extraScripts }, dependencies: deps };
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': { name: 'ficticio', engines: { node: '>=22.13' }, dependencies: { ...deps } },
      'node_modules/@whiskeysockets/baileys': { version: versaoBaileys, resolved: url('@whiskeysockets/baileys', versaoBaileys), integrity: DIGESTO, hasInstallScript: true, license: 'MIT' },
      'node_modules/pino': { version: '9.14.0', resolved: url('pino', '9.14.0'), integrity: DIGESTO, license: 'MIT' },
    },
  };
  return { manifesto, lock };
}
function arvoreBaileys(t, versao = VERSAO_ESPERADA) {
  const raiz = temporario(t, 'baileys');
  const c = caminhos(raiz);
  fs.mkdirSync(path.dirname(c.socket), { recursive: true });
  fs.writeFileSync(c.pacoteJson, JSON.stringify({ name: '@whiskeysockets/baileys', version: versao }));
  fs.writeFileSync(c.socket, ["import x from 'y';", 'const LOCAL = 42;', "ev.on('creds.update', update => {", `    ${ANCORA}`, '    // se o nome acabou de chegar', `    ${LINHA_ORIGINAL}`, "        logger.debug('ok');", '    }', '});', ''].join('\n'));
  return { raiz, c };
}

test('dependências × patch Baileys: manifesto/lock/patch coerentes; patch ON/OFF verificável; desvio de versão e patch automático são barrados', (t) => {
  const { manifesto, lock } = manifestoELock();
  const ok = verificarDependencias(manifesto, lock, { versaoPatch: VERSAO_ESPERADA });
  assert.deepEqual([ok.ok, ok.erros.length, ok.avisos.length], [true, 0, 0]);

  const { raiz, c } = arvoreBaileys(t);
  const saida = [];
  const cli = (...args) => executar([...args, '--raiz', raiz], { log: (m) => saida.push(m), erro: (m) => saida.push(m) });
  const original = fs.readFileSync(c.socket, 'utf8');
  assert.equal(cli('--verificar'), 1, 'aplicável: falta aplicar');
  assert.equal(fs.readFileSync(c.socket, 'utf8'), original, 'verificar não escreve');

  // ON
  assert.equal(cli('--aplicar'), 0);
  assert.equal(diagnosticar(raiz).estado, 'aplicado');
  assert.equal(cli('--verificar'), 0);
  assert.equal(fs.readFileSync(c.socket, 'utf8'), original.replace(LINHA_ORIGINAL, LINHA_CORRIGIDA), 'só a linha-alvo mudou');
  assert.equal(fs.readFileSync(c.socket + SUFIXO_COPIA, 'utf8'), original);

  // OFF = restaurar a cópia de segurança (procedimento manual; não existe comando de desfazer)
  fs.copyFileSync(c.socket + SUFIXO_COPIA, c.socket);
  assert.equal(diagnosticar(raiz).estado, 'aplicavel');
  assert.equal(cli('--verificar'), 1);
  // re-ligar (ON) com a cópia antiga ainda presente é RECUSADO e nada muda: é preciso retirar a cópia antes
  assert.throws(() => aplicar(raiz), /Recusado/);
  assert.equal(fs.readFileSync(c.socket, 'utf8'), original);
  fs.rmSync(c.socket + SUFIXO_COPIA);
  assert.equal(aplicar(raiz).alterado, true);
  assert.equal(diagnosticar(raiz).estado, 'aplicado');

  // desvio de versão: o verificador de manifesto e o patch recusam, cada um por si
  const drift = manifestoELock('7.0.0-rc15');
  const r = verificarDependencias(drift.manifesto, drift.lock, { versaoPatch: VERSAO_ESPERADA });
  assert.equal(r.ok, false);
  assert.ok(r.erros.some((e) => e.codigo === 'BAILEYS_DIFERE_DO_PATCH'));
  const novo = arvoreBaileys(t, '7.0.0-rc15');
  const antes = fs.readFileSync(novo.c.socket, 'utf8');
  assert.equal(diagnosticar(novo.raiz).estado, 'recusado');
  assert.equal(executar(['--verificar', '--raiz', novo.raiz], { log() {}, erro() {} }), 2);
  assert.throws(() => aplicar(novo.raiz), /Recusado/);
  assert.equal(fs.readFileSync(novo.c.socket, 'utf8'), antes, 'versão não suportada: nada alterado');

  // patch automático no ciclo de vida do npm (instalação reaplicando sozinha) é barrado
  for (const gancho of ['postinstall', 'prepare', 'preinstall']) {
    const x = manifestoELock(VERSAO_ESPERADA, { [gancho]: 'node scripts/aplicar-patch-baileys.mjs --aplicar' });
    const rx = verificarDependencias(x.manifesto, x.lock, { versaoPatch: VERSAO_ESPERADA });
    assert.equal(rx.ok, false, gancho);
    assert.ok(rx.erros.some((e) => e.codigo === 'PATCH_AUTOMATICO_NO_CICLO_DE_VIDA'), gancho);
  }
  assert.ok(!saida.join('\n').includes(raiz), 'mensagens do CLI não expõem o caminho absoluto');
});

test('portão de dependências do repositório (somente metadados): manifesto/lock reais coerentes com o patch, sem erros — NÃO é verificação de CVE', () => {
  const manifesto = JSON.parse(fs.readFileSync(path.join(RAIZ_REPO, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(RAIZ_REPO, 'package-lock.json'), 'utf8'));
  const r = verificarDependencias(manifesto, lock, { versaoPatch: VERSAO_ESPERADA });
  assert.deepEqual(r.erros.map((e) => `${e.codigo}:${e.pacote}`), []);
  assert.equal(manifesto.dependencies['@whiskeysockets/baileys'], VERSAO_ESPERADA);
  for (const gancho of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(manifesto.scripts?.[gancho], undefined, gancho);
});

// =====================================================================================================================
// 5. Isolamento: nada operacional integra guarda, adaptador, watchdog, credenciais, backup ou verificação de dependências
// =====================================================================================================================

test('isolamento: nenhum arquivo operacional de src/ importa os módulos simulados/protótipos desta fase', () => {
  const isolados = ['guarda-aprovacao', 'adaptador-aprovacao', 'watchdog-simulado', 'protecao-credenciais', 'backup-sqlite', 'backup-verificacao', 'verificacao-dependencias'];
  const permitido = { 'adaptador-aprovacao': ['guarda-aprovacao'], 'backup-sqlite': ['backup-verificacao'] }; // dependências internas dos próprios módulos
  const dir = path.join(RAIZ_REPO, 'src');
  const arquivos = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(arquivos.length > 30);
  for (const f of arquivos) {
    const nome = f.replace(/\.js$/, '');
    const codigo = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const mod of isolados) {
      if (nome === mod) continue;
      const importa = new RegExp(`(?:from|import\\()\\s*['"]\\./${mod}\\.js['"]`).test(codigo);
      if (importa) assert.ok(permitido[nome]?.includes(mod), `${f} importa ${mod}: integração não autorizada nesta fase`);
    }
  }
});
