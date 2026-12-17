# Aprovação exata, uma vez — adaptador SIMULADO e mapa de integração

**Estado: contrato simulado e testes sintéticos (`src/adaptador-aprovacao.js`, `test/adaptador-aprovacao.test.js`). NADA está ligado.**
Nenhum arquivo de `src/` importa o adaptador (há teste para isso). `enviar_whatsapp`, `enviar_email`, `responder_email`, voz,
cobranças, ponte de imóveis e todos os automatismos continuam **exatamente** como estavam. Não há produção, rede, credencial,
dado real, WhatsApp ou e-mail neste lote: só objetos injetados (transporte falso, interface humana falsa, relógio falso).
Complementa `docs/guarda-aprovacao.md` (a guarda em si não foi alterada).

## 1. O contrato

Duas peças, com capacidades **separadas**:

| Peça | Quem segura | Pode | Não pode |
|---|---|---|---|
| `criarAdaptadorEnvio({ solicitante, transportes })` | o lado do modelo/conector (futuro) | `solicitar` (pede aprovação, **não envia**), `executar` (consome e envia o que já foi aprovado), `situacao` | aprovar, rejeitar, listar pendentes. Recusa na criação qualquer objeto com `aprovar/rejeitar/pendentes/aprovador` |
| `criarOrigemHumanaSimulada({ guarda, interfaceHumana, canal })` | só o código de confiança (página local autenticada / voz local) | `aprovarPendente(id)`, `aprovarEnvio(envio)`, `revogar(id)` | nada vem do modelo: a decisão só nasce de `interfaceHumana.confirmar` |

### Resultado de `executar` (nunca lança, nunca devolve conteúdo)

| `situacao` | Significado | Reenvio |
|---|---|---|
| `enviado` | transporte confirmou **e** a resposta foi validada (`resultado:'confirmado'`, 1–20 ids string ≤ 200). Os ids são lidos por descritor de dados próprio, por índice, com o comprimento capturado **uma vez**; `Proxy`, esparso, getter, protótipo trocado, campos extras ou símbolos → `incerto`. Os ids devolvidos são uma cópia local congelada | não (já foi) |
| `nao_enviado` | o transporte afirmou explicitamente que nada saiu | **não automático**: a aprovação já foi gasta; precisa de nova aprovação humana explícita |
| `incerto` | exceção, resposta malformada (inclusive getter que lança), `confirmado` sem ids válidos ou **prazo estourado** | **nunca automático**: pode ter saído. O desfecho tardio é só anotado (`desfechoTardio`) |
| `recusado` | o transporte **não** foi chamado; código fixo (`JA_USADO`, `NAO_APROVADO`, `EXPIRADO`, `REJEITADO`, `DIGEST_DIVERGENTE`, `ANEXO_DIVERGENTE`, `SEM_TRANSPORTE`, `SEM_PRAZO`, `PAYLOAD_INVALIDO`, `DESCONHECIDO`…) | — |

Uma nova `solicitar` com o mesmo conteúdo depois de `enviado/incerto` devolve `alertaDuplicidade` (para a pessoa ver); não bloqueia nem autoriza.

### Ordem de `executar` (invariantes)

1. Canoniza **uma única vez** (`canonizar`) e congela uma cópia. Getter, Proxy ou mutação do objeto de origem não chegam depois deste ponto.
2. Copia os buffers do chamador para um array **local** de tamanho exato (o dos anexos aprovados) e confere `sha256`/`bytes` de **cada índice** contra o canônico, antes de consumir. A cópia usa só descritores de dados próprios, por índice: **nenhum método do array do chamador** (`map`, `forEach`, iterador) é executado. São recusados (`ANEXO_DIVERGENTE`, aprovação preservada): `Proxy`, protótipo diferente de `Array.prototype` (inclui subclasses), índice ausente (esparso), getter/setter, índice não enumerável, campos extras ou símbolos próprios (incluindo `map`/`forEach` sobrescritos), comprimento diferente, ordem trocada, elemento que não é `Buffer` real (ou é `Proxy`). O transporte recebe esse array local congelado. `email-resposta` não tem anexos: a ausência é tratada sem campo novo no digest (e o array tem de ser vazio e limpo).
3. Confere que existe transporte para o canal e **arma o prazo** (agendador injetado). Qualquer falha aqui → `recusado` **sem gastar** a aprovação.
4. `consumir(id, MESMA cópia canônica)` — síncrono e atômico (a corrida simultânea tem um só vencedor).
5. Chama o transporte **na mesma tarefa**, sem `await` entre consumir e enviar, com `{ envio: <mesma cópia>, idempotencia }` e os buffers verificados.
6. Depois de consumir, **nenhum erro escapa**: tudo vira `enviado/nao_enviado/incerto`. Nada é reenviado.

### Evidência confiável (origem)

A aprovação só nasce em `criarOrigemHumanaSimulada`, que mostra a `interfaceHumana.confirmar({ idPedido, digest, desafio, envio })` o conteúdo
canônico **do registro da guarda** (não o que alguém afirma) e só aprova se a resposta trouxer, idênticos:
`decisao:'sim'` (string exata), `canal` = canal autenticado da origem, `idPedido` do pedido, `digestMostrado` = digest recomputado e
`desafio` aleatório de uso único gerado para aquele pedido. Consequências testadas: evidência de outro pedido, canal diferente, digest
diferente, desafio reaproveitado, `"SIM"`, `true`, objeto com flags (`aprovado:true`), `null`, exceção, getter que lança e interface que
nunca responde (prazo) → **recusado, pedido segue pendente, nada é enviado**. A guarda ainda confere estado, prazo e digest no `aprovar`.

**Nunca é evidência:** texto escrito pelo LLM/Dot/ChatGPT, texto de mensagem recebida (cliente, fornecedor, grupo, e-mail), campos do próprio
envio (`aprovado`, `evidencia`… são recusados como campo desconhecido), "o usuário já autorizou" dito por quem pede, e o "cobra" por voz
para um texto que ainda não existia.

**Uma confirmação só:** `aprovarEnvio(envio, { chaveIdempotencia })` mostra uma vez; se o mesmo pedido (mesma chave e conteúdo) já está
`aprovado` e dentro do prazo, devolve-o com `jaAprovado:true` **sem perguntar de novo**; se já foi consumido/rejeitado a guarda recusa; se
venceu, é preciso nova confirmação explícita. Confirmação em curso para o mesmo pedido não duplica (`EM_ANDAMENTO`).

## 2. Mapa dos pontos de envio e riscos de bypass (inspeção só de leitura; nada alterado)

| # | Ponto (arquivo) | Hoje | Risco de bypass / observação | Como o contrato cobre (futuro) |
|---|---|---|---|---|
| 1 | `conector-gpt.js` `enviar_whatsapp` → `whatsapp.js enviarComArquivos` (`sendMessage` texto + `document` com `fs.readFileSync(a.caminho)`) | envia na hora; descrição diz "Não pede confirmação de novo"; só `conferirLimite` | O destino é resolvido **dentro** de `enviarComArquivos` (número ou nome); o arquivo é **relido** depois de qualquer hash; fallback de contato. O texto vem do modelo | Resolver `jid` e ler/hashear os bytes **antes**; `solicitar`; `executar` com os mesmos buffers; transporte envia só o pacote canônico |
| 2 | `conector-gpt.js` `enviar_email` → `enviar-email.js enviarEmail` (`smtp.sendMail`) | idem | `lista()` separa por `;`/`,` e aceita string; `cc` opcional; anexos relidos do disco; cópia automática em "Enviados" (IMAP) é efeito extra | idem; normalizar `para/cc` como `canonizar`; a cópia em Enviados fica fora do envelope aprovado (documentar) |
| 3 | `conector-gpt.js` `responder_email` → `responderEmail` | idem; destinatário só é decidido dentro (Reply-To/From do **e-mail recebido**) | **Terceiro controla o Reply-To**: o destino real sai de texto de remetente. Só é seguro se o humano vir o destinatário **resolvido** | Separar "buscar original e resolver destinatário" de "enviar"; propor `email-resposta` com o destinatário resolvido (já no contrato, sem anexos) |
| 4 | Voz: `comandos.js` → `conversa.js enviarMensagemPorVoz/confirmarEEnviar` → `avisos.registrarEnvio` → `whatsapp.js sendMessage` | lê de volta e só envia com "enviar/sim/pode"; também usado por `usarSugestao` (texto de sugestão da IA) e cobrança por voz (`C.textoCobranca`) | O "sim" já é evidência humana **do texto final lido**; mas há edição por voz depois da leitura e `pontuar` pode alterar o texto antes de ler | Mapear o "sim" para `interfaceHumana.confirmar` com o digest do **texto final**; `executar` logo em seguida; sem 2ª pergunta |
| 5 | Voz: `conversa.js enviarAudioPorVoz` → `registrarEnvioAudio` → `sendMessage(audio)` | envia **direto** após gravar, por pedido explícito | Sem leitura de volta possível; áudio é conteúdo opaco | Decisão do dono (manter, ou confirmar com `sha256` do `.ogg` como anexo). Não decidido aqui |
| 6 | `whatsapp.js` ~l.795–815 `ponteImoveis({ enviar })` + `ponte-imoveis.js` | **automático**: lê mensagens do grupo configurado e do "Insti" e **envia** ao Insti e ao grupo (limite de 15 análises em aberto) | **Texto de terceiros (grupo/Insti) dispara envio.** Destinos fixos por variável de ambiente, sem humano | Fora deste lote. Precisa de autorização própria (seção 4); nada muda |
| 7 | `cobranca-vale.js` + evento `vigia.cotacao.cobrar` → Dot → MCP `enviar_*` | o "cobra" por voz autoriza; **o Dot escreve o texto depois** e envia pelo conector (pontos 1/2) | A autorização por voz **não cobre o texto final**: o texto nasce do LLM depois do "sim" | Mesmo caminho dos pontos 1/2: seria `solicitar` → confirmação do texto exato; ou lote com digest (seção 4) |
| 8 | `comandos.js` ~l.641–656 cobrança por voz de WhatsApp | usa `enviarMensagemPorVoz` (ponto 4) | texto vem de `C.textoCobranca` (template); a leitura de volta é a evidência | como ponto 4 |

Bypass transversais a vigiar na integração: (a) segundo caminho de envio sem `consumir` (ponto 6 e `enviarAudio` hoje); (b) transporte que
acrescenta destinatário/`bcc`/fallback ou relê arquivo; (c) `aprovador` exposto ao conector/MCP; (d) texto de terceiro virando comando
(ponte, Reply-To); (e) chave de idempotência reaproveitada entre conteúdos (a guarda recusa `CONFLITO`); (f) evidência guardada e repetida
(desafio de uso único + `idPedido`); (g) estado em memória perdido no reinício (seção 5).

## 3. Separação entre fluxos humanos e automáticos

Os automatismos atuais (ponte de imóveis, cobranças/cotações, eventos para o Dot) **não usam e não serão alterados por este lote**.
Teste: uma segunda guarda com canal próprio (`lote-autorizado`) não reconhece ids da guarda humana e vice-versa (`DESCONHECIDO`).

## 4. Projeto (NÃO implementado, NÃO ativado) de autorização para automatismos

Cada fluxo automático teria uma **concessão própria**, em guarda e canal próprios (nunca o canal humano, nunca "aprovação permanente genérica"):

| Campo | Regra |
|---|---|
| Finalidade | uma frase fixa por fluxo (ex.: "cobrar cotação X do fornecedor Y") |
| Escopo | canal, **lista exata** de destinatários resolvidos, modelo/texto fixo ou digest do lote, limite de envios por janela |
| Expiração | curta e obrigatória: TTL de **1 s a 60 min** (padrão **5 min**; teto padrão 15 min, configurável até 60 min); concessão vencida = nada sai |
| Uso | único por item (consumo atômico) ou por lote com digest da lista exata |
| Revogação | `revogar` imediato (já testado para o fluxo humano) + chave geral de desligar o fluxo |
| Evidência | origem confiável própria (ex.: "cobra" lido de volta **com os itens e textos**), nunca o LLM nem texto recebido |
| Origem do texto | se o texto é gerado depois, ele precisa ser mostrado e aprovado **antes** do envio |
| Auditoria | só códigos, prefixos de id/digest e canal; sem conteúdo |

Ponte de imóveis: decisão do dono (desligar, ou propor/aprovar por lote). Enquanto isso, **nenhuma mudança**.

## 5. Limites (explícitos)

- **Memória e reinício:** guarda e diário são em memória. Reiniciar descarta pendentes (seguro) **e também o registro de `incerto`/`enviando`**. Em integração real, o diário precisa ser persistido **antes** do envio (gravar "enviando" com o digest e o `idempotencia`) para não duplicar depois de queda.
- **Evicção:** o diário guarda até `maxRegistros` (padrão 200); ao exceder, esquece o mais antigo. O id esquecido continua recusado pela guarda (`JA_USADO`/`DESCONHECIDO`), só se perde `anterior` e `alertaDuplicidade`.
- **Estado incerto:** é terminal e sem resolução automática. Resolver (ex.: conferir o WhatsApp/Enviados) é decisão humana e gera nova aprovação; não há função de "liberar reenvio".
- **Identidade:** o canal da evidência é um nome autenticado **simulado**. Autenticação real (sessão da página, voz local) não existe neste lote. A separação é de **capacidade**, não de isolamento: quem tem a referência do `aprovador` aprova.
- **Um processo:** sem armazenamento atômico compartilhado, a unicidade vale só dentro do processo.
- **O transporte real precisa cumprir o contrato:** devolver `nao_enviado` só quando tem certeza de que nada saiu (ex.: WhatsApp desconectado antes de qualquer `sendMessage`); qualquer dúvida deve ser exceção ou `incerto`. Envio de vários itens (texto + anexos) é parcial se falhar no meio: tratar como `incerto`.
- **Efeitos extras** (cópia em Enviados, marcar conversa, aviso por voz) ficam fora do envelope aprovado e não podem alterar destinatário/conteúdo.
- **Validação:** só testes sintéticos; nenhuma verificação com WhatsApp/SMTP reais.
- **Limites do JavaScript e referências injetadas:** tudo roda no mesmo processo. As referências injetadas (`solicitante`, `transportes`, `interfaceHumana`, `agendar`, `log`, a guarda) são **confiáveis por construção**: o adaptador valida o formato do que elas devolvem, mas não pode impedir que código malicioso já dentro do processo altere protótipos globais (`Array.prototype`, `Buffer`, `Promise`), troque `Object.getOwnPropertyDescriptor`/`Reflect`, ou chame o `aprovador`. Por isso o adaptador evita métodos e iteradores de arrays do chamador e usa cópias locais, mas isso reduz — não elimina — a superfície. `types.isProxy` (node:util) detecta `Proxy` de arrays, buffers e respostas; objetos injetados de configuração (`opcoes`) não são verificados contra `Proxy`. Os bytes são verificados na cópia local no momento do `executar`; o que o transporte real fizer depois com o arquivo (reler do disco) está fora da garantia.
- **Prazo do transporte:** 90 s por padrão (igual ao limite das ferramentas de envio); ajustável de 1 s a 5 min.

## 6. Mudanças na guarda

Nenhuma. As lacunas encontradas foram resolvidas no adaptador (diário de desfecho, evidência com desafio, canonização única). Se a revisão
quiser, candidatos mínimos e retrocompatíveis: expor na guarda um estado `enviando/incerto` (hoje só o adaptador sabe) e uma
`chaveIdempotencia` obrigatória nas propostas da origem humana.

## 7. Rollout futuro (sugestão, nada feito)

1. Revisar este contrato e a guarda. 2. Instrumentar em dev (só log "exigiria aprovação", sem texto). 3. Persistir o diário antes do envio.
4. Ligar **um** ponto de cada vez (3 → 1 → 2 → voz), com `aprovador` só na página local autenticada/voz local, e testes de contrato dizendo que
`sendMessage/sendMail` não são chamados sem `consumir`. 5. Atualizar descrições das ferramentas e `instrucoes` do MCP (hoje dizem
"Não pede confirmação de novo"). 6. Automatismos só depois de concessão própria aprovada pelo dono.

**Rollback:** remover `src/adaptador-aprovacao.js`, `test/adaptador-aprovacao.test.js` e este documento. Como nada o importa, não há mais nada a desfazer.

## 8. Testes (a executar pelo ChatGPT; não executados por mim)

`node --test test/adaptador-aprovacao.test.js` cobre (incluindo regressões de integridade de buffers: `map` sobrescrito, esparso, getter, `Proxy`, comprimento mutável/divergente, ordem trocada, campos extras/símbolos, protótipo; e de ids da resposta do transporte): fluxo completo; uma confirmação só; expiração; evidências inválidas (12 formas);
replay de evidência; flags do modelo; rejeição e revogação; alteração de texto/assunto/destino/cc/anexos/canal sem gastar a aprovação; bytes dos
anexos; `email-resposta` sem anexos; cross-channel; replay; corrida (6 simultâneas); 16 desfechos de transporte (inclusive getters que
lançam); timeout com desfecho tardio; agendador que lança/inválido; log que lança; Proxy/accessor/mutação; mesma cópia canônica;
capacidades; canal fora da lista; guardas separadas; confirmação duplicada e prazo da interface; evicção; reinício simulado; ausência de
conteúdo em logs; validação de opções; isolamento do módulo.
