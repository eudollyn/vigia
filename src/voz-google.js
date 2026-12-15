// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Voz do Google (Gemini TTS): gera um WAV com a fala do aviso.
import fs from 'node:fs';
import path from 'node:path';
import { config, DADOS } from './config.js';

const PASTA = path.join(DADOS, 'voz');
fs.mkdirSync(PASTA, { recursive: true });

function wav(pcm, taxa = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(taxa, 24); h.writeUInt32LE(taxa * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function gerar(texto, modelo, { chave, voz, estilo }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
    body: JSON.stringify({
      // O Gemini TTS recebe o texto literal e o estilo em metadados separados.
      contents: [{ parts: [{ text: texto, ...(estilo ? { speechMetadata: { style: estilo } } : {}) }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } },
      },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const erro = new Error('Voz Google ' + r.status + ': ' + String(j.error?.message || r.statusText).replaceAll(chave, '[chave]').slice(0, 180));
    erro.status = r.status;
    throw erro;
  }
  const parte = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
  if (!parte) throw new Error('voz Google: resposta sem áudio');
  const taxa = Number(/rate=(\d+)/.exec(parte.inlineData.mimeType || '')?.[1] || 24000);
  const audio = Buffer.from(parte.inlineData.data, 'base64');
  // Gemini 3.8 TTS já retorna WAV completo; modelos antigos podem retornar PCM cru.
  return audio.subarray(0, 4).toString('ascii') === 'RIFF' ? audio : wav(audio, taxa);
}

/** Gera o áudio e devolve o caminho do WAV (tenta o modelo principal e depois o lite). */
export async function vozGoogle(texto, opcoes = {}) {
  const chave = String(opcoes.chave ?? config.geminiChave).trim();
  if (!chave) throw new Error('Informe a chave do Gemini antes de testar a voz Google.');
  const voz = opcoes.voz || config.vozGoogle;
  const estilo = opcoes.estilo ?? config.vozEstilo;
  let erro;
  const modelos = [...new Set([opcoes.modelo || config.vozGoogleModelo, 'gemini-3.8-flash-lite-tts'])];
  for (const m of modelos) {
    try {
      const arq = path.join(PASTA, `aviso-${Date.now()}.wav`);
      fs.writeFileSync(arq, await gerar(texto, m, { chave, voz, estilo }));
      // guarda só os 20 últimos áudios
      const velhos = fs.readdirSync(PASTA).filter((f) => f.endsWith('.wav')).sort().slice(0, -20);
      for (const f of velhos) try { fs.unlinkSync(path.join(PASTA, f)); } catch {}
      return arq;
    } catch (e) { erro = e; if (e.status === 401 || e.status === 403 || /API_KEY_INVALID|API key not valid/i.test(e.message)) break; }
  }
  throw erro;
}
