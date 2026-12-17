// Vigia · Fase 1 · Testes do WATCHDOG SIMULADO. Verificadores e recuperadores FALSOS, relógio e agendador FALSOS.
// Nenhum processo, rede, arquivo, variável de ambiente, URL, token, restart, kill ou start reais.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  criarWatchdog, calcularAtrasoRecuperacao, COMPONENTES, ESTADOS, FASES, MOTIVOS, ACOES_HUMANAS, MIN_ATRASO_MS, TETO_ATRASO_MS,
} from '../src/watchdog-simulado.js';

const CANARIO = 'CANARIO-SEGREDO-https://exemplo.invalid/token=abc123';
const tick = () => new Promise((r) => setImmediate(r));
const assentar = async () => { for (let i = 0; i < 8; i++) await tick(); };

function relogio() {
  const r = {
    itens: [],
    agendar(fn, ms, tipo) {
      const it = { fn, ms, tipo, cancelado: false, disparado: false, cancelar() { it.cancelado = true; } };
      r.itens.push(it);
      return it;
    },
    ativos: (tipo) => r.itens.filter((i) => !i.cancelado && !i.disparado && (!tipo || i.tipo === tipo)),
  };
  return r;
}
function falso(estado = 'saudavel') {
  const f = { estado, motivo: undefined, vChamadas: 0, rChamadas: 0, verFn: null, recFn: null, recResultado: () => ({ resultado: 'ok' }) };
  f.verificar = () => { f.vChamadas += 1; if (f.verFn) return f.verFn(); return f.motivo ? { estado: f.estado, motivo: f.motivo } : { estado: f.estado }; };
  f.recuperar = () => { f.rChamadas += 1; if (f.recFn) return f.recFn(); return Promise.resolve(f.recResultado()); };
  return f;
}
function montar(opts = {}) {
  let t = 1_800_000_000_000;
  const rel = relogio();
  const logs = [];
  const f = { whatsapp: falso(), 'mcp-local': falso(), tunel: falso(), ...(opts.falsos || {}) };
  const cfg = {};
  for (const n of opts.nomes ?? COMPONENTES) cfg[n] = { verificar: f[n].verificar, recuperar: f[n].recuperar };
  const agendar = (fn, ms, tipo) => { if (opts.falharTipos?.includes(tipo)) throw new Error('agendador falhou'); return rel.agendar(fn, ms, tipo); };
  const w = criarWatchdog({ componentes: cfg, agendar, agora: () => t, aleatorio: () => 0, log: (e) => logs.push(e), ...(opts.opcoes || {}) });
  const m = {
    w, rel, f, logs,
    avancar: (ms) => { t += ms; },
    st: (n) => w.status().componentes[n],
    /** dispara UMA vez cada timer de verificação ativo (um por componente) e deixa tudo assentar */
    async rodada(avanco = 30_000) {
      const lista = rel.ativos('verificacao');
      for (const it of lista) { it.disparado = true; it.fn(); }
      await assentar();
      m.avancar(avanco);
    },
    async disparar(tipo) {
      const it = rel.ativos(tipo)[0];
      assert.ok(it, `sem timer ${tipo}`);
      it.disparado = true;
      it.fn();
      await assentar();
    },
  };
  return m;
}
const COMP_KEYS = ['estado', 'fase', 'motivo', 'acaoHumana', 'bloqueado', 'bloqueioMotivo', 'falhasConsecutivas', 'desconhecidasSeguidas',
  'tentativasRecuperacao', 'recuperacoes', 'recuperacoesAdiadas', 'recuperacoesTardias', 'desfechoTardio', 'recuperacaoPendente',
  'verificacaoPendente', 'verificacoes', 'verificacoesAdiadas', 'verificacoesTardias', 'ultimaVerificacaoEm', 'ultimaRecuperacaoEm',
  'proximaRecuperacaoEm', 'desde'].sort();
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Todo valor de texto do status é um código fixo ou timestamp ISO; contadores são inteiros >= 0. */
function validarStatus(st) {
  assert.deepEqual(Object.keys(st).sort(), ['componentes', 'estado', 'falhasDeLog', 'geradoEm', 'recuperacaoGlobalEmCurso', 'recuperacoesNaJanela', 'versao']);
  assert.ok(st.recuperacaoGlobalEmCurso === null || COMPONENTES.includes(st.recuperacaoGlobalEmCurso));
  assert.ok(['inativo', 'ativo', 'parado'].includes(st.estado));
  assert.match(st.geradoEm, ISO);
  assert.ok(Object.isFrozen(st) && Object.isFrozen(st.componentes));
  for (const [n, c] of Object.entries(st.componentes)) {
    assert.ok(COMPONENTES.includes(n));
    assert.deepEqual(Object.keys(c).sort(), COMP_KEYS);
    assert.ok(ESTADOS.includes(c.estado) && FASES.includes(c.fase));
    assert.ok(c.motivo === null || MOTIVOS.includes(c.motivo));
    assert.ok(c.bloqueioMotivo === null || MOTIVOS.includes(c.bloqueioMotivo));
    assert.ok(c.acaoHumana === null || ACOES_HUMANAS.includes(c.acaoHumana));
    assert.ok([null, 'ok', 'falhou', 'config_bloqueada', 'invalido'].includes(c.desfechoTardio));
    for (const k of ['ultimaVerificacaoEm', 'ultimaRecuperacaoEm', 'proximaRecuperacaoEm', 'desde']) assert.ok(c[k] === null || ISO.test(c[k]), k);
    for (const k of ['falhasConsecutivas', 'desconhecidasSeguidas', 'tentativasRecuperacao', 'recuperacoes', 'recuperacoesAdiadas', 'recuperacoesTardias', 'verificacoes', 'verificacoesAdiadas', 'verificacoesTardias']) {
      assert.ok(Number.isInteger(c[k]) && c[k] >= 0, k);
    }
    for (const k of ['bloqueado', 'recuperacaoPendente', 'verificacaoPendente']) assert.equal(typeof c[k], 'boolean');
  }
}
const semCanario = (...partes) => { for (const p of partes) assert.ok(!String(p).includes('CANARIO') && !String(p).includes('exemplo.invalid') && !String(p).includes('abc123')); };
const derrubar = async (m, n = 3) => { for (let i = 0; i < n; i++) await m.rodada(); };

test('calcularAtrasoRecuperacao: 10,20,40,80,160,300 s, teto e jitter dentro de [10 s, 300 s]', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map((n) => calcularAtrasoRecuperacao(n, 0)), [10, 20, 40, 80, 160, 300, 300, 300].map((s) => s * 1000));
  for (let n = 0; n <= 40; n++) {
    for (const r of [-1, 0, 0.5, 0.999, 1, 9, NaN, Infinity, 'x', undefined]) {
      const d = calcularAtrasoRecuperacao(n, r);
      assert.ok(d >= MIN_ATRASO_MS && d <= TETO_ATRASO_MS);
    }
  }
  assert.equal(calcularAtrasoRecuperacao(6, 0.5), 270_000);
});

test('tudo saudável: nada é recuperado, status válido e sem texto livre', async () => {
  const m = montar();
  assert.equal(m.w.status().estado, 'inativo');
  m.w.iniciar();
  for (let i = 0; i < 4; i++) await m.rodada();
  for (const n of COMPONENTES) {
    assert.equal(m.st(n).estado, 'saudavel');
    assert.equal(m.f[n].rChamadas, 0);
    assert.equal(m.st(n).verificacoes, 4);
    assert.equal(m.st(n).fase, 'monitorando');
  }
  validarStatus(m.w.status());
  assert.equal(m.w.status().estado, 'ativo');
});

test('iniciar() é idempotente: um timer de verificação por componente', () => {
  const m = montar();
  m.w.iniciar();
  m.w.iniciar();
  assert.equal(m.rel.ativos('verificacao').length, 3);
});

test('falsos positivos: falhas isoladas ou interrompidas por saudável/degradado não disparam recuperação', async () => {
  const m = montar();
  m.w.iniciar();
  await m.rodada();
  const seq = ['indisponivel', 'saudavel', 'indisponivel', 'indisponivel', 'degradado', 'indisponivel', 'indisponivel', 'saudavel', 'indisponivel'];
  for (const e of seq) { m.f.tunel.estado = e; await m.rodada(); }
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.ok(m.st('tunel').falhasConsecutivas < 3);
  validarStatus(m.w.status());
});

test('queda do túnel depois de sucesso: só o túnel é recuperado; WhatsApp e MCP local seguem intocados; prova de saúde zera tudo', async () => {
  const m = montar();
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  m.f.tunel.motivo = 'sem_resposta';
  await m.rodada();
  await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 0, 'ainda não confirmou (2 de 3)');
  await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.equal(m.f.whatsapp.rChamadas + m.f['mcp-local'].rChamadas, 0);
  assert.equal(m.st('tunel').fase, 'aguardando_prova');
  assert.equal(m.st('tunel').estado, 'indisponivel', 'recuperação concluída não é saúde');
  assert.equal(m.st('tunel').tentativasRecuperacao, 1);
  assert.ok(m.rel.ativos('verificacao').some((t) => t.ms === 10_000), 'prova de saúde agendada no prazo curto');
  const vw = m.f.whatsapp.vChamadas;
  m.f.tunel.estado = 'saudavel';
  await m.rodada();
  const t = m.st('tunel');
  assert.deepEqual([t.estado, t.fase, t.falhasConsecutivas, t.tentativasRecuperacao, t.proximaRecuperacaoEm], ['saudavel', 'monitorando', 0, 0, null]);
  assert.ok(m.f.whatsapp.vChamadas > vw, 'os outros continuam sendo verificados');
  assert.equal(m.st('whatsapp').estado, 'saudavel');
  assert.equal(m.st('mcp-local').estado, 'saudavel');
  validarStatus(m.w.status());
});

test('recaída depois do sucesso: nova queda começa do zero (backoff e tentativas resetados)', async () => {
  const m = montar();
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m);
  m.f.tunel.estado = 'saudavel';
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m);
  assert.equal(m.f.tunel.rChamadas, 2);
  assert.equal(m.st('tunel').tentativasRecuperacao, 1);
});

test('backoff 10/20/40/80/160 s entre recuperações; ao esgotar as tentativas bloqueia com ação humana e para', async () => {
  const m = montar({ opcoes: { maxRecuperacoesNaJanela: 10 } });
  m.f.tunel.recResultado = () => ({ resultado: 'falhou' });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  const atrasos = [];
  let vistas = 0;
  for (let i = 0; i < 80 && !m.st('tunel').bloqueado; i++) {
    await m.rodada();
    if (m.f.tunel.rChamadas > vistas) {
      vistas = m.f.tunel.rChamadas;
      const s = m.st('tunel');
      atrasos.push(Date.parse(s.proximaRecuperacaoEm) - Date.parse(s.ultimaRecuperacaoEm));
    }
  }
  assert.deepEqual(atrasos, [10_000, 20_000, 40_000, 80_000, 160_000]);
  const s = m.st('tunel');
  assert.equal(s.bloqueado, true);
  assert.equal(s.bloqueioMotivo, 'limite_tentativas');
  assert.equal(s.acaoHumana, 'limite_tentativas');
  assert.equal(s.fase, 'bloqueado');
  assert.equal(m.f.tunel.rChamadas, 5);
  for (let i = 0; i < 6; i++) await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 5, 'bloqueado não tenta mais');
  assert.equal(m.st('tunel').verificacoes > 8, true, 'mas continua monitorando');
  m.f.tunel.estado = 'saudavel'; // saúde comprovada desbloqueia
  await m.rodada();
  assert.deepEqual([m.st('tunel').bloqueado, m.st('tunel').acaoHumana, m.st('tunel').tentativasRecuperacao], [false, null, 0]);
});

test('o intervalo entre tentativas nunca fica abaixo do mínimo nem acima do teto (maxTentativas 10)', async () => {
  const m = montar({ opcoes: { maxTentativas: 10, intervaloMs: 600_000, maxRecuperacoesNaJanela: 10 } });
  m.f.tunel.recResultado = () => ({ resultado: 'falhou' });
  m.w.iniciar();
  await m.rodada(600_000);
  m.f.tunel.estado = 'indisponivel';
  const atrasos = [];
  let vistas = 0;
  for (let i = 0; i < 40 && vistas < 8; i++) {
    await m.rodada(600_000);
    if (m.f.tunel.rChamadas > vistas) {
      vistas = m.f.tunel.rChamadas;
      const s = m.st('tunel');
      atrasos.push(Date.parse(s.proximaRecuperacaoEm) - Date.parse(s.ultimaRecuperacaoEm));
    }
  }
  assert.deepEqual(atrasos.slice(0, 8), [10, 20, 40, 80, 160, 300, 300, 300].map((s) => s * 1000));
});

test('recuperação com prazo estourado é INCERTA: nenhuma 2ª tentativa; liquidação tardia "ok" só agenda prova de saúde', async () => {
  const m = montar();
  let liquidar;
  m.f.tunel.recFn = () => new Promise((ok) => { liquidar = ok; });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m);
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.equal(m.st('tunel').recuperacaoPendente, true);
  assert.equal(m.rel.ativos('limite-recuperacao').length, 1);
  await m.disparar('limite-recuperacao');
  let s = m.st('tunel');
  assert.deepEqual([s.fase, s.acaoHumana, s.recuperacaoPendente], ['recuperacao_incerta', 'recuperacao_incerta', true]);
  await derrubar(m, 6);
  assert.equal(m.f.tunel.rChamadas, 1, 'sem 2ª recuperação enquanto a 1ª não liquidou');
  // falha fechada: a trava GLOBAL fica com a operação incerta; nenhuma outra recuperação real sobrepõe, mas o monitoramento continua
  assert.equal(m.w.status().recuperacaoGlobalEmCurso, 'tunel');
  m.f.whatsapp.estado = 'indisponivel';
  const vw = m.f.whatsapp.vChamadas;
  await derrubar(m, 6);
  assert.equal(m.f.whatsapp.rChamadas, 0, 'nenhuma outra recuperação até a incerta liquidar');
  assert.equal(m.st('whatsapp').fase, 'adiado_tempestade');
  assert.ok(m.st('whatsapp').recuperacoesAdiadas >= 1);
  assert.ok(m.f.whatsapp.vChamadas > vw, 'o monitoramento dos outros continua');
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.equal(m.w.status().recuperacaoGlobalEmCurso, 'tunel');
  liquidar({ resultado: 'ok' });
  await assentar();
  s = m.st('tunel');
  assert.deepEqual([s.recuperacaoPendente, s.recuperacoesTardias, s.desfechoTardio, s.fase, s.acaoHumana], [false, 1, 'ok', 'aguardando_prova', null]);
  assert.equal(m.w.status().recuperacaoGlobalEmCurso, null, 'trava liberada só na liquidação');
  assert.equal(m.f.tunel.rChamadas, 1);
  m.f.tunel.estado = 'saudavel';
  for (let i = 0; i < 3 && m.f.whatsapp.rChamadas === 0; i++) await m.rodada(); // agora, com saúde/limites ok, o adiado pode recuperar
  assert.equal(m.f.whatsapp.rChamadas, 1);
  assert.equal(m.st('tunel').estado, 'saudavel');
  validarStatus(m.w.status());
});

test('recuperação incerta que nunca liquida mantém a trava; parar() a libera e nada mais é chamado', async () => {
  const m = montar();
  m.f.tunel.recFn = () => new Promise(() => {});
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m);
  await m.disparar('limite-recuperacao');
  m.f.whatsapp.estado = 'indisponivel';
  await derrubar(m, 8);
  assert.equal(m.f.whatsapp.rChamadas, 0);
  assert.equal(m.w.status().recuperacaoGlobalEmCurso, 'tunel');
  m.w.parar();
  assert.equal(m.w.status().recuperacaoGlobalEmCurso, null);
  await m.rodada();
  assert.equal(m.rel.ativos().length, 0);
  assert.equal(m.f.whatsapp.rChamadas, 0);
});

test('recuperação tardia que falha ou pede configuração: anotada; configuração bloqueia', async () => {
  for (const [res, esperado] of [[{ resultado: 'falhou' }, 'falhou'], [{ resultado: 'config_bloqueada' }, 'config_bloqueada'], ['lixo', 'invalido']]) {
    const m = montar();
    let liquidar;
    m.f.tunel.recFn = () => new Promise((ok) => { liquidar = ok; });
    m.w.iniciar();
    await m.rodada();
    m.f.tunel.estado = 'indisponivel';
    await derrubar(m);
    await m.disparar('limite-recuperacao');
    liquidar(res);
    await assentar();
    const s = m.st('tunel');
    assert.equal(s.desfechoTardio, esperado);
    assert.equal(s.recuperacaoPendente, false);
    if (esperado === 'config_bloqueada') assert.deepEqual([s.bloqueado, s.acaoHumana], [true, 'verificar_configuracao_ou_credenciais']);
    else assert.notEqual(s.fase, 'aguardando_prova');
    assert.equal(m.f.tunel.rChamadas, 1);
  }
});

test('tempestade: duas quedas simultâneas não recuperam em paralelo; a segunda é adiada, não perdida', async () => {
  const m = montar();
  const pend = {};
  for (const n of ['whatsapp', 'mcp-local']) m.f[n].recFn = () => new Promise((ok) => { pend[n] = ok; });
  m.w.iniciar();
  await m.rodada();
  m.f.whatsapp.estado = 'indisponivel';
  m.f['mcp-local'].estado = 'indisponivel';
  await derrubar(m);
  const iniciados = ['whatsapp', 'mcp-local'].filter((n) => m.f[n].rChamadas === 1);
  const adiados = ['whatsapp', 'mcp-local'].filter((n) => m.f[n].rChamadas === 0);
  assert.equal(iniciados.length, 1, 'nunca duas recuperações ao mesmo tempo');
  assert.equal(adiados.length, 1);
  assert.equal(m.st(adiados[0]).fase, 'adiado_tempestade');
  assert.ok(m.st(adiados[0]).recuperacoesAdiadas >= 1);
  pend[iniciados[0]]({ resultado: 'ok' });
  await assentar();
  for (let i = 0; i < 3 && m.f[adiados[0]].rChamadas === 0; i++) await m.rodada();
  assert.equal(m.f[adiados[0]].rChamadas, 1, 'a segunda foi adiada, não perdida');
});

test('janela anti-tempestade: limite de recuperações por janela em todo o sistema', async () => {
  const m = montar({ opcoes: { maxRecuperacoesNaJanela: 1, janelaTempestadeMs: 60_000 } });
  m.w.iniciar();
  await m.rodada();
  m.f.whatsapp.estado = 'indisponivel';
  m.f['mcp-local'].estado = 'indisponivel';
  await derrubar(m, 3);
  const total = () => m.f.whatsapp.rChamadas + m.f['mcp-local'].rChamadas;
  assert.equal(total(), 1);
  assert.equal(m.w.status().recuperacoesNaJanela, 1);
  await m.rodada(1000);
  await m.rodada(1000);
  assert.equal(total(), 1, 'dentro da janela');
  m.avancar(70_000);
  await m.rodada(1000);
  await m.rodada(1000);
  assert.equal(total(), 2, 'depois da janela sai mais uma, e a janela volta a encher');
});

test('dependência local: sem MCP local saudável o túnel NÃO é recuperado; com MCP saudável é', async () => {
  const m = montar({ opcoes: { maxRecuperacoesNaJanela: 10 } });
  m.w.iniciar();
  await m.rodada();
  m.f['mcp-local'].estado = 'indisponivel';
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 5);
  assert.ok(m.f['mcp-local'].rChamadas >= 1);
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.equal(m.st('tunel').fase, 'aguardando_dependencia');
  assert.equal(m.st('tunel').motivo, 'dependencia_indisponivel');
  assert.equal(m.st('tunel').tentativasRecuperacao, 0, 'não gasta tentativas');
  m.f['mcp-local'].estado = 'saudavel';
  for (let i = 0; i < 4 && m.f.tunel.rChamadas === 0; i++) await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 1);
  validarStatus(m.w.status());
});

test('dependência: MCP local com diagnóstico incerto (verificador lança) também impede o túnel', async () => {
  const m = montar();
  m.f['mcp-local'].verFn = () => { throw new Error(CANARIO); };
  m.f.tunel.estado = 'indisponivel';
  m.w.iniciar();
  await derrubar(m, 5);
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.equal(m.st('mcp-local').estado, 'desconhecido');
  assert.equal(m.st('mcp-local').motivo, 'excecao');
  semCanario(m.w.exportar(), JSON.stringify(m.logs));
});

test('falha do túnel não afeta os outros componentes e vice-versa', async () => {
  const m = montar({ opcoes: { maxRecuperacoesNaJanela: 10 } });
  m.f.tunel.recResultado = () => ({ resultado: 'falhou' });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 8);
  assert.equal(m.f.whatsapp.rChamadas + m.f['mcp-local'].rChamadas, 0);
  assert.equal(m.st('whatsapp').estado, 'saudavel');
  assert.equal(m.st('mcp-local').estado, 'saudavel');
  m.f.whatsapp.estado = 'indisponivel';
  await derrubar(m, 3);
  assert.equal(m.f.whatsapp.rChamadas, 1);
  assert.equal(m.st('tunel').tentativasRecuperacao >= 1, true);
});

test('configuração/credenciais: bloqueia na hora com ação humana, sem recuperar; desbloqueia quando deixa de ser reportada', async () => {
  const m = montar();
  m.f.whatsapp.estado = 'config_bloqueada';
  m.w.iniciar();
  await derrubar(m, 5);
  const s = m.st('whatsapp');
  assert.deepEqual([s.estado, s.bloqueado, s.bloqueioMotivo, s.acaoHumana], ['config_bloqueada', true, 'config', 'verificar_configuracao_ou_credenciais']);
  assert.equal(m.f.whatsapp.rChamadas, 0);
  m.f.whatsapp.estado = 'indisponivel';
  await derrubar(m, 3);
  assert.equal(m.st('whatsapp').bloqueado, false);
  assert.equal(m.f.whatsapp.rChamadas, 1);
});

test('recuperador que acusa configuração bloqueia e o bloqueio persiste até saúde comprovada', async () => {
  const m = montar();
  m.f.tunel.recResultado = () => ({ resultado: 'config_bloqueada' });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 8);
  assert.equal(m.f.tunel.rChamadas, 1);
  const s = m.st('tunel');
  assert.deepEqual([s.bloqueado, s.bloqueioMotivo, s.acaoHumana], [true, 'config_recuperador', 'verificar_configuracao_ou_credenciais']);
  m.f.tunel.estado = 'saudavel';
  await m.rodada();
  assert.equal(m.st('tunel').bloqueado, false);
});

test('diagnóstico incerto repetido bloqueia a recuperação; um resultado conclusivo desbloqueia', async () => {
  const m = montar();
  m.f.tunel.estado = 'desconhecido';
  m.w.iniciar();
  await derrubar(m, 3);
  let s = m.st('tunel');
  assert.deepEqual([s.bloqueado, s.bloqueioMotivo, s.acaoHumana], [true, 'diagnostico_incerto', 'diagnostico_incerto']);
  assert.equal(m.f.tunel.rChamadas, 0);
  m.f.tunel.estado = 'saudavel';
  await m.rodada();
  s = m.st('tunel');
  assert.deepEqual([s.bloqueado, s.desconhecidasSeguidas], [false, 0]);
});

test('verificação com prazo estourado: pendente, sem 2ª chamada, conta como desconhecido; resultado tardio só é contado', async () => {
  const m = montar();
  let liquidar;
  m.f.tunel.verFn = () => new Promise((ok) => { liquidar = ok; });
  m.w.iniciar();
  await m.rodada();
  assert.equal(m.f.tunel.vChamadas, 1);
  await m.disparar('limite-verificacao');
  let s = m.st('tunel');
  assert.deepEqual([s.estado, s.motivo, s.verificacaoPendente], ['desconhecido', 'timeout', true]);
  await m.rodada();
  await m.rodada();
  assert.equal(m.f.tunel.vChamadas, 1, 'não chama o verificador de novo enquanto o anterior não liquidou');
  assert.equal(m.st('tunel').verificacoesAdiadas, 2);
  assert.equal(m.st('tunel').bloqueioMotivo, 'diagnostico_incerto');
  assert.equal(m.f.tunel.rChamadas, 0);
  m.f.tunel.verFn = null;
  liquidar({ estado: 'saudavel' }); // resultado tardio: não vale como prova
  await assentar();
  s = m.st('tunel');
  assert.deepEqual([s.verificacaoPendente, s.verificacoesTardias, s.estado], [false, 1, 'desconhecido']);
  await m.rodada();
  assert.equal(m.st('tunel').estado, 'saudavel');
  assert.equal(m.st('tunel').bloqueado, false);
});

test('resultados malformados do verificador viram desconhecido/resposta_invalida (nunca saudável)', async () => {
  const lixos = [
    undefined, null, 'saudavel', 42, [], [{ estado: 'saudavel' }], {}, { estado: 'SAUDAVEL' }, { estado: 'saudavel ' }, { estado: 7 },
    { estado: 'qualquer' }, new Proxy({ estado: 'saudavel' }, {}), Object.create({ estado: 'saudavel' }),
    { get estado() { return 'saudavel'; } }, { estado: 'indisponivel', get motivo() { throw new Error('x'); } },
    { estado: 'indisponivel', motivo: {} }, new (class X { constructor() { this.estado = 'saudavel'; } })(),
  ];
  for (const [indice, lixo] of lixos.entries()) { // rótulo FIXO (índice): nunca serializar objeto adversarial na mensagem
    const m = montar({ nomes: ['whatsapp'] });
    m.f.whatsapp.verFn = () => lixo;
    m.w.iniciar();
    await m.rodada();
    const s = m.st('whatsapp');
    assert.deepEqual([s.estado, s.motivo], ['desconhecido', 'resposta_invalida'], `lixo #${indice}`);
    validarStatus(m.w.status());
  }
  for (const fn of [() => { throw new Error(CANARIO); }, () => Promise.reject(new Error(CANARIO)), () => ({ then() { throw new Error(CANARIO); } })]) {
    const m = montar({ nomes: ['whatsapp'] });
    m.f.whatsapp.verFn = fn;
    m.w.iniciar();
    await m.rodada();
    assert.deepEqual([m.st('whatsapp').estado, m.st('whatsapp').motivo], ['desconhecido', 'excecao']);
    semCanario(m.w.exportar(), JSON.stringify(m.logs));
  }
});

test('motivo livre do verificador é descartado (só códigos fixos chegam ao status, ao log e à exportação)', async () => {
  const m = montar({ nomes: ['whatsapp'] });
  m.f.whatsapp.estado = 'indisponivel';
  m.f.whatsapp.motivo = CANARIO;
  m.w.iniciar();
  await m.rodada();
  assert.equal(m.st('whatsapp').motivo, 'indefinido');
  m.f.whatsapp.motivo = 'sessao_fechada';
  await m.rodada();
  assert.equal(m.st('whatsapp').motivo, 'sessao_fechada');
  semCanario(m.w.exportar(), JSON.stringify(m.logs));
});

test('resultados malformados ou excepcionais do recuperador: nunca contam como saúde; vão para o backoff', async () => {
  const lixos = [undefined, null, 'ok', { resultado: 'OK' }, { resultado: 'ok ' }, [], new Proxy({ resultado: 'ok' }, {}), { get resultado() { return 'ok'; } }, { resultado: 5 }, {}];
  const fns = [...lixos.map((l) => () => Promise.resolve(l)), () => { throw new Error(CANARIO); }, () => Promise.reject(new Error(CANARIO))];
  for (const fn of fns) {
    const m = montar();
    m.f.tunel.recFn = fn;
    m.w.iniciar();
    await m.rodada();
    m.f.tunel.estado = 'indisponivel';
    await derrubar(m);
    const s = m.st('tunel');
    assert.equal(m.f.tunel.rChamadas, 1);
    assert.equal(s.recuperacaoPendente, false);
    assert.equal(s.estado, 'indisponivel');
    assert.equal(s.fase, 'aguardando_backoff');
    assert.equal(s.tentativasRecuperacao, 1);
    semCanario(m.w.exportar(), JSON.stringify(m.logs));
  }
});

test('parar() cancela tudo, solta pendentes e nunca mais chama verificador nem recuperador', async () => {
  const m = montar();
  let liquidarV;
  let liquidarR;
  m.f.whatsapp.verFn = () => new Promise((ok) => { liquidarV = ok; });
  m.f.tunel.recFn = () => new Promise((ok) => { liquidarR = ok; });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 3);
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.equal(m.f.whatsapp.vChamadas, 1);
  m.w.parar();
  m.w.parar();
  assert.equal(m.rel.ativos().length, 0, 'nenhum timer ativo');
  const antes = [m.f.whatsapp.vChamadas, m.f['mcp-local'].vChamadas, m.f.tunel.vChamadas, m.f.tunel.rChamadas];
  liquidarV({ estado: 'saudavel' });
  liquidarR({ resultado: 'ok' });
  await assentar();
  await m.rodada();
  assert.equal(m.rel.ativos().length, 0, 'nada novo agendado depois de parar');
  assert.deepEqual([m.f.whatsapp.vChamadas, m.f['mcp-local'].vChamadas, m.f.tunel.vChamadas, m.f.tunel.rChamadas], antes);
  const st = m.w.status();
  assert.equal(st.estado, 'parado');
  assert.ok(Object.values(st.componentes).every((c) => c.fase === 'parado'));
  m.w.iniciar();
  assert.equal(m.rel.ativos().length, 0);
  validarStatus(st);
});

test('parar() antes de iniciar() e iniciar() depois de parar() não fazem nada', () => {
  const m = montar();
  m.w.parar();
  m.w.iniciar();
  assert.equal(m.rel.itens.length, 0);
  assert.equal(m.w.status().estado, 'parado');
});

test('agendador que lança ou devolve contrato inválido: falha fechada, sem exceção', async () => {
  for (const agendar of [() => { throw new Error('x'); }, () => ({}), () => null, () => ({ cancelar: 1 })]) {
    const m = montar({ opcoes: { agendar } });
    assert.doesNotThrow(() => m.w.iniciar());
    const st = m.w.status();
    for (const n of COMPONENTES) {
      assert.equal(st.componentes[n].bloqueioMotivo, 'agendador_falhou');
      assert.equal(st.componentes[n].acaoHumana, 'agendador_falhou');
    }
    validarStatus(st);
  }
});

test('sem timer de prazo não há chamada: verificador e recuperador não são chamados', async () => {
  const m2 = montar({ falharTipos: ['limite-verificacao'] });
  m2.w.iniciar();
  await m2.rodada();
  for (const n of COMPONENTES) assert.equal(m2.f[n].vChamadas, 0, n);
  assert.equal(m2.st('tunel').motivo, 'agendador_falhou');

  const m3 = montar({ falharTipos: ['limite-recuperacao'] });
  m3.f.tunel.estado = 'indisponivel';
  m3.w.iniciar();
  await derrubar(m3, 4);
  assert.equal(m3.f.tunel.rChamadas, 0);
  assert.equal(m3.st('tunel').bloqueioMotivo, 'agendador_falhou');
  assert.equal(m3.st('tunel').acaoHumana, 'agendador_falhou');
  validarStatus(m3.w.status());
});

test('log que lança não derruba nem muda o comportamento; falhas de log são contadas', async () => {
  const m = montar({ opcoes: { log: () => { throw new Error(CANARIO); } } });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m);
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.ok(m.w.status().falhasDeLog > 0);
  semCanario(m.w.exportar());
});

test('relógio, aleatório e agendador instáveis não quebram o monitor', async () => {
  let n = 0;
  const m = montar({ opcoes: { agora: () => { n += 1; if (n % 3 === 0) throw new Error('x'); return n % 2 ? NaN : 1_800_000_000_000; }, aleatorio: () => { throw new Error('x'); } } });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 4);
  assert.ok(m.f.tunel.rChamadas <= 1);
  validarStatus(m.w.status());
});

test('exportar() é JSON seguro: só códigos, contadores e timestamps; reproduz o status', async () => {
  const m = montar();
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  m.f.tunel.motivo = CANARIO;
  await derrubar(m);
  const json = m.w.exportar();
  assert.deepEqual(JSON.parse(json), JSON.parse(JSON.stringify(m.w.status())));
  semCanario(json, JSON.stringify(m.logs));
  const textos = [];
  JSON.stringify(JSON.parse(json), (k, v) => { if (typeof v === 'string') textos.push(v); return v; });
  const permitidos = new Set([...ESTADOS, ...FASES, ...MOTIVOS, ...ACOES_HUMANAS, 'ok', 'falhou', 'invalido', 'ativo', 'inativo', 'parado']);
  for (const t of textos) assert.ok(permitidos.has(t) || ISO.test(t), 'texto fora dos códigos: ' + t.slice(0, 20));
  for (const e of m.logs) {
    assert.deepEqual(Object.keys(e).sort(), ['codigo', 'componente', 'evento']);
    assert.ok(typeof e.evento === 'string' && /^[a-z_]+$/.test(e.evento));
  }
});

test('sequências: só `indisponivel` consecutivas confirmam a queda; qualquer outro estado zera (inclusive desconhecido e config)', async () => {
  for (const intruso of ['desconhecido', 'config_bloqueada', 'degradado', 'saudavel']) {
    const m = montar({ nomes: ['whatsapp'] });
    m.w.iniciar();
    for (const e of ['indisponivel', 'indisponivel', intruso, 'indisponivel']) { m.f.whatsapp.estado = e; await m.rodada(); }
    assert.equal(m.f.whatsapp.rChamadas, 0, `intruso ${intruso}`);
    assert.equal(m.st('whatsapp').falhasConsecutivas, 1, `intruso ${intruso}`);
    for (let i = 0; i < 2; i++) { m.f.whatsapp.estado = 'indisponivel'; await m.rodada(); } // controle positivo: 3 seguidas reais
    assert.equal(m.f.whatsapp.rChamadas, 1, `controle ${intruso}`);
  }
  // desconhecidas só contam seguidas: qualquer estado diferente zera
  for (const intruso of ['indisponivel', 'degradado', 'saudavel', 'config_bloqueada']) {
    const m = montar({ nomes: ['whatsapp'] });
    m.w.iniciar();
    for (const e of ['desconhecido', 'desconhecido', intruso, 'desconhecido']) { m.f.whatsapp.estado = e; await m.rodada(); }
    const s = m.st('whatsapp');
    assert.equal(s.desconhecidasSeguidas, 1, `intruso ${intruso}`);
    assert.notEqual(s.bloqueioMotivo, 'diagnostico_incerto', `intruso ${intruso}`);
  }
});

test('aleatório injetado: finito vira [0,1]; NaN/Infinity/lixo/exceção caem no meio; o intervalo fica em 27–33 s', async () => {
  const casos = [[-100, 27_000], [-1e308, 27_000], [0, 27_000], [0.5, 30_000], [1, 33_000], [100, 33_000], [1e308, 33_000],
    [NaN, 30_000], [Infinity, 30_000], [-Infinity, 30_000], ['x', 30_000], [undefined, 30_000], [null, 30_000], [{}, 30_000]];
  for (const [valor, esperado] of casos) {
    const m = montar({ nomes: ['whatsapp'], opcoes: { aleatorio: () => valor } });
    m.w.iniciar();
    await m.rodada();
    assert.equal(m.rel.ativos('verificacao')[0].ms, esperado, `caso ${casos.findIndex((c) => c[0] === valor)}`);
  }
  const m = montar({ nomes: ['whatsapp'], opcoes: { aleatorio: () => { throw new Error('x'); } } });
  m.w.iniciar();
  await m.rodada();
  assert.equal(m.rel.ativos('verificacao')[0].ms, 30_000);
});

/** 1 rodada saudável, túnel com 2 falhas, e a 3ª rodada com o verificador do MCP local PENDENTE (a saúde antiga "cacheada" não vale). */
async function terceiraFalhaComMcpPendente() {
  const m = montar();
  const o = {};
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  await m.rodada();
  await m.rodada();
  m.f['mcp-local'].verFn = () => new Promise((ok) => { o.liquidar = ok; });
  await m.rodada();
  assert.equal(m.st('mcp-local').verificacaoPendente, true);
  assert.equal(m.st('mcp-local').estado, 'saudavel', 'o estado antigo continua "saudavel" (cacheado)');
  assert.equal(m.f.tunel.rChamadas, 0, 'o túnel não recupera com base na saúde cacheada');
  assert.equal(m.st('tunel').tentativasRecuperacao, 0);
  return { m, o };
}

test('dependência: verificação do MCP local em voo é ESPERADA; resolvendo saudável dentro do prazo o túnel recupera (prova nova)', async () => {
  const { m, o } = await terceiraFalhaComMcpPendente();
  m.f['mcp-local'].verFn = null;
  o.liquidar({ estado: 'saudavel' });
  await assentar();
  assert.equal(m.f.tunel.rChamadas, 1);
  assert.equal(m.f.whatsapp.rChamadas + m.f['mcp-local'].rChamadas, 0);
  validarStatus(m.w.status());
});

test('dependência: verificação do MCP local que estoura o prazo bloqueia o túnel (incerto); nova prova saudável depois libera', async () => {
  const { m, o } = await terceiraFalhaComMcpPendente();
  await m.disparar('limite-verificacao');
  assert.equal(m.st('mcp-local').estado, 'desconhecido');
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.equal(m.st('tunel').fase, 'aguardando_dependencia');
  m.f['mcp-local'].verFn = null;
  o.liquidar({ estado: 'saudavel' }); // resultado tardio NÃO é prova
  await assentar();
  assert.equal(m.f.tunel.rChamadas, 0);
  for (let i = 0; i < 3 && m.f.tunel.rChamadas === 0; i++) await m.rodada(); // prova nova e dentro do prazo
  assert.equal(m.f.tunel.rChamadas, 1);
});

test('dependência: prova do MCP local velha demais (acima de intervalo + prazo) não vale; prova nova vale', async () => {
  const m = montar();
  m.f['mcp-local'].verFn = () => { m.avancar(100_000); return { estado: 'saudavel' }; }; // a "prova" fica velha antes da decisão
  m.f.tunel.estado = 'indisponivel';
  m.w.iniciar();
  await derrubar(m, 5);
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.equal(m.st('tunel').fase, 'aguardando_dependencia');
  assert.equal(m.st('tunel').motivo, 'dependencia_indisponivel');
  m.f['mcp-local'].verFn = null;
  for (let i = 0; i < 3 && m.f.tunel.rChamadas === 0; i++) await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 1);
});

test('dependência: MCP local saudável mas com recuperação incerta pendente também bloqueia o túnel', async () => {
  const m = montar();
  let liquidar;
  m.f['mcp-local'].recFn = () => new Promise((ok) => { liquidar = ok; });
  m.w.iniciar();
  await m.rodada();
  m.f['mcp-local'].estado = 'indisponivel';
  await derrubar(m);
  assert.equal(m.f['mcp-local'].rChamadas, 1);
  await m.disparar('limite-recuperacao');
  m.f['mcp-local'].estado = 'saudavel';
  m.f.tunel.estado = 'indisponivel';
  await derrubar(m, 5);
  assert.equal(m.st('mcp-local').estado, 'saudavel');
  assert.equal(m.st('mcp-local').recuperacaoPendente, true);
  assert.equal(m.f.tunel.rChamadas, 0);
  assert.equal(m.st('tunel').fase, 'aguardando_dependencia');
  liquidar({ resultado: 'ok' });
  await assentar();
  for (let i = 0; i < 4 && m.f.tunel.rChamadas === 0; i++) await m.rodada();
  assert.equal(m.f.tunel.rChamadas, 1);
});

test('bloqueios coexistem e não se perdem: limite_tentativas sobrevive a desconhecido/degradado/config e só sai com saúde comprovada', async () => {
  const m = montar({ opcoes: { maxRecuperacoesNaJanela: 10 } });
  m.f.tunel.recResultado = () => ({ resultado: 'falhou' });
  m.w.iniciar();
  await m.rodada();
  m.f.tunel.estado = 'indisponivel';
  for (let i = 0; i < 80 && !m.st('tunel').bloqueado; i++) await m.rodada();
  assert.equal(m.st('tunel').bloqueioMotivo, 'limite_tentativas');
  assert.equal(m.f.tunel.rChamadas, 5);
  for (const e of ['desconhecido', 'degradado', 'config_bloqueada', 'indisponivel']) {
    m.f.tunel.estado = e;
    await m.rodada();
    const s = m.st('tunel');
    assert.equal(s.bloqueado, true, e);
    assert.equal(s.tentativasRecuperacao, 5, e);
    assert.equal(m.f.tunel.rChamadas, 5, e);
    if (e === 'config_bloqueada') assert.deepEqual([s.bloqueioMotivo, s.acaoHumana], ['config', 'verificar_configuracao_ou_credenciais']);
    else assert.deepEqual([s.bloqueioMotivo, s.acaoHumana], ['limite_tentativas', 'limite_tentativas'], e);
  }
  m.f.tunel.estado = 'saudavel';
  await m.rodada();
  const s = m.st('tunel');
  assert.deepEqual([s.bloqueado, s.acaoHumana, s.tentativasRecuperacao], [false, null, 0]);
});

test('validação de opções', () => {
  const v = () => ({ verificar: () => ({ estado: 'saudavel' }) });
  const base = { componentes: { whatsapp: v() } };
  assert.ok(criarWatchdog(base));
  assert.throws(() => criarWatchdog(), TypeError);
  assert.throws(() => criarWatchdog({}), TypeError);
  assert.throws(() => criarWatchdog({ componentes: {} }), TypeError);
  assert.throws(() => criarWatchdog({ componentes: { outro: v() } }), TypeError);
  assert.throws(() => criarWatchdog({ componentes: { tunel: v() } }), TypeError, 'túnel exige mcp-local');
  assert.throws(() => criarWatchdog({ componentes: { whatsapp: {} } }), TypeError);
  assert.throws(() => criarWatchdog({ componentes: { whatsapp: { ...v(), matar: () => {} } } }), TypeError);
  assert.throws(() => criarWatchdog({ componentes: { whatsapp: { ...v(), recuperar: 1 } } }), TypeError);
  assert.throws(() => criarWatchdog({ ...base, reiniciarTudo: true }), TypeError);
  for (const [k, val] of [['confirmarFalhas', 1], ['confirmarFalhas', 11], ['intervaloMs', 100], ['intervaloMs', 1.5], ['limiteVerificacaoMs', 0], ['limiteRecuperacaoMs', 999_999],
    ['maxTentativas', 0], ['provaMs', 5], ['janelaTempestadeMs', 10], ['maxRecuperacoesNaJanela', 11], ['limiteDesconhecidas', 1]]) {
    assert.throws(() => criarWatchdog({ ...base, [k]: val }), TypeError, `${k}=${val}`);
  }
  for (const k of ['agendar', 'agora', 'aleatorio', 'log']) assert.throws(() => criarWatchdog({ ...base, [k]: 1 }), TypeError);
});

test('componente sem recuperador é só monitorado (nunca recupera)', async () => {
  const m = montar({ nomes: ['whatsapp'] });
  const w = criarWatchdog({ componentes: { whatsapp: { verificar: m.f.whatsapp.verificar } }, agendar: m.rel.agendar, agora: () => 1, aleatorio: () => 0 });
  m.f.whatsapp.estado = 'indisponivel';
  w.iniciar();
  for (let i = 0; i < 5; i++) await m.rodada();
  assert.equal(w.status().componentes.whatsapp.estado, 'indisponivel');
  assert.equal(w.status().componentes.whatsapp.recuperacoes, 0);
  w.parar();
});

test('agendador padrão: o timer real é cancelado por parar() (nada fica pendurado)', () => {
  const w = criarWatchdog({ componentes: { whatsapp: { verificar: async () => ({ estado: 'saudavel' }) } } });
  w.iniciar();
  w.parar();
  assert.equal(w.status().estado, 'parado');
});

test('isolamento: sem processo, rede, ambiente, arquivo, ngrok ou integração; nenhum outro arquivo o importa', () => {
  const src = fs.readFileSync(new URL('../src/watchdog-simulado.js', import.meta.url), 'utf8');
  const semComentarios = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const imports = [...semComentarios.matchAll(/^\s*import\s[^;]*from\s+'([^']+)'/gm)].map((x) => x[1]);
  assert.deepEqual(imports, ['node:util']);
  for (const proibido of [/process\./, /child_process|spawn|exec\(|fork\(|kill\(/, /node:fs|writeFile|readFile/, /node:net|node:dns|node:http|node:https|fetch\(|WebSocket/,
    /\.env\b/, /ngrok|baileys|sendMessage|sendMail|nodemailer/i, /Date\.now\(\)\s*[+-]\s*\d/]) {
    assert.ok(!proibido.test(semComentarios), String(proibido));
  }
  const dir = new URL('../src/', import.meta.url);
  for (const nome of fs.readdirSync(dir)) {
    if (!nome.endsWith('.js') || nome === 'watchdog-simulado.js') continue;
    assert.ok(!fs.readFileSync(new URL(nome, dir), 'utf8').includes('watchdog-simulado'), `${nome} não pode importar o watchdog`);
  }
});
