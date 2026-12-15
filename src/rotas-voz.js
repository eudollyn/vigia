// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Comandos de voz num lugar só: a página do notebook (o servidor cola este arquivo dentro dela) e o atalho Page Up
// usam as MESMAS frases. Antes cada um tinha a sua cópia e um funcionava enquanto o outro não.
// Sem import/require: este arquivo também roda como script comum dentro da página (o servidor tira os "export").
export const CANCELAR = /\bcancel(a|ar|e|ou|em)\b/;
// comandos de voz do modo música (s = frase sem acento, minúscula, já sem o "Vigia")
// (mesmas frases do atalho Page Up, em musica.js)
export const MUS_INI='^\\W*(pode\\s+)?((a|o)\\s+)?((musica|faixa|cancao)\\s+)?';
export const MUS_FIM='(\\s+(pra|para|a|o|de|essa|esta|ai|logo|uma|musica|faixa|cancao|som|proxima|anterior|de novo|por favor|vigia))*\\W*$';
export const MUS_PROX=new RegExp(MUS_INI+'(passa|passar|pula|pular|avanca|avancar|troca|trocar|muda|mudar|proxima|seguinte|next)\\b'+MUS_FIM);
export const MUS_ANT=new RegExp(MUS_INI+'(volta|voltar|volte|anterior|retorna|retornar)\\b'+MUS_FIM);
export const MUS_PAUSA=new RegExp(MUS_INI+'(pausa|pause|pausar|para|parar)\\b'+MUS_FIM);
export const MUS_TOCA=new RegExp(MUS_INI+'(continua|continuar|despausa|despausar|toca|tocar|solta|soltar|play)\\b'+MUS_FIM);
// volume: "aumenta a música", "sobe o volume", "abaixa o som um pouco", "Vigia, mais alto"
export const MUS_VOL_FIM='(\\s+(pra|para|a|o|de|essa|esta|ai|mais|um|uma|pouco|pouquinho|bastante|musica|faixa|cancao|som|volume|alto|baixo|por favor|vigia))*\\W*$';
export const MUS_MAIS=new RegExp('^\\W*(pode\\s+)?(aumenta|aumente|aumentar|sobe|suba|subir|mais alto|mais volume)\\b'+MUS_VOL_FIM);
export const MUS_MENOS=new RegExp('^\\W*(pode\\s+)?(abaixa|abaixe|abaixar|baixa|baixe|baixar|diminui|diminua|diminuir|mais baixo|menos volume)\\b'+MUS_VOL_FIM);
export function comandoMusicaVoz(s, chamou){
  if(!chamou && !/\b(musica|faixa|cancao|volume)\b/.test(s)) return null;
  if(MUS_PROX.test(s)) return 'proxima';
  if(MUS_ANT.test(s)) return 'anterior';
  if(MUS_PAUSA.test(s)) return 'pausar';
  if(MUS_TOCA.test(s)) return 'tocar';
  if(MUS_MAIS.test(s)) return 'aumentar';
  if(MUS_MENOS.test(s)) return 'abaixar';
  return null;
}

// sem "Vigia" valem só os curtos e seguros (conversa de fundo virava comando)
export const SEM_VIGIA = ['cancela', 'leia', 'repete', 'responda', 'ate-amanha', 'usar-sugestao'];
/** s = frase minúscula, sem acento e sem o "Vigia" do começo → nome do comando, ou null */
export function classificarFala(s, { chamou = false } = {}) {
  let c = null;
  // "até amanhã" e "cancela" só valem como frase curta (até 4 palavras), nunca no meio de uma conversa
  const curta = s.split(/\s+/).filter(Boolean).length <= 4;
    // lembretes: "quais lembretes eu tenho?", "apaga/cancela o lembrete do cliente", "adia 10 minutos" (antes do "cancelar" geral)
    if(/^\W*(quais|que|meus|lista|liste|tenho)\b.{0,25}\blembretes?\b|^\W*(apaga|apague|apagar|cancela|cancele|cancelar|remove|remova|exclui|tira)\w*\b.{0,30}\blembretes?\b|^\W*(adia|adie|adiar|soneca)\b.{0,10}\d|^\W*(me\s+)?lembra\s+(de novo|outra vez|novamente)\b/.test(s)) c='lembrete';
    // escolher a sugestão de resposta: "manda a segunda", "responde com a primeira", "a terceira"
    else if(/^\W*(vigia\W+)?((pode|entao|vai|quero|escolho|usa|use|vai de|vai com)\s+)*((manda|mande|mandar|envia|envie|enviar|responde|responda|responder)\s+)?((com|de|a|o)\s+)*(primeira|segunda|terceira)(\s+(opcao|sugestao|ai|mesmo|ela|vigia))*\W*$/.test(s)) c='usar-sugestao';
    // cotações: "cobra o evento 300123", "quais cotações estão pendentes?", "quem não respondeu o evento 300123?"
    else if(/^\W*(cobra|cobre|cobrar)\b.{0,40}\b(evento|cota\w*|fornecedor\w*|3\d{5})\b/.test(s)) c='cobrar';
    // depois do aviso da manhã: "pode cobrar", "cobra", "cobra todos" (sem número: cobra o que foi oferecido)
    else if(/^\W*(vigia\W+)?(pode\s+|sim\W+)?(cobra|cobre|cobrar)(\s+(todos|tudo|eles|elas|ai|agora|sim|vigia))*\W*$/.test(s)) c='cobrar';
    else if(/\b(cotac\w*|fornecedor\w*|evento\s+3\d{5})\b/.test(s) && /^\W*(quais|qual|quantas|quantos|quem|o que|tem|ha|alguma|algum|como)\b/.test(s)) c='assistente';
    else if(CANCELAR.test(s)) c='cancela'; // "cancelar" em QUALQUER frase: para tudo na hora
    else if(/^\W*(pode\s+)?(abra|abre|abrir|abri)\s+(o\s+|os\s+)?(ultimo\s+)?links?\b/.test(s)) c='abrir-link'; // "abra o link (do Ana)"
    // e-mail a qualquer momento: "leia o e-mail", "lê esse e-mail", "leia o e-mail da Janaina", "leia o e-mail inteiro", "quem mandou o último e-mail?"
    else if(/^\W*(pode\s+)?(me\s+)?(le|leia|ler|lea|lia|abre|abra|mostra|fala)\s+(pra mim\s+|para mim\s+)?((o|esse|este|aquele|a)\s+)?(meu\s+)?(ultimo\s+|novo\s+)?e-?\s?mail\b|^\W*o que (diz|dizia|fala|falou) (o|esse|aquele) (ultimo )?e-?\s?mail\b|^\W*(de )?quem (me )?(mandou|enviou|e|era) (o |esse )?(ultimo )?e-?\s?mail\b/.test(s)) c='leia-email';
    // "silencia o Ana (por 2 horas)" / "volta a avisar o Ana"
    else if(/^\W*(pode\s+)?(volta|voltar|volte)\s+a\s+(avisar|falar)\s+\S|^\W*(tira|tirar|tire)\s+o\s+silencio\s+\S|^\W*(dessilencia|dessilenciar|desmuta|desmutar)\s+\S/.test(s)) c='dessilenciar';
    else if(/^\W*(pode\s+)?(silencia|silencie|silenciar|pausa|pause|pausar|muta|mute|mutar)\s+\S/.test(s)) c='silenciar';
    // "encaminha essa mensagem para o Ana" / "encaminha a última mensagem do Bruno pro Ana"
    else if(/^\W*(pode\s+)?(encaminh\w*|repass\w*|reenvi\w*)\b/.test(s)) c='encaminhar';
    // assistente (conversa contínua com memória): "Vigia, ...", pesquisas, sugestões de resposta, memória
    else if(/^\W*(pesquisa|pesquise|procura|procure|busca|busque|me (fala|explica|conta)|explica)\b.{0,15}\b(sobre|na internet|no google)\b/.test(s)
         || /^\W*(guarda|guarde|anota|anote|memoriza|memorize|lembre[- ]se|esquece que|esqueca que|muda de assunto|nova conversa)\b/.test(s)
         || /^\W*o que voce (sabe|lembra)\b/.test(s)
         || /^\W*(quando eu (falar|disser|digo|falo)|se eu (falar|disser)|toda vez que eu (falar|disser))\s+\S/.test(s)) c='assistente';
    // perguntas sobre as mensagens: "o que o Ana falou sobre o carro?", "qual o valor que o Bruno passou?"
    else if(/^\W*(o que|oque|qual|quais|quanto|quantos|quantas|quando|onde|quem|que horas|que dia)\b.*\b(falou|falaram|disse|disseram|mandou|mandaram|passou|passaram|pediu|pediram|perguntou|comentou|marcou|enviou|combinou|avisou|respondeu|escreveu|contou|explicou)\b/.test(s)
         || /^\W*(procura|procure|pesquisa|pesquise|busca|busque)\b.*\b(mensage\w*|conversa|whats\w*|zap|e-?mails?|historico)\b/.test(s)) c='perguntar';
    // respostas rápidas: hora, tempo, e-mails de hoje, repete
    else if(/^\W*((me\s+)?(diz|fala|fale)\s+)?(que|qual)\s+(horas?|hora que)\b|^\W*(me\s+)?(diz|fala|fale)\s+(a|as)\s+horas?\b/.test(s)) c='hora';
    else if(/^\W*(sera que\s+)?(vai|vai ter|tem previsao de)\s+chover\b|^\W*(como\s+)?(esta|ta|vai|vai estar|vai ficar)\s+o\s+(tempo|clima)\b|^\W*(qual\s+)?(a|e a)?\s*previsao\b|^\W*previsao do tempo\b|^\W*(quantos graus|qual a temperatura|ta (frio|calor))\b/.test(s)) c='clima';
    else if(/^\W*(pode\s+)?(le|leia|ler|lista|liste|quais|que)\s+(os\s+|sao os\s+)?(meus\s+)?(e-?\s?mails?)\b|^\W*(chegou|chegaram)\s+(algum\s+)?e-?\s?mails?\b/.test(s)) c='emails';
    else if(/^\W*(repete|repita|repetir|fala de novo|diz de novo|fala outra vez|o que voce (disse|falou)|como e que e)(\s+(por favor|ai|vigia))?\W*$/.test(s)) c='repete';
    else if(/^\W*(envia|envie|enviar|manda|mande|mandar|grava|grave|gravar)\b.{0,12}\baudio\b/.test(s)) c='enviar-audio';
    else if(/^\W*(envia|envie|enviar|manda|mande|mandar)\b.*\bmensage/.test(s)) c='enviar';
    // recado: "fala pro Aninha responder logo", "avisa o Bruno que eu vou atrasar", "pede pra Carla me ligar"
    else if(/^\W*(fala|fale|diz|diga|avisa|avise|pede|peca|manda|mande)\s+(pro|pra|para|pros|pras|ao|a|o)\s+(?!que\b|isso\b|de novo\b)\S+\s+\S/.test(s)) c='recado';
    else if(/^\W*(me\s+)?(lembra|lembre|lembrar|cria um lembrete|criar lembrete|lembrete)\b/.test(s)) c='lembrete';
    // "até amanhã" só como a FRASE INTEIRA (com no máximo "tchau/valeu/boa noite" antes e "Vigia" depois):
    // "vamos conversar até amanhã" desligou o PC por engano
    else if(/^\W*((tchau|valeu|boa noite|ok)\W+)?ate amanha(\W+(vigia|jarvis))?\W*$/.test(s)) c='ate-amanha';else if(curta && /\brespond/.test(s) && !/^\W*(responda|responde|responder)\s+\S/.test(s)) c='responda';
    // com o NOME: "ouça o último áudio do Ana", "leia a última mensagem da Carla", "responda o Diego (com áudio)"
    else if(/^\W*(ouca|ouve|ouvir|escuta|escute|escutar|toca|toque|tocar|reproduz\w*)\b.{0,30}\baudios?\b.*\b(d[oa]s?|de)\s+\S/.test(s)) c='ouca-de';
    else if(/^\W*(pode\s+)?(leia|le|ler)\b.{0,30}\b(d[oa]s?|de)\s+\S/.test(s) || /^\W*(leia|le|ler)\s+o que\b/.test(s)) c='leia-de';
    else if(/^\W*(responda|responde|responder)\s+\S/.test(s)) c='responda-de';
    else if(/^\W*(ouca|ouve|ouvir|escuta|escute|escutar|toca|toque|tocar)\b.{0,25}\baudio\b/.test(s)) c='ouca-audio';
    // "leia", "lê aí", "leia pra mim", "leia essa mensagem", "pode ler por favor", "o que diz?"
    else if(/^\W*(pode\s+)?(me\s+)?(leia|le|ler|lea|lia)(\s+(pra mim|para mim|ai|isso|essa|esta|ela|ele|a|o|ultima|ultimo|mensagem|recado|por favor|vigia|de novo|agora))*\W*$/.test(s)
         || /^\W*o que (diz|dizia|ela disse|ele disse|disse|ela falou|ele falou|ela mandou|ele mandou)\W*$/.test(s)) c='leia';
    // conversa contínua: "Vigia, ..." sem comando conhecido vai para o assistente
    if(!c && chamou && s.split(/\s+/).filter(Boolean).length >= 2) c='assistente';
  return c;
}
