// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Mini player: o que o notebook manda vira o estado da página, e os botões voltam para o notebook (dados fictícios).
import test from 'node:test';
import assert from 'node:assert/strict';
import { receberDoNotebook, estadoMusica, comandoMusica } from '../src/musica.js';

const CAPA = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');

test('sem notícia do notebook, o player pede a instalação', () => {
  assert.deepEqual(estadoMusica(), { instalado: false, ativo: false, capa: null });
});

test('música, capa só quando muda, e botões entregues uma vez', () => {
  let r = receberDoNotebook({ ativo: true, titulo: 'Canção Fictícia', artista: 'Banda Exemplo', app: 'Spotify.exe', tocando: true, capaId: 'a|b|c', capa: CAPA });
  assert.equal(r.capaId, 'a|b|c');
  const e = estadoMusica();
  assert.equal(e.instalado, true); assert.equal(e.titulo, 'Canção Fictícia'); assert.equal(e.app, 'Spotify'); assert.equal(e.tocando, true);
  assert.match(e.capa, /^[a-f0-9]{12}$/);
  assert.equal(comandoMusica('proxima'), true);
  assert.equal(comandoMusica('desligar-pc'), false);
  r = receberDoNotebook({ ativo: true, titulo: 'Canção Fictícia', artista: 'Banda Exemplo', tocando: false, capaId: 'a|b|c' });
  assert.deepEqual(r.comandos, ['proxima']);
  assert.equal(estadoMusica().capa, e.capa); // mesma faixa sem reenviar a imagem: capa mantida
  assert.deepEqual(receberDoNotebook({ ativo: true, titulo: 'Outra', capaId: 'x|y|z' }).comandos, []);
  assert.equal(estadoMusica().capa, null); // faixa nova ainda sem imagem
  receberDoNotebook({ ativo: false });
  assert.deepEqual(estadoMusica(), { instalado: true, ativo: false, capa: null });
});

test('volume: botões vão para o notebook e o nível volta para a página', async () => {
  assert.equal(comandoMusica('volume-mais'), true);
  assert.equal(comandoMusica('volume-menos'), true);
  const r = receberDoNotebook({ ativo: true, titulo: 'Canção Fictícia', tocando: true, capaId: 'v|o|l', volume: 40 });
  assert.deepEqual(r.comandos, ['volume-mais', 'volume-menos']);
  assert.equal(estadoMusica().volume, 40);
  receberDoNotebook({ ativo: true, titulo: 'Canção Fictícia', capaId: 'v|o|l', volume: 250 });
  assert.equal(estadoMusica().volume, undefined); // valor inválido (ou leitor antigo): sem número
  const { comandoMusicaVoz } = await import('../src/rotas-voz.js');
  assert.equal(comandoMusicaVoz('aumenta a musica', false), 'aumentar');
  assert.equal(comandoMusicaVoz('abaixa o volume um pouco', false), 'abaixar');
  assert.equal(comandoMusicaVoz('mais alto', true), 'aumentar');
  assert.equal(comandoMusicaVoz('aumenta', false), null); // sem "Vigia" nem "música/volume": não mexe
  receberDoNotebook({ ativo: false });
});
