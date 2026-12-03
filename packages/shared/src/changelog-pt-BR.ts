import type { ChangelogEntry } from "./changelog.js";

export const ptBREntries: ChangelogEntry[] = [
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
