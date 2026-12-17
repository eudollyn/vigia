<div align="center">

<img src="assets/vigia-logo.png" alt="Vigia" width="128" height="128">

# Vigia

### Seu assistente de voz para WhatsApp e e-mail, rodando no seu próprio PC

Ele lê cada mensagem assim que chega, resume com IA, avisa no Windows e **fala em voz alta**.<br>
Você responde **falando**, e nada sai sem a sua confirmação.<br>
**E ele se adapta à sua rotina:** liga só o que você usa e ganha comandos, avisos e automações para o seu trabalho.

<br>

[![Baixar o Vigia](https://img.shields.io/badge/⬇%20%20BAIXAR%20O%20VIGIA-.zip%20para%20Windows-2ea44f?style=for-the-badge&labelColor=1a1a2e)](https://github.com/eudollyn/vigia/archive/refs/heads/main.zip)

<br>

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?style=flat-square&logo=windows)
![Node](https://img.shields.io/badge/Node.js-22.13%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Gemini](https://img.shields.io/badge/IA-Google%20Gemini-8E75B2?style=flat-square&logo=googlegemini&logoColor=white)
![Licença](https://img.shields.io/badge/licen%C3%A7a-AGPL--3.0-blue?style=flat-square)
![Idioma](https://img.shields.io/badge/idioma-pt--BR-009c3b?style=flat-square)

</div>

---

## ✨ O que ele faz

| | Recurso | Como funciona |
|---|---|---|
| 💬 | **Lê o WhatsApp** | Conecta como "aparelho conectado" (QR code). Não aparece online e não marca nada como lido. |
| ✉️ | **Lê o e-mail** | IMAP com aviso instantâneo (IDLE). Newsletter e propaganda ficam em silêncio. |
| 🧠 | **Resume com IA** | Cada mensagem vira uma frase curta, com prioridade *urgente*, *normal* ou *baixa*. |
| 🔊 | **Fala em voz alta** | Vozes neurais grátis (Francisca, Thalita, Antonio), com a voz do Windows como reserva. |
| 🎧 | **Transcreve áudios** | Áudios do WhatsApp de até 5 minutos viram texto e resumo. |
| 🗣️ | **Responde por voz** | "Responda" → você dita → ele lê de volta → só envia com "enviar". |
| 📨 | **Envia por voz** | "Envia mensagem para o Thiago dizendo que chego às sete": acha o contato pelo **som do nome**. |
| ⏰ | **Lembretes** | "Me lembra às três de ligar pro cliente", "daqui a 20 minutos", "amanhã de manhã". |
| ☀️ | **Bom dia** | Saudação, data, previsão do tempo e quem ficou sem resposta no WhatsApp. |
| 🌙 | **"Até amanhã"** | Desliga o PC em 15 s (diga "cancela" para desfazer). |
| 💻 | **Página do Vigia** | Abre sozinha no navegador do PC: fala, ouve os comandos e mostra os avisos. Quer usar de outro aparelho (notebook, tablet)? Também dá. |
| 🎵 | **Modo música** | Aceita só comandos de música ("Vigia, próxima", "volta a música", "pausa a música", "continua", "aumenta", "abaixa") e o "cancelar", aumenta a voz e adapta o microfone ao som da música. Com o Leitor de música no notebook, mostra a faixa, a letra sincronizada e controla o volume. As letras sincronizadas vêm do LRCLIB e aceitam títulos com "Ao Vivo", "Remaster" ou "feat.". |
| 🔒 | **Contatos privados** | Para quem você escolher, ele diz só "Mensagem de Fulano", sem ler o conteúdo. |
| 💬 | **Dá recados** | *"Fala pra Ana responder logo"* → manda *"Responde logo."*; *"avisa o Bruno que eu vou atrasar"* → *"Vou atrasar."* (confirma antes). |
| ✏️ | **Edita antes de enviar** | Na confirmação: *"troca sete por oito"*, *"apaga a última frase"*, *"acrescenta beijos"*, *"dita de novo"*. Ou corrige digitando na caixa que aparece na página. |
| ↪️ | **Encaminha por voz** | *"Encaminha essa mensagem para a Bia"*: reenvia o original (texto, áudio, foto) com o selo **Encaminhada**, depois da sua confirmação. |
| 🔕 | **Respeita o "silenciar" do WhatsApp** | Conversa silenciada no celular aparece só na tela, sem voz. Quando o silêncio acaba (8 h, 1 semana), volta a avisar. |
| 📦 | **Respeita as arquivadas** | Conversas arquivadas no WhatsApp ficam em silêncio. Arquivou ou desarquivou no celular, ele atualiza na hora. |
| 🔤 | **Pronúncia certa** | Ensine como falar nomes difíceis (`Thalyta=Talíta`). Só a voz muda, a tela continua igual. |
| 💸 | **Econômico** | Grupos de baixa prioridade não gastam a cota da IA: só entram no resumo de hora em hora. |
| 🙊 | **Aviso curto** | Diz só *"Mensagem de Ana, no grupo X"*. O conteúdo só é lido quando você diz **"leia"**. |
| 🎙️ | **Áudio com a sua voz** | "Mande um áudio para a Ana": grava, limpa o ruído, corta o silêncio e envia como áudio de voz do WhatsApp. |
| 🔗 | **Links** | *"Ana mandou um link"* → diga **"abra o link"** e ele abre no navegador do PC (só endereços http/https). |
| ✋ | **"Cancelar" a qualquer hora** | Para na hora o que estiver falando, ouvindo ou gravando. Nada é enviado. |
| ⌨️ | **Atalho para calar** | **Page Down** (ou a combinação que você escolher, como Ctrl+Alt+End), em qualquer janela do PC, corta a fala na hora (no PC e na página do notebook), sem precisar falar nada. |
| 🔁 | **Nada se perde** | Recupera o que chegou com o PC desligado e avisa tudo de uma vez: *"Enquanto eu estava desligado, chegaram mensagens de…"*. |
| 💤 | **Liga o PC pelo notebook** | *Opcional, para quem também usa um notebook:* abriu a tampa com o PC desligado? Ele fala *"Ligando o PC"* e liga o PC pela rede (Wake-on-LAN). |
| 🧵 | **Sem metralhadora de avisos** | Mensagens picadas viram um aviso só. Depois de avisar alguém, espera 2 min (menos se você estiver conversando com a pessoa) e diz *"Ana mandou mais 6 mensagens"*. Quer silêncio? *"Silencia a Ana por duas horas"*. |
| 🔎 | **Pergunte às suas mensagens** | *"O que a Ana falou sobre o carro?"*, *"qual o valor que o Bruno passou?"*: procura no WhatsApp e no e-mail dos últimos 7 dias e responde falando. |
| 📌 | **"Me lembra disso"** | Logo depois de um aviso: *"me lembra disso às três"*. O lembrete guarda de quem era a mensagem e o que ela dizia. |
| ✍️ | **Pontua o que você dita** | "oi tudo bem chego às sete pode ser" vira *"Oi, tudo bem? Chego às sete, pode ser?"* antes de enviar. Também corrige "sem folhas" → *"100 folhas"* (cem/sem). |
| 🪄 | **Assistente de configuração** | Uma página no navegador explica, testa e configura tudo. Nada de editar arquivo. |
| 🗨️ | **Entende gírias** | Abreviações de chat (vc, blz, pfv, kkkk…) são lidas por extenso. |

---

## 🧩 Feito para se adaptar a você

O Vigia nasceu para a rotina de uma pessoa (atender clientes no WhatsApp, acompanhar e-mails e cotações de fornecedores), mas **não serve só para isso**. Pense nele como uma base: um assistente que já ouve, fala, lê suas mensagens e conversa com IA, pronto para fazer o que **você** precisa.

**Ligue só o que usa.** Cada recurso é opcional: quem não tem notebook ignora o "Ligar o PC", quem não usa ChatGPT ignora os conectores, quem só quer avisos de voz pode deixar o resto desligado. Tudo se ajusta no assistente de configuração ou em **⚙ Configurações**, sem programar.

**Ensine o seu jeito.** Apelidos e pronúncia de nomes, quem é privado, quais grupos são baixa prioridade, horário de silêncio, cidade do tempo, voz, atalhos e a memória do assistente (*"Vigia, guarda que o Bruno é meu sócio"*).

**Exemplos do que dá para montar em cima dele:**

| Rotina | O que o Vigia pode fazer |
|---|---|
| 🏪 Loja ou atendimento | Avisar pedidos e clientes esperando resposta, ditar respostas, cobrar quem sumiu |
| 🩺 Consultório ou estúdio | Ler confirmações de horário, lembrar retornos, responder agendamentos por voz |
| 🔧 Oficina ou serviços | Avisar orçamento aprovado, mandar *"seu carro está pronto"* sem largar a ferramenta |
| 🏠 Corretor | Analisar links de imóveis que chegam num grupo (já existe uma extensão de exemplo) |
| 📦 Compras e cotações | Acompanhar fornecedores e cobrar quem não respondeu antes do prazo (o exemplo da etapa 10) |
| 🎓 Estudo ou casa | Lembretes por voz, resumo dos áudios longos do grupo, música com letra e controle por voz |

**Para quem quer ir além (programando, ou pedindo a uma IA de código como o Claude Code):**
- **Novo comando de voz:** a frase entra em `src/rotas-voz.js` e a ação em `src/comandos.js`.
- **Nova ferramenta para o ChatGPT:** em `src/conector-gpt.js` (envio) ou nas ferramentas de consulta.
- **Novo aviso automático para um agente no ChatGPT:** os eventos ficam em `src/eventos-cotacao.js`; a cobrança diária (`src/cobranca-vale.js`) é um modelo de "avisar de manhã → você responde por voz → o agente age".
- **Nova integração:** cada parte é um módulo pequeno em `src/` (WhatsApp, e-mail, voz, página, memória), com testes em `test/`.

> 💡 As funções de cotação e de imóveis estão aqui como **exemplos reais** de adaptação. Se não forem para você, simplesmente não as ative.

---

## 🧭 Como funciona

```mermaid
flowchart LR
    W["💬 WhatsApp"] --> V
    E["✉️ E-mail IMAP"] --> V
    V["🔮 Vigia<br/>(Node.js no PC)"] --> G["🧠 Gemini<br/>resumo e transcrição"]
    G --> V
    V --> T["🔔 Notificação<br/>do Windows"]
    V --> N["💻 Página do Vigia (neste PC<br/>ou em outro aparelho)<br/>voz + microfone + comandos"]
    N -- "responda · envia mensagem · me lembra · até amanhã" --> V
    V -- "só depois do seu 'enviar'" --> W
```

---

## 🚀 Instalação em 3 passos

> **Precisa de:** Windows 10/11, conta Google (para a chave grátis do Gemini) e o WhatsApp no celular.

**1. Baixe e extraia**
Clique no botão verde **⬇ BAIXAR O VIGIA** lá em cima e extraia o `.zip` numa pasta, por exemplo `Documentos\Vigia`.

**2. Rode o instalador**
Dê dois cliques em **`INSTALAR.bat`**. Ele confere o **Node.js** e o **ffmpeg** (e oferece instalar o que faltar), instala as dependências e, no fim, **abre o assistente de configuração no navegador**.

**3. Siga o assistente** ✨
Uma página passo a passo explica como o Vigia funciona e configura tudo com você, sem editar arquivo nenhum. Veja abaixo.

Para mudar a configuração depois, rode o **`CONFIGURAR.bat`**. Para ligar o Vigia na mão, use o **`INICIAR.bat`**.

---

## ✅ Ativar tudo, passo a passo

Siga na ordem. Os passos 1 a 4 são o básico; do 5 em diante, ative só o que for usar. Tudo que é "no `.env`" também dá para mudar na página do Vigia em **⚙ Configurações** (reinicie o Vigia depois).

**1. Instalar e configurar o essencial**
1. Rode **`INSTALAR.bat`** (instala Node.js, ffmpeg e as dependências e abre o assistente).
2. No assistente, em ordem: **Inteligência** (cole a chave grátis do Gemini e clique em *Testar*), **WhatsApp** (escaneie o QR code pelo celular: *Aparelhos conectados → Conectar aparelho*), **E-mail** (opcional; Gmail e Outlook pedem *senha de app*), **Voz**, **Pessoas e grupos** e **Sua cidade**.
3. Em **Tudo pronto**, marque **Iniciar com o Windows** e clique em **Ligar o Vigia**.

**2. Ativar a página, o som e o microfone**
1. A página abre sozinha no navegador do PC. Se não abrir, dê dois cliques em **`GERAR-LINK-DA-PAGINA.bat`**.
2. Clique em **Ativar som e microfone** e permita o microfone. O rodapé deve mostrar "🎙️ Microfone".
3. Teste: diga *"Vigia, que horas são?"* ou aperte **Page Up** e fale.

**3. Atalhos de teclado (já vêm ligados)**
- **Page Up** (`ATALHO_CONVERSAR`): fala com o Vigia sem dizer "Vigia".
- **Page Down** (`ATALHO_CANCELAR`): cala a fala na hora, em qualquer janela.

**4. Transcrição e resumo de áudios**
1. Já funciona com a chave do Gemini. Recomendado: crie também uma chave grátis em [console.groq.com](https://console.groq.com) e coloque em `GROQ_API_KEY` no `.env` (transcreve mais rápido e poupa a cota do Gemini).
2. Pronto: áudios do WhatsApp viram texto, e áudios longos (a partir de 40 s, `AUDIOS_RESUMO_MIN_SEGUNDOS`) ganham um resumo com os pontos principais. Para resumir na mão os áudios de alguém num dia: `npm run resumir-audios -- "Nome" AAAA-MM-DD`.

**5. Assistente com memória** (*"Vigia, …"*)
- Já funciona com o Gemini. Para ter reserva quando a cota acabar, coloque também `GROQ_API_KEY`, `OPENROUTER_API_KEY` e/ou `NVIDIA_API_KEY` e ajuste a ordem em `IA_ORDEM`.
- Quer a memória num drive da nuvem? Ponha a pasta em `MEMORIA_PASTA`. Se o drive cair, o Vigia continua com a cópia do PC e não trava.

**6. Usar a página em outro aparelho (notebook, tablet)**
1. No `.env` (ou ⚙ Configurações → Página): `PAGINA_REDE=https`. Reinicie o Vigia.
2. Na página do PC: **⚙ Configurações → Acesso de outros aparelhos → Gerar link de uso único**.
3. Abra o link de rede (`https://IP-DO-PC:8766/entrar?t=…`) no Chrome do outro aparelho, na mesma rede, em até 60 min. Aceite o certificado (*Avançado → Continuar*).
4. Se o Windows do PC perguntar, permita o **Node.js** na rede privada.
5. Opcional: `SAIDA_VOZ=notebook` e `MICROFONE_ORIGEM=notebook` para a voz e o microfone ficarem no aparelho.

**7. Programas do notebook** (com a página aberta no notebook, em **⚙ Configurações → Acesso de outros aparelhos**)
- **Ligar o PC + atalho Vigia**: baixe, extraia e rode `instalar.bat` no notebook. Cria o atalho **Vigia** (abre a página com um link novo) e liga o PC ao abrir a tampa. No PC, ative o Wake-on-LAN (veja [Ligar o PC abrindo o notebook](#-ligar-o-pc-abrindo-o-notebook-opcional)).
- **Leitor de música**: baixe, extraia e rode `instalar.bat` no notebook. A página passa a mostrar a música que está tocando, a letra sincronizada e o volume. Ative o **🎵 Modo música** e diga *"Vigia, próxima"*, *"aumenta"*, *"abaixa"*.

**8. Conector do ChatGPT (enviar pelo ChatGPT)**
1. Crie a conta grátis no [ngrok](https://dashboard.ngrok.com) e pegue o *Authtoken* e o domínio fixo.
2. Rode **`CONECTAR-CHATGPT.bat`** e cole os dois. O endereço fica em `LINK-DO-CHATGPT.txt`.
3. No ChatGPT: **Configurações → Aplicativos/Conectores → Adicionar servidor MCP personalizado**, cole o endereço de **envio**, autenticação **Sem autenticação**.
4. Arquivos para anexar vão na pasta `arquivos-para-o-gpt`.

**9. Consulta pelo ChatGPT (WhatsApp e e-mail, só leitura)**
1. No `.env`: `GPT_WHATSAPP_LEITURA=1`. Reinicie o Vigia.
2. Adicione no ChatGPT um **segundo** conector com o endereço de **consulta** (`…/mcp-leitura?chave=…`, em `LINK-DO-CHATGPT.txt`).
3. Com o e-mail configurado no passo 1, o mesmo conector também consulta o e-mail (pastas, busca, leitura).

**10. Cotações e cobrança automática (exemplo de adaptação; para quem usa um agente de cotações no ChatGPT)**
1. Faça os passos 8 e 9. O agente assina os eventos do Vigia pelo conector de consulta (resposta de fornecedor chegou, cotação enviada, conferir prazos, cobrar).
2. Sempre que o Vigia ganhar eventos novos, no ChatGPT vá no conector de consulta e clique em **Atualizar**, para o agente enxergar.
3. Todo dia de manhã (ou assim que o PC liga), o Vigia pede ao agente os prazos das cotações e avisa por voz as que estão **sem resposta e perto de vencer** (`COBRANCA_DIAS_ANTES`, padrão 2 dias).
4. Diga **"cobra"**: o agente escreve a cobrança e envia pelo Vigia, e confirma quando enviou. Também dá para pedir na hora: *"Vigia, cobra o evento 300123"*, *"quem não respondeu o evento 300123?"*.

**Conferir se está tudo ligado**
Na página, o painel **⚙ Configurações → Saúde do Vigia** mostra WhatsApp, e-mail, IA, voz, memória e conector. Para testar sem esperar mensagem: `npm run teste-aviso`.

---

## 🪄 Assistente de configuração

<div align="center">

<img src="docs/assistente-inicio.jpg" alt="Tela inicial do assistente de configuração do Vigia" width="820">
</div>

| Passo | O que você faz ali |
|---|---|
| **Como funciona** | Clica em cada etapa (mensagem → Vigia → IA → voz) e assiste a uma **simulação com som**: chega a mensagem da Ana, o Vigia avisa, você diz "leia" e "responda", e a resposta aparece no WhatsApp. |
| **Inteligência** | Abre o Google AI Studio, cola a chave e clica em **Testar a chave**: ele diz na hora se a chave funciona, é inválida ou se a cota acabou. |
| **WhatsApp** | O **QR code aparece na própria página**. Escaneia pelo celular e pronto. |
| **E-mail** | Escolhe o provedor (Gmail, Outlook, Yahoo, iCloud, Locaweb, Hostinger, Zoho…): o servidor é preenchido sozinho, com a dica de **senha de app** quando precisa. **Testar a conexão** mostra quantos e-mails tem na caixa ou o que deu errado. |
| **Voz** | **Ouve** a Francisca, a Thalita e o Antonio antes de escolher, digita como quer ser chamado e ouve a saudação. Escolhe entre "só diz de quem é" ou "já lê tudo", e o horário de silêncio. |
| **Pessoas e grupos** | Contatos privados, grupos de baixa prioridade e pronúncia de nomes, como etiquetas. Dá para **ouvir** como um nome vai ser falado. |
| **Sua cidade** | Procura a cidade, vê a previsão de hoje e ouve como o Vigia vai falar o tempo. |
| **Página do Vigia** | Escolhe onde usar: **neste PC** (abre sozinha, nada a configurar) ou **em outro aparelho** da rede, com o passo a passo do Chrome e botões de copiar. |
| **Comandos de voz** | Lista com busca e filtros (mensagens, áudios, links, dia a dia, controle). |
| **Tudo pronto** | Confere o que está configurado e o que falta, liga "iniciar com o Windows" e liga o Vigia. |

<div align="center">

<img src="docs/assistente-simulacao.jpg" alt="Simulação de uma mensagem no assistente" width="820">
</div>

> 🔐 O assistente só abre neste PC (endereço `127.0.0.1`), com uma chave nova a cada vez. As senhas ficam só no seu `.env` e nunca aparecem de volta na página.

---

## 💻 A página do Vigia

É onde o Vigia **fala com você, ouve os comandos de voz e mostra os avisos**. Ela abre no navegador e funciona de dois jeitos:

**Neste PC (padrão)**
Não precisa fazer nada: quando o Vigia liga, a página abre sozinha no navegador (`ABRIR_PAGINA=1`). Clique em **Ativar som e microfone** e permita o microfone. Use o **Chrome** ou o **Edge**. Se fechar sem querer, dê dois cliques em **GERAR-LINK-DA-PAGINA.bat**: ele cria um link novo de uso único (também gravado em `dados/LINK-DA-PAGINA.txt`). O link vira uma sessão salva no navegador (30 dias) e a chave nunca aparece no endereço.

<details>
<summary><b>Em outro aparelho (notebook, tablet) — opcional</b></summary>

Útil quando o PC fica longe ou não tem caixa de som. Por segurança, a página só responde ao próprio PC até você ligar o acesso pela rede.

1. Na página do PC, abra **⚙ Configurações → Página** e escolha `PAGINA_REDE = https` (outros aparelhos com criptografia e certificado próprio). Reinicie o Vigia. Ou, na configuração, escolha "Em outro aparelho" (`ABRIR_PAGINA=0`).
2. Em **⚙ Configurações → Acesso de outros aparelhos**, clique em **Gerar link de uso único** e abra o link de rede (algo como `https://192.168.0.10:8766/entrar?t=…`) no Chrome do outro aparelho, na mesma rede. Ele vale por 60 minutos e uma vez só; gerar outro cancela o anterior.
3. Na primeira vez o Chrome avisa do certificado próprio: **Avançado → Continuar**. Com HTTPS o microfone funciona sem nenhuma flag do Chrome.
4. Se o Windows do PC perguntar, permita o **Node.js** na rede privada.

Erros de chave são limitados (espera progressiva) e ficam no log sem a chave.
</details>

A página tem céu animado, uma esfera que reage à voz, cartões com os últimos avisos, os botões **Responder**, **🎵 Modo música** e **🌙 Até amanhã** (segure para confirmar).

---

## 🗣️ Comandos de voz

> Comece com **"Vigia, …"** (ou aperte **Page Up**): assim conversa de fundo não vira comando. Sem "Vigia" valem só os curtos e seguros: "cancelar", "leia", "repete", "responda" (frase curta, logo depois de um aviso), "até amanhã" e "manda a segunda".

| Diga | O que acontece |
|---|---|
| **"Responda"** | Responde a última mensagem do WhatsApp (dos últimos 15 min). |
| **"Responda: chego às sete"** | Já dita a resposta junto. |
| **"Envia mensagem para o Thiago"** | Pergunta *"Qual mensagem?"*, lê de volta e espera o "enviar". |
| **"Envia mensagem para o Thiago dizendo que…"** | Vai direto para a confirmação. |
| **"Me lembra às três de…"** | Cria um lembrete. Também aceita *"daqui a 20 minutos"* e *"amanhã de manhã"*. |
| **"Leia"** | Lê a última mensagem avisada. |
| **"Leia a última mensagem da Ana"** | Lê a última mensagem daquela pessoa (ou grupo), mesmo de horas atrás. |
| **"Ouça o áudio"** / **"Ouça o último áudio da Ana"** | Toca o áudio original da pessoa. |
| **"Responda a Ana"** / **"Responda a Ana com áudio"** | Responde por texto ditado ou gravando a sua voz. |
| **"Mande um áudio para a Ana"** | Grava e envia um áudio de voz. Termina sozinho depois de 3 s de silêncio. |
| **"Abra o link"** / **"Abra o link que a Ana mandou"** | Abre o link no navegador do PC. |
| **"O que a Ana falou sobre o carro?"** / **"Procura nas mensagens o endereço da festa"** | Procura nas mensagens dos últimos 7 dias e responde falando (quem falou e quando). |
| **"Me lembra disso às três"** / **"…daqui a meia hora"** | Lembrete com a última mensagem avisada: de quem era e o que dizia. |
| **"Fala pra Ana responder logo"** / **"Avisa o Bruno que eu vou atrasar"** | Transforma o recado em mensagem direta ("Responde logo.", "Vou atrasar.") e confirma antes de enviar. |
| **"Encaminha essa mensagem para a Bia"** / **"…a última mensagem do Bruno para a Bia"** | Encaminha o original com o selo "Encaminhada" (pergunta antes). |
| **"Que horas são?"** | Diz a hora e a data. |
| **"Vai chover hoje?"** / **"Como está o tempo?"** | Temperatura de agora e previsão do dia. |
| **"Lê meus e-mails de hoje"** | Resumo dos e-mails de pessoas que chegaram hoje (sem propaganda). |
| **"Leia o e-mail"** / **"Leia o e-mail da Ana"** | Lê o último e-mail (ou o último daquela pessoa), a qualquer momento. **"Leia o e-mail inteiro"** lê o texto todo, sem assinatura e sem a conversa citada. **"Quem mandou o último e-mail?"** diz só de quem é. |
| **"Silencia a Ana"** / **"…por duas horas"** / **"…o dia todo"** | Mensagens dela só na tela, sem voz (padrão: 1 hora). |
| **"Volta a avisar a Ana"** | Tira o silêncio e diz quantas mensagens chegaram. |
| **"Repete"** | Fala de novo a última coisa que disse. |
| **"Até amanhã"** | Despede-se e desliga o PC em 15 s. |
| **"Cancelar"** | Em qualquer momento e em qualquer frase: para tudo o que está em andamento (e desfaz o "até amanhã"). |
| **"Enviar"** / **"Pode mandar"** / **"Sim"** | Confirma o envio. |
| **"Troca X por Y"** / **"Apaga X"** / **"Acrescenta X"** / **"Dita de novo"** | Edita a mensagem antes de enviar (na confirmação). Também dá para editar digitando na página. |

### 🧠 Assistente com memória (comece com "Vigia, …" ou aperte **Page Up**)

| Diga | O que acontece |
|---|---|
| **"Vigia, o que a Ana falou hoje?"** → **"E ela falou do jantar?"** | Conversa contínua (lembra do assunto por 15 min), com a hora real de cada mensagem e os áudios transcritos. |
| **"Vigia, me sugere uma resposta pra Ana"** → **"manda a segunda"** | 3 opções curtas no seu jeito de escrever (aprende com o que você manda); a escolhida passa pela conferência de sempre. |
| **"Vigia, pesquisa sobre…"** / **"quanto ficou o jogo de ontem?"** | Pesquisa na internet (Gemini com Google; Groq com busca na web). |
| **"Vigia, anota que…"** / **"esquece que…"** | Guarda ou apaga fatos na memória (nunca guarda senha, chave ou cartão). À noite (`APRENDER_HORA`) ele aprende sozinho os fatos duradouros do dia. |
| **"Quando eu falar Gisela é a Gisele"** | Ensina um nome que o reconhecimento de voz erra (vale para todos os comandos). |
| **"Me lembra toda segunda às 9 da reunião"** / **"quais lembretes eu tenho?"** / **"apaga o lembrete do cliente"** / **"adia 10 minutos"** | Lembretes que repetem (todo dia, dia útil, semana, mês), listar, apagar e adiar. |
| **"Vigia, quais cotações estão pendentes?"** / **"cobra o evento 300123"** | Cotações enviadas pelo conector do ChatGPT: quem respondeu e quem não; a cobrança pelo WhatsApp passa pela conferência. |

A IA pode ser o Gemini, o Groq, o OpenRouter ou o Nemotron da NVIDIA (chaves grátis, nas ⚙️ Configurações da página); se uma falha ou estoura a cota, o Vigia tenta a próxima. As ⚙️ Configurações também mostram a **saúde do Vigia** (IAs, WhatsApp, memória, problemas das últimas horas) e os contatos com **prioridade**.

> ⌨️ **Atalho de teclado:** **Page Down** faz o mesmo que dizer "cancelar", em qualquer janela do PC e sem responder "Cancelado.": para a fala no PC e na página do notebook e descarta o que estava na fila (avisos novos continuam chegando). Bom para cortar o aviso falado de um envio feito pelo ChatGPT. Troque com `ATALHO_CANCELAR` no `.env` (`0` desliga). Sozinhas valem só teclas pouco usadas (`PageDown`, `Pause`, `F9`…); as outras precisam de Ctrl/Alt/Shift/Win, e combinações com Esc não funcionam (o Windows usa Ctrl+Esc para o menu Iniciar). Se outro programa já usa a combinação, o `dados/vigia.log` avisa. Ctrl+Alt+Espaço, por exemplo, costuma já estar ocupado por outros apps. Não instala nada: um PowerShell escondido (`scripts/atalho-cancelar.ps1`) registra a tecla e fecha junto com o Vigia.

> 🛡️ **Segurança contra disparo acidental:** "até amanhã" só vale como a **frase inteira** e "responda" sozinho só como **frase curta**. "Vamos conversar até amanhã" ou "tchau, até amanhã, pessoal" de uma visita não desligam nada.

---

## 💤 Ligar o PC abrindo o notebook (opcional)

Com o PC desligado, o Vigia também está desligado. Por isso quem liga o PC é um programinha que fica no **notebook**:
ao desbloquear ou abrir a tampa, se o PC não responder, ele fala *"Ligando o PC"* (com a mesma voz do Vigia) e manda o
**pacote mágico** de Wake-on-LAN. O PC liga, o Vigia inicia, a página do notebook reconecta e você ouve o bom dia.

1. No PC: placa de rede com **Wake on Magic Packet** e **Shutdown Wake-On-LAN** ativados (Gerenciador de Dispositivos → placa de rede → Avançado) e Wake-on-LAN ligado na BIOS. O "até amanhã" já faz o desligamento completo.
2. No notebook, com a página do Vigia aberta (veja acima), baixe em **⚙ Configurações → Acesso de outros aparelhos** o instalador **Ligar o PC + atalho Vigia**, já preenchido com os dados do seu PC. O atalho **Vigia** da área de trabalho abre a página sozinho, com um link de uso único novo.
3. Extraia e rode **instalar.bat** (não precisa ser administrador). Para remover: **desinstalar.bat**.

O registro fica em `%LOCALAPPDATA%\VigiaLigarPC\ligar-pc.log`.

---

## 🤖 Conector do ChatGPT (opcional)

Peça ao **ChatGPT** para enviar uma mensagem pelo seu WhatsApp ou e-mail, com arquivos anexados. Exemplo: você monta
uma cotação com o ChatGPT e diz *"solicite a cotação via WhatsApp para (11) 9xxxx-xxxx com a ficha técnica"*.
O Vigia envia **na hora** (você já leu o texto no ChatGPT) e **avisa por voz** que enviou.

1. Crie uma conta grátis em [ngrok.com](https://dashboard.ngrok.com). Copie o **Authtoken** e o seu **domínio fixo** (menu *Domains*).
2. Dê dois cliques em **CONECTAR-CHATGPT.bat** e cole os dois. Ele liga o conector, reinicia o Vigia e mostra o endereço
   (também fica em `LINK-DO-CHATGPT.txt`).
3. No ChatGPT: **chatgpt.com/plugins → Adicionar servidor MCP personalizado**, cole o endereço, autenticação **Sem autenticação**.
4. Coloque os arquivos que podem ser anexados (PDF, imagens, Word, Excel; até 15 MB) na pasta **`arquivos-para-o-gpt`**.

| Ferramenta | O que faz |
|---|---|
| `listar_arquivos` | Mostra os arquivos da pasta |
| `pesquisar_contatos` | Procura contatos e grupos salvos pelo nome |
| `enviar_whatsapp` | Envia texto + arquivos para um número (com DDD) ou contato salvo |
| `enviar_email` | Envia e-mail com anexos pelo SMTP do seu provedor e guarda uma cópia em **Enviados** |

> 🔑 O endereço tem um **código secreto**: quem tiver o link consegue enviar pelo seu WhatsApp e e-mail. Não compartilhe.
> Sem o código, o Vigia responde "não encontrado". Limite de 30 envios por hora.

### 🔎 Consulta do WhatsApp pelo ChatGPT (somente leitura, opcional)

Com `GPT_WHATSAPP_LEITURA=1` no `.env`, o Vigia guarda **todas** as mensagens do WhatsApp num banco local
(`dados/whatsapp-mensagens.db`, SQLite embutido no Node, fora do Git) e abre um **segundo endereço**, separado, só de consulta:
`…/mcp-leitura?chave=…` (fica em `LINK-DO-CHATGPT.txt`). Adicione-o no ChatGPT como outro servidor MCP (Sem autenticação; a chave
do endereço é a senha). A chave de envio não funciona nesse endereço, e a de consulta não envia nada.

O banco guarda mensagens **enviadas e recebidas**, conversas individuais e **grupos**, **arquivadas**, respostas/citações,
encaminhadas, editadas e apagadas (ficam marcadas, nunca somem), anexos (PDF, imagem, áudio, documento) e horários em
**America/Sao_Paulo**. Nunca apaga, não duplica, continua depois de reiniciar e reconecta sozinho. Na primeira vez, migra o
cache antigo (`recebidas.json`, últimas 30 por conversa) e o histórico de avisos (`historico.jsonl`, marcado como `aviso_legado`).

| Ferramenta | O que faz |
|---|---|
| `consultar_mensagens_whatsapp` | Consulta com filtros opcionais: contato (nome parcial, sem acento), telefone (qualquer formato), palavra-chave, `data_inicial`/`data_final`, direção, tipo, grupos, arquivadas, limite, ordem e cursor |
| `buscar_mensagens_whatsapp` | Busca por palavra-chave (também no nome dos arquivos), com os mesmos filtros |
| `consultar_historico_conversa` | A conversa com um contato ou grupo, em ordem de leitura, paginada |
| `listar_conversas_whatsapp` | Conversas com última mensagem, arquivada, não lidas (quando o WhatsApp informa) e mensagens no banco |
| `listar_contatos_whatsapp` / `listar_grupos_whatsapp` | Contatos e grupos conhecidos |
| `consultar_anexos_whatsapp` / `obter_anexo_whatsapp` | Lista anexos e baixa o arquivo (imagem, PDF, áudio) |
| `sincronizar_historico_whatsapp` | Pede ao celular mensagens **mais antigas** de uma conversa (sem garantia: depende do celular online) |
| `verificar_status_whatsapp` | Conexão, cobertura real do banco e limitações |

Toda resposta traz `situacao` (`ok`, `sem_mensagens`, `nao_sincronizado`, `contato_nao_encontrado`, `historico_incompleto`,
`falha_conexao`), `total`, `has_more`, `cursor`, `historico_incompleto` e a `cobertura` (mensagem mais antiga guardada, desde quando
grava, origem dos dados). O Vigia **não promete** histórico que o WhatsApp não entregou. As consultas não enviam mensagens e não
marcam nada como lido. O log registra só contagens, nunca o conteúdo das mensagens.

---

## ⚙️ Configuração (`.env`)

| Variável | Para quê | Exemplo |
|---|---|---|
| `GEMINI_API_KEY` | Resumo, transcrição e lembretes | `AIza…` |
| `EMAIL_USUARIO` / `EMAIL_SENHA` / `IMAP_HOST` | Leitor de e-mail | `imap.gmail.com` |
| `WHATSAPP` | Liga ou desliga o WhatsApp | `1` |
| `VOZ_MICROSOFT` | Voz da assistente | `pt-BR-FranciscaNeural` |
| `SAUDACAO_NOME` | Como ela te chama | `Sr. João` |
| `SILENCIO` | Horário sem voz (só notificação) | `22-7` |
| `BAIXA_PRIORIDADE` | Grupos que só entram no resumo de hora em hora | `Promoções,Condomínio` |
| `AGRUPAR_SEGUNDOS` | Junta mensagens picadas até a pessoa parar de mandar | `3` |
| `PAUSA_MESMA_PESSOA_MIN` | Minutos sem falar da mesma pessoa depois de um aviso | `5` |
| `PRIVADOS` | Contatos cujo conteúdo não é lido em voz alta | `Mãe,Amor` |
| `APELIDOS` | O que o reconhecimento de voz entende no lugar de um nome ("amorzinho" em vez de "Ana") | `amorzinho=Ana` |
| `PRONUNCIA` | Como a voz fala certos nomes (só na fala) | `Thalyta=Talíta;Joao=João` |
| `ABRIR_PAGINA` | Abre a página do Vigia neste PC ao ligar (0 = você usa em outro aparelho) | `1` |
| `PAGINA_REDE` | Acesso de outros aparelhos: vazio = só este PC; `https` = rede com certificado próprio; `http` = rede sem criptografia (não recomendado) | `https` |
| `PAGINA_HTTPS_PORTA` / `PAGINA_SESSAO_DIAS` / `PAGINA_LINK_MINUTOS` | Porta do HTTPS, dias de sessão de cada aparelho e validade do link de uso único | `8766` / `30` / `60` |
| `COBRANCA_DIAS_ANTES` | Cotações sem resposta oferecidas para cobrança até N dias antes do prazo (exige o agente de cotações no ChatGPT) | `2` |
| `SAIDA_VOZ` | Onde a voz toca (`notebook` = na página, onde ela estiver) | `notebook` · `pc` · `ambos` |
| `ATALHO_CANCELAR` | Atalho de teclado que corta a fala (`0` = desligado) | `PageDown` · `Ctrl+Alt+End` |
| `MICROFONE_ORIGEM` | De onde vem a sua voz (`notebook` = microfone da página) | `notebook` · `pc` |
| `CLIMA_CIDADE` / `CLIMA_LAT` / `CLIMA_LON` | Previsão do bom dia | `Recife` / `-8.05` / `-34.9` |
| `GPT` / `NGROK_TOKEN` / `NGROK_DOMINIO` | Conector do ChatGPT (o CONECTAR-CHATGPT.bat preenche) | `1` |
| `GPT_WHATSAPP_LEITURA` | Banco de mensagens + endereço separado de consulta do WhatsApp pelo ChatGPT | `1` |
| `SMTP_HOST` / `SMTP_PORTA` / `EMAIL_NOME` | Envio de e-mail pelo conector | `smtp.gmail.com` / `465` |

---

## 🔐 Privacidade e segurança

- **Suas senhas e chaves ficam só no `.env`**, que está no `.gitignore` e nunca é enviado.
- **Login do WhatsApp, contatos, histórico e o banco de mensagens** (`dados/whatsapp-mensagens.db` e anexos baixados em `dados/anexos-whatsapp/`) ficam em `dados/`, também fora do Git. Não compartilhe essa pasta.
- **Nada é enviado sem confirmação falada.** O Vigia não responde nem encaminha nada sozinho. A única exceção é o **conector do ChatGPT** (desligado de fábrica): ele envia o que você pediu no ChatGPT e avisa por voz.
- **O que vai para fora do seu PC:** o texto das mensagens e os áudios vão para o **Google Gemini** (resumo e transcrição). Os comandos de voz da página usam o **reconhecimento de voz do Chrome/Edge**, que também passa por servidores do Google (ou da Microsoft, no Edge). A previsão do tempo usa a **Open-Meteo** (só a cidade).
- A página do Vigia só abre com a **chave secreta** do link.

> ⚠️ **Aviso:** a conexão com o WhatsApp usa a biblioteca não oficial [Baileys](https://github.com/WhiskeySockets/Baileys), o mesmo protocolo do WhatsApp Web. Use com moderação e por sua conta e risco: o WhatsApp não aprova clientes não oficiais.

---

## 🛠️ Solução de problemas

<details>
<summary><b>Não aparece o QR code / o WhatsApp desconectou</b></summary>

Apague a pasta `dados/whatsapp-sessao` e rode o `INICIAR.bat` de novo para gerar outro QR.
</details>

<details>
<summary><b>E-mail: "usuário ou senha recusados"</b></summary>

Confira o domínio do e-mail e o `IMAP_HOST`. No Gmail, use uma **senha de app**. Senhas com `#` funcionam normalmente, desde que fiquem entre aspas: `EMAIL_SENHA="abc#123"`.
</details>

<details>
<summary><b>A voz parou / "cota excedida"</b></summary>

A voz padrão (Microsoft) é grátis e não tem cota. Se você trocou para `VOZ_MOTOR=google`, a cota grátis do Gemini TTS é pequena: volte para `microsoft`.
</details>

<details>
<summary><b>"Gemini 429: You exceeded your current quota"</b></summary>

A cota grátis do dia acabou. O Vigia continua funcionando com o **resumo simples** (o começo da mensagem) e volta sozinho quando a cota renova. Para gastar menos, coloque os grupos barulhentos (promoções, por exemplo) em `BAIXA_PRIORIDADE`: eles não usam a IA.
</details>

<details>
<summary><b>Uma conversa arquivada ainda avisa</b></summary>

A lista de arquivadas é lida a cada vez que o Vigia conecta (o log mostra *"N conversas arquivadas"*). Reinicie o Vigia; arquivamentos feitos com ele ligado valem na hora.
</details>

<details>
<summary><b>A página do Vigia não abre</b></summary>

Neste PC: rode **GERAR-LINK-DA-PAGINA.bat** e abra o link. "Link inválido" = o link já foi usado (é de uso único): gere outro. Em outro aparelho: `PAGINA_REDE` precisa estar ligado, ele precisa estar na mesma rede do PC, e o **Node.js** precisa estar liberado no Firewall do Windows (rede privada).
</details>

<details>
<summary><b>O microfone da página não funciona</b></summary>

Neste PC: permita o microfone quando o navegador perguntar (cadeado ao lado do endereço → Microfone → Permitir). Em outro aparelho: use o endereço **https** (`PAGINA_REDE=https`) e aceite o certificado uma vez; em http comum o Chrome bloqueia o microfone. A página precisa mostrar "🎙️ Microfone".
</details>

<details>
<summary><b>Testar sem esperar mensagem</b></summary>

```bash
npm run teste-aviso        # notificação + voz de exemplo
npm run teste-microfone    # grava uma frase e mostra o que entendeu
```
</details>

---

## 📁 Estrutura

```
vigia/
├── INSTALAR.bat            # instalador guiado
├── INICIAR.bat             # liga o Vigia
├── CONFIGURAR.bat          # abre o assistente de configuração no navegador
├── CONECTAR-CHATGPT.bat    # liga o conector do ChatGPT (token do ngrok)
├── docs/                   # imagens do README
├── .env.example            # modelo de configuração
├── scripts/                # notificação, voz, inicialização com o Windows
├── notebook/               # "Ligar o PC" (Wake-on-LAN) que roda no notebook
└── src/
    ├── index.js            # ponto de entrada
    ├── whatsapp.js         # leitura, áudios, busca de contatos por som
    ├── whatsapp-banco.js   # banco permanente de mensagens (SQLite embutido no Node)
    ├── ferramentas-whatsapp.js # ferramentas MCP de consulta (somente leitura)
    ├── email.js            # IMAP com IDLE
    ├── enviar-email.js     # SMTP com anexos + cópia em Enviados (conector do ChatGPT)
    ├── conector-gpt.js     # servidor MCP para o ChatGPT (túnel ngrok)
    ├── resumo.js           # resumo e prioridade (Gemini / Claude / simples)
    ├── avisos.js           # notificação, fila de voz, privacidade
    ├── conversa.js         # responder e enviar por voz, com confirmação
    ├── comandos.js         # comandos de voz, lembretes, bom dia
    ├── girias.js           # abreviações e gírias lidas por extenso
    ├── ligar-pc.js         # monta o instalador do "Ligar o PC" para o notebook
    ├── recado.js           # "fala pra Ana…" → mensagem direta
    ├── historico.js        # perguntas sobre as mensagens dos últimos dias
    ├── pontuar.js          # pontuação do texto ditado (vírgula, ponto, interrogação)
    ├── configurar.js       # servidor do assistente de configuração (só 127.0.0.1)
    ├── configurar.html     # a página do assistente
    ├── lembretes.js        # lembretes por voz
    ├── pendencias.js       # conversas sem resposta
    ├── clima.js            # previsão do tempo
    ├── alto-falante.js     # servidor da página do Vigia
    ├── atalho.js           # atalho de teclado que corta a fala (PageDown)
    └── pagina.html         # a página animada (neste PC ou em outro aparelho)
```

---

## 📜 Licença

O Vigia é **software livre** sob a licença **[GNU AGPL-3.0](LICENSE)** (ou versão posterior).
Copyright © 2026 [eudollyn](https://github.com/eudollyn).

**Em resumo, você pode:**
- ✅ usar o Vigia de graça, para você ou na sua empresa;
- ✅ estudar o código, modificar e adaptar como quiser;
- ✅ compartilhar cópias, com ou sem as suas modificações.

**Desde que:**
- 📌 **mantenha o crédito** ao autor original e a mesma licença: o rodapé *"Vigia · software livre AGPL-3.0 · github.com/eudollyn/vigia"* precisa continuar visível na tela (termo adicional da seção 7b, no arquivo [NOTICE](NOTICE));
- 📌 se **distribuir** uma versão modificada, ou **oferecer como serviço** pela internet, **publique o código-fonte completo** dela, também sob a AGPL-3.0.

**O que isso impede:** pegar o Vigia, fechar o código e vender (ou oferecer como serviço) como se fosse um produto próprio.

💼 Quer usar o Vigia num produto **sem abrir o código**? Fale com o autor para uma **licença comercial**.

> O texto acima é um resumo para facilitar. Vale o texto completo da licença no arquivo [LICENSE](LICENSE).
> Versões publicadas antes de 25/11/2026 foram distribuídas sob a licença MIT.

---

<div align="center">

<img src="assets/vigia-logo.png" alt="Vigia" width="48" height="48">

Feito com ☕ no Brasil · Licença [AGPL-3.0](LICENSE)

**Se o Vigia te ajudou, deixe uma ⭐ no repositório!**

</div>

## Fase 1: fundacoes de confiabilidade

- Normalizacao de telefones internacionais e retentativa limitada do tunel ngrok na partida.
- Regras de cotacao e cobranca extraidas em modulos puros, preservando os fluxos existentes.
- Prototipos isolados e testes de backup SQLite, protecao de credenciais, aprovacao exata, watchdog e integridade de dependencias. Esses prototipos nao estao ativos automaticamente.
- A auditoria de dependencias e offline; nao atesta ausencia de CVEs. Backup de dados reais, armazenamento seguro real, aprovacao autenticada e recuperacao apos a partida exigem integracao e validacao posteriores.

Consulte os guias em docs/ e execute npm test para validar o codigo.