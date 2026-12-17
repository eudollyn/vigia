# Separação das regras AMS da infraestrutura (somente DEV)

Escopo: refator **sem mudança de comportamento**, **apenas na cópia dev** (`phase1-dev`). Nada foi
promovido à produção. Eventos, rotinas agendadas, envios, autorização ("cobra"), textos falados, nomes,
tempos, confirmação, transportes e automações (inclusive Consulta de imovel), ponte de imóveis, WhatsApp e e-mail não
foram tocados. Nenhum dado real foi lido; as fixtures são fictícias (fornecedor "Zenite Ficticio Ltda",
eventos inventados `3510xx`).

## O que existe agora

`src/regras-ams.js` — módulo **puro** (sem imports; sem fs, config, processo, ambiente, rede; sem
`Date.now()`/`new Date()` implícitos), com o crédito AGPL-3.0-or-later / VGA-EUD-2026 dos originais.

| Função pura | Papel nos wrappers |
|---|---|
| `situacaoDe(dados, {agora, dias=15})` | corpo de `situacao()` (dados e `agora` injetados) |
| `ehPendente(x, agora, minHoras=0)` | predicado **por item** de `pendentes()` |
| `pendentesDe(lista, agora, minHoras)` | versão com **um** `agora` fixo (snapshot), para uso/teste puro |
| `prepararFalaCobranca(fala)` + `selecionarParaCobrar(preparo, pendentes)` | os dois passos de `paraCobrar()` (`paraCobrarDe` = composição) |
| `anexarPrazo`, `dentroDoPrazo`, `cobradoRecentemente(x, agora)`, `completarVencendo`, `compararVencendo` | etapas de `vencendo()` |
| `vencendoDe({lista, prazos, hoje, agora, diasAntes})` | composição das etapas com um `agora` fixo |
| `diasAte(prazo, hoje)`, `hojeSPDe(d)`, `horaSPDe(d)`, `normalizarDiasAntes(valor)` | data/hora de São Paulo e `COBRANCA_DIAS_ANTES` |
| `emailDe`, `digitos`, `fimFone`, constantes | auxiliares idênticas |

**Relógio nos predicados:** `agora` pode ser número **ou função**; a função só é chamada onde o código
original chamava `Date.now()` (`ehPendente`: só se `!respondida`; `cobradoRecentemente`: só se há
`pedidaEm`). Assim os wrappers continuam amostrando o relógio **por item**, sem snapshot.

**Exigência de instante (correção da revisão):** `hojeSPDe(d)`/`horaSPDe(d)` agora **rejeitam** `undefined`
(que faria o Intl usar o relógio real), `null`, `NaN`, infinitos, strings, objetos, BigInt e funções
(`TypeError`), e `Date` inválida (`RangeError`). Só aceitam `Date` válida ou número finito.

## Delegação nos wrappers (integração SOMENTE DEV)

- `src/cotacoes-voz.js`: `situacao` lê o registro (`ler()`) e **só depois** amostra `Date.now()` ao chamar
  `situacaoDe`; `pendentes` = `situacao().filter` com `ehPendente(x, () => Date.now(), minHoras)` (relógio por
  item, só para sem resposta); `paraCobrar` faz `prepararFalaCobranca(fala)` **antes** de `pendentes(0)` e depois
  `selecionarParaCobrar`. `contextoCotacoes`, `fraseCobranca`, `textoCobranca`, `quando`, `idade` (textos) e
  `ler` (leitura do registro) ficam como estavam. Removidos apenas `emailDe/digitos/fimFone` locais (agora usados só no módulo puro).
- `src/cobranca-vale.js`: `hojeSP`, `horaSP`, `diasAte` delegam a `hojeSPDe`, `horaSPDe`, `diasAte` mantendo os
  **defaults** `new Date()`/`hojeSP()` no wrapper; `DIAS_ANTES = normalizarDiasAntes(process.env.COBRANCA_DIAS_ANTES)`
  (a leitura do ambiente continua no wrapper); `vencendo` mantém a mesma sequência `map → filter → filter → map → sort`
  usando as etapas puras, com `() => Date.now()` por item. **Não mudaram:** `semResposta`, `fraseAviso`, `autorizar`,
  `avisar`, `ciclo`, `iniciarCobrancaVale`, horários (6/7/19 h, esperas), `OFERTA_MS`, eventos do Dot, `E.marcarCobrado`, logs e textos.
  Removidos os constantes locais `DIA`, `JA_COBRADO_MS` e `partesSP` (agora no módulo puro).
- `test/cobranca-vale.test.js`: única alteração = `'regras-ams.js'` na lista de arquivos copiados para a pasta temporária.
- **Outros testes que precisam do módulo na cópia:** nenhum encontrado. `test/assistente.test.js` copia `src/` inteiro
  (já inclui o novo arquivo). Não alterei nenhum outro teste. *Apontamento:* qualquer teste/instalação futura que copie
  `cotacoes-voz.js` ou `cobranca-vale.js` por lista fixa precisará incluir `regras-ams.js`.

## Testes (`test/regras-ams.test.js`, `test/cobranca-vale.test.js`) — não executados por quem escreveu

- Regras puras com relógio injetado: janela de dias, eventos de teste, data do envio, prioridade da correlação, contato por
  e-mail/WhatsApp, tolerância de 1 min, fallback por contato, `pendentes`, `paraCobrar`, `diasAte`, hora/data SP,
  `diasAntes`, `vencendo` (prazo, encerrado, 20 h, ordenação), formato e ordem das chaves, entradas congeladas (sem mutação).
- **Rejeições de instante:** `hojeSPDe`/`horaSPDe` com `undefined`, `null`, `NaN`, infinitos, string, objeto, BigInt, função
  (`TypeError`) e `Date` inválida (`RangeError`).
- **Predicados com relógio-função:** chamada somente quando o original chamava; etapas compostas = funções completas.
- **Equivalência dos wrappers** (cópia isolada, ambiente mínimo, dados fictícios): um **oráculo legado literal** (as regras
  como eram antes da extração) roda sobre os mesmos dados; wrapper e oráculo devem dar o mesmo JSON (inclusive ordem de
  chaves e itens) **e chamar `Date.now()` o mesmo número de vezes**, com relógio fixo e com relógio que avança a cada chamada
  (sensível à amostragem por item: com o relógio andando, um item cobrado há 19 h 50 min passa a ser oferecido). Também
  confere: `situacao`/`pendentes`/`paraCobrar` **leem o registro antes de amostrar o relógio**, e uma fala hostil
  (`toString` que lança) falha **antes de qualquer leitura**. Repetido para `COBRANCA_DIAS_ANTES` padrão, `1`, inválido e `99`.
- `test/cobranca-vale.test.js` (existente, fluxo completo com transporte falso) continua valendo como regressão do fluxo.

## Compatibilidade do relogio

A revisao preservou no wrapper a coercao antiga do Intl (incluindo null, string numerica, booleano, Date, e os tipos de erro), mantendo a regra pura estrita com instante explicito. O default new Date() continua apenas no wrapper. Testes de equivalencia incluem argumentos incomuns e Date invalida.

## Limites conhecidos (PRESERVADOS; política a revisar em fase posterior)

1. **Telefone pelos 8 últimos dígitos:** outro DDD/DDI com os mesmos 8 dígitos casa como o mesmo contato.
2. **Fallback por contato sem evento:** resposta do mesmo contato depois do envio conta mesmo citando **outro** evento (ou nenhum).
3. **Ordem das regras de correlação:** `id_envio` + evento; depois evento + contato (resposta até 1 min antes do envio); depois só contato; `find` devolve a primeira na ordem do registro.
4. **E-mail do contato:** primeiro endereço no texto; `endereco` tem precedência sobre `de`.
5. **Envios de teste:** evento `999999` ou nome contendo "teste" (inclusive "Testeira"); sem número de evento é ignorado.
6. **Data do envio:** `enviadoEm`, senão `data_hora`, senão 0 (fora da janela).
7. **`paraCobrar`:** só o primeiro `3xxxxx`; escolha por nome usa o **primeiro nome** do fornecedor como trecho: nomes curtos ("A") casam com qualquer fala ("cobra") e primeiro token vazio (espaço inicial) casa com tudo; sem casamento devolve todos do evento.
8. **`vencendo`:** `COBRANCA_DIAS_ANTES` inválido vira `NaN` e nada é oferecido; `pedidaEm` inválido não bloqueia a oferta e data futura bloqueia; desempate por `localeCompare` (depende do ICU; determinístico para números).
9. **Aliasing:** `cobranca` e `p` nos itens devolvidos são referências aos objetos de entrada (nada é alterado).
10. **Entradas malformadas:** `envios`/`cotacoes` `null` ou JSON `null` lançam `TypeError` como antes; não há validação nova.
11. **`pendentesDe`/`vencendoDe` (snapshot):** usam um único `agora`; os wrappers **não** usam essas versões (usam os predicados por item), então a amostragem original foi mantida. Quem usar a versão snapshot aceita diferença de milissegundos entre itens.

## Próximos riscos / passos

- A promoção à produção **não** foi feita nem autorizada: exige revisão do diff, suíte completa e janela própria.
- Duas fontes da regra deixaram de coexistir (os wrappers agora dependem de `regras-ams.js`): qualquer empacotamento por lista fixa precisa incluí-lo.
- O oráculo de teste é uma cópia do código antigo: se a regra for mudada de propósito numa fase posterior (política de telefone, fallback por contato), ele deve ser atualizado junto, com decisão explícita.
- `contextoCotacoes`/`fraseCobranca` (texto) ainda leem `Date.now()` e ficam fora do módulo puro por serem textos falados; podem ser separados depois sem alterar as regras.
- Revisar na fase de política: itens 1, 2, 5 e 7 (risco de falso "respondido" ou cobrança do fornecedor errado).
