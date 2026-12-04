// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Transcreve um WAV curto com o Gemini (fala em português).
import { config } from './config.js';

/** dica: lista de nomes que podem aparecer na fala (ajuda a acertar a grafia de contatos). */
export async function transcrever(wavBuf, dica = [], mime = 'audio/wav') {
  const vocab = dica.length ? ` A pessoa provavelmente está dizendo um destes nomes (use a grafia exata se for um deles): ${dica.slice(0, 600).join('; ')}.` : '';
  if (!wavBuf) return '';
  let ultimo;
  // Com lista de nomes (comandos: "manda mensagem pro Gisele"), o Gemini vem primeiro: ele recebe a agenda inteira e
  // acerta a grafia; o Whisper só aceita ~40 nomes e trocava "Gisele" por "Gisela". Sem nomes (áudios do WhatsApp),
  // o Whisper do Groq vem primeiro: mais rápido e não gasta a cota do Gemini.
  if (dica.length && config.geminiChave) {
    try { return await viaGemini(wavBuf, dica, mime); } catch (e) { ultimo = e; }
  }
  if (process.env.GROQ_API_KEY) {
    try {
      const ext = /ogg|opus/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /mpeg|mp3/.test(mime) ? 'mp3' : 'wav';
      const form = new FormData();
      form.append('file', new Blob([wavBuf], { type: mime }), `audio.${ext}`);
      form.append('model', process.env.GROQ_MODELO_FALA || 'whisper-large-v3-turbo');
      form.append('language', 'pt');
      form.append('temperature', '0');
      if (dica.length) form.append('prompt', `Nomes: ${dica.slice(0, 40).join(', ')}.`.slice(0, 800));
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` }, body: form,
        signal: AbortSignal.timeout(mime === 'audio/wav' ? 10_000 : 40_000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`transcrição Groq ${r.status}: ${j.error?.message?.slice(0, 120) || r.statusText}`);
      const texto = String(j.text || '').trim();
      // o Whisper "inventa" frases em silêncio/ruído ("Legendas pela comunidade…", "Obrigado.")
      if (!/^(obrigad[oa]\.?|tchau\.?|legendas? .*|.*amara\.org.*|\.+)$/i.test(texto)) return texto;
      return '';
    } catch (e) { ultimo = e; }
  }
  if (!config.geminiChave || dica.length) { if (ultimo) throw ultimo; return ''; }
  return viaGemini(wavBuf, dica, mime);
}

async function viaGemini(wavBuf, dica, mime) {
  const vocab = dica.length ? ` A pessoa provavelmente está dizendo um destes nomes (use a grafia exata se for um deles): ${dica.slice(0, 600).join('; ')}.` : '';
  let ultimo;
  const modelos = [...new Set([config.geminiModelo, ...config.geminiReservas])];
  for (const m of modelos) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiChave },
        body: JSON.stringify({
          contents: [{ parts: [
            { text: 'Transcreva exatamente o que a pessoa falou neste áudio, em português do Brasil, com pontuação natural. Não traduza, não resuma, não responda ao conteúdo. Se não houver fala clara, devolva texto vazio.' + vocab + ' Responda só JSON: {"texto":"..."}' },
            { inlineData: { mimeType: mime, data: wavBuf.toString('base64') } },
          ] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0 },
        }),
        signal: AbortSignal.timeout(mime === 'audio/wav' ? 12_000 : 40_000), // áudios do WhatsApp podem ser longos
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`transcrição ${r.status}: ${j.error?.message?.slice(0, 120) || r.statusText}`);
      const out = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      try { return String(JSON.parse(out).texto || '').trim(); } catch { return out.replace(/[{}"]/g, '').replace(/^texto:\s*/i, '').trim(); }
    } catch (e) { ultimo = e; }
  }
  throw ultimo;
}
