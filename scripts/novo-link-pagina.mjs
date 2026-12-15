// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Gera um link de USO ÚNICO para a página do Vigia (o anterior deixa de valer) e grava em dados/LINK-DA-PAGINA.txt.
// Funciona com o Vigia ligado ou desligado. Uso: GERAR-LINK-DA-PAGINA.bat (ou node scripts/novo-link-pagina.mjs --abrir)
import { spawn } from 'node:child_process';
import { config, DADOS } from '../src/config.js';
import { criarAcesso, basesDaPagina, gerarLinkDaPagina } from '../src/pagina-acesso.js';

const acesso = criarAcesso({ pasta: DADOS, linkMs: Math.max(1, config.paginaLinkMinutos) * 60e3 });
const l = gerarLinkDaPagina(acesso, DADOS, basesDaPagina({ modo: config.paginaRede, porta: config.altoFalantePorta, portaHttps: config.paginaHttpsPorta }), config.paginaLinkMinutos);
console.log(`Link de uso único (vale ${config.paginaLinkMinutos} min, uma vez só; o anterior deixou de valer):\n`);
console.log(`Neste PC:\n  ${l.local}\n`);
if (l.rede.length) console.log(`Em outro aparelho da rede:\n  ${l.rede.join('\n  ')}\n`);
else console.log('Acesso pela rede desligado (só este PC). Para o notebook: Configurações > Página > PAGINA_REDE = https.\n');
console.log('Também gravado em dados\\LINK-DA-PAGINA.txt.');
if (process.argv.includes('--abrir')) spawn('rundll32.exe', ['url.dll,FileProtocolHandler', l.local], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
