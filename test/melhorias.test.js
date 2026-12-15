// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Testes das melhorias: comandos de voz num lugar só (página e Page Up), nomes falados (som, desempate pela
// conversa, perguntar na dúvida), compromisso com horário na mensagem, página montada com os comandos e o
// assistente com ferramentas (com uma IA FALSA: nenhuma rede, nada é enviado).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const semAcento = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

test('comandos de voz: as mesmas frases valem na página e no Page Up', async () => {
  const { classificarFala, comandoMusicaVoz, SEM_VIGIA } = await import('../src/rotas-voz.js');
  const casos = {
    'manda mensagem pro telin': 'enviar',
    'manda um audio pro bruno': 'enviar-audio',
    'responde a minhoca': 'responda-de',
    'leia a ultima mensagem da carla': 'leia-de',
    'me lembra amanha as 3 de ligar pro cliente': 'lembrete',
    'quais lembretes eu tenho': 'lembrete',
    'cobra o evento 300123': 'cobrar',
    'manda a segunda': 'usar-sugestao',
    'cancela': 'cancela',
    'que horas sao': 'hora',
    'silencia o bruno por uma hora': 'silenciar',
    'volta a avisar o bruno': 'dessilenciar',
    'o que o diego falou sobre o carro': 'perguntar',
    'leia': 'leia',
    'repete': 'repete',
    'ate amanha': 'ate-amanha',
  };
  for (const [frase, esperado] of Object.entries(casos)) assert.equal(classificarFala(frase, { chamou: true }), esperado, frase);
  // "Vigia, ..." sem comando conhecido vai para o assistente; sem "Vigia" fica de fora
  assert.equal(classificarFala('qual foi a ultima mensagem da minhoca', { chamou: true }), 'assistente');
  assert.equal(classificarFala('qual foi a ultima mensagem da minhoca', { chamou: false }), null);
  assert.ok(SEM_VIGIA.includes('cancela') && !SEM_VIGIA.includes('enviar'));
  // música: com "Vigia" basta "próxima"; sem "Vigia" precisa ter "música"
  assert.equal(comandoMusicaVoz('proxima', true), 'proxima');
  assert.equal(comandoMusicaVoz('proxima', false), null);
  assert.equal(comandoMusicaVoz(semAcento('volta a música'), false), 'anterior');
  assert.equal(comandoMusicaVoz('pausa o bruno', true), null);
  assert.equal(comandoMusicaVoz('volta a avisar o bruno', true), null);
});

test('página: o servidor cola os comandos e o JavaScript continua válido', () => {
  const pagina = fs.readFileSync(path.join(SRC, 'pagina.html'), 'utf8');
  assert.ok(pagina.includes('/*ROTAS_VOZ*/'), 'marcador na página');
  const montada = pagina.replace('/*ROTAS_VOZ*/', () => fs.readFileSync(path.join(SRC, 'rotas-voz.js'), 'utf8').replace(/^export /gm, ''));
  const scripts = [...montada.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const s of scripts) new Function(s); // erro de sintaxe lança aqui
  assert.ok(/function classificarFala/.test(montada) && /const CANCELAR/.test(montada));
});

test('nomes falados: som, desempate pela conversa e pergunta na dúvida', async () => {
  const { norm, som, pontuar, escolher } = await import('../src/nomes.js');
  assert.equal(som('paulinho'), som('paulin'));
  assert.equal(som('paulim'), som('paulin'));
  assert.equal(som('thelisson'), som('telison'));
  assert.ok(pontuar(norm('Paulinho'), norm('Paulin')) >= 95);
  assert.ok(pontuar(norm('Teli'), norm('Telín')) > pontuar(norm('Teli'), norm('Thelisson Ferragens Comercial')));
  const A = { jid: 'a@s.whatsapp.net', de: 'Telín' }, B = { jid: 'b@s.whatsapp.net', de: 'Thelisson Ferragens' };
  // notas parecidas: quem você conversa muito mais vence
  assert.deepEqual(escolher([{ p: 58, destino: A }, { p: 55, destino: B }], (j) => (j === 'a@s.whatsapp.net' ? 300 : 4)), { tipo: 'ok', destino: A });
  // notas parecidas e conversa parecida: pergunta
  assert.equal(escolher([{ p: 58, destino: A }, { p: 55, destino: B }], () => 10).tipo, 'varios');
  // nota bem maior: escolhe direto
  assert.deepEqual(escolher([{ p: 85, destino: A }, { p: 55, destino: B }]), { tipo: 'ok', destino: A });
  assert.equal(escolher([]).tipo, 'nenhum');
});

test('compromisso com horário na mensagem vira lembrete', async () => {
  const { acharCompromisso } = await import('../src/lembretes.js');
  assert.equal(acharCompromisso('Reunião amanhã às 15h na fábrica'), 'amanha as 15h');
  assert.equal(acharCompromisso('te ligo quinta 10:30'), 'quinta 10:30');
  assert.equal(acharCompromisso('entrega dia 12 às 9h'), 'dia 12 as 9h');
  assert.equal(acharCompromisso('vou chegar 15 minutos atrasado'), null);
  assert.equal(acharCompromisso('o pedido 300123 chega sexta'), null);
  assert.equal(acharCompromisso('custa 1500 reais'), null);
});

test('assistente com ferramentas: busca, prepara mensagem sem enviar e cai fora se a IA não tiver ferramentas', async () => {
  const ag = await import('../src/agente.js');
  process.env.GROQ_API_KEY = process.env.GROQ_API_KEY || 'teste';
  const consultas = [];
  ag.definirZap({
    buscarDestino: (n) => (/minhoca/i.test(n) ? { tipo: 'ok', destino: { jid: '5531900000001@s.whatsapp.net', de: 'Minhoca' } } : { tipo: 'nenhum' }),
    bancoWhatsApp: () => ({ canonico: (j) => j, consultar: (f) => { consultas.push(f); return { linhas: [{ ts: Date.now() / 1000 - 60, de_mim: 0, texto: 'fico no aguardo do prazo', tipo: 'texto' }], total: 1 }; } }),
  });
  const ia = { maisRapidos: (l) => l, anotarTempo() {}, esfriar() {} };
  const fetchOriginal = globalThis.fetch;
  const respostas = [];
  globalThis.fetch = async (url, op) => {
    const corpo = JSON.parse(op.body);
    assert.ok(Array.isArray(corpo.tools) && corpo.tools.some((t) => t.function.name === 'preparar_mensagem'));
    const r = respostas.shift();
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: r }] }), text: async () => '' };
  };
  try {
    // 1) "última mensagem da Minhoca": a IA chama buscar_mensagens e responde com o resultado
    respostas.push({ tool_calls: [{ id: 'c1', type: 'function', function: { name: 'buscar_mensagens', arguments: JSON.stringify({ pessoa: 'minhoca', limite: 1 }) } }] },
      { content: 'A Minhoca disse que fica no aguardo do prazo.' });
    let r = await ag.responderComFerramentas({ sistema: 'teste', historico: [], pergunta: 'última mensagem da minhoca', ia });
    assert.match(r.resposta, /aguardo/);
    assert.deepEqual(consultas[0].conversas, ['5531900000001@s.whatsapp.net']);
    assert.equal(r.acao, null);
    // 2) "manda pra Minhoca ...": prepara (acao enviar), NÃO envia
    respostas.push({ tool_calls: [{ id: 'c2', type: 'function', function: { name: 'preparar_mensagem', arguments: JSON.stringify({ pessoa: 'minhoca', texto: 'o prazo é 5 dias úteis' }) } }] },
      { content: 'Beleza, vou ler a mensagem para você conferir.' });
    r = await ag.responderComFerramentas({ sistema: 'teste', historico: [], pergunta: 'manda pra minhoca que o prazo é 5 dias úteis', ia });
    assert.deepEqual(r.acao, { c: 'enviar', t: 'manda mensagem para Minhoca dizendo o prazo é 5 dias úteis' });
    // 3) provedor recusa ferramentas (400) em todos: devolve null (o assistente antigo responde)
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({}), text: async () => 'tools not supported' });
    r = await ag.responderComFerramentas({ sistema: 'teste', historico: [], pergunta: 'oi', ia });
    assert.equal(r, null);
  } finally { globalThis.fetch = fetchOriginal; }
  // as instruções deixam de dizer "você não envia mensagens", mas avisam que preparar_mensagem não envia
  const inst = ag.instrucoesComFerramentas('Base. Você não envia mensagens: se ele quiser mandar, diga para ele falar "responda". Fim.');
  assert.ok(!/Você não envia mensagens:/.test(inst) && /preparar_mensagem \(ela NÃO envia/.test(inst));
});
