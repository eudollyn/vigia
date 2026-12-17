# Auditoria de dependências (OFFLINE) — Fase 1

Escopo: cópia dev (`phase1-dev`, checkpoint 2cbefe3). Somente leitura de metadados e código
(`package.json`, `package-lock.json`, `scripts/aplicar-patch-baileys.mjs`, `package.json` de
pacotes instalados). Nenhum `.env`, segredo, sessão ou dado real foi aberto.

## Limites desta auditoria

- **Nenhuma base de vulnerabilidades (CVE/advisory) foi consultada.** Não foi executado
  `npm audit`, `npm install/update/ci`, nem qualquer acesso de rede. Logo, este documento
  NÃO afirma que as versões estão livres de vulnerabilidades conhecidas — apenas descreve
  o que é verificável localmente (pins, origem, integridade, scripts, licenças, engines).
- Os testes não foram executados por quem escreveu o lote; a execução cabe à revisão.
- `node_modules` não foi alterado.

## Inventário

Dependências diretas (todas com pin exato, sem `^`/`~`):

| Pacote | Versão |
|---|---|
| @ngrok/ngrok | 1.5.1 |
| @whiskeysockets/baileys | 7.0.0-rc14 (prerelease) |
| imapflow | 1.7.8 |
| mailparser | 3.7.5 |
| msedge-tts | 2.1.1 |
| nodemailer | 6.9.16 |
| pino | 9.14.0 |
| qrcode | 1.5.4 |
| qrcode-terminal | 0.12.0 |

Lock (`lockfileVersion` 3): 218 entradas `node_modules/*`. Em todas, `resolved` aponta para o
registro público do npm via HTTPS e `integrity` é `sha512-`. Não foram encontradas origens
git, file, ssh, http, github ou link local. A raiz do lock repete exatamente os 9 pins.

Scripts do projeto: `test`, `baileys-patch:verificar`, `baileys-patch:aplicar` e utilitários.
Não há `preinstall`/`install`/`postinstall`/`prepare` no projeto: o patch do Baileys é
**manual** e não está ligado ao ciclo de vida do npm.

## Pacotes com script de instalação / nativos

- `hasInstallScript: true` no lock: `@whiskeysockets/baileys` (`preinstall` de checagem de
  engine e `prepare` de build no próprio pacote), `msedge-tts` (`preinstall` `only-allow pnpm`,
  que usa `npx`) e `protobufjs` (`postinstall`). Rodam em `npm install` com scripts habilitados.
- Binários nativos opcionais: 13 pacotes `@ngrok/ngrok-*` (todos 1.5.1, instalados por
  plataforma) e `@img/*` do `sharp` 0.35.5 (peer opcional do Baileys, faixa `*`).
- A verificação nova mantém uma lista conhecida (os 3 acima) e avisa sobre qualquer outro.

## Baileys rc14 e o patch

- `VERSAO_ESPERADA = '7.0.0-rc14'` no script do patch = pin do manifesto = versão do lock =
  versão em `node_modules`. O patch recusa outra versão e âncora desconhecida.
- Consequência: qualquer atualização do Baileys deixa o patch recusado até ser reavaliado.
  Reinstalar `node_modules` remove o patch (ele é aplicado manualmente depois).
- Baileys é prerelease (`rc`): sem garantia de estabilidade de API entre rc.

## Riscos verificáveis localmente (priorizados)

1. **Alta — dependência prerelease + patch em arquivo de `node_modules`.** Reinstalação limpa
   desfaz o patch silenciosamente; a proteção é a verificação manual (`baileys-patch:verificar`).
   Mitigação adicionada: a verificação nova garante que manifesto, lock e patch concordem e que
   o patch não vire script automático.
2. **Média — licença copyleft:** `libsignal` 6.0.0 declara `GPL-3.0` (dependência do Baileys).
   Implica revisão jurídica se o Vigia for distribuído a terceiros. Não é defeito técnico.
3. **Média — scripts de instalação de terceiros** (3 pacotes acima), um deles com `npx`
   (execução de pacote em tempo de instalação). Reduzível com `--ignore-scripts` em ambiente
   isolado, mas protobufjs/Baileys precisam ser avaliados antes (ver plano).
4. **Baixa — `engines` divergente:** raiz do lock diz `>=20`; `package.json` diz `>=22.13`.
   Cosmético (npm usa o manifesto), mas indica lock gerado antes do ajuste. Corrigir exige
   regenerar o lock (npm/rede): **bloqueado offline**, não editado à mão.
5. **Baixa — `mailsplit` 5.4.6 deprecated** (renomeado `@zone-eu/mailsplit`, já presente).
   Transitivo de `mailparser`; resolve-se com atualização futura do mailparser.
6. **Baixa — versões duplicadas:** `nodemailer` 6.9.16 (direto) e 7.0.9 (dentro de
   `mailparser`); `pino` 9.14.0 (direto) e 10.3.1 (dentro de `imapflow`). Superfície maior,
   sem falha comprovada.
7. **Informativa — `sharp` como peer opcional `*`:** só entra se alguém instalar.

Nenhum defeito comprovado com alternativa compatível validável offline → **`package.json` e
`package-lock.json` não foram modificados.** Baileys e o patch foram mantidos.

## Verificação defensiva adicionada

- `src/verificacao-dependencias.js`: função pura `verificarDependencias(manifesto, lock,
  {versaoPatch})` sobre objetos já parseados (sem imports, sem disco, sem rede, sem npm).
  Nada em `src/` a usa.
- **Saída sanitizada (contrato):** `codigo` e `detalhe` vêm de tabelas fixas. Nenhum valor do
  manifesto/lock é ecoado: nem versões, `engines`, licenças, `lockfileVersion`, hostnames,
  URLs, portas, caminhos, credenciais, nomes de scripts ou chaves arbitrárias. O campo
  `pacote` só é preenchido se o nome passar na validação estrita de nome npm (minúsculas,
  até 214 caracteres); caso contrário é `null`. A lista de achados é limitada a 500
  (excesso vira o erro `ACHADOS_EXCEDERAM_LIMITE`).
- **Fail closed:** seção de dependências (manifesto ou raiz do lock), `scripts`, script,
  entrada do lock, chave de entrada, `name`, `version` ou raiz do lock malformados geram
  ERRO; nunca são ignorados. Lookups usam propriedades próprias (sem herança de protótipo).
- Erros (`ok=false`): pin não exato (inclui `+build`); descompasso manifesto × raiz do lock ×
  versão instalada; dependência fora do lock; Baileys diferente de `VERSAO_ESPERADA` (ou
  versão do patch informada inválida); script de ciclo de vida no projeto (código próprio se
  aplicar o patch); chave de entrada fora do formato `node_modules/<nome>[/node_modules/<nome>]`;
  versão de entrada inválida; link local; `resolved` ausente ou **diferente da URL exata
  esperada** `https://registry.npmjs.org/<nome>/-/<base>-<versão>.tgz` (qualquer query, hash,
  porta, caixa, barra extra, caminho ou nome/versão divergente falha); `integrity` ausente ou
  que não seja `sha512-` + base64 canônico de exatamente 64 bytes (digest curto, longo,
  não canônico ou com espaços é recusado); `lockfileVersion` ≠ 3; raiz do lock ausente.
- Avisos: engines divergente; `hasInstallScript` fora da lista conhecida; `deprecated`;
  licença GPL/AGPL (LGPL não conta); versões duplicadas; script do projeto com `npm
  install/update/ci` ou `npx`.
- `test/verificacao-dependencias.test.js`: fixtures fictícias (digest canônico) para cada
  regra; testes adversariais com segredo fictício em URL, `resolved` com query/hash/porta,
  campos malformados, raiz do lock ausente, versões/entradas inválidas, `engines`/licença/
  `lockfileVersion` arbitrários e scripts, assertando que o segredo e qualquer URL/host nunca
  aparecem na saída; truncamento; chaves `__proto__`/`constructor`; entradas não mutadas; e
  uma leitura somente-leitura do repositório real (sem erros; lista de scripts de instalação
  igual à conhecida; sem lifecycle no projeto).
- Evidência local para o formato estrito: as 218 entradas do lock têm `resolved` em
  `https://registry.npmjs.org/` e `integrity` no formato `sha512-` + 86 caracteres base64 + `==`
  (conferido por busca textual; a canonicidade bit a bit é verificada pelo teste do repo real).
- **Limites da verificação:** confia no conteúdo do lock; não baixa tarballs, não recalcula
  hashes dos pacotes instalados e não compara `node_modules` com o lock; não verifica
  assinaturas/proveniência; a checagem de nome/URL é de formato (um pacote legítimo com nome
  fora do padrão atual, como alias ou nome com maiúsculas, seria recusado de propósito e
  exigiria revisão humana). Licença e `deprecated` são só os campos declarados no lock.
  **Passar na verificação não significa ausência de vulnerabilidades conhecidas (CVE):** nenhuma
  base de advisories foi consultada.

## Plano de atualização futura (NÃO executado; exige aprovação e ambiente isolado)

Pré-requisitos: clone/pasta descartável fora da produção, sem `.env`/sessões, rede liberada
apenas para o registro, e checkpoint Git para rollback.

1. Congelar baseline: suíte completa verde e `baileys-patch:verificar` OK na cópia atual.
2. Em pasta isolada: `npm ci --ignore-scripts` (reproduz o lock) e comparar com o lock atual.
3. Consultar advisories (`npm audit --omit=dev`) **somente nesse ambiente** e registrar o
   resultado com data; decidir por pacote.
4. Atualizar um grupo por vez (ex.: mailparser → resolve mailsplit/nodemailer duplicado;
   depois imapflow; Baileys por último), sempre com pin exato e `npm install --save-exact`.
5. Para Baileys: ler o changelog da nova versão, reavaliar a necessidade do patch, atualizar
   `VERSAO_ESPERADA`/âncora/testes do patch e só então o pin; teste de integração com
   conta/sessão **de teste** (conexão, QR, envio simulado, reconexão), nunca produção.
6. Rodar suíte completa + `verificacao-dependencias` + `baileys-patch:verificar`.
7. Para o engines: regenerar o lock com a versão de Node alvo (`>=22.13`) nesse ambiente.
8. Promoção: aprovação humana, janela combinada, cópia do `node_modules`/lock anteriores.

Rollback: restaurar `package.json` e `package-lock.json` do checkpoint, `npm ci` no ambiente
isolado, reaplicar `baileys-patch:aplicar` e rodar `baileys-patch:verificar`; manter a cópia
anterior de `node_modules` até a validação final.

Comandos acima são **referência futura**; nenhum foi executado neste lote.

## Revisao independente

A revisao recusou alias inesperado (nenhum no lock atual), newline em nomes/versoes, nome longo e flag hasInstallScript nao booleana. 18 testes especificos aprovados; suite integral 289/285 pass/4 skip/0 fail. A checagem de formato nao valida autenticidade nem conteudo de tarballs; auditoria de advisories/atualizacao efetiva de versoes permanece condicionada a autorizacao de ambiente e rede.
