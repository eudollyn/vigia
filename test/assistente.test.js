// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Teste automático do assistente com dados FICTÍCIOS numa cópia temporária (nada toca dados/ de verdade, nenhuma IA
// é chamada, nada é enviado): "hoje"/"ontem", conversa pelo LID + número, última mensagem e último áudio,
// nome ensinado ("Gisela" → Gisele), "fala assim com ele:", memória que recusa senha, cotações pendentes,
// lembretes que repetem / listar / apagar / adiar e o aprendizado da noite (com uma IA falsa).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCRIPT = String.raw`
import fs from 'node:fs';
import { mock } from 'node:test';
// Meio-dia em Sao Paulo: os exemplos de hoje/ontem nao dependem da hora real da suite.
mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16, 15, 0, 0) });
const saida = {};
const agora = Date.now(), H = 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const DADOS = process.argv[2];
// histórico de avisos: Gisele pelo LID, com um áudio transcrito; Ana ontem
fs.writeFileSync(DADOS + '/historico.jsonl', [
  { quando: iso(agora - 30 * 60_000), canal: 'whatsapp', de: 'Gisele Souza - Loja', jid: '999@lid', prioridade: 'normal', texto: '[mandou um áudio dizendo:] a bomba chega amanhã cedo', resumo: 'áudio' },
  { quando: iso(agora - 26 * H), canal: 'whatsapp', de: 'Ana', jid: '5531911112222@s.whatsapp.net', prioridade: 'normal', texto: 'boa noite amor', resumo: 'boa noite' },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

const A = await import('./src/assistente.js');
const agenda = { gisele: { jid: '5531988887777@s.whatsapp.net', de: 'Gisele Souza - Loja' }, ana: { jid: '5531911112222@s.whatsapp.net', de: 'Ana' } };
const buscar = (q) => { const k = Object.keys(agenda).find((n) => q.toLowerCase().includes(n)); return k ? { tipo: 'ok', destino: agenda[k] } : { tipo: 'nenhum' }; };
const s = Math.floor(agora / 1000);
const consultas = [];
const banco = { canonico: (j) => (j === '999@lid' ? '5531988887777@s.whatsapp.net' : j),
  consultar: (q) => { consultas.push(q); const linhas = [
    { ts: s - 3 * 3600, texto: 'bom dia, conseguiu ver o orçamento?', de_mim: 0, conversa: '5531988887777@s.whatsapp.net' },
    { ts: s - 2 * 3600, texto: 'vi sim, já te mando', de_mim: 1, conversa: '5531988887777@s.whatsapp.net' },
    { ts: s - 40 * 60, texto: null, tipo: 'audio', de_mim: 0, conversa: '5531988887777@s.whatsapp.net' },
  ].filter((m) => (!q.desde || m.ts >= q.desde) && (!q.ate || m.ts <= q.ate)); return { linhas: linhas.reverse() }; } };
A.definirBancoWhatsApp(() => banco, buscar);

const mem = await import('./src/memoria.js');
mem.aprenderApelido('Gisela', 'Gisele Souza - Loja');
const { aplicarApelidos } = await import('./src/config.js');
saida.apelido = aplicarApelidos('o que o Gisela falou hoje?');
saida.ctxHoje = A.contextoMensagens(aplicarApelidos('o que o Gisela falou hoje?'), []);
saida.conversasConsultadas = consultas[0]?.conversas || [];
saida.ctxOntemRod = A.contextoMensagens('o que o Gisele falou ontem?', []);
saida.recusaSenha = mem.lembrarFato('a senha do banco é 1234');
saida.guardou = mem.lembrarFato('Bombas Exemplo é fornecedor de bombas centrífugas');
saida.fatos = mem.fatos().map((f) => f.texto);

const C = await import('./src/conversa.js');
saida.instr = [C.tirarInstrucao('fala assim com ele: olá meu amigo'), C.tirarInstrucao('olá meu amigo, tudo bem?')];

// cotações: 1 respondida, 1 sem resposta há 3 dias, 1 de teste (ignorada)
fs.writeFileSync(DADOS + '/eventos-cotacao.json', JSON.stringify({
  envios: {
    a: { enviadoEm: agora - 72 * H, data: { id_envio: 'e1', numero_evento: '300123', nome_fornecedor: 'Bombas Exemplo', canal: 'email', destinatario: 'vendas@bombasexemplo.test' } },
    b: { enviadoEm: agora - 72 * H, data: { id_envio: 'e2', numero_evento: '300123', nome_fornecedor: 'Hidro Exemplo', canal: 'whatsapp', destinatario: '+55 31 97777-6666' } },
    c: { enviadoEm: agora - 72 * H, data: { id_envio: 'e3', numero_evento: '999999', nome_fornecedor: 'Teste', canal: 'email', destinatario: 'x@x.test' } },
  },
  cotacoes: { r1: { recebidaEm: agora - 48 * H, eventos: ['300123'], endereco: 'vendas@bombasexemplo.test', correlacao: { candidatos: [{ id_envio: 'e1' }] } } },
}));
const CV = await import('./src/cotacoes-voz.js');
saida.pendentes = CV.pendentes(48).map((x) => x.fornecedor);
saida.cobrar = CV.paraCobrar('cobra o evento 300123').map((x) => x.fornecedor);
saida.frase = CV.fraseCobranca(48);
saida.ctxCot = CV.contextoCotacoes('quem não respondeu o evento 300123?');

// lembretes
const L = await import('./src/lembretes.js');
saida.rep = ['todo dia às 8 tomar remédio', 'toda segunda às 9 reunião', 'todo dia útil às 7 abrir a loja', 'amanhã às 10 ligar'].map((f) => L.lerRepeticao(f)?.repetir || null);
const seg = new Date(2026, 11, 7, 9, 0).getTime(); // segunda
saida.prox = { diario: new Date(L.proximaVez({ quando: seg, repetir: 'diario' }, seg)).getDate(),
  uteisSexta: new Date(L.proximaVez({ quando: new Date(2026, 11, 11, 7).getTime(), repetir: 'uteis' }, new Date(2026, 11, 11, 7).getTime())).getDay(),
  semana: new Date(L.proximaVez({ quando: seg, repetir: 'semana:1' }, seg)).getDate() };
saida.falar = L.falarRepeticao('semana:1');
const r = await L.criarLembrete('me lembra toda segunda às 9 da reunião de equipe');
saida.criado = r.ok ? { repetir: r.lembrete.repetir, dia: new Date(r.lembrete.quando).getDay(), hora: new Date(r.lembrete.quando).getHours(), texto: r.lembrete.texto } : r;
await L.criarLembrete('me lembra daqui a 2 horas de ligar pro cliente');
saida.qtd = L.pendentesLembretes().length;
saida.apagou = L.apagarLembretes('apaga o lembrete do cliente');
saida.qtdDepois = L.pendentesLembretes().length;
saida.adiarSemTocar = L.adiarUltimo(600_000);

// aprendizado da noite com IA falsa
mem.registrarTurno('eu', 'o Gisele é o técnico de campo da AMS');
mem.registrarTurno('vigia', 'Entendi.');
mem.registrarTurno('eu', 'e qual a senha do wifi? é 1234');
const N = await import('./src/aprender-noite.js');
const pedidos = [];
saida.aprendidos = await N.aprenderAgora({ desdeMs: agora - H, perguntar: async (sis, txt) => { pedidos.push(txt); return '- Gisele é o técnico de campo da AMS\n- A senha do wifi é 1234'; } });
saida.autoMarcado = mem.fatos().some((f) => f.auto && /técnico de campo/.test(f.texto));
saida.textoParaIA = pedidos[0] || '';
console.log('@@' + JSON.stringify(saida));
process.exit(0);
`;

test('assistente: contexto, memória, cotações, lembretes e aprendizado (dados fictícios)', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'vigia-assistente-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await cp(path.join(RAIZ_REPO, 'src'), path.join(tmp, 'src'), { recursive: true });
  await cp(path.join(RAIZ_REPO, 'package.json'), path.join(tmp, 'package.json'));
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(tmp, 'node_modules'), 'junction').catch(() => {});
  const dados = path.join(tmp, 'dados');
  await mkdir(dados, { recursive: true });
  // .env vazio de chaves: nenhuma IA é chamada; memória numa pasta temporária (não na pasta de verdade)
  await writeFile(path.join(tmp, '.env'), `MEMORIA_PASTA=${path.join(tmp, 'memoria')}\nSAUDACAO_NOME=Teste\n`);
  await writeFile(path.join(tmp, 'teste.mjs'), SCRIPT);
  const env = { MEMORIA_PASTA: path.join(tmp, 'memoria'), TZ: 'America/Sao_Paulo' };
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP', 'ComSpec']) if (process.env[k] !== undefined) env[k] = process.env[k];
  const out = await new Promise((ok, falha) => {
    const p = spawn(process.execPath, ['teste.mjs', dados], { cwd: tmp, env });
    let so = '', se = '';
    p.stdout.on('data', (d) => (so += d)); p.stderr.on('data', (d) => (se += d));
    const tm = setTimeout(() => { p.kill(); falha(new Error('demorou demais\n' + se)); }, 60_000);
    p.on('close', () => { clearTimeout(tm); const l = so.split('\n').find((x) => x.startsWith('@@')); l ? ok(JSON.parse(l.slice(2))) : falha(new Error('sem saída\n' + so + '\n' + se)); });
  });

  // nome ensinado e contexto de HOJE pelo banco (número + LID), com fatos conferidos
  assert.match(out.apelido, /Gisele/);
  assert.ok(out.conversasConsultadas.includes('5531988887777@s.whatsapp.net'), 'consulta pelo número');
  assert.ok(out.conversasConsultadas.includes('999@lid'), 'consulta pelo LID também');
  assert.match(out.ctxHoje, /FATOS CONFERIDOS/);
  assert.match(out.ctxHoje, /Última mensagem que Gisele Souza - Loja mandou: .*\[audio\]/);
  assert.match(out.ctxHoje, /Último áudio .*bomba chega amanhã cedo/);
  assert.match(out.ctxHoje, /Sua última mensagem .*já te mando/);
  assert.match(out.ctxHoje, /Somente mensagens de HOJE/);
  // ontem não tinha nada do Gisele: diz claramente
  assert.match(out.ctxOntemRod, /NENHUMA mensagem/);
  // memória: recusa senha, guarda fato comum
  assert.equal(out.recusaSenha, null);
  assert.ok(out.fatos.includes('Bombas Exemplo é fornecedor de bombas centrífugas'));
  // "fala assim com ele:" sai da mensagem
  assert.deepEqual(out.instr, ['Olá meu amigo', 'olá meu amigo, tudo bem?']);
  // cotações
  assert.deepEqual(out.pendentes, ['Hidro Exemplo']);
  assert.deepEqual(out.cobrar, ['Hidro Exemplo']);
  assert.match(out.frase, /Tem uma cotação sem resposta.*Hidro Exemplo do evento 300123/);
  assert.match(out.ctxCot, /Bombas Exemplo.*RESPONDEU/);
  assert.match(out.ctxCot, /Hidro Exemplo.*SEM RESPOSTA/);
  assert.doesNotMatch(out.ctxCot, /999999/);
  // lembretes
  assert.deepEqual(out.rep, ['diario', 'semana:1', 'uteis', null]);
  assert.deepEqual(out.prox, { diario: 8, uteisSexta: 1, semana: 14 });
  assert.equal(out.falar, 'toda segunda');
  assert.equal(out.criado.repetir, 'semana:1');
  assert.equal(out.criado.dia, 1);
  assert.equal(out.criado.hora, 9);
  assert.match(out.criado.texto, /reuni/);
  assert.equal(out.qtd, 2);
  assert.equal(out.apagou, 1);
  assert.equal(out.qtdDepois, 1);
  assert.equal(out.adiarSemTocar, null);
  // aprendizado da noite: guarda o fato, recusa a senha, marca como aprendido
  assert.deepEqual(out.aprendidos, ['Gisele é o técnico de campo da AMS']);
  assert.equal(out.autoMarcado, true);
  assert.match(out.textoParaIA, /técnico de campo/);
});
