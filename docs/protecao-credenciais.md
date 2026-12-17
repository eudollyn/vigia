# Proteção de credenciais em repouso — protótipo e plano

**Estado: protótipo isolado (`src/protecao-credenciais.js`) + testes (`test/protecao-credenciais.test.js`). NADA está integrado.**
Hoje o Vigia continua guardando credenciais exatamente como antes (`.env`, `dados/whatsapp-sessao/` etc.). Este módulo não é
chamado por nenhum arquivo, não lê nem grava credenciais reais, não toca em disco, em ambiente (`process.env`) nem em log. Os
testes só usam chaves e segredos fictícios gerados em memória. Um teste (`ainda NÃO integrado`) falha se algum arquivo de
`src/` ou `scripts/` passar a usá-lo: a integração precisa de revisão e de aprovação própria, e esse teste deve ser trocado
junto com ela.

## O que o protótipo faz

`criarProtetor({ chave, idChave })` devolve `{ idChave, proteger(segredo, contexto), abrir(envelope, contexto), descartar() }`.

| Item | Decisão |
|---|---|
| Algoritmo | AES-256-GCM do `node:crypto` (sem dependências) |
| Chave | `Buffer` de **exatamente 32 bytes, não nulo, injetado** pelo chamador. Nada de chave padrão, compartilhada, embutida ou derivada de ambiente. O módulo copia a chave para um `KeyObject` e não a expõe |
| IV | 96 bits **aleatórios novos a cada proteção** (`randomBytes`); nunca contador nem reaproveitamento |
| Tag | 128 bits; o tamanho é **exigido** na abertura (`authTagLength`), barrando tag truncada |
| AAD (contexto autenticado) | `"vigia-cred-v1"` ‖ `lp(idChave)` ‖ `lp(propósito)` ‖ `lp(identidade)`, com `lp(x)` = comprimento de 4 bytes (big-endian) ‖ bytes UTF-8. Os comprimentos eliminam ambiguidade de fronteira (`"ab"+"c"` ≠ `"a"+"bc"`) |
| Contexto | `{ proposito, identidade }` exatos. `proposito`: `[a-z][a-z0-9_.-]{0,63}` (ex.: `email.senha`). `identidade`: ASCII imprimível sem espaço, 1–128 (ex.: `conta-principal`). Sem normalização Unicode, portanto sem ambiguidade |
| Envelope | `vcp1.<idChave>.<iv>.<cifrado>.<tag>`, base64url **sem padding e canônico** (recodificar tem de dar o mesmo texto); 5 campos exatos; IV 12 bytes, tag 16 bytes, segredo até 4096 bytes, envelope até 6000 caracteres |
| Falhas | sempre fechadas, com `ErroCredencial` e código: `ENVELOPE_INVALIDO`, `FALHA_AUTENTICACAO` (chave errada, contexto errado e adulteração dão a **mesma** resposta), `CHAVE_INCOMPATIVEL` (outro `idChave`), `CONTEXTO_INVALIDO`, `CHAVE_INVALIDA`, `OPCAO_INVALIDA`, `ENTRADA_INVALIDA`, `LIMITE`, `PROTETOR_DESCARTADO`, `INTERNO`. Mensagens nunca trazem segredo, chave, envelope ou contexto |
| Sem fallback | não existe modo "sem criptografia", "tentar texto puro" nem opção para desligar a verificação |

O segredo vazio (`""`) é aceito no nível do formato (valor de fronteira), mas **quem integrar deve recusar credencial vazia**.

## O que NÃO faz (limites honestos)

- **Não guarda nem entrega a chave.** Quem fornece a chave define a segurança real (ver abaixo).
- **Não limpa a memória do V8.** Strings JavaScript são imutáveis e podem permanecer no heap, em swap, em dump de memória ou em
  log de depuração do processo. O módulo zera apenas as cópias em `Buffer` que ele mesmo cria (em `proteger`, a cópia do segredo; em `abrir`, os Buffers de
  `update`, `final` e da junção, no `finally`, **inclusive quando a autenticação falha** e o `update` já devolveu bytes não
  autenticados); a string devolvida/recebida não pode ser apagada. A decodificação usa `fatal: true` e `ignoreBOM: true`, para um
  U+FEFF inicial legítimo do segredo não ser descartado. `descartar()` só solta a
  referência à chave interna. Não há promessa de que o segredo "sumiu" da RAM.
- **Não protege contra código rodando como o mesmo usuário** nem contra quem já tem a chave (inclusive DPAPI no escopo do usuário).
- **Não esconde o tamanho** do segredo (o cifrado tem o mesmo comprimento) e o `idChave` é público por desenho.
- **Não impede reuso de um envelope antigo válido** (rollback): se a versão do segredo importar, ponha-a na `identidade`
  (ex.: `conta-principal#v3`) e controle a versão em outro lugar.
- **IV aleatório de 96 bits tem teto prático** (recomendação do NIST: no máximo ~2³² proteções por chave). Para credenciais isso
  é astronomicamente maior que o uso real, mas a chave deve ser trocada muito antes disso.
- **Não é escolha de produto**: quais credenciais proteger, onde guardar o envelope e como o Vigia as lê na partida não foram decididos.

## Onde a chave fica (separada do texto cifrado)

Regra central: **o envelope e a chave nunca ficam no mesmo arquivo, pasta, backup ou repositório.** Cifrar com uma chave
guardada ao lado do cifrado (por exemplo no mesmo `.env`, na mesma pasta `dados/`, no mesmo backup ou no Git) não protege nada.

- Backup/cópia do envelope **sem** a chave = inútil para quem o obtém (é o objetivo). Backup da chave **sem** os envelopes = inútil também.
  Os dois backups devem ter destinos e controles de acesso diferentes.
- A chave **não** vai para `.env`, código, `package.json`, log, variável de ambiente permanente, link de acesso nem para o repositório.
- A chave só existe em memória do processo durante o uso e é obtida de um **provedor de chave** (abaixo).

### Interface do provedor de chave (somente desenho; não implementada)

```js
// Contrato esperado (a definir na integração):
// provedor.obterChave(idChave) -> Promise<Buffer(32)>   // falha fechada se não houver/estiver ilegível
// provedor.idChaveAtual()      -> string                // rótulo usado ao proteger (rotação)
// provedor.idsAceitos()        -> string[]              // ids aceitos só para abrir (migração/rotação)
```
Requisitos: nunca devolver chave padrão nem de ambiente; nunca registrar a chave; lançar erro (não retornar vazio) quando a chave
não existe, está corrompida ou o acesso é negado. O Vigia deve **recusar iniciar o recurso** (e avisar a pessoa) em vez de
cair para texto puro.

## Plano de migração para DPAPI/ACL do Windows (SOMENTE PLANO — nada foi chamado, nada foi alterado)

Nenhuma chamada a DPAPI, `icacls`, PowerShell ou qualquer permissão foi feita neste trabalho. Tudo abaixo é proposta, que exige
**aprovação separada do dono**, com janela, ensaio e reversão.

1. **Inventário (sem abrir valores):** listar quais segredos existem e onde (e-mail, chave do Gemini, token do conector, sessão do
   WhatsApp, etc.), quem os lê e quando. A sessão do WhatsApp (`whatsapp-sessao/`) é formada por muitos arquivos geridos pelo Baileys:
   precisa de desenho próprio, não cabe neste envelope.
2. **Provedor DPAPI:** uma chave mestra aleatória de 32 bytes, protegida com DPAPI no escopo do **usuário do Windows** que roda o
   Vigia (por exemplo `ProtectedData.Protect` com escopo `CurrentUser`), gravada em arquivo **fora** de `dados/` e **fora** do
   backup dos envelopes. Implementação sem dependência nova, a revisar (o Node não tem DPAPI nativo; usar PowerShell exige
   subprocesso, o que também precisa de aprovação).
3. **ACL do Windows:** pasta/arquivos da chave e dos envelopes com acesso só para o usuário do Vigia (e administradores, se o dono quiser),
   herança desativada. Os comandos exatos (`icacls`) serão listados para o dono executar ou autorizar; não são rodados por este código.
4. **Ensaio sem produção:** repetir todo o fluxo com credenciais **fictícias**, em pasta de desenvolvimento, inclusive falhas.
5. **Migração em fases, com reversão:**
   a. Backup **cifrado e separado** do estado atual (o dono guarda), com teste de restauração.
   b. Gravar os envelopes ao lado dos valores antigos; ler **protegido primeiro**; o valor antigo só por uma janela curta e explícita
      (um recurso de migração com data de fim, **não** um fallback permanente).
   c. Conferir (abrir e comparar) e só então remover o valor em texto puro. Nota: apagar arquivo não garante limpeza em SSD/backups/histórico.
   d. **Rotacionar** as credenciais expostas durante o período anterior (trocar senha/chave nos provedores), pois o texto puro já esteve em disco.
6. **Reversão:** manter por um prazo o backup do passo (a) e um roteiro de volta (restaurar o valor antigo, desligar a leitura protegida).
7. **Aceite:** testes de contrato sem credenciais reais; revisão do diff; execução supervisionada pelo dono.

## Rotação e implicações de falha

- **Rotação da chave:** criar chave nova com `idChave` novo (`chave-2026b`), **abrir com o protetor antigo e re-proteger com o novo** (o teste
  `rotação` mostra o fluxo), validar, e só então descartar a chave antiga. Envelope de uma chave não abre com outra (`CHAVE_INCOMPATIVEL`).
  Rotacione também depois de suspeita de vazamento, troca de pessoa/máquina ou perto do teto de proteções por chave.
- **Perda da chave = perda dos segredos protegidos.** Não há recuperação por design. A recuperação é **reentrar as credenciais** (senha de e-mail, nova
  chave de API) e, no caso do WhatsApp, **escanear o QR de novo**. Por isso: backup da chave pelo dono, em local próprio, é parte do plano.
- **DPAPI do usuário** liga a chave a conta+máquina: reinstalar o Windows, mudar de usuário, redefinir a senha por fora ou restaurar em outro PC pode
  impedir a abertura. Planejar e testar o procedimento de recuperação antes de depender dele.
- **Corrupção ou adulteração** do envelope = falha fechada (`FALHA_AUTENTICACAO`/`ENVELOPE_INVALIDO`): o recurso fica indisponível e a pessoa é avisada;
  nunca se tenta texto puro nem outra chave "por garantia".
- **Chave comprometida:** trocar a chave **e** as credenciais protegidas (o atacante com a chave e um envelope antigo lê o segredo daquele momento).
- **Relógio, ordem e concorrência:** o módulo não tem estado; gravação atômica do arquivo de envelopes (arquivo temporário + renomear, com cópia) é
  responsabilidade da camada de integração.

## Pendências antes de qualquer integração

1. Decisão do dono sobre quais credenciais e onde (itens do inventário).
2. Provedor de chave (DPAPI/ACL) desenhado, ensaiado e aprovado; decisão sobre subprocesso do PowerShell.
3. Formato do arquivo de envelopes (metadados, versão do segredo na `identidade`, gravação atômica).
4. Política de rotação e de recuperação (quem guarda o backup da chave).
5. Testes de contrato do ponto de leitura (fakes) e do caminho de falha (recurso indisponível, aviso à pessoa, sem log de segredo).
6. Revisão de segurança independente do diff.
