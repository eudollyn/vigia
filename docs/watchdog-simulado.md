# Watchdog SIMULADO — contrato, limites e coordenação futura

**Estado: módulo isolado (`src/watchdog-simulado.js`) + testes (`test/watchdog-simulado.test.js`). NADA está ligado.**
Ele não inicia, mata nem reinicia processo, não abre rede, não lê ambiente, arquivo, URL ou token. Não importa nada além de `node:util`
(`types.isProxy`). Nenhum arquivo de `src/` o importa (há teste). Não altera o controlador do ngrok, o conector, o WhatsApp, as rotinas
AMS/Consulta de imovel nem qualquer automatismo. Verificadores e recuperadores são **funções injetadas**; em teste são falsos.

## 1. Modelo

Três componentes **independentes** (nomes fixos): `whatsapp`, `mcp-local`, `tunel`. Única dependência: `tunel` → `mcp-local`
(`criarWatchdog` recusa `tunel` sem `mcp-local` monitorado). O túnel só é recuperado com **prova recente e conclusiva** de saúde local:
`mcp-local` em `saudavel`, **sem** verificação pendente, **sem** recuperação em curso/incerta, **sem** bloqueio e com a última prova
começada há no máximo `1,1 × intervaloMs + limiteVerificacaoMs` (43 s com os padrões). A saúde "cacheada" de uma verificação antiga ou
pendente **não vale**. Se o MCP local tem uma verificação **em voo** quando o túnel confirma a queda, o túnel **espera** essa verificação
(no máximo o prazo dela) e decide com o resultado novo; se ela estoura o prazo, o túnel fica `aguardando_dependencia`.

| Estado | Quem informa | Significado |
|---|---|---|
| `saudavel` | verificador | prova de saúde; **único** evento que zera contadores, backoff e bloqueios |
| `degradado` | verificador | responde mal; **não** conta como queda e zera as sequências (anti falso-positivo) |
| `indisponivel` | verificador | queda; conta para a confirmação |
| `desconhecido` | verificador **ou** o watchdog (exceção, timeout, resposta fora do contrato, diagnóstico pendente) | não age; zera a sequência de falhas; muitas seguidas bloqueiam e pedem ação humana |
| `config_bloqueada` | verificador | configuração/credenciais; zera as sequências; bloqueia a recuperação na hora e pede ação humana |

**Sequências:** `falhasConsecutivas` só cresce com `indisponivel` e **volta a zero em qualquer outro estado** (saudável, degradado,
desconhecido ou config). `desconhecidasSeguidas` só cresce com `desconhecido` e zera em qualquer outro estado. Assim `indisponivel,
indisponivel, desconhecido, indisponivel` não confirma queda.

## 2. Contratos injetados

```js
criarWatchdog({
  componentes: { whatsapp: { verificar, recuperar? }, 'mcp-local': { … }, tunel: { … } },
  agendar(fn, ms, tipo) → { cancelar() },   // tipos: verificacao | limite-verificacao | limite-recuperacao
  agora, aleatorio,                          // relógio e jitter injetáveis (padrão: Date.now / Math.random);
                                             // aleatorio: finito é limitado a [0,1]; NaN/Infinity/não-número/exceção => 0,5
  log({ evento, componente, codigo }),       // só códigos fixos
  intervaloMs, limiteVerificacaoMs, limiteRecuperacaoMs, confirmarFalhas, limiteDesconhecidas, maxTentativas,
  provaMs, janelaTempestadeMs, maxRecuperacoesNaJanela,
});
```

- `verificar()` → `{ estado, motivo? }`. `estado` ∈ os cinco acima; `motivo` ∈ `sem_resposta | recusou_conexao | resposta_lenta | resposta_parcial | sessao_fechada | indefinido` (qualquer outro texto vira `indefinido`). Lido por descritor de dados próprio; `Proxy`, getter, protótipo estranho, `motivo` não-string ou estado desconhecido ⇒ `desconhecido/resposta_invalida`. Exceção/rejeição ⇒ `desconhecido/excecao`.
- `recuperar()` → `{ resultado: 'ok' | 'falhou' | 'config_bloqueada' }`. Qualquer outra coisa (inclusive exceção) ⇒ tratada como falha com backoff. **`ok` não é saúde**: só agenda uma prova de saúde curta (`provaMs`).
- Sem `recuperar` o componente é apenas monitorado.
- `status()` / `exportar()` (JSON): `versao`, `estado` do watchdog (`inativo|ativo|parado`), `geradoEm`, `recuperacoesNaJanela`, `recuperacaoGlobalEmCurso` (nome do componente com recuperação em voo/incerta, ou `null`), `falhasDeLog` e, por componente: estado, fase, motivo, `acaoHumana`, `bloqueado`, `bloqueioMotivo`, contadores (falhas, desconhecidas, tentativas, recuperações, adiadas, tardias, verificações…), `recuperacaoPendente`, `verificacaoPendente`, `desfechoTardio` e timestamps ISO. **Só códigos, contadores e timestamps**: sem erro bruto, texto livre, URL, token ou conteúdo.
- `iniciar()` agenda a 1ª verificação (atraso 0) de cada componente; `parar()` cancela tudo; ambos idempotentes; `parar` é definitivo.

## 3. Política (padrões; todos validados em faixas)

| Item | Padrão | Faixa |
|---|---|---|
| Intervalo de verificação (jitter ±10%: 27–33 s com o padrão) | 30 s | 5 s – 10 min |
| Prazo de uma verificação | 10 s | 1 – 60 s |
| Falhas `indisponivel` **seguidas** para confirmar | 3 | 2 – 10 |
| `desconhecido` seguidos para bloquear (diagnóstico incerto) | 3 | 2 – 20 |
| Prazo de uma recuperação | 60 s | 1 – 300 s |
| Tentativas de recuperação por queda | 5 | 1 – 10 |
| Backoff entre recuperações | 10 s · 2^(n-1), teto 5 min, jitter só para baixo (−20%) | fixo [10 s, 5 min] |
| Prova de saúde após `ok` | 10 s | 1 – 120 s |
| Janela anti-tempestade | no máximo 3 recuperações no sistema em 10 min | 1–10 em 1–60 min |

Regras: **uma** recuperação por componente e **uma global** por vez (as demais são adiadas, não perdidas); a decisão de recuperar só acontece dentro do ciclo de verificação (nenhum timer de recuperação), então não há laços apertados; um timer de verificação por componente.

### Operações pendentes (incerteza fecha)
- **Verificação que estoura o prazo:** vira `desconhecido/timeout`, continua *pendente*; não se chama o verificador de novo enquanto não liquidar; cada ciclo pendente conta como `desconhecido` (⇒ bloqueio por diagnóstico incerto). O resultado tardio só incrementa `verificacoesTardias` e **não vale como prova de saúde**.
- **Recuperação que estoura o prazo:** fica `recuperacao_incerta` com `acaoHumana: recuperacao_incerta`; **nenhuma segunda tentativa** desse componente até liquidar. **A trava global é MANTIDA** (`recuperacaoGlobalEmCurso` no status): nenhuma outra recuperação do sistema roda enquanto uma operação real continua incerta; os demais componentes ficam `adiado_tempestade` e **continuam sendo monitorados**. A trava só é liberada quando a operação liquida (desfecho tardio) ou em `parar()`. Desfecho tardio é anotado (`desfechoTardio`); `ok` tardio só agenda prova de saúde; `config_bloqueada` tardio bloqueia.
- **Tradeoff (liveness × coordenação):** uma recuperação que **nunca** liquida impede qualquer outra recuperação automática até alguém agir (a ação humana `recuperacao_incerta` fica visível). Escolhemos falha fechada: sobrepor duas operações reais sobre estado incerto é pior do que adiar. Uma política futura poderia expirar a trava depois de um prazo longo **com** confirmação humana ou do supervisor do SO; não foi implementada.

### Bloqueios (ação humana por código)
`config` / `config_recuperador` → `verificar_configuracao_ou_credenciais`; `diagnostico_incerto`; `limite_tentativas`; `recuperacao_incerta`; `agendador_falhou` (sem timer não há como monitorar nem esperar com segurança: nada é chamado). Bloqueia só a **recuperação**; o monitoramento continua. Os bloqueios **coexistem** (um conjunto por componente; precedência de exibição: `agendador_falhou`, `config`, `config_recuperador`, `limite_tentativas`, `diagnostico_incerto`): um novo bloqueio não apaga outro, nem os contadores (`tentativasRecuperacao` só zera com `saudavel`). Desbloqueio: `saudavel` desbloqueia todos; `config` e `diagnostico_incerto` também saem quando o verificador deixa de reportá-los.

## 4. Testes (a executar pelo ChatGPT; não executados por mim)

`node --test test/watchdog-simulado.test.js` (inclui as regressões da revisão: sequências zeradas por `desconhecido`/config, prova do MCP local pendente/velha/incerta, aleatório negativo/excessivo/NaN/Infinity/exceção, trava global mantida durante recuperação incerta, bloqueios que coexistem, rótulos de teste sem serializar objetos adversariais): sequência de atrasos e teto; tudo saudável; idempotência; falsos positivos (falha isolada, `degradado`); queda do túnel após sucesso com recuperação simulada sem tocar WhatsApp/MCP; recaída; backoff 10–160 s e bloqueio por tentativas; teto de 5 min; recuperação/verificação com prazo estourado e liquidação tardia; tempestade e janela; dependência local (MCP indisponível/incerto não inicia o túnel); independência entre componentes; configuração (verificador e recuperador); diagnóstico incerto; resultados malformados (verificador e recuperador); motivo livre descartado; `parar()` com pendentes; agendador/relógio/aleatório/log que falham; exportação segura; validação de opções; isolamento do módulo.

## 5. Coordenação futura com o controlador do ngrok (NÃO feita)

O controlador `src/tunel-ngrok.js` cuida **só da partida** (backoff próprio, 48 falhas, bloqueios). O watchdog cuidaria da queda **depois** de conectado. Para não competirem:
1. O verificador do túnel consultaria `statusTunelGPT()` (estado `conectado`/`bloqueado`/`aguardando`/…) — **sem** rede e sem URL.
2. Enquanto o controlador estiver em `conectando`, `aguardando` ou `liquidando`, o watchdog deve reportar `desconhecido`/`degradado` (nunca `indisponivel`): quem recupera a partida é o controlador.
3. Se o controlador estiver `bloqueado` por token/domínio/duplicidade, o watchdog reporta `config_bloqueada` (ação humana), **nunca** tenta de novo.
4. O recuperador do túnel seria uma operação **do túnel** (parar o listener e chamar o controlador de novo), jamais do processo. Isso exige primeiro um contrato verificado de reconexão do SDK (hoje não verificado: `Listener.join()`, `handleDisconnection`).
5. WhatsApp e MCP local seguem sem recuperador automático até haver decisão própria; sem eles, o watchdog apenas **reporta**.

## 6. Limites

- **Só simulação.** Nenhum verificador real existe; "saudável" no mundo real exige sondas definidas (ex.: porta local respondendo `initialize`, estado do socket do WhatsApp) e revisadas.
- Estado em memória; reiniciar o Vigia zera contadores e bloqueios.
- Referências injetadas (verificadores, recuperadores, agendador, relógio, log) são confiáveis por construção; o watchdog valida o que devolvem, mas não impede código malicioso no mesmo processo.
- O "motivo" substituído por `dependencia_indisponivel` aparece no status do túnel enquanto a dependência estiver fora.
- A decisão do túnel pode atrasar até o prazo de uma verificação do MCP local em voo (espera limitada, nunca indefinida) e usa a hora do **início** da última verificação saudável (conservador).
- A janela anti-tempestade é por sistema, não por componente; pode atrasar uma recuperação legítima por até 10 min (ajustável).
- Não há persistência de histórico nem alertas ao usuário: o status é a única saída.
- Atraso de prova de saúde/verificação depende do agendador; relógio instável usa a última hora válida conhecida.

## 7. Estratégia futura — sem reiniciar o Vigia inteiro

1. Integrar **somente o status** (leitura) primeiro: um verificador real por componente, sem recuperadores, e uma página/linha de log com `exportar()`.
2. Habilitar um recuperador por vez, começando pelo túnel (reconexão do listener via o controlador), depois o socket do WhatsApp (reconexão do Baileys já existente), nunca o processo.
3. Qualquer recuperação que implique reiniciar o processo inteiro fica **fora** do watchdog: só ação humana ou o supervisor do sistema operacional, com decisão do Usuario.
4. Antes de qualquer integração: revisão dos contratos, persistência mínima do estado de bloqueio, testes de contrato com o controlador do ngrok e plano de rollback (remover a ligação; o módulo é independente).

**Rollback:** remover `src/watchdog-simulado.js`, `test/watchdog-simulado.test.js` e este documento. Como nada o importa, não há mais o que desfazer.
