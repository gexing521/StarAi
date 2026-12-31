import type { ChangelogEntry } from "./changelog.js";

export const ptBREntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "Na nova tela infinita, o agente pode organizar as etapas de geração de imagens e vídeos da esquerda para a direita. As tarefas continuam em execução quando você sai da tela.",
      "Agora os projetos compartilham uma biblioteca de recursos, e você pode reutilizar esses recursos em diferentes projetos.",
      "Ao gerar vídeos, escolha entre os modelos disponíveis para sua conta.",
      "Removemos a função de funcionários digitais e restauramos a opção de delegar tarefas de programação.",
      "Melhoramos a recuperação após falhas de atualização no macOS. Para passar da versão 0.0.30 para a 0.0.31, você precisa baixar o instalador na página oficial de downloads e fazer essa atualização manualmente.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Descreva um objetivo e anexe arquivos. Revise o plano da equipe antes de iniciar o trabalho no projeto selecionado.",
      "Clique com o botão direito em um arquivo no chat para visualizá-lo no painel lateral. Navegue por arquivos grandes por página e reproduza áudios e vídeos locais enquanto carregam.",
      "Especifique 4K no pedido para gerar imagens em 4K com modelos compatíveis.",
      "Corrigimos links para pastas e caminhos com espaços no Windows e no macOS. Ficou mais fácil abrir imagens coladas em conversas antigas.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Rolagem mais fluida em conversas longas com imagens e vídeos: reciclagem de blocos Markdown fora da tela, miniaturas otimizadas e mídia que lembra o ponto e o quadro de pausa.",
      "Referências @caminho adjacentes e de diretório agora aparecem como etiquetas interativas, e citar ou baixar imagens preserva o formato original.",
      "As entradas de colaboração foram renomeadas para Star Agent e Star Team, o limite de imagens em grupos foi removido e os cartões de confirmação foram aprimorados.",
      "Prévias de navegação e planejamento do Open Skydive foram integradas ao controle do computador, e verificações manuais de atualização retomam versões dispensadas anteriormente.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Transforme uma conversa individual em grupo sem perder o histórico. Responda às perguntas nos cartões e consulte os arquivos e as atividades no painel do grupo.",
      "Agende tarefas recorrentes em um grupo. Elas aguardam o fim do turno atual e são pausadas automaticamente após várias falhas seguidas.",
      "Use comandos com barra para executar habilidades no grupo. Revise as alterações sugeridas antes de salvar um fluxo de trabalho como habilidade.",
      "O controle do computador usa o modelo da conversa. Assuma o controle quando quiser. Ao retomar, o assistente verifica a tela novamente.",
      "Atualizar a lista de modelos não interrompe mais uma conversa que usa ferramentas se o modelo continuar disponível.",
      "Se um arquivo do projeto mudou de lugar, o link antigo pode mostrar arquivos com o mesmo nome para você escolher.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Sete funcionários predefinidos agora usam o Gemini 4 Neon no grupo estável com alto uso de cache em vez do MiniMax M4. Os modelos escolhidos manualmente foram mantidos.",
      "Ao repassar tarefas no grupo, o StarAI tenta corrigir atribuições inválidas e explica as pausas. Selecione “Continuar” para revisar a última entrega novamente.",
      "A liderança pode revisar o trabalho em modo somente leitura antes das correções. Quando você pede um vídeo finalizado, o StarAI verifica o arquivo para não aceitar uma prévia como versão final.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Clique com o botão direito em uma mensagem, seleção de texto ou imagem para citá-la em outra pergunta. Remova cada citação sem perder o rascunho.",
      "Sete perfis passam do Opus 5.5 para o MiniMax M4 com tarifa reduzida. Integrantes novos e predefinidos usam por padrão o nível de raciocínio mais alto aceito pelo modelo.",
      "Nos chats em grupo, expanda os resumos de raciocínio fornecidos pelo modelo. Enquanto houver sinais de atividade, a conexão não cai após três minutos sem texto.",
      "O campo de mensagem mostra @caminhos como nomes curtos de arquivos ou pastas. Passe o mouse para ver o caminho completo ou clique para editar.",
      "O repasse agora funciona sem limite de rodadas ou falas por padrão. Nas informações do grupo, consulte as contagens, volte ao modo padrão ou defina um orçamento de tokens. A execução pausa quando exige confirmação ou os relatos se repetem sem progresso.",
      "Corrigimos um problema que pedia sua resposta quando a decisão cabia a outro membro da equipe. Se a passagem de tarefa pausar, selecione Continuar para revisar a última entrega sem refazer o trabalho.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "Nas conversas em grupo, cada integrante aproveita a janela de contexto do próprio modelo. As mensagens antigas só são condensadas quando necessário.",
      "Tarefas longas podem passar de 16 rodadas ou 32 chamadas de ferramentas. Você ainda pode pará-las a qualquer momento.",
      "Se uma resposta for cortada, o StarAI pode tentar de novo sem executar chamadas incompletas. A equipe sabe quem não conseguiu responder.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Crie colegas de IA com conhecimento e memória próprios ou comece com uma equipe pronta para produzir videoclipes em pixel art ou minisséries.",
      "Mencione colegas, compartilhe imagens e acompanhe a divisão de tarefas nas conversas em grupo. Retome o trabalho depois de uma pausa.",
      "Ouça amostras de voz, gere narrações e músicas ou adicione som aos vídeos pelo chat. O StarAI pede que você confirme o custo antes de cada geração paga.",
      "Combine diferentes tipos de referência para gerar vídeos. Em tarefas mais demoradas, você pode aguardar até 60 minutos.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "O StarAI agora recebe diretamente do relay os limites de contexto atualizados, os modelos padrão de imagem e vídeo do Studio e os modelos recomendados. Os grupos Gemini usam 1M de contexto por padrão, e os modelos recomendados aparecem fixados no seletor com um ícone de chama.",
      "Conversas longas permanecem fluidas ao rolar para cima ou para baixo, reciclando o conteúdo fora da tela enquanto mantêm texto legível em vez de piscar em branco.",
      "Nomes de arquivo simples citados no chat são verificados no workspace da sessão ativa antes de virarem links clicáveis; nomes ausentes ou ambíguos permanecem como texto simples.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Visualize arquivos locais DOCX, XLSX, PPTX, PDF, CSV, TSV e Markdown offline direto no chat, mesmo sem um projeto aberto.",
      "Navegue pelas páginas de PDFs e pelos slides ou alterne entre planilhas. O Word e o PowerPoint usam um layout simplificado. Para ver o layout original, abra o arquivo no aplicativo padrão.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "Use sua conta StarAI e a habilidade integrada Grok Imagine 1.5 para solicitar vídeos em 720p na horizontal (16:9), na vertical (9:16) ou em formato quadrado (1:1).",
      "Se a sessão expirar antes do processamento da mensagem, o StarAI a renova e tenta novamente uma vez. Erros de login agora explicam como se reconectar.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Corrigimos falhas ao sugerir ou consultar preferências globais com a IA. Você ainda precisa confirmar novas preferências nas configurações de memória.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "Se o modelo selecionado do StarAI desaparecer após uma falha de conexão, o StarAI atualiza a lista de modelos antes de enviar a mensagem, sem trocar de grupo.",
      "Por padrão, novos perfis permitem que a IA salve memórias no modo Agente. Suas configurações atuais não mudam.",
      "No macOS, o botão de fechar do visualizador de imagens geradas não se sobrepõe mais aos controles da janela.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "Agora você pode enviar imagens por padrão a todos os modelos de chat da StarAI, inclusive aos recém-adicionados. A interpretação das imagens depende do modelo.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Erros de rede e erros temporários do provedor agora são repetidos até a resposta ser concluída ou você clicar em Parar. Desative nas configurações para voltar a no máximo 10 tentativas.",
      "As memórias são salvas como arquivos Markdown, e a ferramenta de memória ganhou notas diárias por projeto e um bloco de rascunho. As memórias existentes carregam sem alterações.",
      "A IA só pode salvar memórias no modo Agent.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Versões de pacotes e comandos permanecem como texto no chat. Um link da web cujo texto é um nome de arquivo abre a página em vez de buscar o arquivo.",
      "Os links de arquivo abrem o arquivo na linha indicada, inclusive em compartilhamentos de rede do Windows e em arquivos com @ ou # no nome.",
      "Somente links de conversa completos abrem ou anexam uma conversa. Um link de conversa dentro de um endereço da web não seleciona mais um chat.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "Ao iniciar, o StarAI só solicita uma atualização se a versão instalada for anterior à versão mínima compatível.",
      "Para GPT, o StarAI dá preferência ao canal gpt顶级渠道, mesmo quando o nome tem um sufixo como -Pro.",
      "As tarefas do modo Agente podem continuar de onde pararam após uma interrupção. As que você interrompe manualmente não são retomadas automaticamente.",
      "Sua posição de leitura é preservada enquanto o raciocínio é exibido em tempo real.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "Ao iniciar, o StarAI só solicita uma atualização se a versão instalada for anterior à versão mínima compatível.",
      "Para GPT, o StarAI dá preferência ao canal gpt顶级渠道, mesmo quando o nome tem um sufixo como -Pro.",
      "As tarefas do modo Agente podem continuar de onde pararam após uma interrupção. As que você interrompe manualmente não são retomadas automaticamente.",
      "Sua posição de leitura é preservada enquanto o raciocínio é exibido em tempo real.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Corrigida a perda recorrente de contexto ao reabrir ou retomar sessões longas após interrupções: registros internos órfãos do sistema não deslizam mais para o fim do histórico, os pontos de compactação agora se ancoram apenas em mensagens não sistêmicas e sessões afetadas anteriormente são reparadas automaticamente ao carregar.",
      "O nível de raciocínio padrão dos grupos StarAI Claude subiu para high, o texto residual de identidade StarAI foi removido dos prompts de sistema dos canais Claude e foi adicionado redimensionamento automático para até 2000 px com nota de escala de coordenadas e cache por hash quando solicitações Anthropic/Claude ultrapassam 20 imagens.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "Novas conversas agora usam o modo Agente por padrão com prompt aprimorado de execução autônoma de ponta a ponta, a janela de contexto padrão sobe para 256K com compatibilidade para provedores StarAI renomeados e os canais Claude usam o prompt oficial do Claude Code CLI.",
      "Computer Use ganhou comparação visual, recorte com zoom, microlotes, marcações OCR nativas do sistema e isolamento de entrada do mouse no Windows; ícones redesenhados em duotono aurora, janela do Windows aprimorada, mensagens de erro mais claras e ordem persistente na barra lateral.",
      "Corrigido o auto-scroll que puxava para baixo ao rolar para cima durante a geração, preservadas as barras invertidas do Windows em links e imagens Markdown, removida a barra de status redundante acima do campo de entrada e corrigidos loops de continuação no modo Objetivo.",
    ],
  },
  {
    version: "0.0.6",
    highlights: [
      "Os grupos de modelos chineses do StarAI agora usam uma janela de contexto de 1M e raciocínio max por padrão, ajustado aos níveis compatíveis. Os demais grupos mantêm seus limites e padrões anteriores.",
      "Tarefas de objetivo bloqueadas podem tentar até três abordagens alternativas dentro do orçamento restante. Mensagens de acompanhamento podem substituir uma execução bloqueada, e o status de bloqueio não ocupa mais o campo de entrada.",
      "Os indicadores de tarefas agendadas não lidas aparecem de forma consistente na barra lateral e na lista de tarefas e são removidos ao abrir a execução.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "Novas conversas usam o modo Objetivo por padrão e permanecem nele após concluir, parar ou remover uma execução, exibindo o resumo final fora das etapas recolhidas enquanto a barra de status aparece apenas quando há necessidade de intervenção; links para pastas fora do projeto agora abrem, revelam e copiam diretamente no gerenciador de arquivos do sistema.",
      "O controle de área de trabalho Computer Use foi aprimorado com abertura de aplicativos, marcações Set-of-Marks, mapeamento HiDPI, orientação de elevação no Windows, movimento curvo e natural do mouse no Windows e macOS, além de acessibilidade web no Chrome/Electron e diagnósticos de captura mais claros no macOS.",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "Arraste arquivos para qualquer área do chat, renderize imagens em linha em prévias grandes de Markdown e pesquise arquivos do projeto no gerenciador com limite de 20 MiB.",
      "O tema OpenCode foi incluído com barra lateral e controle deslizante de raciocínio aprimorados; grupos Claude da StarAI usam medium por padrão e novas tarefas abrem no projeto ativo.",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "Pesquise na web e leia páginas públicas gratuitamente pelo chat, sem precisar de uma chave de API de busca.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "Novas conversas usam o grupo e o modelo da última conversa. Você pode trocar de projeto na caixa de mensagem.",
      "A memória local vem ativada por padrão. A IA ainda precisa de permissão para gravar, e suas preferências salvas são mantidas.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Entre no StarAI para escolher modelos por serviço e grupo de cobrança. Novas conversas usam o modo totalmente automático por padrão.",
    ],
  },
];
