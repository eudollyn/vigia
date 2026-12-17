// Testes do controlador de reconexão do túnel ngrok. 100% simulados: forward falso, relógio/timers falsos,
// nenhum ngrok real, nenhuma rede, nenhum arquivo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  criarControladorTunel, classificarFalha, calcularAtraso, CLASSES,
  MIN_ATRASO_MS, TETO_ATRASO_MS, MAX_DESCONHECIDAS_SEGUIDAS, MAX_FALHAS_SEGUIDAS,
} from '../src/tunel-ngrok.js';

const CANARIO_TOKEN = 'CANARIO-TOKEN-9f3a';
const CANARIO_URL = 'https://canario-dominio-7c1e.example.invalid';
const CANARIO_CHAVE = 'CANARIO-CHAVE-55aa';
const CANARIOS = [CANARIO_TOKEN, CANARIO_URL, CANARIO_CHAVE, 'canario-dominio-7c1e'];

const solta = () => new Promise((r) => setImmediate(r));
const deixarAssentar = async () => { for (let i = 0; i < 5; i++) await solta(); };

function relogioFalso() {
  const itens = [];
  let agora = 1_700_000_000_000;
  return {
    itens,
    agendar(fn, ms, tipo) {
      const it = { fn, ms, tipo, cancelado: false, disparado: false };
      it.cancelar = () => { it.cancelado = true; };
      itens.push(it);
      return it;
    },
    agora: () => agora,
    avancar: (ms) => { agora += ms; },
    ativos: (tipo) => itens.filter((i) => i.tipo === tipo && !i.cancelado && !i.disparado),
    async disparar(tipo) {
      const it = this.ativos(tipo)[0];
      assert.ok(it, `sem timer ${tipo} ativo`);
      it.disparado = true;
      it.fn();
      await deixarAssentar();
      return it;
    },
  };
}

function listenerFalso() {
  const l = { fechado: 0, url: () => CANARIO_URL, close: async () => { l.fechado += 1; } };
  return l;
}

/** forward falso: cada chamada consome um passo { falha } | { listener } | { pendente } (controle manual). */
function forwardFalso(passos) {
  const f = { chamadas: 0, emVoo: 0, maxEmVoo: 0, pendentes: [] };
  f.fn = () => {
    const passo = passos[Math.min(f.chamadas, passos.length - 1)];
    f.chamadas += 1;
    f.emVoo += 1;
    f.maxEmVoo = Math.max(f.maxEmVoo, f.emVoo);
    const fim = (v) => { f.emVoo -= 1; return v; };
    if (passo.pendente) {
      return new Promise((ok, erro) => {
        f.pendentes.push({
          resolver: (l) => { f.emVoo -= 1; ok(l); },
          rejeitar: (e) => { f.emVoo -= 1; erro(e); },
        });
      });
    }
    if (passo.falha) return Promise.reject(passo.falha).catch((e) => { fim(); throw e; });
    // `listener: null` explícito deve chegar como null (contrato quebrado); só a AUSÊNCIA da chave gera um listener válido
    return Promise.resolve(Object.hasOwn(passo, 'listener') ? passo.listener : listenerFalso()).then(fim);
  };
  return f;
}

function montar(passos, extra = {}) {
  const rel = relogioFalso();
  const fwd = forwardFalso(passos);
  const logs = [];
  const mudancas = [];
  const c = criarControladorTunel({
    forward: fwd.fn,
    agendar: rel.agendar,
    agora: rel.agora,
    aleatorio: () => 0,
    log: (t) => logs.push(t),
    aoMudar: (s) => mudancas.push(s),
    ...extra,
  });
  return { c, rel, fwd, logs, mudancas };
}

const erroRede = () => Object.assign(new Error(`connect ECONNREFUSED ${CANARIO_URL} ${CANARIO_TOKEN}`), { code: 'ECONNREFUSED' });

test('calcularAtraso: sequência 10,20,40,80,160,300 s e teto', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map((n) => calcularAtraso(n, 0)), [10, 20, 40, 80, 160, 300, 300, 300].map((s) => s * 1000));
});

test('calcularAtraso: jitter determinístico nunca passa do teto nem fica abaixo do mínimo', () => {
  for (let n = 0; n <= 40; n++) {
    for (const r of [-1, 0, 0.25, 0.5, 0.999, 1, 5, NaN, Infinity, undefined, 'x']) {
      const d = calcularAtraso(n, r);
      assert.ok(d >= MIN_ATRASO_MS && d <= TETO_ATRASO_MS, `n=${n} r=${r} d=${d}`);
    }
  }
  assert.equal(calcularAtraso(6, 0.5), 270_000);
  assert.equal(calcularAtraso(1, 0.9), MIN_ATRASO_MS);
  assert.equal(calcularAtraso(3, 0.5), calcularAtraso(3, 0.5));
});

test('classificarFalha: tabela de classes', () => {
  const casos = [
    [new Error('ERR_NGROK_108 limited to 1'), 'DUPLICIDADE'],
    [new Error('ERR_NGROK_105 bad'), 'TOKEN'],
    [new Error('ERR_NGROK_107'), 'TOKEN'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_105' }), 'TOKEN'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_107' }), 'TOKEN'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_108' }), 'DUPLICIDADE'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_319' }), 'DOMINIO'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_320' }), 'DOMINIO'],
    // sem evidência local: não classificar como token
    [new Error('ERR_NGROK_101'), 'DESCONHECIDO'],
    [new Error('ERR_NGROK_102'), 'DESCONHECIDO'],
    [Object.assign(new Error('x'), { code: 'ERR_NGROK_106' }), 'DESCONHECIDO'],
    [new Error('ERR_NGROK_109'), 'DESCONHECIDO'],
    [new Error('ERR_NGROK_1050'), 'DESCONHECIDO'],
    [new Error('ERR_NGROK_319'), 'DOMINIO'],
    [Object.assign(new Error('x'), { code: 'EACCES' }), 'PERMISSAO'],
    [Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' }), 'SDK'],
    [Object.assign(new Error('x'), { code: 'ERR_INVALID_ARG_TYPE' }), 'CONFIG'],
    [Object.assign(new Error('x'), { code: 'ENOTFOUND' }), 'REDE'],
    [new Error('tls handshake failure'), 'TLS'],
    [new Error('x509: certificate signed by unknown authority'), 'TLS'],
    [new Error('operation timed out'), 'TIMEOUT'],
    [new Error('failed to connect: CONNECT_FAILED'), 'REDE'],
    [new Error('invalid authtoken'), 'TOKEN'],
    [new Error('algo totalmente inesperado'), 'DESCONHECIDO'],
    [null, 'DESCONHECIDO'],
    [undefined, 'DESCONHECIDO'],
    ['ERR_NGROK_108', 'DUPLICIDADE'],
    [{}, 'DESCONHECIDO'],
  ];
  for (const [e, esperado] of casos) assert.equal(classificarFalha(e), esperado, String(e?.message ?? e));
  for (const k of Object.keys(CLASSES)) assert.ok(CLASSES[k].msg && typeof CLASSES[k].permanente === 'boolean');
  assert.ok(Object.isFrozen(CLASSES));
});

test('classificarFalha: devolve só nome de classe, nunca o texto', () => {
  const r = classificarFalha(new Error(`falha ${CANARIO_TOKEN} ${CANARIO_URL}`));
  assert.ok(Object.hasOwn(CLASSES, r));
});

test('falhas repetidas e depois sucesso: reseta contadores e backoff', async () => {
  const { c, rel, fwd } = montar([{ falha: erroRede() }, { falha: erroRede() }, { falha: erroRede() }, { listener: listenerFalso() }]);
  await c.iniciar();
  assert.equal(c.status().estado, 'aguardando');
  assert.equal(c.status().classe, 'REDE');
  const atrasos = [rel.ativos('espera')[0].ms];
  await rel.disparar('espera');
  atrasos.push(rel.ativos('espera')[0].ms);
  await rel.disparar('espera');
  atrasos.push(rel.ativos('espera')[0].ms);
  assert.deepEqual(atrasos, [10_000, 20_000, 40_000]);
  await rel.disparar('espera');
  const s = c.status();
  assert.equal(s.estado, 'conectado');
  assert.equal(s.falhasConsecutivas, 0);
  assert.equal(s.classe, null);
  assert.equal(s.tentativas, 4);
  assert.equal(fwd.chamadas, 4);
  assert.equal(rel.ativos('espera').length, 0);
  await c.parar();
});

test('o backoff chega ao teto de 5 min e permanece nele enquanto não atinge o limite de falhas', async () => {
  const { c, rel } = montar([{ falha: erroRede() }]);
  await c.iniciar();
  const atrasos = [];
  for (let i = 0; i < 9; i++) {
    atrasos.push(rel.ativos('espera')[0].ms);
    await rel.disparar('espera');
  }
  assert.deepEqual(atrasos.map((m) => m / 1000), [10, 20, 40, 80, 160, 300, 300, 300, 300]);
  assert.equal(c.status().estado, 'aguardando');
  await c.parar();
});

test('jitter injetado é aplicado e nunca excede o teto', async () => {
  const { c, rel } = montar([{ falha: erroRede() }], { aleatorio: () => 0.5 });
  await c.iniciar();
  assert.equal(rel.ativos('espera')[0].ms, 10_000);
  for (let i = 0; i < 6; i++) await rel.disparar('espera');
  assert.ok(rel.ativos('espera')[0].ms <= TETO_ATRASO_MS);
  assert.equal(rel.ativos('espera')[0].ms, 270_000);
  await c.parar();
});

test('uma única tentativa em voo e um único timer de espera', async () => {
  const { c, rel, fwd } = montar([{ falha: erroRede() }]);
  const a = c.iniciar();
  const b = c.iniciar();
  assert.equal(a, b);
  await a;
  assert.equal(fwd.maxEmVoo, 1);
  assert.equal(rel.ativos('espera').length, 1);
  await rel.disparar('espera');
  assert.equal(rel.ativos('espera').length, 1);
  assert.equal(fwd.maxEmVoo, 1);
  await c.parar();
});

test('timeout: não inicia segundo forward enquanto o primeiro não liquida', async () => {
  const { c, rel, fwd } = montar([{ pendente: true }, { listener: listenerFalso() }]);
  const p = c.iniciar();
  await deixarAssentar();
  assert.equal(c.status().estado, 'conectando');
  await rel.disparar('tentativa');
  await p;
  assert.equal(c.status().estado, 'liquidando');
  assert.equal(c.status().classe, 'TIMEOUT');
  assert.equal(c.status().falhasConsecutivas, 1);
  assert.equal(rel.ativos('espera').length, 0, 'sem espera enquanto pendente');
  assert.equal(fwd.chamadas, 1);
  assert.equal(fwd.maxEmVoo, 1);
});

test('timeout e resolução tardia com sucesso: listener tardio é fechado, não adotado, e a nova tentativa é agendada', async () => {
  const tardio = listenerFalso();
  const { c, rel, fwd } = montar([{ pendente: true }, { listener: listenerFalso() }]);
  const p = c.iniciar();
  await deixarAssentar();
  await rel.disparar('tentativa');
  await p;
  fwd.pendentes[0].resolver(tardio);
  await deixarAssentar();
  assert.equal(tardio.fechado, 1);
  const s = c.status();
  assert.equal(s.estado, 'aguardando');
  assert.equal(s.tuneisTardiosFechados, 1);
  assert.equal(s.falhasConsecutivas, 1, 'timeout não conta duas vezes');
  await rel.disparar('espera');
  assert.equal(c.status().estado, 'conectado');
  assert.equal(fwd.maxEmVoo, 1);
  await c.parar();
});

test('listener tardio que não fecha: falha fechado com LISTENER_TARDIO', async () => {
  const tardio = { url: () => CANARIO_URL, close: async () => { throw new Error(CANARIO_TOKEN); } };
  const { c, rel, fwd } = montar([{ pendente: true }]);
  const p = c.iniciar();
  await deixarAssentar();
  await rel.disparar('tentativa');
  await p;
  fwd.pendentes[0].resolver(tardio);
  await deixarAssentar();
  const s = c.status();
  assert.equal(s.estado, 'bloqueado');
  assert.equal(s.classe, 'LISTENER_TARDIO');
  assert.equal(s.falhaAoFecharTardio, true);
  assert.equal(rel.ativos('espera').length, 0);
  assert.equal(fwd.chamadas, 1);
});

test('timeout e rejeição tardia transitória: segue para a espera sem recontar', async () => {
  const { c, rel, fwd } = montar([{ pendente: true }, { listener: listenerFalso() }]);
  const p = c.iniciar();
  await deixarAssentar();
  await rel.disparar('tentativa');
  await p;
  fwd.pendentes[0].rejeitar(erroRede());
  await deixarAssentar();
  assert.equal(c.status().estado, 'aguardando');
  assert.equal(c.status().falhasConsecutivas, 1);
  await c.parar();
});

test('timeout e rejeição tardia permanente: bloqueia', async () => {
  const { c, fwd, rel } = montar([{ pendente: true }]);
  const p = c.iniciar();
  await deixarAssentar();
  await rel.disparar('tentativa');
  await p;
  fwd.pendentes[0].rejeitar(new Error('ERR_NGROK_105'));
  await deixarAssentar();
  assert.equal(c.status().estado, 'bloqueado');
  assert.equal(c.status().classe, 'TOKEN');
});

test('parar() durante forward pendente: iniciar() termina e o listener tardio é fechado', async () => {
  const tardio = listenerFalso();
  const { c, fwd, rel } = montar([{ pendente: true }]);
  const p = c.iniciar();
  await deixarAssentar();
  await c.parar();
  await p;
  assert.equal(c.status().estado, 'parado');
  fwd.pendentes[0].resolver(tardio);
  await deixarAssentar();
  assert.equal(tardio.fechado, 1);
  assert.equal(c.status().estado, 'parado');
  assert.equal(rel.ativos('espera').length, 0);
  assert.equal(rel.ativos('tentativa').length, 0);
});

test('parar() durante a espera cancela o timer; parar() é idempotente; iniciar() após parar não faz nada', async () => {
  const { c, rel, fwd } = montar([{ falha: erroRede() }]);
  await c.iniciar();
  assert.equal(rel.ativos('espera').length, 1);
  await c.parar();
  await c.parar();
  assert.equal(rel.ativos('espera').length, 0);
  await c.iniciar();
  assert.equal(fwd.chamadas, 1);
  assert.equal(c.status().estado, 'parado');
});

test('parar() conectado fecha o listener uma única vez', async () => {
  const l = listenerFalso();
  const { c } = montar([{ listener: l }]);
  await c.iniciar();
  assert.equal(c.status().estado, 'conectado');
  await c.parar();
  await c.parar();
  assert.equal(l.fechado, 1);
});

test('parar() com falha ao fechar não rejeita', async () => {
  const l = { url: () => CANARIO_URL, close: async () => { throw new Error(CANARIO_TOKEN); } };
  const { c } = montar([{ listener: l }]);
  await c.iniciar();
  await assert.doesNotReject(() => c.parar());
});

test('erros permanentes bloqueiam sem repetir', async () => {
  const casos = {
    TOKEN: new Error('ERR_NGROK_105'),
    DOMINIO: new Error('ERR_NGROK_320'),
    DUPLICIDADE: new Error('ERR_NGROK_108'),
    PERMISSAO: Object.assign(new Error('x'), { code: 'EACCES' }),
    CONFIG: Object.assign(new Error('x'), { code: 'ERR_INVALID_ARG_VALUE' }),
    SDK: Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' }),
  };
  for (const [classe, erro] of Object.entries(casos)) {
    const { c, rel, fwd } = montar([{ falha: erro }]);
    await c.iniciar();
    const s = c.status();
    assert.equal(s.estado, 'bloqueado', classe);
    assert.equal(s.classe, classe);
    assert.equal(rel.ativos('espera').length, 0);
    assert.equal(fwd.chamadas, 1);
    assert.equal(s.proximaTentativaEm, null);
    await c.parar();
  }
});

test('erro desconhecido repetido bloqueia após o limite', async () => {
  const { c, rel, fwd } = montar([{ falha: new Error('estranho') }]);
  await c.iniciar();
  for (let i = 1; i < MAX_DESCONHECIDAS_SEGUIDAS; i++) {
    assert.equal(c.status().estado, 'aguardando');
    await rel.disparar('espera');
  }
  assert.equal(c.status().estado, 'bloqueado');
  assert.equal(c.status().classe, 'LIMITE_DESCONHECIDO');
  assert.equal(fwd.chamadas, MAX_DESCONHECIDAS_SEGUIDAS);
});

test('contrato do SDK fora do esperado: bloqueia (SDK_CONTRATO)', async () => {
  for (const ruim of [{}, { url: () => CANARIO_URL }, { close: async () => {} }, null]) {
    const { c, fwd } = montar([{ listener: ruim }]);
    await c.iniciar();
    assert.equal(c.status().estado, 'bloqueado');
    assert.equal(c.status().classe, 'SDK_CONTRATO');
    assert.equal(fwd.chamadas, 1);
  }
});

test('url() inválida (null, lança, vazia, não-HTTPS, com credencial/caminho/query): fecha o listener, bloqueia SDK_CONTRATO, sem 2ª tentativa e sem registrar o valor', async () => {
  const ruins = [
    () => null, () => undefined, () => '', () => 123, () => { throw new Error(CANARIO_TOKEN); },
    () => 'x', () => 'canario-dominio-7c1e.example.invalid',
    () => 'http://canario-dominio-7c1e.example.invalid',
    () => `https://user:${CANARIO_CHAVE}@canario-dominio-7c1e.example.invalid`,
    () => `${CANARIO_URL}/mcp/${CANARIO_CHAVE}`,
    () => `${CANARIO_URL}/`,
    () => `${CANARIO_URL}?chave=${CANARIO_CHAVE}`,
    () => `${CANARIO_URL}#${CANARIO_CHAVE}`,
    () => `${CANARIO_URL}${'a'.repeat(3000)}`,
  ];
  for (const url of ruins) {
    const l = { url, fechado: 0, close: async () => { l.fechado += 1; } };
    let gravou = 0;
    const { c, rel, fwd, logs, mudancas } = montar([{ listener: l }], { aoConectar: () => { gravou += 1; } });
    await c.iniciar();
    const s = c.status();
    assert.equal(s.estado, 'bloqueado');
    assert.equal(s.classe, 'SDK_CONTRATO');
    assert.equal(s.escritaFalhou, false, 'não confundir com falha de escrita');
    assert.equal(l.fechado, 1);
    assert.equal(gravou, 0, 'aoConectar não é chamado');
    assert.equal(fwd.chamadas, 1);
    assert.equal(rel.ativos('espera').length, 0);
    const texto = JSON.stringify(s) + logs.join('\n') + JSON.stringify(mudancas);
    for (const k of CANARIOS) assert.ok(!texto.includes(k), `vazou ${k}`);
    await c.parar();
  }
});

test('url() inválida e close falha: ainda bloqueia SDK_CONTRATO e registra a falha de fechamento', async () => {
  const l = { url: () => null, close: async () => { throw new Error(CANARIO_TOKEN); } };
  const { c } = montar([{ listener: l }]);
  await c.iniciar();
  assert.equal(c.status().classe, 'SDK_CONTRATO');
  assert.equal(c.status().falhaAoFecharTardio, true);
});

test('url() válida (origem HTTPS) chega ao aoConectar como segundo argumento e nunca ao status', async () => {
  let recebida = null;
  const { c } = montar([{ listener: listenerFalso() }], { aoConectar: (_l, base) => { recebida = base; } });
  await c.iniciar();
  assert.equal(recebida, CANARIO_URL);
  assert.ok(!JSON.stringify(c.status()).includes(CANARIO_URL));
  await c.parar();
});

test('limite de falhas transitórias seguidas bloqueia (LIMITE_TRANSITORIO) e não tenta mais', async () => {
  const { c, rel, fwd } = montar([{ falha: erroRede() }]);
  await c.iniciar();
  for (let i = 1; i < MAX_FALHAS_SEGUIDAS; i++) {
    assert.equal(c.status().estado, 'aguardando', `falha ${i}`);
    await rel.disparar('espera');
  }
  assert.equal(c.status().estado, 'bloqueado');
  assert.equal(c.status().classe, 'LIMITE_TRANSITORIO');
  assert.equal(fwd.chamadas, MAX_FALHAS_SEGUIDAS);
  assert.equal(rel.ativos('espera').length, 0);
});

test('jitter padrão usa Math.random (dentro de [80%,100%] da base e do teto); injetado continua determinístico', async () => {
  const rel = relogioFalso();
  const c = criarControladorTunel({ forward: () => Promise.reject(erroRede()), agendar: rel.agendar, agora: rel.agora });
  await c.iniciar();
  for (let i = 0; i < 2; i++) await rel.disparar('espera'); // 3ª falha → base 40 s
  const d = rel.ativos('espera')[0].ms;
  assert.ok(d >= 32_000 && d <= 40_000, String(d));
  await c.parar();
});

test('aleatorio injetado que lança ou devolve lixo não quebra o backoff', async () => {
  for (const aleatorio of [() => { throw new Error('x'); }, () => NaN, () => 'a']) {
    const { c, rel } = montar([{ falha: erroRede() }], { aleatorio });
    await c.iniciar();
    assert.equal(rel.ativos('espera')[0].ms, 10_000);
    await c.parar();
  }
});

test('aoConectar que falha: túnel permanece conectado e escritaFalhou fica true', async () => {
  const { c, logs } = montar([{ listener: listenerFalso() }], { aoConectar: async () => { throw new Error(CANARIO_TOKEN); } });
  await c.iniciar();
  assert.equal(c.status().estado, 'conectado');
  assert.equal(c.status().escritaFalhou, true);
  assert.ok(logs.some((l) => /gravação do link falhou/.test(l)));
  await c.parar();
});

test('aoMudar que falha: não derruba o controlador e marca escritaFalhou', async () => {
  const { c, rel } = montar([{ falha: erroRede() }, { listener: listenerFalso() }], { aoMudar: () => { throw new Error(CANARIO_URL); } });
  await c.iniciar();
  assert.equal(c.status().estado, 'aguardando');
  assert.equal(c.status().escritaFalhou, true);
  await rel.disparar('espera');
  assert.equal(c.status().estado, 'conectado');
  await c.parar();
});

test('log que falha não derruba o controlador', async () => {
  const { c } = montar([{ listener: listenerFalso() }], { log: () => { throw new Error('x'); } });
  await assert.doesNotReject(() => c.iniciar());
  assert.equal(c.status().estado, 'conectado');
  await c.parar();
});

test('forward que lança de forma síncrona é tratado como falha', async () => {
  const rel = relogioFalso();
  const c = criarControladorTunel({ forward: () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); }, agendar: rel.agendar });
  await c.iniciar();
  assert.equal(c.status().classe, 'REDE');
  assert.equal(c.status().estado, 'aguardando');
  await c.parar();
});

test('nenhum canário em status, logs, mudanças ou JSON do status', async () => {
  const { c, rel, logs, mudancas } = montar(
    [{ falha: erroRede() }, { falha: new Error(`tls ${CANARIO_TOKEN}`) }, { pendente: true }, { falha: new Error(`ERR_NGROK_105 ${CANARIO_URL}`) }],
    { aoConectar: () => {} },
  );
  await c.iniciar();
  await rel.disparar('espera');
  await rel.disparar('espera');
  await rel.disparar('tentativa');
  const textos = [JSON.stringify(c.status()), logs.join('\n'), JSON.stringify(mudancas)];
  await c.parar();
  textos.push(JSON.stringify(c.status()), logs.join('\n'));
  for (const t of textos) for (const k of CANARIOS) assert.ok(!t.includes(k), `vazou ${k}`);
});

test('status é congelado e não contém url/token/chave', async () => {
  const { c } = montar([{ listener: listenerFalso() }]);
  await c.iniciar();
  const s = c.status();
  assert.ok(Object.isFrozen(s));
  assert.deepEqual(Object.keys(s).sort(), [
    'classe', 'desde', 'escritaFalhou', 'estado', 'falhaAoFecharTardio', 'falhasConsecutivas',
    'mensagem', 'proximaTentativaEm', 'tentativas', 'tuneisTardiosFechados',
  ]);
  await c.parar();
});

test('validação de opções', () => {
  const ok = () => Promise.resolve({});
  assert.throws(() => criarControladorTunel(), TypeError);
  assert.throws(() => criarControladorTunel([]), TypeError);
  assert.throws(() => criarControladorTunel({}), TypeError);
  assert.throws(() => criarControladorTunel({ forward: 'x' }), TypeError);
  assert.throws(() => criarControladorTunel({ forward: ok, token: 'x' }), TypeError);
  assert.throws(() => criarControladorTunel({ forward: ok, log: 1 }), TypeError);
  assert.throws(() => criarControladorTunel({ forward: ok, tempoTentativaMs: 10 }), TypeError);
  assert.throws(() => criarControladorTunel({ forward: ok, tempoTentativaMs: 999_999 }), TypeError);
  assert.throws(() => criarControladorTunel({ forward: ok, tempoTentativaMs: 1.5 }), TypeError);
  assert.ok(criarControladorTunel({ forward: ok }));
});

test('agendador padrão: timers com unref e cancelamento reais (sem rede)', async () => {
  const c = criarControladorTunel({ forward: () => Promise.reject(erroRede()) });
  await c.iniciar();
  assert.equal(c.status().estado, 'aguardando');
  await c.parar(); // cancela o setTimeout; o processo de teste não fica preso
  assert.equal(c.status().estado, 'parado');
});

test('isolamento do módulo: sem fs, rede, process.env, child_process nem reconectarEm', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/tunel-ngrok.js', import.meta.url)), 'utf8');
  const semComentarios = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/^\s*import\s/m.test(semComentarios), 'sem imports');
  for (const proibido of [/process\.env/, /child_process/, /node:fs|writeFile|readFile/, /node:net|node:dns|node:http|fetch\(/, /reconectarEm/, /ngrok\/ngrok/]) {
    assert.ok(!proibido.test(semComentarios), String(proibido));
  }
});
