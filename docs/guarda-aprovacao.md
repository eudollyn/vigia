# Guarda de aprovação de envios — desenho e plano de integração

**Estado: módulo isolado (`src/guarda-aprovacao.js`) + testes (`test/guarda-aprovacao.test.js`). NADA está ligado.**
O contrato simulado de execução/evidência (adaptador, mapa dos pontos de envio, limites) está em `docs/aprovacao-integracao-simulada.md`; também não está ligado.
Hoje nenhum envio passa por esta guarda: `enviar_whatsapp`, `enviar_email`, `responder_email` e os demais caminhos
continuam exatamente como estavam. Este documento descreve o que falta para a guarda valer de fato.

## O que o módulo garante (e o que não garante)

| Garante | Como |
|---|---|
| Aprovação presa ao conteúdo exato | digest SHA-256 de uma forma canônica: canal + destinatário(s) + assunto + texto + anexos (nome, sha256, bytes, ordem) |
| Humano em canal controlado | `aprovador` é um objeto separado de `solicitante`; `aprovar` exige o digest que a pessoa viu e um canal de `canaisConfiaveis` (nomes como `ia`, `gpt`, `mcp`, `dot`, `modelo` são recusados na criação) |
| Uso único e atômico | `consumir` é síncrono: o estado vira `consumido` antes de devolver; a 2ª tentativa dá `JA_USADO` |
| Prazo | padrão 5 min, máximo 15 min (configurável até 60 min); registro some ao expirar |
| Nonce/idempotência | cada pedido tem `id` e `nonce` aleatórios (128 bits); `chaveIdempotencia` opcional evita pedidos duplicados e reenvio |
| Falha fechada | qualquer erro, relógio inválido, estado cheio (`maxRegistros`) ou dúvida lança `ErroAprovacao`; não há modo "desligado", "shadow" nem "aprovar tudo" (opções desconhecidas são recusadas) |
| Estado limitado, sem segredos em log | só memória; log tem apenas evento, prefixo do id (8), prefixo do digest (12), canal e código |

**Não garante (limites honestos):**
- *Separação de capacidade, não isolamento.* Quem tem a referência ao `aprovador` aprova. O JS não impede código no mesmo
  processo de importar o módulo e criar outra guarda. A proteção vem de **onde** o `aprovador` é conectado: só à página
  local autenticada e à confirmação por voz local — nunca a ferramentas MCP, ao conector ou a qualquer coisa que o modelo
  chame. Isso precisa ser revisado na integração.
- *Só dentro do processo.* O estado é em memória: reiniciar o Vigia descarta pedidos pendentes (o que é seguro). Se um dia
  houver mais de um processo, a unicidade deixa de valer sem armazenamento atômico compartilhado.
- *Aprovação gasta mesmo se o envio falhar depois.* Por desenho (falha fechada); a pessoa aprova de novo.
- *O módulo não resolve destinatário nem lê arquivo.* Quem integra deve passar o destinatário **já resolvido** (JID/número
  final; e-mails finais, inclusive o Reply-To resolvido) e o hash dos **bytes que serão realmente enviados**.
- *Normalização de e-mail:* só o **domínio** é minúsculo; a **parte local mantém a caixa** (pode ser sensível a maiúsculas),
  então `TEST@example.invalid` e `test@example.invalid` têm digests diferentes. Espaços nas pontas, ordem e duplicados
  exatos são normalizados. Texto, assunto e nome de anexo não são normalizados.
- *O transporte deve enviar exatamente o envelope aprovado.* Na integração, `smtp.sendMail`/`sendMessage` devem receber
  **somente** os campos canônicos aprovados (destinatários, cc, assunto, texto, anexos) e os **mesmos bytes** cujo sha256
  foi aprovado: sem destinatário extra (nem `bcc`, nem cópia automática), sem fallback para outro endereço/contato quando
  a resolução falhar (falhar sem enviar), sem reler arquivo depois do hash (hashear e enviar o mesmo `Buffer`), e sem
  reescrever o texto. Qualquer coisa que o transporte acrescente por conta própria fica fora do que foi aprovado.
  Teste de contrato com fakes para cada ponto: o payload recebido pelo transporte é igual ao canônico aprovado.
- *Tentativa com conteúdo divergente não gasta a aprovação* (só é recusada). Mensagem de erro nunca traz o conteúdo.

## Pontos de envio existentes (inspecionados) e o que fazer em cada um

Inspeção apenas de leitura, por busca em `src/`; `ponte-imoveis.js`, `cobranca-vale.js` e `eventos-cotacao.js` não foram lidos por inteiro.

| # | Ponto | Hoje | Integração proposta |
|---|---|---|---|
| 1 | `conector-gpt.js` → `enviar_whatsapp` → `whatsapp.js enviarComArquivos` (`sendMessage` texto e documento) | envia na hora, descrição diz "Não pede confirmação de novo"; só há `conferirLimite()` | Resolver destino (jid) e hashear anexos; `propor`; **não enviar**: devolver `{ pendente_aprovacao, id, digest }`. Humano aprova na página/voz. Segunda chamada (`confirmar_envio`, ou mesma ferramenta com `id`) refaz o payload, chama `consumir` e só então envia. |
| 2 | `conector-gpt.js` → `enviar_email` → `enviar-email.js enviarEmail` (`smtp.sendMail`) | idem | Igual ao 1, com `para/cc/assunto/mensagem/anexos` normalizados como no `canonizar`. |
| 3 | `conector-gpt.js` → `responder_email` → `enviar-email.js responderEmail` | idem; destinatário só é resolvido dentro da função | Separar "resolver original + destinatário" de "enviar"; propor com `email-resposta` e destinatário resolvido. |
| 4 | Voz: `conversa.js confirmarEEnviar` / `enviarMensagemPorVoz` → `avisos.js registrarEnvio` → `whatsapp.js` (`sendMessage` texto, `forward`) | já exige "enviar/sim/pode" por voz | O "sim" por voz **é** a aprovação humana: criar `propor` + `aprovar` (canal `voz-local`) no mesmo ponto e `consumir` antes do `sendMessage`. Comportamento visível não muda. |
| 5 | Voz: `conversa.js enviarAudioPorVoz` → `sock.sendMessage(audio)` | envia **direto** após gravar, por pedido explícito do usuário | **Decisão do dono**: manter (documentar a exceção) ou exigir confirmação ligada ao sha256 do áudio gravado. A guarda aceitaria `whatsapp` com anexo (hash do `.ogg`). Não decidir sem o Usuario. |
| 6 | `whatsapp.js` ~l.812, `ponteImoveis({ enviar })` | envio **automático** sem humano | Fora do escopo desta guarda; precisa de decisão própria (ver "Regras automáticas"). Até lá, continua como está. |

## Regras automáticas de cotação (e similares)

Há fluxos em que o envio nasce de regra/evento (`vigia.cotacao.cobrar`, `cobranca-vale.js`, cobrança por voz "cobra",
`ponte-imoveis`). A guarda **não** cria exceção permanente para eles. Proposta:
1. Regra automática só **propõe**; a aprovação humana continua obrigatória por envio ou **por lote com digest do lote**
   (lista exata de destinatários + textos), com prazo curto e uso único.
2. A autorização por voz já existente ("cobra") pode virar a aprovação do lote **se** o lote final (itens, destinatários,
   textos) for lido/mostrado de volta e o digest for o mostrado. Hoje o ChatGPT escreve o texto depois da autorização:
   isso precisa mudar para o texto existir antes da aprovação.
3. Qualquer "aprovação permanente", lista de contatos liberados ou "modo automático" é **fora do desenho**; se for desejado,
   é decisão de produto separada, com escopo, limite diário e revisão próprios.
4. `ponteImoveis` (envio automático ao grupo de imóveis) precisa de decisão explícita: desligar, ou propor/aprovar por lote.

## Compatibilidade e migração (em fases; nenhuma foi feita)

0. **Agora:** módulo + testes isolados. Sem mudança de comportamento.
1. **Instrumentar sem bloquear (curta, só em desenvolvimento):** nos pontos 1–4, calcular o digest e registrar em log
   "exigiria aprovação" (sem texto). Remove-se ao fim da fase; **não** vira opção de configuração permanente.
2. **Aplicar nos pontos 1–3 (MCP/ChatGPT):** ferramentas passam a devolver `pendente_aprovacao`. Atualizar descrições das
   ferramentas e `instrucoes` (hoje dizem "Não pede confirmação de novo" e "chame enviar direto" — `conector-gpt.js` ~l.134,
   160, 247) e os testes `conector-mcp.test.js`. Clientes antigos recebem erro claro explicando o novo passo, nunca um envio.
   Rota de aprovação: ponto de entrada novo **só** na página local autenticada (sessão por cookie) e/ou voz local, ligado ao `aprovador`.
3. **Voz (ponto 4):** encaixar `voz-local` (sem mudar a experiência). Decidir o ponto 5.
4. **Regras automáticas:** conforme a seção acima, depois de decisão do Usuario.
5. **Testes de contrato:** para cada ponto, teste que `sendMessage`/`sendMail` **não** é chamado sem `consumir` válido
   (com fakes; sem WhatsApp/e-mail reais), e que o conector não recebe o `aprovador`.

Compatibilidade: sem estado em disco, então não há migração de dados; reiniciar descarta pedidos pendentes. O `limite` por
hora do conector (`conferirLimite`) continua valendo por cima da guarda.

## Decisões do dono registradas (ainda não implementadas)
- **Aprovar uma vez só:** o envio exato aprovado não pede segunda confirmação quando houver **evidência segura** de que o
  humano viu aquele conteúdo exato (ex.: o "sim" por voz ou clique na página, que já gera `propor` + `aprovar` com o digest
  mostrado). O conector então só chama `consumir`; não se pergunta de novo. Sem evidência (pedido só do modelo), não envia.
- **Fluxos automáticos existentes continuam como estão por enquanto** (ponte de imóveis, cobranças/cotações). Cada um
  precisará de **autorização específica própria** (escopo, destinatários, texto/modelo, limite e prazo), desenhada à parte e
  aprovada antes de qualquer mudança; nenhuma "aprovação permanente" genérica.

## Perguntas em aberto para revisão
- Ponto 5 (áudio direto) e ponto 6 (ponte de imóveis): manter, confirmar ou desligar?
- Aprovação por lote nas cobranças: aceita o formato "lista lida de volta antes do 'cobra'"?
- Canal de aprovação remoto (notebook pela página HTTPS): vale como `pagina-local`? Sugestão: só com sessão autenticada,
  nunca pelo link de leitura/MCP.
