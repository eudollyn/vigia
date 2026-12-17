// Vigia · Fase 1 · WATCHDOG SIMULADO. MÓDULO ISOLADO: não está ligado a nenhum serviço, processo, rede ou arquivo.
// Veja docs/watchdog-simulado.md (contrato, limites, coordenação futura com o controlador do ngrok).
//
// Monitora três componentes INDEPENDENTES (whatsapp, mcp-local, tunel) por verificadores e recuperadores INJETADOS (falsos em teste).
// Nunca inicia/mata/reinicia processo, nunca abre rede, nunca lê ambiente, arquivo, URL ou token. Não importa nada.
//
// Garantias:
//  - Estados sanitizados: saudavel | degradado | indisponivel | desconhecido | config_bloqueada. Tudo que sai (status/exportar/log) são
//    códigos fixos, contadores e timestamps ISO; nunca texto livre, erro bruto, URL, token ou conteúdo.
//  - Falso positivo: só `confirmarFalhas` (>= 2) verificações `indisponivel` SEGUIDAS confirmam a queda; `degradado` e `saudavel` zeram a sequência.
//  - Recuperação: no máximo uma por componente e uma GLOBAL por vez; backoff 10 s..5 min com jitter injetado; `maxTentativas` por
//    queda; janela anti-tempestade (no máximo N recuperações em todo o sistema por janela). Recuperação "concluída" NÃO é saúde:
//    contadores só zeram quando um verificador prova `saudavel`.
//  - Operação pendente é incerta: verificação ou recuperação que estoura o prazo continua "pendente" e NÃO se inicia outra do mesmo
//    componente até liquidar; o desfecho tardio é só anotado (recuperação tardia "ok" apenas agenda nova prova de saúde).
//  - Dependência local: o túnel só é recuperado se o mcp-local estiver saudável. Falha de um componente não aciona recuperador de outro.
//  - Configuração/credenciais ou diagnóstico incerto repetido: bloqueia a RECUPERAÇÃO desse componente e indica ação humana por código.
//    O monitoramento continua; saúde comprovada desbloqueia (config/diagnóstico desbloqueiam também quando o verificador deixa de reportá-los).
//  - Ciclo de vida explícito: iniciar() / parar() idempotentes; timers só via `agendar` injetado, canceláveis, um por componente.
import { types } from 'node:util';

export const COMPONENTES = Object.freeze(['whatsapp', 'mcp-local', 'tunel']);
export const ESTADOS = Object.freeze(['saudavel', 'degradado', 'indisponivel', 'desconhecido', 'config_bloqueada']);
/** Motivos aceitos do verificador (qualquer outro vira 'indefinido') + motivos gerados aqui. Tudo fixo. */
export const MOTIVOS_VERIFICADOR = Object.freeze(['sem_resposta', 'recusou_conexao', 'resposta_lenta', 'resposta_parcial', 'sessao_fechada', 'indefinido']);
export const MOTIVOS = Object.freeze([
  ...MOTIVOS_VERIFICADOR, 'excecao', 'timeout', 'resposta_invalida', 'agendador_falhou', 'dependencia_indisponivel',
  'limite_tentativas', 'diagnostico_incerto', 'config', 'config_recuperador', 'recuperacao_incerta',
]);
export const ACOES_HUMANAS = Object.freeze(['verificar_configuracao_ou_credenciais', 'diagnostico_incerto', 'limite_tentativas', 'recuperacao_incerta', 'agendador_falhou']);
export const FASES = Object.freeze([
  'inativo', 'monitorando', 'recuperando', 'aguardando_prova', 'aguardando_dependencia', 'aguardando_backoff',
  'adiado_tempestade', 'recuperacao_incerta', 'bloqueado', 'parado',
]);
const DEPENDENCIAS = Object.freeze({ tunel: Object.freeze(['mcp-local']) });

export const MIN_ATRASO_MS = 10_000;
export const TETO_ATRASO_MS = 300_000;
const JITTER = 0.2;
const OPCOES = ['componentes', 'agendar', 'agora', 'aleatorio', 'log', 'intervaloMs', 'limiteVerificacaoMs', 'limiteRecuperacaoMs',
  'confirmarFalhas', 'limiteDesconhecidas', 'maxTentativas', 'provaMs', 'janelaTempestadeMs', 'maxRecuperacoesNaJanela'];
const PADROES = {
  intervaloMs: [30_000, 5_000, 600_000],
  limiteVerificacaoMs: [10_000, 1_000, 60_000],
  limiteRecuperacaoMs: [60_000, 1_000, 300_000],
  confirmarFalhas: [3, 2, 10],
  limiteDesconhecidas: [3, 2, 20],
  maxTentativas: [5, 1, 10],
  provaMs: [10_000, 1_000, 120_000],
  janelaTempestadeMs: [600_000, 60_000, 3_600_000],
  maxRecuperacoesNaJanela: [3, 1, 10],
};

/** Atraso (ms) após a n-ésima tentativa de recuperação (n >= 1): 10 s · 2^(n-1), teto 5 min, jitter só para baixo, sempre em [10 s, 5 min]. */
export function calcularAtrasoRecuperacao(tentativas, aleatorio = 0) {
  const n = Number.isInteger(tentativas) && tentativas >= 1 ? tentativas : 1;
  const base = Math.min(TETO_ATRASO_MS, MIN_ATRASO_MS * 2 ** Math.min(n - 1, 20));
  const r = Number.isFinite(aleatorio) ? Math.min(Math.max(aleatorio, 0), 0.999999) : 0;
  return Math.min(TETO_ATRASO_MS, Math.max(MIN_ATRASO_MS, Math.round(base * (1 - JITTER * r))));
}

function agendarPadrao(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancelar: () => clearTimeout(t) };
}

const dadoProprio = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && 'value' in d && !d.get && !d.set ? d : null;
};
const objetoPlano = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o) || types.isProxy(o)) return false;
  const p = Object.getPrototypeOf(o);
  return p === Object.prototype || p === null;
};
const congelarProfundo = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const k of Object.keys(v)) congelarProfundo(v[k]);
    Object.freeze(v);
  }
  return v;
};

/** Resultado do verificador → { estado, motivo } sanitizado. Qualquer desvio do contrato = desconhecido/resposta_invalida. */
function normalizarVerificacao(r) {
  const invalida = { estado: 'desconhecido', motivo: 'resposta_invalida' };
  try {
    if (!objetoPlano(r)) return invalida;
    const e = dadoProprio(r, 'estado');
    if (!e || typeof e.value !== 'string' || !ESTADOS.includes(e.value)) return invalida;
    let motivo = null;
    const m = dadoProprio(r, 'motivo');
    if (m && typeof m.value === 'string') motivo = MOTIVOS_VERIFICADOR.includes(m.value) ? m.value : 'indefinido';
    else if (Object.getOwnPropertyDescriptor(r, 'motivo')) return invalida; // motivo existe mas é accessor
    return { estado: e.value, motivo: e.value === 'saudavel' ? null : (motivo ?? 'indefinido') };
  } catch {
    return invalida;
  }
}

/** Resultado do recuperador → 'ok' | 'falhou' | 'config_bloqueada' | 'invalido'. */
function normalizarRecuperacao(x) {
  try {
    if (!x || x.falhou) return 'falhou';
    const r = x.r;
    if (!objetoPlano(r)) return 'invalido';
    const d = dadoProprio(r, 'resultado');
    if (!d || typeof d.value !== 'string') return 'invalido';
    return ['ok', 'falhou', 'config_bloqueada'].includes(d.value) ? d.value : 'invalido';
  } catch {
    return 'invalido';
  }
}

function inteiro(opcoes, nome) {
  const [padrao, min, max] = PADROES[nome];
  const v = opcoes[nome] ?? padrao;
  if (!Number.isInteger(v) || v < min || v > max) throw new TypeError(`${nome} fora de ${min}..${max}`);
  return v;
}

export function criarWatchdog(opcoes) {
  if (!objetoPlano(opcoes)) throw new TypeError('opcoes inválidas');
  for (const k of Reflect.ownKeys(opcoes)) if (typeof k !== 'string' || !OPCOES.includes(k)) throw new TypeError('opção desconhecida');
  const { componentes: cfg, log } = opcoes;
  if (!objetoPlano(cfg)) throw new TypeError('componentes: objeto esperado');
  const nomes = COMPONENTES.filter((n) => Object.hasOwn(cfg, n));
  if (Reflect.ownKeys(cfg).length !== nomes.length || nomes.length === 0) throw new TypeError('componentes: nomes inválidos');
  if (nomes.includes('tunel') && !nomes.includes('mcp-local')) throw new TypeError('tunel exige mcp-local monitorado (dependência local)');
  for (const n of nomes) {
    const c = cfg[n];
    if (!objetoPlano(c)) throw new TypeError('componente inválido');
    for (const k of Reflect.ownKeys(c)) if (k !== 'verificar' && k !== 'recuperar') throw new TypeError('campo de componente desconhecido');
    if (typeof c.verificar !== 'function') throw new TypeError('verificar obrigatório');
    if (c.recuperar !== undefined && typeof c.recuperar !== 'function') throw new TypeError('recuperar deve ser função');
  }
  for (const k of ['agendar', 'agora', 'aleatorio', 'log']) if (opcoes[k] !== undefined && typeof opcoes[k] !== 'function') throw new TypeError(`${k} deve ser função`);
  const P = Object.fromEntries(Object.keys(PADROES).map((k) => [k, inteiro(opcoes, k)]));
  const agendar = opcoes.agendar ?? agendarPadrao;
  const fonteAleatoria = opcoes.aleatorio ?? Math.random;
  const relogio = opcoes.agora ?? Date.now;

  let ultimaHora = 0;
  const hora = () => { try { const t = relogio(); if (Number.isFinite(t)) ultimaHora = t; } catch { /* mantém a última hora conhecida */ } return ultimaHora; };
  // jitter injetado: valor finito é limitado a [0,1]; NaN/Infinity/exceção/não-número caem no meio (0,5), nunca em extremos
  const sorteio = () => { try { const r = fonteAleatoria(); return typeof r === 'number' && Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5; } catch { return 0.5; } };
  const iso = (ms) => { if (ms === null) return null; try { return new Date(ms).toISOString(); } catch { return null; } };
  let logFalhou = 0;
  const registrar = (evento, componente, codigo) => {
    try { log?.({ evento, componente, codigo: codigo ?? null }); } catch { logFalhou += 1; }
  };

  const T0 = hora();
  const C = {};
  for (const nome of nomes) {
    C[nome] = {
      nome, verificar: cfg[nome].verificar, recuperar: cfg[nome].recuperar ?? null,
      estado: 'desconhecido', fase: 'inativo', motivo: null, acaoHumana: null, bloqueado: false, bloqueioMotivo: null,
      bloqueios: new Map(), // motivo -> ação humana; vários bloqueios coexistem e nenhum apaga outro
      ultimaProva: null, // instante em que COMEÇOU a última verificação que provou saúde (conservador)
      falhas: 0, desconhecidas: 0, tentativas: 0, verificacoes: 0, verificacoesTardias: 0, verificacoesAdiadas: 0,
      recuperacoes: 0, recuperacoesTardias: 0, recuperacoesAdiadas: 0, desfechoTardio: null,
      verificando: false, recuperando: false, recuperacaoIncerta: false,
      ultimaVerificacao: null, ultimaRecuperacao: null, proximaRecuperacao: null, desde: T0,
      timerVerif: null, timerLimiteV: null, timerLimiteR: null, liberarV: null, liberarR: null,
      emCurso: null, concluirCurso: null,
    };
  }
  let iniciado = false;
  let parado = false;
  let travaGlobal = null; // nome do componente com recuperação em voo (só uma por vez no sistema)
  let janela = []; // instantes das recuperações iniciadas (limitado por maxRecuperacoesNaJanela)

  /** Agenda via injetado, validando o contrato. null = falhou (quem chamou decide a falha fechada). */
  const armar = (ms, fn, tipo) => {
    try {
      const t = agendar(fn, ms, tipo);
      if (!t || typeof t.cancelar !== 'function') return null;
      return t;
    } catch {
      return null;
    }
  };
  const cancelar = (t) => { try { t?.cancelar(); } catch { /* ok */ } };
  const setFase = (c, f) => { c.fase = f; };
  const PRECEDENCIA = ['agendador_falhou', 'config', 'config_recuperador', 'limite_tentativas', 'diagnostico_incerto'];
  /** Deriva bloqueado/bloqueioMotivo/acaoHumana do conjunto de bloqueios (e da recuperação incerta). */
  const sincronizar = (c) => {
    const m = PRECEDENCIA.find((x) => c.bloqueios.has(x)) ?? null;
    c.bloqueado = m !== null;
    c.bloqueioMotivo = m;
    c.acaoHumana = m !== null ? c.bloqueios.get(m) : (c.recuperacaoIncerta ? 'recuperacao_incerta' : null);
  };
  const bloquear = (c, motivo, acao) => {
    if (c.bloqueios.has(motivo)) return;
    c.bloqueios.set(motivo, acao);
    sincronizar(c);
    setFase(c, 'bloqueado');
    registrar('bloqueado', c.nome, motivo);
  };
  const desbloquear = (c, motivo) => {
    if (!c.bloqueios.delete(motivo)) return;
    registrar('desbloqueado', c.nome, motivo);
    sincronizar(c);
    if (!c.bloqueado) setFase(c, c.recuperando ? (c.recuperacaoIncerta ? 'recuperacao_incerta' : 'recuperando') : 'monitorando');
  };
  const desbloquearTodos = (c) => { for (const m of [...c.bloqueios.keys()]) desbloquear(c, m); };
  /** O túnel só é recuperado com prova RECENTE e CONCLUSIVA do mcp-local: saudável, sem verificação/recuperação pendente, sem bloqueio. */
  const validadeProvaMs = Math.round(P.intervaloMs * 1.1) + P.limiteVerificacaoMs; // intervalo (com jitter máx.) + prazo da verificação
  const dependenciaOk = (dep, t) => dep.estado === 'saudavel' && !dep.verificando && !dep.recuperando && !dep.recuperacaoIncerta && !dep.bloqueado
    && dep.ultimaProva !== null && t - dep.ultimaProva >= 0 && t - dep.ultimaProva <= validadeProvaMs;

  /** Um timer de verificação por componente. `comJitter` só no intervalo normal (a prova de saúde usa o prazo exato). */
  const agendarVerificacao = (c, ms, comJitter) => {
    if (parado) return;
    cancelar(c.timerVerif);
    c.timerVerif = null;
    const atraso = comJitter ? Math.max(1000, Math.round(ms * (0.9 + 0.2 * sorteio()))) : ms;
    const t = armar(atraso, () => { c.timerVerif = null; ciclo(c).catch(() => {}); }, 'verificacao');
    if (!t) { // sem timer o componente deixaria de ser monitorado: falha fechada, ação humana
      bloquear(c, 'agendador_falhou', 'agendador_falhou');
      return;
    }
    c.timerVerif = t;
  };

  /** Aplica um resultado de verificação sanitizado aos contadores do componente. */
  const aplicar = (c, r, inicio) => {
    const agora = hora();
    c.ultimaVerificacao = agora;
    const antes = c.estado;
    c.estado = r.estado;
    c.motivo = r.motivo;
    if (antes !== r.estado) { c.desde = agora; registrar('estado', c.nome, r.estado); }
    if (r.estado === 'saudavel') { // prova de saúde: único evento que zera tudo
      c.ultimaProva = Number.isFinite(inicio) ? inicio : agora;
      c.falhas = 0; c.desconhecidas = 0; c.tentativas = 0; c.proximaRecuperacao = null;
      desbloquearTodos(c);
      if (c.fase !== 'recuperando' && c.fase !== 'recuperacao_incerta') setFase(c, 'monitorando');
      return;
    }
    // sequências: falhas só contam enquanto TODA verificação é `indisponivel`; qualquer outro estado (inclusive desconhecido e config) zera.
    // desconhecidas só contam enquanto TODA verificação é `desconhecido`; qualquer outro estado zera.
    c.falhas = r.estado === 'indisponivel' ? c.falhas + 1 : 0;
    c.desconhecidas = r.estado === 'desconhecido' ? c.desconhecidas + 1 : 0;
    if (r.estado !== 'config_bloqueada') desbloquear(c, 'config'); // só estes dois bloqueios saem quando o verificador deixa de reportá-los;
    if (r.estado !== 'desconhecido') desbloquear(c, 'diagnostico_incerto'); // limite_tentativas, config_recuperador e agendador só saem com saúde comprovada
    if (r.estado === 'config_bloqueada') bloquear(c, 'config', 'verificar_configuracao_ou_credenciais');
    else if (r.estado === 'desconhecido' && c.desconhecidas >= P.limiteDesconhecidas) bloquear(c, 'diagnostico_incerto', 'diagnostico_incerto');
  };

  async function ciclo(c) {
    if (parado) return;
    if (c.recuperando && !c.recuperacaoIncerta) { // não verifica no meio de uma recuperação em andamento
      agendarVerificacao(c, P.provaMs, false);
      return;
    }
    if (c.verificando) { // verificação anterior ainda pendente (incerta): não inicia outra; conta como diagnóstico desconhecido
      c.verificacoesAdiadas += 1;
      aplicar(c, { estado: 'desconhecido', motivo: 'timeout' });
      agendarVerificacao(c, P.intervaloMs, true);
      return;
    }
    let liberar;
    const prazo = new Promise((ok) => { liberar = ok; });
    const tl = armar(P.limiteVerificacaoMs, () => liberar(null), 'limite-verificacao');
    if (!tl) { // sem prazo não há como esperar com segurança: não chama o verificador
      aplicar(c, { estado: 'desconhecido', motivo: 'agendador_falhou' });
      agendarVerificacao(c, P.intervaloMs, true);
      return;
    }
    c.verificando = true;
    c.verificacoes += 1;
    c.liberarV = liberar;
    c.timerLimiteV = tl;
    const inicio = hora();
    // quem depende deste componente pode esperar esta verificação em voo (limitada pelo prazo acima), em vez de decidir com saúde "cacheada"
    c.emCurso = new Promise((ok) => { c.concluirCurso = ok; });
    const concluir = () => { const f = c.concluirCurso; c.concluirCurso = null; c.emCurso = null; try { f?.(); } catch { /* ok */ } };
    let p;
    try { p = Promise.resolve(c.verificar()); } catch (e) { p = Promise.reject(e); }
    const resultado = p.then((r) => ({ r }), () => ({ falhou: true }));
    const espera = await Promise.race([resultado, prazo]);
    cancelar(tl);
    c.timerLimiteV = null;
    c.liberarV = null;
    if (espera === null) { // prazo (ou parar): segue pendente; o desfecho tardio só é contado
      resultado.then(() => { c.verificando = false; if (!parado) c.verificacoesTardias += 1; }).catch(() => {});
      if (parado) { concluir(); return; }
      aplicar(c, { estado: 'desconhecido', motivo: 'timeout' });
    } else {
      c.verificando = false;
      if (parado) { concluir(); return; }
      aplicar(c, espera.falhou ? { estado: 'desconhecido', motivo: 'excecao' } : normalizarVerificacao(espera.r), inicio);
    }
    concluir();
    if (!c.bloqueado && c.estado === 'indisponivel' && c.falhas >= P.confirmarFalhas && c.recuperar) { // queda confirmada
      const esperas = [];
      for (const dep of DEPENDENCIAS[c.nome] ?? []) if (C[dep].emCurso) esperas[esperas.length] = C[dep].emCurso;
      if (esperas.length) await Promise.all(esperas); // nunca pendura: cada verificação em voo termina no máximo no seu prazo
      if (parado) return;
      if (iniciarRecuperacao(c)) return; // a recuperação agenda a próxima verificação ao terminar
    }
    agendarVerificacao(c, P.intervaloMs, true);
  }

  /** Decide e, se permitido, inicia a recuperação. true = recuperação iniciada (quem terminar agenda a verificação). */
  function iniciarRecuperacao(c) {
    if (c.recuperando) return false; // pendente incerta: nenhuma segunda tentativa até liquidar
    const t = hora();
    for (const dep of DEPENDENCIAS[c.nome] ?? []) {
      if (!dependenciaOk(C[dep], t)) { // sem prova recente e conclusiva de saúde local não se mexe no túnel
        setFase(c, 'aguardando_dependencia');
        c.motivo = 'dependencia_indisponivel';
        return false;
      }
    }
    if (c.tentativas >= P.maxTentativas) { bloquear(c, 'limite_tentativas', 'limite_tentativas'); return false; }
    if (c.proximaRecuperacao !== null && t < c.proximaRecuperacao) { setFase(c, 'aguardando_backoff'); return false; }
    janela = janela.filter((x) => t - x < P.janelaTempestadeMs);
    if (travaGlobal !== null || janela.length >= P.maxRecuperacoesNaJanela) { // anti-tempestade: adia, não perde
      c.recuperacoesAdiadas += 1;
      setFase(c, 'adiado_tempestade');
      return false;
    }
    let liberar;
    const prazo = new Promise((ok) => { liberar = ok; });
    const tl = armar(P.limiteRecuperacaoMs, () => liberar(null), 'limite-recuperacao');
    if (!tl) { bloquear(c, 'agendador_falhou', 'agendador_falhou'); return false; } // nada foi tentado
    c.recuperando = true;
    c.recuperacaoIncerta = false;
    travaGlobal = c.nome;
    c.tentativas += 1;
    c.recuperacoes += 1;
    janela[janela.length] = t;
    c.ultimaRecuperacao = t;
    c.proximaRecuperacao = t + calcularAtrasoRecuperacao(c.tentativas, sorteio());
    c.liberarR = liberar;
    c.timerLimiteR = tl;
    setFase(c, 'recuperando');
    registrar('recuperacao_iniciada', c.nome, null);
    let p;
    try { p = Promise.resolve(c.recuperar()); } catch (e) { p = Promise.reject(e); }
    const resultado = p.then((r) => ({ r }), () => ({ falhou: true }));
    aguardarRecuperacao(c, resultado, prazo).catch(() => {});
    return true;
  }

  async function aguardarRecuperacao(c, resultado, prazo) {
    const espera = await Promise.race([resultado, prazo]);
    cancelar(c.timerLimiteR);
    c.timerLimiteR = null;
    c.liberarR = null;
    if (espera === null) {
      if (parado) { resultado.then(() => { c.recuperando = false; }).catch(() => {}); return; }
      // Falha fechada: a recuperação segue pendente e a TRAVA GLOBAL É MANTIDA até ela liquidar (nenhuma outra recuperação do
      // sistema pode sobrepor uma operação real incerta). O monitoramento de todos continua; os outros ficam `adiado_tempestade`.
      c.recuperacaoIncerta = true;
      sincronizar(c); // acaoHumana = recuperacao_incerta (se não houver bloqueio mais prioritário)
      c.motivo = 'recuperacao_incerta';
      setFase(c, 'recuperacao_incerta');
      registrar('recuperacao_incerta', c.nome, 'timeout');
      resultado.then((x) => tardia(c, normalizarRecuperacao(x))).catch(() => {});
      agendarVerificacao(c, P.intervaloMs, true);
      return;
    }
    if (travaGlobal === c.nome) travaGlobal = null; // liquidou dentro do prazo: libera a trava
    c.recuperando = false;
    if (parado) return;
    const d = normalizarRecuperacao(espera);
    registrar('recuperacao_fim', c.nome, d);
    if (d === 'config_bloqueada') { bloquear(c, 'config_recuperador', 'verificar_configuracao_ou_credenciais'); agendarVerificacao(c, P.intervaloMs, true); return; }
    if (d === 'ok') { setFase(c, 'aguardando_prova'); agendarVerificacao(c, P.provaMs, false); return; } // "ok" não é saúde: exige prova
    setFase(c, c.bloqueado ? 'bloqueado' : 'aguardando_backoff'); // falhou/inválido: o backoff impede nova tentativa imediata
    agendarVerificacao(c, P.intervaloMs, true);
  }

  /** A recuperação que estourou o prazo liquidou depois. Só anota; nunca inicia outra. */
  function tardia(c, d) {
    if (travaGlobal === c.nome) travaGlobal = null; // só agora a operação real liquidou: a trava global é liberada
    c.recuperando = false;
    c.recuperacaoIncerta = false;
    if (parado) return;
    sincronizar(c);
    c.recuperacoesTardias += 1;
    c.desfechoTardio = d;
    registrar('recuperacao_tardia', c.nome, d);
    if (d === 'config_bloqueada') { bloquear(c, 'config_recuperador', 'verificar_configuracao_ou_credenciais'); return; }
    if (c.bloqueado) { setFase(c, 'bloqueado'); return; }
    if (d === 'ok' && c.estado !== 'saudavel') { setFase(c, 'aguardando_prova'); agendarVerificacao(c, P.provaMs, false); return; }
    setFase(c, c.estado === 'saudavel' ? 'monitorando' : 'aguardando_backoff');
  }

  const status = () => {
    const t = hora();
    janela = janela.filter((x) => t - x < P.janelaTempestadeMs);
    const componentes = {};
    for (const n of nomes) {
      const c = C[n];
      componentes[n] = {
        estado: c.estado,
        fase: c.fase,
        motivo: c.motivo,
        acaoHumana: c.acaoHumana,
        bloqueado: c.bloqueado,
        bloqueioMotivo: c.bloqueioMotivo,
        falhasConsecutivas: c.falhas,
        desconhecidasSeguidas: c.desconhecidas,
        tentativasRecuperacao: c.tentativas,
        recuperacoes: c.recuperacoes,
        recuperacoesAdiadas: c.recuperacoesAdiadas,
        recuperacoesTardias: c.recuperacoesTardias,
        desfechoTardio: c.desfechoTardio,
        recuperacaoPendente: c.recuperando,
        verificacaoPendente: c.verificando,
        verificacoes: c.verificacoes,
        verificacoesAdiadas: c.verificacoesAdiadas,
        verificacoesTardias: c.verificacoesTardias,
        ultimaVerificacaoEm: iso(c.ultimaVerificacao),
        ultimaRecuperacaoEm: iso(c.ultimaRecuperacao),
        proximaRecuperacaoEm: iso(c.proximaRecuperacao),
        desde: iso(c.desde),
      };
    }
    return congelarProfundo({
      versao: 1,
      estado: parado ? 'parado' : iniciado ? 'ativo' : 'inativo',
      geradoEm: iso(t),
      recuperacoesNaJanela: janela.length,
      recuperacaoGlobalEmCurso: travaGlobal,
      falhasDeLog: logFalhou,
      componentes,
    });
  };

  return Object.freeze({
    /** Agenda a 1ª verificação de cada componente (atraso 0). Idempotente; não faz nada depois de parar. */
    iniciar() {
      if (iniciado || parado) return;
      iniciado = true;
      for (const n of nomes) { setFase(C[n], 'monitorando'); agendarVerificacao(C[n], 0, false); }
    },
    /** Cancela timers, libera esperas pendentes e nunca mais agenda ou chama nada. Idempotente. */
    parar() {
      if (parado) return;
      parado = true;
      for (const n of nomes) {
        const c = C[n];
        cancelar(c.timerVerif); cancelar(c.timerLimiteV); cancelar(c.timerLimiteR);
        c.timerVerif = c.timerLimiteV = c.timerLimiteR = null;
        const lv = c.liberarV; const lr = c.liberarR;
        c.liberarV = c.liberarR = null;
        try { lv?.(null); } catch { /* ok */ }
        try { lr?.(null); } catch { /* ok */ }
        setFase(c, 'parado');
      }
      travaGlobal = null;
      registrar('parado', undefined, null);
    },
    status,
    /** Exportação segura: JSON só com códigos, contadores e timestamps ISO. */
    exportar: () => JSON.stringify(status()),
  });
}
