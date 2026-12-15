// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Resume os áudios de uma pessoa num dia, a partir do banco local do WhatsApp (dados/whatsapp-mensagens.db).
// Só LÊ: baixa os áudios do servidor do WhatsApp pelo original guardado, transcreve, resume e mostra aqui. Não envia nada.
// Uso: node scripts/resumir-audios.mjs "Ana Souza" 2026-12-08 [--transcricao] [--salvar arquivo.txt]
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { downloadMediaMessage, proto } from '@whiskeysockets/baileys';
import { DADOS } from '../src/config.js';
import { normalizar, lerDataEntrada } from '../src/whatsapp-banco.js';
import { transcrever } from '../src/transcrever.js';
import { resumirAudios, precisaResumoDeAudio } from '../src/resumo-audios.js';

const args = process.argv.slice(2);
const flag = (f) => { const i = args.indexOf(f); if (i < 0) return null; const v = args[i + 1]; args.splice(i, v && !v.startsWith('--') ? 2 : 1); return v || true; };
const mostrarTranscricao = !!flag('--transcricao');
const salvar = flag('--salvar');
const [quem, dia] = args;
if (!quem || !dia) { console.log('Uso: node scripts/resumir-audios.mjs "Nome" AAAA-MM-DD [--transcricao] [--salvar arquivo.txt]'); process.exit(1); }

const db = new DatabaseSync(path.join(DADOS, 'whatsapp-mensagens.db'), { readOnly: true });
const ini = lerDataEntrada(dia), fim = lerDataEntrada(dia, true);
const alvo = `%${normalizar(quem)}%`;
// conversa individual com essa pessoa (pelo nome do remetente ou da agenda); só mensagens DELA e as suas na mesma conversa
const conversas = db.prepare(`SELECT DISTINCT conversa FROM mensagens WHERE ts BETWEEN ? AND ? AND grupo = 0 AND de_mim = 0
  AND (lower(remetente_nome) LIKE ? OR conversa IN (SELECT jid FROM contatos WHERE busca_norm LIKE ?))`).all(ini, fim, alvo, alvo).map((r) => r.conversa);
if (!conversas.length) { console.log(`Nenhuma mensagem de "${quem}" em ${dia}.`); process.exit(0); }
const ph = conversas.map(() => '?').join(',');
const msgs = db.prepare(`SELECT msg_id, de_mim, remetente_nome, ts, tipo, texto, anexo, original FROM mensagens
  WHERE conversa IN (${ph}) AND ts BETWEEN ? AND ? ORDER BY ts, rid`).all(...conversas, ini, fim);
const nome = msgs.find((m) => !m.de_mim)?.remetente_nome || quem;
console.log(`${nome}: ${msgs.length} mensagens em ${dia}, ${msgs.filter((m) => m.tipo === 'audio' && !m.de_mim).length} áudios dele(a). Transcrevendo…`);

const hora = (ts) => new Date(ts * 1000).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const linhas = [];
for (const m of msgs) {
  const autor = m.de_mim ? 'Eu' : nome;
  if (m.tipo !== 'audio') { if (m.texto) linhas.push({ ts: m.ts, autor, texto: m.texto, contexto: !!m.de_mim }); continue; }
  const seg = Number(JSON.parse(m.anexo || '{}').segundos || 0);
  let texto = `[enviou um áudio de ${seg} segundos]`;
  try {
    const original = proto.WebMessageInfo.decode(m.original);
    const buf = await downloadMediaMessage(original, 'buffer', {});
    const tipo = String(JSON.parse(m.anexo || '{}').mimetype || 'audio/ogg').split(';')[0];
    const fala = await transcrever(buf, [], tipo);
    if (fala) texto = `[mandou um áudio de ${seg} segundos dizendo:] ${fala}`;
    console.log(`  ${hora(m.ts)} ${autor}: áudio de ${seg}s ${fala ? 'transcrito' : 'sem fala'}`);
  } catch (e) { console.log(`  ${hora(m.ts)} ${autor}: áudio de ${seg}s NÃO transcrito (${e.message})`); }
  linhas.push({ ts: m.ts, autor, texto, contexto: !!m.de_mim });
}

const saida = [];
if (mostrarTranscricao) {
  saida.push('===== TRANSCRIÇÃO =====');
  for (const l of linhas) saida.push(`[${hora(l.ts)}] ${l.autor}: ${l.texto}`);
  saida.push('');
}
const texto = linhas.filter((l) => !l.contexto).map((l) => l.texto).join('\n');
if (!precisaResumoDeAudio({ canal: 'whatsapp', texto })) saida.push('(pouco áudio transcrito: resumo pode ficar curto)');
const r = await resumirAudios({ de: nome, linhas }, { log: (s) => console.log('  ' + s), prazoMs: 40_000, totalMs: 120_000 });
saida.push('===== RESUMO =====');
if (!r) saida.push('As IAs não responderam agora. Tente de novo em alguns minutos.');
else {
  saida.push(`${r.titulo}${r.prioridade === 'urgente' ? '  [URGENTE]' : ''}`, '');
  for (const p of r.pontos) saida.push(`• ${p}`);
  saida.push('', `Em voz: ${r.fala}`);
}
const final = saida.join('\n');
console.log('\n' + final);
if (salvar) { fs.writeFileSync(salvar, final + '\n', 'utf8'); console.log(`\n(salvo em ${salvar})`); }
process.exit(0);
