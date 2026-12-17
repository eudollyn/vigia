// Vigia · Fase 1 · Controlador isolado de (re)conexão do túnel ngrok. Veja docs/tunel-ngrok.md.
//
// ESCOPO: recuperar a FALHA DE STARTUP/forward (rede, TLS, timeout) repetindo `forward` com backoff. NÃO monitora nem
// reconecta um listener já aberto (o contrato do SDK fixado não garante isso; ver docs). Sem dependências: o `forward`
// real é injetado por quem integra (o controlador nunca vê token, domínio ou chave).
//
// Garantias:
//  - No máximo UM `forward` em voo. Estourou o tempo da tentativa? O forward NÃO é abortável: fica "liquidando" e nenhum
//    segundo forward começa até aquele terminar (resolver ou rejeitar). Se terminar com listener depois do prazo (ou
//    depois de `parar`), o listener tardio é FECHADO (`Listener.close()`, contrato do @ngrok/ngrok 1.5.1); se não der
//    para fechar, FALHA FECHADO: bloqueia e não tenta mais (um túnel solto poderia duplicar).
//  - Backoff exponencial 10 s → 5 min, jitter injetado e determinístico, nunca abaixo de 10 s nem acima de 5 min; zera no sucesso.
//  - Erros PERMANENTES (token, domínio, configuração, permissão, duplicidade, SDK) bloqueiam com mensagem fixa e NÃO repetem.
//    Rede/TLS/timeout repetem com cadência >= 10 s e <= 5 min, no máximo MAX_FALHAS_SEGUIDAS falhas seguidas
//    (~4 h); depois bloqueia (LIMITE_TRANSITORIO). Erro desconhecido repete no máximo 5 vezes seguidas e então bloqueia.
//  - O endereço (`url()`) é validado (origem HTTPS, sem credenciais/caminho/query) ANTES de declarar "conectado".
//  - Nunca ecoa `e.message`: a classificação usa códigos/padrões fixos e tudo que sai (status, log, textos) é fixo.
//  - Timers criados por `agendar` (unref, cancelável); `parar()` cancela tudo e fecha o listener aberto. Sem loop apertado.
export const MIN_ATRASO_MS = 10_000;
export const TETO_ATRASO_MS = 300_000;
export const TEMPO_TENTATIVA_MS = 30_000;
export const MAX_DESCONHECIDAS_SEGUIDAS = 5;
export const MAX_FALHAS_SEGUIDAS = 48; // 5 falhas até o teto (~5 min) + 43 × 5 min ≈ 4 h; depois exige ação humana
const JITTER = 0.2; // o atraso fica entre 80% e 100% da base exponencial (depois limitado a [MIN, TETO])

/** Classes e textos FIXOS (sem dados da exceção). `permanente` = bloqueia e não repete. */
export const CLASSES = Object.freeze({
  TOKEN: { permanente: true, msg: 'o token do ngrok foi recusado', acao: 'Rode o CONECTAR-CHATGPT.bat e informe um token válido.' },
  DOMINIO: { permanente: true, msg: 'o domínio do ngrok está errado ou não é da sua conta', acao: 'Rode o CONECTAR-CHATGPT.bat e confira o domínio.' },
  DUPLICIDADE: { permanente: true, msg: 'o ngrok já está ligado em outro programa', acao: 'Feche o outro ngrok e reinicie o Vigia.' },
  PERMISSAO: { permanente: true, msg: 'o ngrok ou o sistema negou a permissão', acao: 'Confira o plano da conta ngrok e as permissões do sistema.' },
  CONFIG: { permanente: true, msg: 'a configuração do túnel é inválida', acao: 'Confira a configuração do túnel (CONECTAR-CHATGPT.bat).' },
  SDK: { permanente: true, msg: 'o componente do ngrok não pôde ser carregado', acao: 'Reinstale as dependências do Vigia e reinicie.' },
  SDK_CONTRATO: { permanente: true, msg: 'o componente do ngrok respondeu fora do esperado', acao: 'Verifique a versão do componente do ngrok e reinicie o Vigia.' },
  LISTENER_TARDIO: { permanente: true, msg: 'não foi possível fechar um túnel que ligou tarde demais', acao: 'Reinicie o Vigia para evitar túnel duplicado.' },
  LIMITE_DESCONHECIDO: { permanente: true, msg: 'o mesmo erro desconhecido se repetiu', acao: 'Reinicie o Vigia; se persistir, peça suporte.' },
  LIMITE_TRANSITORIO: { permanente: true, msg: 'o ngrok não respondeu após muitas tentativas', acao: 'Confira a internet do PC e reinicie o Vigia.' },
  REDE: { permanente: false, msg: 'sem conexão com o serviço do ngrok', acao: '' },
  TLS: { permanente: false, msg: 'falha de TLS/certificado ao falar com o ngrok', acao: '' },
  TIMEOUT: { permanente: false, msg: 'o ngrok demorou demais para responder', acao: '' },
  DESCONHECIDO: { permanente: false, msg: 'erro desconhecido ao ligar o túnel', acao: '' },
});

// Marca interna: a exceção nunca chega a quem lê; só o texto fixo da classe.
const PADROES_REDE_CODIGO = /^(ENOTFOUND|ECONN\w*|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|ESOCKETTIMEDOUT)$/;

/**
 * Classifica uma falha do forward em UMA classe de CLASSES. Usa só o código e padrões fixos da mensagem e NUNCA a devolve.
 * Ordem: códigos numerados do ngrok → códigos de sistema → rede/TLS/timeout → palavras de configuração → DESCONHECIDO.
 */
export function classificarFalha(erro) {
  const texto = (typeof erro === 'string' ? erro : typeof erro?.message === 'string' ? erro.message : '').slice(0, 2000);
  const codigo = typeof erro?.code === 'string' ? erro.code.slice(0, 64) : '';
  const t = texto;
  // Só códigos numerados conhecidos da implementação anterior (105/107 token, 108 duplicidade, 319/320 domínio), em `code` OU mensagem.
  // Outros ERR_NGROK_* (ex.: 101-104, 106, 109) não têm evidência local → seguem para os padrões gerais / DESCONHECIDO.
  const alvo = `${codigo} ${t}`;
  if (/ERR_NGROK_108(?!\d)/.test(alvo)) return 'DUPLICIDADE';
  if (/ERR_NGROK_10[57](?!\d)/.test(alvo)) return 'TOKEN';
  if (/ERR_NGROK_3(?:19|20)(?!\d)/.test(alvo)) return 'DOMINIO';
  if (codigo === 'EACCES' || codigo === 'EPERM') return 'PERMISSAO';
  if (codigo === 'MODULE_NOT_FOUND' || codigo === 'ERR_MODULE_NOT_FOUND' || codigo === 'ERR_DLOPEN_FAILED') return 'SDK';
  if (codigo.startsWith('ERR_INVALID_')) return 'CONFIG';
  if (PADROES_REDE_CODIGO.test(codigo)) return 'REDE';
  if (/(?<![a-z])tls|(?<![a-z])ssl|certificate|cert_|x509|handshake|self[- ]signed|unable to verify/i.test(t)) return 'TLS';
  if (/timed? ?out|timeout|deadline/i.test(t)) return 'TIMEOUT';
  if (/ENOTFOUND|ECONN|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network|dns|resolve|connect(?:ion)? (?:failed|refused|reset|closed|error)|failed to connect|CONNECT_FAILED|unreachable|socket|proxy/i.test(t)) return 'REDE';
  if (/already online|limited to \d|simultaneous|another (?:agent|session|process)/i.test(t)) return 'DUPLICIDADE';
  if (/authtoken|auth token|authentication failed|invalid token|unauthori[sz]ed/i.test(t)) return 'TOKEN';
  if (/\bdomain|\bhostname|\breserved\b/i.test(t)) return 'DOMINIO';
  if (/permission|forbidden|not (?:authorized|entitled|allowed)|\bupgrade\b|\bplan\b/i.test(t)) return 'PERMISSAO';
  if (/cannot find (?:module|package)|native binding|failed to load/i.test(t)) return 'SDK';
  if (/invalid (?:config|addr|address|option|argument)|bad config|malformed/i.test(t)) return 'CONFIG';
  return 'DESCONHECIDO';
}

/** Atraso (ms) após a n-ésima falha seguida (n >= 1). `aleatorio` em [0,1). Sempre dentro de [MIN, TETO]. */
export function calcularAtraso(falhasSeguidas, aleatorio = 0) {
  const n = Number.isInteger(falhasSeguidas) && falhasSeguidas >= 1 ? falhasSeguidas : 1;
  const base = Math.min(TETO_ATRASO_MS, MIN_ATRASO_MS * 2 ** Math.min(n - 1, 20));
  const r = Number.isFinite(aleatorio) ? Math.min(Math.max(aleatorio, 0), 0.999999) : 0;
  return Math.min(TETO_ATRASO_MS, Math.max(MIN_ATRASO_MS, Math.round(base * (1 - JITTER * r))));
}

function agendarPadrao(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancelar: () => clearTimeout(t) };
}

const OPCOES = ['forward', 'aoConectar', 'aoMudar', 'log', 'agendar', 'aleatorio', 'agora', 'tempoTentativaMs'];

/**
 * opcoes.forward   : () => Promise<{ url(), close() }>  (obrigatório; contém token/domínio por fechamento, fora do controlador)
 * opcoes.aoConectar: (listener) => void|Promise  (grava o link de sucesso; falha dele não derruba o túnel)
 * opcoes.aoMudar   : (statusSeguro) => void       (grava texto de falha; falha dele só marca escritaFalhou)
 * opcoes.log       : (textoFixo) => void
 * opcoes.agendar   : (fn, ms, tipo) => { cancelar() }  — tipo: 'tentativa' (limite de tempo) | 'espera' (backoff). Injetável.
 * opcoes.aleatorio : () => número em [0,1)  — jitter injetável
 * opcoes.agora     : () => ms epoch
 */
export function criarControladorTunel(opcoes) {
  if (!opcoes || typeof opcoes !== 'object' || Array.isArray(opcoes)) throw new TypeError('opcoes inválidas');
  for (const k of Object.keys(opcoes)) if (!OPCOES.includes(k)) throw new TypeError(`opção desconhecida: ${k}`);
  if (typeof opcoes.forward !== 'function') throw new TypeError('forward obrigatório');
  for (const k of ['aoConectar', 'aoMudar', 'log', 'agendar', 'aleatorio', 'agora']) {
    if (opcoes[k] !== undefined && typeof opcoes[k] !== 'function') throw new TypeError(`${k} deve ser função`);
  }
  const tempoTentativa = opcoes.tempoTentativaMs ?? TEMPO_TENTATIVA_MS;
  if (!Number.isInteger(tempoTentativa) || tempoTentativa < 1000 || tempoTentativa > 120_000) throw new TypeError('tempoTentativaMs fora de 1 s..120 s');
  const { forward, aoConectar, aoMudar, log } = opcoes;
  const agendar = opcoes.agendar ?? agendarPadrao;
  const fonteAleatoria = opcoes.aleatorio ?? Math.random; // padrão real; injetável (determinístico) em teste
  const aleatorio = () => { try { return fonteAleatoria(); } catch { return 0; } };

  /** Endereço aceitável: string HTTPS, só a origem (sem credenciais, caminho, query ou fragmento). Nunca devolve o valor. */
  const enderecoValido = (l) => {
    try {
      const v = l.url();
      if (typeof v !== 'string' || !v || v.length > 2048) return null;
      const u = new URL(v);
      if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash || u.pathname !== '/' || /[/?#\s]$/.test(v)) return null;
      return v;
    } catch {
      return null;
    }
  };
  const relogio = opcoes.agora ?? Date.now;

  let estado = 'inativo'; // inativo | conectando | liquidando | aguardando | conectado | bloqueado | parado
  let classe = null;
  let tentativas = 0;
  let falhas = 0; // falhas seguidas
  let desconhecidasSeguidas = 0;
  let proximaEm = null;
  let escritaFalhou = false;
  let tardiosFechados = 0;
  let falhaAoFechar = false;
  let emVoo = false; // true até o forward LIQUIDAR (mesmo depois do timeout)
  let parado = false;
  let listener = null;
  let timerEspera = null;
  let timerLimite = null;
  let liberarLimiteAtual = null;
  let primeira = null;
  const hora = () => { const t = relogio(); return Number.isFinite(t) ? t : 0; };
  let desde = hora();

  const status = () => Object.freeze({
    estado,
    classe,
    mensagem: classe ? CLASSES[classe].msg : null,
    tentativas,
    falhasConsecutivas: falhas,
    proximaTentativaEm: proximaEm === null ? null : new Date(proximaEm).toISOString(),
    desde: new Date(desde).toISOString(),
    escritaFalhou,
    tuneisTardiosFechados: tardiosFechados,
    falhaAoFecharTardio: falhaAoFechar,
  });
  const registrar = (texto) => { try { log?.(texto); } catch { /* log nunca derruba nem libera */ } };
  const mudar = (novo) => {
    estado = novo;
    desde = hora();
    let rotulo = `ChatGPT: túnel ${novo}`;
    if (classe) rotulo += ` (${classe})`;
    if (tentativas) rotulo += `, tentativa ${tentativas}`;
    if (proximaEm !== null) rotulo += `, nova tentativa em ${Math.round((proximaEm - desde) / 1000)} s`;
    registrar(rotulo);
    try {
      aoMudar?.(status());
      escritaFalhou = false;
    } catch {
      escritaFalhou = true;
    }
  };
  const cancelarTimers = () => {
    timerEspera?.cancelar();
    timerEspera = null;
    timerLimite?.cancelar();
    timerLimite = null;
  };
  const fecharListener = async (l) => {
    try {
      if (!l || typeof l.close !== 'function') throw new Error('sem close');
      await l.close();
      return true;
    } catch {
      falhaAoFechar = true;
      return false;
    }
  };
  const bloquear = (cl) => {
    cancelarTimers();
    classe = cl;
    proximaEm = null;
    mudar('bloqueado');
  };
  const agendarProxima = () => {
    if (parado || estado === 'bloqueado') return;
    timerEspera?.cancelar(); // nunca dois timers de espera
    const atraso = calcularAtraso(falhas, aleatorio());
    proximaEm = hora() + atraso;
    mudar('aguardando');
    const meu = agendar(() => {
      if (timerEspera === meu) timerEspera = null;
      tentar().catch(() => {});
    }, atraso, 'espera');
    timerEspera = meu;
  };
  /** Contabiliza uma falha e decide: bloquear (permanente / desconhecida repetida) ou seguir para a espera. */
  const falhou = (cl) => {
    falhas += 1;
    classe = cl;
    desconhecidasSeguidas = cl === 'DESCONHECIDO' ? desconhecidasSeguidas + 1 : 0;
    if (CLASSES[cl].permanente) return { bloqueou: true, classe: cl };
    if (falhas >= MAX_FALHAS_SEGUIDAS) return { bloqueou: true, classe: 'LIMITE_TRANSITORIO' };
    if (desconhecidasSeguidas >= MAX_DESCONHECIDAS_SEGUIDAS) return { bloqueou: true, classe: 'LIMITE_DESCONHECIDO' };
    return { bloqueou: false, classe: cl };
  };

  async function tentar() {
    if (parado || emVoo || estado === 'bloqueado' || estado === 'conectado') return;
    emVoo = true;
    tentativas += 1;
    proximaEm = null;
    mudar('conectando');
    let liberarLimite;
    const limite = new Promise((ok) => { liberarLimite = ok; });
    liberarLimiteAtual = liberarLimite; // parar() também libera a espera, para iniciar() não ficar pendurado
    timerLimite = agendar(() => liberarLimite(), tempoTentativa, 'tentativa');
    const resultado = Promise.resolve().then(() => forward()).then((l) => ({ ok: true, l }), (e) => ({ ok: false, e }));
    const primeiro = await Promise.race([resultado, limite.then(() => null)]);
    timerLimite?.cancelar();
    timerLimite = null;

    if (primeiro === null) { // estourou o tempo: o forward segue pendente e NÃO é abortável → nenhum segundo forward antes de liquidar
      if (!parado) {
        const d = falhou('TIMEOUT');
        if (d.bloqueou) bloquear(d.classe); else { proximaEm = null; mudar('liquidando'); }
      }
      resultado.then(liquidarTardio).catch(() => {});
      return;
    }
    emVoo = false;
    if (parado) { // parar() foi chamado durante a tentativa
      if (primeiro.ok) await fecharListener(primeiro.l);
      return;
    }
    if (!primeiro.ok) {
      const d = falhou(classificarFalha(primeiro.e));
      if (d.bloqueou) bloquear(d.classe); else agendarProxima();
      return;
    }
    const l = primeiro.l;
    if (!l || typeof l.url !== 'function' || typeof l.close !== 'function') { // contrato do SDK não confere: falha fechado
      if (l && typeof l.close === 'function') await fecharListener(l);
      falhas += 1;
      bloquear('SDK_CONTRATO');
      return;
    }
    const base = enderecoValido(l); // antes de "conectado": url() nulo, que lança ou fora do formato → fecha e bloqueia (sem 2ª tentativa)
    if (base === null) {
      await fecharListener(l);
      falhas += 1;
      if (!parado) bloquear('SDK_CONTRATO');
      return;
    }
    listener = l;
    falhas = 0;
    desconhecidasSeguidas = 0;
    classe = null;
    proximaEm = null;
    mudar('conectado');
    try {
      await aoConectar?.(l, base); // `base` já validada (origem HTTPS); só vai ao aoConectar, nunca a status/log
    } catch {
      escritaFalhou = true; // o túnel segue de pé; só a gravação do link falhou
      registrar('ChatGPT: túnel conectado, mas a gravação do link falhou');
    }
  }

  /** O forward que estourou o tempo finalmente liquidou. */
  async function liquidarTardio(r) {
    emVoo = false;
    if (r.ok) { // listener tardio: sempre fechado (nunca adotado), para o estado e o link ficarem coerentes
      const fechou = await fecharListener(r.l);
      if (fechou) tardiosFechados += 1;
      if (parado) return;
      if (!fechou) { falhas += 1; bloquear('LISTENER_TARDIO'); return; }
      agendarProxima();
      return;
    }
    if (parado) return;
    const cl = classificarFalha(r.e);
    if (CLASSES[cl].permanente) { falhas += 1; classe = cl; bloquear(cl); return; }
    agendarProxima(); // a falha de TIMEOUT já foi contada; não conta de novo
  }

  return Object.freeze({
    /** Inicia a 1ª tentativa. Resolve quando ela chega a um desfecho (conectado, aguardando, liquidando, bloqueado). Nunca rejeita. */
    iniciar() {
      if (parado) return Promise.resolve();
      primeira ??= tentar().catch(() => { // falha interna inesperada: trata como desconhecida, sem vazar detalhes
        emVoo = false;
        const d = falhou('DESCONHECIDO');
        if (d.bloqueou) bloquear(d.classe); else agendarProxima();
      });
      return primeira;
    },
    /** Cancela timers e fecha o listener aberto. Idempotente. Um forward ainda pendente terá o listener tardio fechado. */
    async parar() {
      if (parado) return;
      parado = true;
      cancelarTimers();
      liberarLimiteAtual?.(); // se havia forward pendente, a tentativa termina e o listener tardio será fechado
      liberarLimiteAtual = null;
      proximaEm = null;
      const l = listener;
      listener = null;
      mudar('parado');
      if (l) await fecharListener(l);
    },
    status,
  });
}
