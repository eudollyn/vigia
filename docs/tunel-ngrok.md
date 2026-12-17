# Reconexão automática do túnel ngrok (cópia dev)

Estado: implementado **somente nesta cópia de desenvolvimento**, aguardando revisão e execução dos testes pelo ChatGPT. Nada foi aplicado em produção. Este texto não contém tokens, domínios ou endereços reais.

## Problema

`iniciarConectorGPT` chamava `ngrok.forward` **uma única vez**. Qualquer falha (rede, TLS, tempo esgotado) caía num `try/catch`, o túnel nunca era tentado de novo e o `LINK-DO-CHATGPT.txt` passava a conter a falha. Só reiniciar o processo inteiro (e, com ele, o WhatsApp) recuperava o túnel.

## Escopo

Dentro:
- `src/tunel-ngrok.js`: controlador isolado (sem `fs`, sem `process.env`, sem rede, sem imports). Recebe `forward`, `aoConectar`, `aoMudar`, `log`, `agendar`, `aleatorio`, `agora` e `tempoTentativaMs` por injeção.
- `src/conector-gpt.js`: **apenas** o bloco do ngrok (que agora delega ao controlador), a assinatura `iniciarConectorGPT(opcoes = {})` e dois exports novos (`statusTunelGPT`, `pararTunelGPT`). A reconexão cobre **somente a partida** (falha do `forward` inicial), não quedas após conectar.

Fora (não alterado): HTTP/MCP local, WhatsApp, rotinas AMS, guarda de aprovação, backups, criptografia, patch do Baileys, dados, configurações, dependências. O ramo **sem token** é idêntico ao anterior e nem carrega o controlador (import dinâmico só no ramo com token).

`opcoes.ngrok` e `opcoes.tunel` existem **somente para testes** (injeção de ngrok falso e de agendador/jitter falsos). O Vigia não os passa.

## Contrato do SDK usado (verificado em `index.d.ts` do @ngrok/ngrok 1.5.1 local)

- `forward(config): Promise<Listener>`; `Listener.url(): string | null`; `Listener.close(): Promise<void>`.
- `forward` **não é abortável**.
- Não é assumido nenhum evento, API de reconexão nem `handleDisconnection` (documentado só no `SessionBuilder`, não usado). Nada de `reconectarEm` (sem cancelamento e faz DNS real).

## Política

| Situação | Comportamento |
|---|---|
| Uma tentativa por vez | `emVoo` fica true até o `forward` liquidar, mesmo após o limite de tempo |
| Limite por tentativa | 30 s (configurável 1–120 s). Estourou: conta como `TIMEOUT`, estado `liquidando`, **nenhum novo forward** até o antigo liquidar |
| Backoff | `10 s · 2^(n-1)`, teto 300 s: 10, 20, 40, 80, 160, 300, 300… |
| Jitter | `aleatorio()` em [0,1), **padrão `Math.random`** (injetável e determinístico em teste): atraso = `base · (1 − 0,2·r)`, limitado a [10 s, 300 s]; nunca acima do teto. Entre 80% e 100% da base; no mínimo 10 s |
| Sucesso | zera falhas, classe e backoff |
| Transitórias (`REDE`, `TLS`, `TIMEOUT`) | **limite explícito: 48 falhas seguidas** (≈ 4 h: 10+20+40+80+160 s e depois 43 × 5 min). Atingido, bloqueia com `LIMITE_TRANSITORIO` (reiniciar o Vigia). O contador zera no sucesso |
| Endereço do listener | `url()` validado **antes** de "conectado": string HTTPS só com origem (sem credencial, caminho, query ou fragmento). Inválido/nulo/lança → fecha o listener, bloqueia `SDK_CONTRATO`, sem 2ª tentativa; o valor nunca é registrado. Não se confunde com falha de gravação do arquivo |
| Códigos numerados | só os conhecidos da implementação anterior, em `code` **ou** mensagem: 105/107 token, 108 duplicidade, 319/320 domínio. Outros `ERR_NGROK_*` (101–104, 106, 109…) não têm evidência local e caem nos padrões gerais ou em `DESCONHECIDO` |
| `DESCONHECIDO` | até 5 seguidas; depois `LIMITE_DESCONHECIDO` (bloqueio) |
| Permanentes (`TOKEN`, `DOMINIO`, `DUPLICIDADE`, `PERMISSAO`, `CONFIG`, `SDK`, `SDK_CONTRATO`, `LISTENER_TARDIO`, `LIMITE_DESCONHECIDO`, `LIMITE_TRANSITORIO`) | estado `bloqueado`, sem novas tentativas; texto fixo com a ação a tomar |
| Listener tardio (liquidou após o timeout) | **sempre fechado, nunca adotado** (o contrato tem `close()`); se não fechar → `bloqueado/LISTENER_TARDIO` (falha fechado) |
| Listener sem `url`/`close` | `bloqueado/SDK_CONTRATO` |

A classificação usa só `code` e padrões fixos; **a mensagem da exceção nunca é devolvida, registrada nem gravada**.

## Ciclo de vida

`inativo → conectando → (aguardando ⇄ conectando | liquidando → aguardando) → conectado | bloqueado`; `parar()` leva a `parado` de qualquer estado.

- `iniciar()` é idempotente, nunca rejeita e resolve ao primeiro desfecho.
- `parar()` é idempotente: cancela timers (espera e limite), libera `iniciar()` pendente, fecha o listener aberto e fecha o listener tardio se o forward pendente liquidar depois.
- Timers padrão: `setTimeout` com `unref`, cancelável; no máximo um timer de espera e um de limite por vez.
- O Vigia não chama `pararTunelGPT()` sozinho; ele existe para uso explícito e para testes.

## Status seguro

`statusTunelGPT()` devolve objeto congelado com: `estado, classe, mensagem, tentativas, falhasConsecutivas, proximaTentativaEm, desde, escritaFalhou, tuneisTardiosFechados, falhaAoFecharTardio`. Sem URL, token, domínio ou chave. Retorna `null` se o túnel não foi iniciado (sem token).

`LINK-DO-CHATGPT.txt` em falha recebe só textos fixos (ex.: "O túnel do ngrok ainda não ligou (…). O Vigia tenta de novo sozinho (tentativa N)"). Falha ao gravar esse arquivo ou o link só marca `escritaFalhou`; não derruba o túnel nem o processo. O formato do link de sucesso é o mesmo de antes.

## Limitações (explícitas)

1. **Só recuperação de partida/forward.** Não há monitoramento depois de conectado: se o túnel cair depois, este controlador não percebe. `Listener.join()` existe nos tipos, mas sua semântica e o comportamento de reconexão da sessão padrão do SDK **não foram verificados**; por isso não são usados. Próximo lote possível: monitorar com contrato verificado.
2. Um `forward` que **nunca liquida** impede novas tentativas até reiniciar o processo (regra anti-sobreposição); o estado `liquidando` e o texto no arquivo deixam isso visível.
3. O listener tardio é fechado em vez de adotado; custo: mais uma tentativa depois.
4. `TIMEOUT` conta como falha e entra no backoff.
5. Durante a falha, `LINK-DO-CHATGPT.txt` **não contém o link local de leitura** (como já ocorria antes na falha do ngrok).
6. Vazamento de recurso nativo do SDK em muitos `forward` falhos: desconhecido, não verificado.
7. Código no dev pode divergir da produção (o diagnóstico citava `TUNEL_FALHOU`, ausente aqui): conferir antes de portar.

## Testes (simulados; executar por ChatGPT, não executados por mim)

- `test/tunel-ngrok.test.js`: unitário com forward e relógio falsos (sequência de atrasos/teto/jitter, sem sobreposição mesmo no timeout, parada e resolução tardia, erros permanentes, desconhecidos, contrato do SDK, falhas de escrita/log, canários, validação de opções, isolamento do módulo).
- `test/tunel-ngrok-integracao.test.js`: processo filho com cópia temporária de `src/`, ngrok falso por `opcoes.ngrok`, agendador falso, **ambiente mínimo** (só `SystemRoot/WINDIR/PATH/Path/TEMP/TMP` se presentes + valores sintéticos; GPT/WhatsApp/e-mail/voz/IA desligados; nada de `...process.env`), com teste de que um canário do ambiente-pai não chega ao filho; verifica o argumento do forward (apenas booleanos), arquivos de falha sem canários, formato do link de sucesso, bloqueio por token, e o ramo sem token.
- Comando sugerido: `node --test test/tunel-ngrok.test.js test/tunel-ngrok-integracao.test.js`, depois a suíte completa (esperado: os 157 anteriores preservados).

## Rollback

Reverter `src/conector-gpt.js` ao commit e181943, remover `src/tunel-ngrok.js`, `test/tunel-ngrok*.test.js` e este documento. Sem migração de dados; o formato do `LINK-DO-CHATGPT.txt` de sucesso é compatível.

## O que Usuario deve verificar

- Que o Vigia de produção tem o mesmo bloco ngrok do dev antes de portar.
- Comportamento do `@ngrok/ngrok` em `forward` repetido após falha de rede (só em ambiente controlado, com autorização).
- Se o limite de 48 falhas transitórias seguidas (≈ 4 h, depois bloqueia) é adequado.
- Se o monitoramento pós-conexão deve ser o próximo lote.
