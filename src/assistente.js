// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Assistente de conversa contínua: "o que a Ana falou?" → "E ela falou do jantar?" → "Me sugere uma resposta".
// Usa as mensagens recebidas (WhatsApp e e-mail), a memória (fatos guardados + a conversa dos últimos 15 min)
// e pesquisa na internet pelo Gemini (Google Search). Se o Gemini falhar ou estourar a cota, tenta Groq e
// OpenRouter (grátis, sem pesquisa na internet), na ordem de IA_ORDEM. Só conversa: nunca envia nada sozinho.
import { config, aplicarApelidos } from './config.js';
import { lerHistorico, citados, linha } from './historico.js';
import * as mem from './memoria.js';

const e = process.env;
const ORDEM = (e.IA_ORDEM || 'gemini,groq,openrouter').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!ORDEM.includes('nvidia')) ORDEM.push('nvidia'); // só entra se tiver a chave (provedores())
const limpar = (s) => String(s || '').replace(/[*_#`]/g, '').replace(/\[(\d+)\]/g, '').replace(/^\s*[-•]\s+/gm, '').replace(/\s+\n/g, '\n').trim();

// ---------- comandos de memória (sem IA) ----------
const GUARDAR = /^\W*(vigia\W+)?(guarda|guarde|anota|anote|memoriza|memorize|lembre[- ]se|grava na (sua )?memoria|salva na (sua )?memoria)\s+(isso\W+)?(que\s+)?(.+)$/i;
const ESQUECER = /^\W*(vigia\W+)?(esquece|esqueca|apaga da (sua )?memoria|tira da (sua )?memoria)\s+(que\s+|o que eu (disse|falei) sobre\s+|sobre\s+)?(.+)$/i;
const NOVA = /^\W*(vigia\W+)?(muda de assunto|outro assunto|nova conversa|esquece essa conversa)\W*$/i;
const sa = (s) => String(s || '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').trim().normalize('NFD').replace(/[̀-ͯ]/g, '');

// chave "de som" simples para português: tira acento, junta letras repetidas e troca as que soam igual
const som = (w) => sa(w).toLowerCase().replace(/[^a-z]/g, '').replace(/ph/g, 'f').replace(/(ss|ç|sc|xc)/g, 's').replace(/[yi]/g, 'i')
  .replace(/k|qu|q/g, 'c').replace(/w/g, 'v').replace(/h/g, '').replace(/z/g, 's').replace(/m$/, 'n').replace(/(.)\1+/g, '$1');
function distancia(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const COMUNS = new Set(['que', 'falou', 'hoje', 'ontem', 'vigia', 'mandou', 'disse', 'sobre', 'quem', 'qual', 'quando', 'mensagem', 'mensagens', 'para', 'pra', 'com', 'ele', 'ela', 'isso', 'esse', 'essa', 'tudo', 'nada', 'grupo', 'audio', 'ultimo', 'ultima']);
/** nomes de contatos que soam parecido com alguma palavra da pergunta (o mais parecido primeiro) */
export function parecidos(pergunta, itens) {
  const palavras = sa(pergunta).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !COMUNS.has(w));
  const nomes = new Set(); for (const x of itens) { if (x.de) nomes.add(String(x.de).replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').trim()); }
  const notas = [];
  for (const nome of nomes) {
    for (const parte of sa(nome).toLowerCase().split(/[^a-z]+/).filter((p) => p.length >= 3)) {
      for (const w of palavras) {
        const a = som(w), b = som(parte);
        const prefixo = a.slice(0, 4) === b.slice(0, 4) && a.length >= 4;
        const dist = distancia(a, b);
        if (prefixo || dist <= Math.max(1, Math.floor(b.length / 4))) notas.push({ nome, nota: dist - (prefixo ? 2 : 0) });
      }
    }
  }
  notas.sort((x, y) => x.nota - y.nota);
  return notas.length ? [notas[0].nome] : [];
}

// banco do WhatsApp: só existe dentro do Vigia rodando (whatsapp.js define ao abrir); nos testes fica null
let bancoZap = null, buscarZap = null;
export const definirBancoWhatsApp = (fn, buscar) => { bancoZap = fn; if (buscar) buscarZap = buscar; };
// "o que o Daniel falou", "a última mensagem do Gisela": tenta cada palavra (e par de palavras) depois de
// o/a/do/da/de/pro na busca da agenda; só aceita resultado único de contato (não grupo)
const FUNCAO = new Set([...'o a os as do da dos das de pro pra para com no na ao e que'.split(' ')]);
export function acharNaAgenda(frase) {
  if (!buscarZap) return null;
  const w = sa(frase).toLowerCase().replace(/^\W*(ei\W+|oi\W+)?vigia\W*/, '').split(/[^a-z0-9]+/).filter(Boolean);
  const candidatos = [];
  for (let i = 0; i < w.length; i++) {
    if (FUNCAO.has(w[i]) || COMUNS.has(w[i]) || w[i].length < 3 || /^(falou|falo|fala|mandou|disse|verifica|ultima|mensagem|hoje|ontem|quando|porque|sobre|tem|tinha|ele|ela|eu|voce|me|minha|meu|por|favor|alguma|coisa)$/.test(w[i])) continue;
    const depoisDeArtigo = i > 0 && FUNCAO.has(w[i - 1]);
    if (w[i + 1] && !FUNCAO.has(w[i + 1]) && !COMUNS.has(w[i + 1])) candidatos.push({ q: `${w[i]} ${w[i + 1]}`, peso: depoisDeArtigo ? 3 : 1 });
    candidatos.push({ q: w[i], peso: depoisDeArtigo ? 2 : 0 });
  }
  candidatos.sort((a, b) => b.peso - a.peso);
  for (const { q } of candidatos) {
    try {
      const r = buscarZap(q);
      if (r?.tipo === 'ok' && !r.destino.grupo) return r.destino;
    } catch {}
  }
  return null;
}
// ---------- sugestão de resposta ----------
const SUGESTAO = /\b(sugere|sugira|sugerir|sugestao|sugestoes|o que (eu )?(respondo|responder|falo|digo|mando)|como (eu )?(respondo|responder)|me ajuda a responder|resposta pr[oa]|resposta para)\b/;
/** exemplos reais do que o dono escreve (para a sugestão sair no jeito dele): primeiro para a própria pessoa */
export function estiloDoDono() {
  if (!bancoZap) return [];
  try {
    const b = bancoZap(); const desde = Math.floor(Date.now() / 1000) - 30 * 86400;
    const pegar = (f) => (b?.consultar({ direcao: 'enviadas', grupos: 'excluir', desde, limite: 200, ordem: 'recentes', ...f })?.linhas || [])
      .map((m) => String(m.texto || '').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 2 && x.length <= 120 && !/https?:\/\//.test(x));
    const p = ultimaPessoa();
    const daPessoa = p?.jid ? pegar({ conversas: [p.jid, b?.canonico?.(p.jid)].filter(Boolean) }) : [];
    return [...new Set([...daPessoa.slice(0, 15), ...pegar({})])].slice(0, 30);
  } catch { return []; }
}
function instrucoesSugestao(exemplos) {
  return 'MODO SUGESTÃO DE RESPOSTA (vale para esta pergunta):\n' +
    '- Leia as ÚLTIMAS mensagens da pessoa com atenção e entenda o assunto e o tom (desabafo, piada, pergunta, pedido, notícia).\n' +
    '- Não invente relações nem fatos: se a pessoa disse "a mulher" ou "mulher véia", é alguém que ela citou (pode ser colega de trabalho), NÃO é esposa, a não ser que esteja escrito.\n' +
    '- Responda como o dono responderia numa conversa de WhatsApp com essa pessoa: mensagem curta (até 15 palavras), natural, do mesmo nível de intimidade e gíria da conversa.\n' +
    '- Desabafo ou zoeira: concorde, zoe junto ou comente (ex.: "kkkk", "slk", "aí é foda"); NÃO dê conselho nem solução, a menos que a pessoa peça ajuda.\n' +
    '- Pergunta: responda a pergunta. Pedido: diga se dá ou quando dá (sem prometer o que você não sabe; se faltar informação, sugira perguntar).\n' +
    '- Dê exatamente 3 opções diferentes entre si (ex.: uma concordando, uma zoando, uma perguntando algo), no formato: Primeira: "...". Segunda: "...". Terceira: "...". Nada antes nem depois.\n' +
    '- Nunca escreva em nome do dono algo que ele não diria (formal demais, "prezado", conselhos longos).\n' +
    '- As frases devem falar do assunto REAL da última mensagem da pessoa (cite o que ela disse), nunca frases genéricas ou de outro assunto. Conselho que ninguém pediu ("abre a janela", "conversa com ele") é proibido.' +
    (exemplos.length ? `\nExemplos REAIS de como o dono escreve no WhatsApp (copie o estilo, abreviações e pontuação, não o conteúdo):\n${exemplos.map((x) => `"${x}"`).join('\n')}` : '');
}

// opções da última sugestão ("manda a segunda" usa daqui; vale 15 min)
let ultimaSug = null;
export function guardarSugestao(texto) {
  const opcoes = [...String(texto).matchAll(/\b(primeira|segunda|terceira)\s*:\s*["“]([^"”]+)["”]/gi)].map((m) => m[2].trim());
  ultimaSug = opcoes.length ? { opcoes, pessoa: ultimaPessoa(), quando: Date.now() } : null;
  return opcoes;
}
/** n = 1, 2 ou 3 → { texto, pessoa } da última sugestão (ou null) */
export function opcaoSugerida(n) {
  if (!ultimaSug || Date.now() - ultimaSug.quando > 15 * 60_000) return null;
  const texto = ultimaSug.opcoes[n - 1];
  return texto ? { texto, pessoa: ultimaSug.pessoa } : null;
}

let pessoaAtual = null;
/** de quem o assistente falou por último (vale 15 min): { jid?, de } */
export const ultimaPessoa = () => (pessoaAtual && Date.now() - pessoaAtual.quando < 15 * 60_000 ? pessoaAtual : null);
/** "o Dieguinho o Dieguinho" → "Dieguinho" (o reconhecimento repete palavras; artigo não faz parte do nome) */
export function limparNomeFalado(s) {
  let w = String(s || '').replace(/[.,!?"“”]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  w = w.filter((x, i) => !(/^(o|a|os|as)$/i.test(x)));
  // tira a repetição: "Dieguinho Dieguinho" / "Gisele Souza Gisele Souza"
  for (let n = Math.floor(w.length / 2); n >= 1; n--) {
    if (w.length % n === 0 && w.every((x, i) => x.toLowerCase() === w[i % n].toLowerCase())) { w = w.slice(0, n); break; }
  }
  return w.join(' ');
}
export function contextoMensagens(pergunta, turnos) {
  const todos = lerHistorico();
  if (!todos.length) return '';
  // quem foi citado agora ou nas últimas falas (para "e ela falou do jantar?" continuar na mesma pessoa)
  const conversa = [pergunta, ...turnos.slice(-4).map((t) => t.texto)].join(' ');
  // 1º: a agenda inteira, pela mesma busca do "manda mensagem para…" (acerta "Daniel" = Dani, "Gisela" = Gisele)
  const pessoa = acharNaAgenda(pergunta) || (turnos.length ? acharNaAgenda(turnos.filter((t) => t.quem === 'eu').slice(-2).map((t) => t.texto).join(' ')) : null);
  let nomes = pessoa ? [pessoa.de] : citados(conversa, todos);
  // 2º: o reconhecimento de voz erra nomes: se ninguém bateu, compara pelo som com quem mandou mensagem
  if (!nomes.length) nomes = parecidos(pergunta, todos);
  // guarda de quem se falou, para "responde ele" logo depois
  if (pessoa) pessoaAtual = { jid: pessoa.jid, de: pessoa.de, quando: Date.now() };
  else if (nomes.length) { const x = [...todos].reverse().find((i) => i.canal === 'whatsapp' && i.jid && !i.grupo && sa(i.de).toLowerCase() === sa(nomes[0]).toLowerCase()); pessoaAtual = { jid: x?.jid, de: nomes[0], quando: Date.now() }; }
  let itens = todos.filter((x) => x.prioridade !== 'baixa');
  if (nomes.length) {
    const alvo = new Set(nomes.map((n) => sa(n).toLowerCase()));
    const doAlvo = todos.filter((x) => alvo.has(sa(x.de).toLowerCase()) || alvo.has(sa(x.grupo).toLowerCase()) || nomes.some((n) => String(x.texto || '').includes(`${n}:`)));
    if (doAlvo.length) itens = doAlvo;
  }
  // "hoje", "ontem", "hoje de manhã": corta pelo dia no código (a IA confundia ontem à noite com hoje)
  const p = sa(pergunta).toLowerCase();
  const diaSP = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const hoje = diaSP(Date.now()), ontem = diaSP(Date.now() - 86_400_000);
  let periodo = '';
  if (/\bhoje\b/.test(p)) periodo = hoje;
  else if (/\bontem\b/.test(p) && !/\banteontem\b/.test(p)) periodo = ontem;
  // WhatsApp de uma pessoa citada: lê do banco do WhatsApp, que tem a HORA REAL de cada mensagem (o histórico de
  // avisos usa a hora em que o Vigia leu: o que chegou à noite com o PC desligado aparecia como "hoje de manhã")
  // e também as suas respostas, para a IA entender a conversa inteira.
  // só a conversa PRIVADA com a pessoa (grupos onde ela fala trariam o grupo inteiro)
  const alvoNomes = new Set(nomes.map((n) => sa(n).toLowerCase()));
  // da agenda vem o número; os avisos podem ter vindo pelo LID: junta os dois
  const doHist = (n) => itens.filter((x) => x.canal === 'whatsapp' && x.jid && !x.grupo && !String(x.jid).endsWith('@g.us') && sa(x.de).toLowerCase() === sa(n).toLowerCase()).map((x) => x.jid);
  const jids = pessoa ? [...new Set([pessoa.jid, ...doHist(pessoa.de)])] : nomes.length ? [...new Set(itens.filter((x) => x.canal === 'whatsapp' && x.jid && !x.grupo && !String(x.jid).endsWith('@g.us') && alvoNomes.has(sa(x.de).toLowerCase())).map((x) => x.jid))] : [];
  if (jids.length && bancoZap) {
    try {
      const b = bancoZap();
      const iniDia = (d) => Math.floor(Date.parse(`${d}T00:00:00-03:00`) / 1000);
      const desde = periodo ? iniDia(periodo) : Math.floor(Date.now() / 1000) - 7 * 86400;
      const ate = periodo ? iniDia(periodo) + 86400 - 1 : undefined;
      // a conversa fica gravada pelo número (o aviso traz o LID): consulta pelos dois
      const conversas = [...new Set(jids.flatMap((j) => [j, b?.canonico?.(j)]).filter(Boolean))];
      const r = b?.consultar({ conversas, desde, ate, limite: 250, ordem: 'recentes' });
      const zap = (r?.linhas || []).slice().reverse();
      const emails = itens.filter((x) => x.canal === 'email' && (!periodo || diaSP(x.quando) === periodo)).map(linha);
      const quem = (m) => (m.de_mim ? 'Você' : m.grupo ? `${m.remetente_nome || 'alguém'} (grupo ${m.conversa_nome || ''})` : nomes[0]);
      const linhasZap = zap.map((m) => {
        const d = new Date(m.ts * 1000);
        const q = `${d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}`;
        return `[${q}] ${quem(m)}: ${String(m.texto || `[${m.tipo}]`).replace(/\s+/g, ' ').slice(0, 400)}`;
      });
      // o banco guarda áudio só como [audio]; a transcrição feita na chegada está no histórico de avisos
      const nomeP = sa(pessoa?.de || nomes[0] || '').toLowerCase();
      const transc = itens.filter((x) => x.canal === 'whatsapp' && sa(x.de).toLowerCase() === nomeP && /udio.{0,30}dizendo/i.test(String(x.texto || '')) && (!periodo || diaSP(x.quando) === periodo))
        .map((x) => 'Transcrição de áudio ' + linha(x));
      let todasL = [...emails, ...linhasZap, ...transc], total = 0; const fim = [];
      for (let i = todasL.length - 1; i >= 0; i--) { total += todasL[i].length; if (total > 12_000) break; fim.unshift(todasL[i]); }
      const nomeDia = periodo === hoje ? 'HOJE' : 'ONTEM';
      if (periodo && !fim.length) return `(NENHUMA mensagem com ${nomes.join(' ou ')} ${nomeDia.toLowerCase()}. Diga isso claramente.)`;
      // resumo calculado aqui (a IA errava "a última mensagem" no meio de muitas linhas)
      const quando = (ts) => new Date(ts).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      const ultRecebida = [...zap].reverse().find((m) => !m.de_mim);
      const ultEnviada = [...zap].reverse().find((m) => m.de_mim);
      const audios = itens.filter((x) => x.canal === 'whatsapp' && sa(x.de).toLowerCase() === nomeP && /udio.{0,30}dizendo/i.test(String(x.texto || '')));
      const ultAudio = audios[audios.length - 1];
      const fatosCalc = [
        ultRecebida && `Última mensagem que ${nomes[0]} mandou: ${quando(ultRecebida.ts * 1000)}: ${String(ultRecebida.texto || `[${ultRecebida.tipo}]`).replace(/\s+/g, ' ').slice(0, 300)}`,
        ultAudio && `Último áudio de ${nomes[0]} (transcrito): ${quando(ultAudio.quando)}: ${String(ultAudio.texto).split(/\[(?:mandou|enviou) um áudio[^\]]*dizendo:\]/).pop().trim().slice(0, 400)}`,
        ultEnviada && `Sua última mensagem para ${nomes[0]}: ${quando(ultEnviada.ts * 1000)}: ${String(ultEnviada.texto || '').slice(0, 200)}`,
      ].filter(Boolean);
      if (fim.length) return (fatosCalc.length ? `FATOS CONFERIDOS (use estes para "última mensagem"/"último áudio"):\n${fatosCalc.join('\n')}\n\n` : '') +
        (periodo ? `(Somente mensagens de ${nomeDia}, ${periodo.split('-').reverse().join('/')}. "Você" é o dono do Vigia.)\n` : '("Você" é o dono do Vigia.)\n') + fim.join('\n');
    } catch {}
  }
  if (periodo) {
    const doDia = itens.filter((x) => diaSP(x.quando) === periodo);
    const nomeDia = periodo === hoje ? 'hoje' : 'ontem';
    if (!doDia.length) return `(NENHUMA mensagem ${nomes.length ? `de ${nomes.join(' ou ')} ` : ''}${nomeDia}. Diga isso claramente; se quiser, mencione só a última conversa anterior, deixando claro o dia.)\n` +
      itens.slice(-15).map(linha).join('\n');
    itens = doDia;
  }
  const linhas = []; let total = 0;
  for (let i = itens.length - 1; i >= 0 && linhas.length < 250; i--) {
    const l = linha(itens[i]); total += l.length; if (total > 12_000) break; linhas.unshift(l);
  }
  return (periodo ? `(Somente mensagens de ${periodo === hoje ? 'HOJE' : 'ONTEM'}, ${periodo.split('-').reverse().join('/')}.)\n` : '') + linhas.join('\n');
}

function instrucoes(fatos) {
  return `Você é o Vigia, assistente de voz pessoal do ${config.saudacaoNome || 'usuário'}, em português do Brasil. ` +
    `Agora é ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}. ` +
    `Hoje é ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}; cada mensagem tem a data entre colchetes: confira a data antes de dizer "hoje" ou "ontem". ` +
    'Você conversa de forma contínua: use as falas anteriores para entender "ela", "isso", "e o preço?". ' +
    'Você tem as mensagens de WhatsApp e e-mail que ele recebeu nos últimos dias e o que ele pediu para você guardar. ' +
    'Quando ele perguntar o que alguém falou, diga quem falou, quando e o essencial. ' +
    'Quando ele pedir sugestão de resposta, dê 1 a 3 opções curtas, no jeito informal dele, numeradas por "primeira", "segunda". ' +
    'Baseie a sugestão na conversa inteira com essa pessoa (o que ela pediu, o que ele já respondeu, o que ficou pendente) e no que a memória diz sobre ela; ' +
    'se a pessoa fez uma pergunta, a sugestão precisa responder a pergunta. Para fornecedor/cotação, use também o bloco COTAÇÕES. ' +
    'Responda exatamente o que ele perguntou (jogo: placar, adversário e quando; preço: valor). ' +
    'Quando ele pedir para pesquisar algo ou perguntar algo do mundo (notícias, preços, produtos, como fazer), use a pesquisa do Google e resuma. ' +
    'A resposta vai ser FALADA: curta (até 4 frases, salvo se ele pedir detalhes), sem listas com marcadores, sem emojis, sem links, sem markdown. ' +
    'Use o nome da pessoa em vez de "ele" ou "ela" quando não souber o gênero. Não invente mensagens que não estão no contexto. ' +
    'Você não envia mensagens: se ele quiser mandar, diga para ele falar "responda" ou "manda mensagem para fulano". ' +
    'Você também NÃO abre, baixa nem analisa arquivos, não acessa o PC e não executa tarefas: só conversa, lê as mensagens e pesquisa. Nunca ofereça fazer o que não consegue. ' +
    'A fala dele vem de reconhecimento de voz e às vezes erra nomes: se um nome não existir nas mensagens, considere o contato de nome parecido e use o nome certo na resposta. ' +
    'Se ele contar um fato duradouro sobre a vida dele, pessoas, clientes ou fornecedores que vale lembrar, acrescente no fim uma linha ' +
    'separada começando com "MEMORIZAR:" e o fato em uma frase (essa linha não será falada).' +
    (fatos.length ? `\n\nO que você já sabe (memória):\n${fatos.map((f) => '- ' + f.texto).join('\n')}` : '');
}

// A pesquisa do Google tem cota própria (pequena no plano grátis): só liga quando a pergunta pede, e se ela
// falhar, a mesma pergunta vai sem pesquisa.
const PESQUISA = /\b(pesquis\w*|busca\w*|procura na|internet|google|noticia\w*|preco|precos|quanto custa|quanto ta|cotacao|dolar|euro|bitcoin|clima em|tempo em|previsao|jogo|jogos|placar|partida|campeonato|brasileirao|libertadores|copa|time|galo|atletico|cruzeiro|flamengo|palmeiras|corinthians|gols?|ganhou|venceu|perdeu|empatou|quanto ficou|quem (e|foi|ganhou)|o que e (um|uma|o|a)\b|como (faz|fazer|funciona)|lancamento|horario de funcionamento|endereco d|aberto agora|eleic\w*|presidente|filme|serie|show|evento)/;
// a IA respondeu "não consigo buscar/acessar agora"? então era pergunta do mundo: refaz COM pesquisa
const SEM_ACESSO = /n[aã]o (consigo|tenho como|posso|tenho acesso|consegui) (buscar|acessar|pesquisar|ver|consultar|saber|obter|verificar)|sem acesso (a|à) internet|informa[cç][oõ]es em tempo real/i;
async function viaGemini(sistema, historico, pergunta, modelo, pesquisar) {
  if (pesquisar) {
    try { return await viaGemini1(sistema, historico, pergunta, modelo, true); }
    catch (err) { if (!/\b(429|400|403)\b/.test(err.message)) throw err; } // demorou: não repete o mesmo modelo, vai ao próximo
  }
  return viaGemini1(sistema, historico, pergunta, modelo, false);
}
async function viaGemini1(sistema, historico, pergunta, modelo, pesquisar, { prazoMs = 8000 } = {}) {
  const t0 = Date.now();
  const txt = await viaGemini1Bruto(sistema, historico, pergunta, modelo, pesquisar, prazoMs);
  anotarTempo('gemini:' + modelo, Date.now() - t0);
  return txt;
}
async function viaGemini1Bruto(sistema, historico, pergunta, modelo, pesquisar, prazoMs) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiChave },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: sistema }] },
      contents: [...historico.map((t) => ({ role: t.quem === 'eu' ? 'user' : 'model', parts: [{ text: t.texto }] })), { role: 'user', parts: [{ text: pergunta }] }],
      ...(pesquisar ? { tools: [{ google_search: {} }] } : {}),
      generationConfig: { temperature: 0.4, maxOutputTokens: 700 },
    }),
    signal: AbortSignal.timeout(prazoMs),
  });
  if (!r.ok) throw new Error(`Gemini ${modelo} ${r.status}`);
  const j = await r.json();
  return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}

const COMPATIVEIS = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', chave: () => e.GROQ_API_KEY, modelo: () => e.GROQ_MODELO || 'openai/gpt-oss-120b' },
  // NVIDIA (build.nvidia.com): modelos Nemotron, API grátis para testar; modelo trocável em NVIDIA_MODELO
  nvidia: { url: 'https://integrate.api.nvidia.com/v1/chat/completions', chave: () => e.NVIDIA_API_KEY, modelo: () => e.NVIDIA_MODELO || 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', chave: () => e.OPENROUTER_API_KEY, modelo: () => e.OPENROUTER_MODELO || 'google/gemma-4-31b-it:free' },
};
async function viaCompativel(nome, sistema, historico, pergunta, pesquisar = false, esforco = 'low', { prazoMs = 8000 } = {}) {
  const busca = pesquisar && nome === 'groq'; // gpt-oss do Groq tem busca na web própria
  const p = COMPATIVEIS[nome];
  const t0 = Date.now();
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.chave()}` },
    body: JSON.stringify({
      model: p.modelo(), temperature: 0.4, max_tokens: 1500, ...(nome === 'groq' ? { reasoning_effort: esforco } : {}), ...(nome === 'nvidia' ? { chat_template_kwargs: { enable_thinking: false } } : {}), ...(busca ? { tools: [{ type: 'browser_search' }] } : {}),
      messages: [{ role: 'system', content: sistema + (busca ? '' : '\n(Você não tem pesquisa na internet agora: se precisar, diga que não consegue pesquisar no momento.)') },
        ...historico.map((t) => ({ role: t.quem === 'eu' ? 'user' : 'assistant', content: t.texto })), { role: 'user', content: pergunta }],
    }),
    signal: AbortSignal.timeout(prazoMs),
  });
  if (!r.ok) throw new Error(`${nome} ${r.status}`);
  const txt = (await r.json()).choices?.[0]?.message?.content || '';
  anotarTempo(nome, Date.now() - t0);
  return txt;
}

const esfriando = new Map(); // provedor/modelo → até quando pular
// Tempo médio de resposta de cada IA (média móvel): a mais rápida no momento vai primeiro.
// Quem nunca respondeu entra com 2,5 s; quem deu cota/erro fica de fora por 10 min (esfriando).
const tempos = new Map();
export function anotarTempo(c, ms) { tempos.set(c, tempos.has(c) ? Math.round(tempos.get(c) * 0.7 + ms * 0.3) : ms); }
export const esfriar = (c, ms = 10 * 60_000) => esfriando.set(c, Date.now() + ms);
export const esfriandoAgora = (c) => esfriando.get(c) > Date.now();
/** lista de provedores (nomes ou "gemini:modelo") → só os prontos, do mais rápido para o mais lento */
export function maisRapidos(lista) {
  return lista.filter((c) => !esfriandoAgora(c)).sort((a, b) => (tempos.get(a) ?? 2500) - (tempos.get(b) ?? 2500));
}
export const temposIAs = () => Object.fromEntries(tempos);
const deuCota = (msg) => /\b(429|503|413|402)\b|timeout|aborted|quota/i.test(String(msg));
/** quais provedores estão prontos (para a tela de configurações e o log) */
export function provedores() {
  return ORDEM.filter((n) => (n === 'gemini' ? config.geminiChave : COMPATIVEIS[n]?.chave()));
}

/** situação de cada IA (painel de saúde): pronta, esfriando (429/503) até quando */
export function saudeIAs() {
  const agora = Date.now();
  return provedores().map((n) => {
    const chaves = n === 'gemini' ? [...esfriando.keys()].filter((k) => k.startsWith('gemini:')) : [n];
    const ate = Math.max(0, ...chaves.map((k) => esfriando.get(k) || 0));
    return { nome: n, ok: ate <= agora, volta: ate > agora ? new Date(ate).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '' };
  });
}

/** pergunta avulsa, sem histórico nem pesquisa (aprendizado da noite etc.): tenta as IAs na ordem */
// prazoMs: tempo de cada tentativa; totalMs: tempo máximo somando todas (o resumo do aviso não pode esperar muito)
export async function perguntarIA(sistema, pergunta, { log = () => {}, prazoMs = 8000, totalMs = 25_000, rotulo = 'IA avulsa' } = {}) {
  const ativos = provedores();
  const geminis = ativos.includes('gemini') ? [...new Set([config.geminiModelo, ...(config.geminiReservas || [])])].slice(0, 2).map((m) => 'gemini:' + m) : [];
  const ordem = maisRapidos([...ativos.filter((n) => n !== 'gemini'), ...geminis]);
  const ini = Date.now();
  for (const c of ordem) {
    const resta = totalMs - (Date.now() - ini);
    if (resta < 1500) break;
    try {
      const prazo = Math.min(prazoMs, resta);
      const r = c.startsWith('gemini:') ? await viaGemini1(sistema, [], pergunta, c.slice(7), false, { prazoMs: prazo }) : await viaCompativel(c, sistema, [], pergunta, false, 'low', { prazoMs: prazo });
      if (r.trim()) return r;
    } catch (err) {
      log(`${rotulo}: ${err.message}`);
      if (deuCota(err.message)) esfriar(c);
    }
  }
  return '';
}

/** fala → { resposta (para falar), via, memorizado? } */
export async function conversar(fala, { log = () => {}, forcarBusca = false } = {}) {
  mem.sincronizar();
  const t = String(fala || '').trim();
  let m;
  // "quando eu falar Gisela é Gisele" / "Gisela quer dizer Gisele": ensina o nome certo para todos os comandos
  const ap = sa(t).match(/^\W*(vigia\W+)?(quando eu (falar|disser|digo|falo)|se eu (falar|disser)|toda vez que eu (falar|disser))\s+(.+?)\s+(e|eh|quer dizer|significa|to falando d[oa]|estou falando d[oa]|e o|e a)\s+(.+?)\W*$/i);
  if (ap) {
    const de = t.slice(0).replace(/^.*?\b(falar|disser|digo|falo)\s+/i, '').split(/\s+(é|eh|quer dizer|significa|tô falando d[oa]|to falando d[oa]|estou falando d[oa])\s+/i)[0].replace(/^["“]|["”]$/g, '');
    let para = limparNomeFalado(t.split(/\s+(?:é|eh|quer dizer|significa|tô falando d[oa]|to falando d[oa]|estou falando d[oa])\s+/i).slice(1).join(' ') || ap[ap.length - 1]);
    // usa a grafia da agenda quando achar ("gisele" → "Gisele Souza - Loja")
    const naAgenda = buscarZap ? buscarZap(para) : null;
    if (naAgenda?.tipo === 'ok' && !naAgenda.destino.grupo) para = naAgenda.destino.de.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').trim();
    const r = mem.aprenderApelido(de, para);
    return { resposta: r ? `Beleza: quando você falar ${r[0]}, eu entendo ${r[1]}.` : 'Não entendi qual nome trocar por qual.', via: 'local' };
  }
  if (NOVA.test(sa(t))) { mem.esquecerConversa(); return { resposta: 'Beleza, pode mudar de assunto.', via: 'local' }; }
  if (!/\blembr(a|e) (de|as|daqui|amanha|hoje)\b/i.test(sa(t)) && (m = sa(t).match(GUARDAR))) {
    const fato = mem.lembrarFato(t.slice(t.length - m[m.length - 1].length));
    if (!fato) return { resposta: 'Não guardei: ou ficou curto demais, ou parece senha ou chave, e isso eu não guardo.', via: 'local' };
    return { resposta: `Guardado: ${fato}.`, via: 'local', memorizado: fato };
  }
  if ((m = sa(t).match(ESQUECER)) && !/conversa/.test(m[m.length - 1])) {
    const n = mem.esquecerFato(m[m.length - 1]);
    return { resposta: n ? `Pronto, esqueci ${n === 1 ? 'isso' : n + ' coisas sobre isso'}.` : 'Não achei nada guardado sobre isso.', via: 'local' };
  }

  const historico = mem.turnosRecentes();
  const msgs = contextoMensagens(aplicarApelidos(t), historico);
  // cotações: "quem não respondeu o evento 300123?", "quais cotações estão pendentes?"
  let cot = '';
  if (/\b(cota[cç]\w*|evento|fornecedor\w*|or[cç]amento\w*|pendente\w*|3\d{5})\b/i.test(t)) {
    try { cot = (await import('./cotacoes-voz.js')).contextoCotacoes(t); } catch {}
  }
  // sugestão de resposta: modo próprio, no SEU jeito de escrever (exemplos reais do que você manda)
  const sugestao = SUGESTAO.test(sa(t).toLowerCase());
  const ultimas = sugestao ? String(msgs || '').split('\n').filter((l) => /^\[/.test(l)).slice(-12).join('\n') : '';
  const modoSug = sugestao ? '\n\n' + instrucoesSugestao(estiloDoDono()) + (ultimas ? `\n\nA CONVERSA QUE VOCÊ VAI RESPONDER (as últimas linhas; responda à ÚLTIMA ideia da pessoa):\n${ultimas}` : '') : '';
  const sistema = instrucoes(mem.fatos()) + modoSug + (cot ? `\n\n${cot}` : '') + (msgs ? `\n\nMensagens recebidas (mais antigas primeiro):\n${msgs}` : '\n\n(Nenhuma mensagem guardada.)');
  const pergunta = aplicarApelidos(t);

  // Ordem pela velocidade: conversa comum vai primeiro ao Groq (responde em ~1 s); pesquisa na internet vai
  // primeiro ao Gemini (o único com Google). Quem deu 429/503 fica 10 min de fora, para não esperar à toa.
  const pesquisar = forcarBusca || PESQUISA.test(sa(t).toLowerCase());
  const ativos = provedores();
  const geminis = ativos.includes('gemini') ? [...new Set([...(config.geminiReservas || []).filter((x) => !/lite/.test(x)), config.geminiModelo])].slice(0, 3).map((m) => 'gemini:' + m) : [];
  const outros = ativos.filter((n) => n !== 'gemini');
  // pesquisa: o Gemini "lite" primeiro (o mais rápido e o que menos estoura), depois o Groq com busca na web
  const geminisBusca = [...geminis.filter((c) => /lite/.test(c)), ...geminis.filter((c) => !/lite/.test(c))];
  const fila = (sugestao && ORDEM[0] !== 'gemini' ? [...outros, ...geminisBusca] : sugestao ? [...geminisBusca, ...outros.filter((n) => n === 'nvidia'), ...outros.filter((n) => n !== 'nvidia')] : pesquisar ? [...geminisBusca.slice(0, 1), ...(outros.includes('groq') ? ['groq'] : []), ...geminisBusca.slice(1), ...outros.filter((n) => n !== 'groq')] : maisRapidos([...outros, ...geminis])).filter((c) => !(esfriando.get(c) > Date.now()));
  let bruto = '', via = '';
  const tentar = async (c) => {
    const t0 = Date.now();
    try {
      const r = c.startsWith('gemini:') ? await viaGemini(sistema, historico, pergunta, c.slice(7), pesquisar) : await viaCompativel(c, sistema, historico, pergunta, pesquisar);
      if (!r.trim()) throw new Error(`${c} resposta vazia`);
      return { r, via: `${c.replace('gemini:', '')} ${((Date.now() - t0) / 1000).toFixed(1)}s` };
    } catch (err) {
      log(`assistente: ${err.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      if (/\b(429|503|413)\b|timeout|aborted/i.test(err.message)) esfriando.set(c, Date.now() + 10 * 60_000);
      throw err;
    }
  };
  let ordem = fila.length ? fila : [...geminis, ...outros];
  // Pergunta comum: primeiro o assistente COM FERRAMENTAS (busca no histórico inteiro, lembretes, cotações, música,
  // preparar mensagem). Se nenhuma IA com ferramentas responder, segue o caminho de sempre logo abaixo.
  let acao = null;
  if (!sugestao && !pesquisar && process.env.ASSISTENTE_FERRAMENTAS !== '0') {
    try {
      const ag = await import('./agente.js');
      ag.definirZap({ bancoWhatsApp: bancoZap, buscarDestino: buscarZap });
      const curto = msgs && msgs.length > 6000 ? `${msgs.slice(0, 1500)}\n(…)\n${msgs.slice(-4500)}` : msgs;
      const sisAg = ag.instrucoesComFerramentas(instrucoes(mem.fatos())) + (cot ? `\n\n${cot}` : '') + (curto ? `\n\nMensagens recebidas (mais antigas primeiro):\n${curto}` : '');
      const r = await ag.responderComFerramentas({ sistema: sisAg, historico, pergunta, log, ia: { maisRapidos, anotarTempo, esfriar } });
      if (r) { bruto = r.resposta; via = r.via; acao = r.acao || null; }
    } catch (err) { log(`assistente (ferramentas): ${err.message}`); }
  }
  // pesquisa: os dois primeiros correm juntos e vale o que responder primeiro (um Gemini lento não segura a resposta)
  if (pesquisar && ordem.length >= 2) {
    try { const x = await Promise.any([tentar(ordem[0]), tentar(ordem[1])]); bruto = x.r; via = x.via; } catch {}
    ordem = ordem.slice(2);
  }
  for (const c of bruto.trim() ? [] : ordem) {
    const t0 = Date.now();
    try {
      bruto = c.startsWith('gemini:') ? await viaGemini(sistema, historico, pergunta, c.slice(7), pesquisar) : await viaCompativel(c, sistema, historico, pergunta, pesquisar);
      if (bruto.trim()) { via = `${c.replace('gemini:', '')} ${((Date.now() - t0) / 1000).toFixed(1)}s`; break; }
    } catch (err) {
      log(`assistente: ${err.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      if (/\b(429|503|413)\b|timeout|aborted/i.test(err.message)) esfriando.set(c, Date.now() + 10 * 60_000);
    }
  }
  if (!bruto.trim()) {
    return { resposta: provedores().length ? 'Não consegui pensar agora: as IAs não responderam. Tenta de novo daqui a pouco.' : 'Para conversar eu preciso de uma chave de IA nas configurações.', via: 'nenhuma' };
  }
  if (!pesquisar && SEM_ACESSO.test(bruto)) { log('assistente: a IA disse que não tinha acesso; refazendo com pesquisa'); return conversar(fala, { log, forcarBusca: true }); }
  let memorizado;
  // "MEMORIZAR: ..." pode vir no fim de uma linha: guarda e nunca fala
  const linhas = bruto.split('\n').map((l) => {
    const x = l.match(/^(.*?)\s*MEMORIZAR:\s*(.+)$/i);
    if (!x) return l;
    if (!sugestao && !/nenhuma|não (foi|há|houve)/i.test(x[2])) memorizado = mem.lembrarFato(x[2]);
    return x[1];
  }).filter((l) => l.trim());
  const resposta = limpar(linhas.join('\n'));
  if (sugestao) guardarSugestao(resposta);
  mem.registrarTurno('eu', t);
  mem.registrarTurno('vigia', resposta);
  return { resposta, via, memorizado, ...(acao ? { acao } : {}) };
}
