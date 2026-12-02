import type { ChangelogEntry } from "./changelog.js";

export const esEntries: ChangelogEntry[] = [
  {
    version: "0.0.4",
    highlights: [
      "Arrastra archivos a cualquier zona del chat, renderiza imágenes en línea en vistas previas de Markdown grandes y busca archivos en el gestor con un límite de 20 MiB.",
      "Se incluye el tema OpenCode y se mejoró la barra lateral y el deslizador de razonamiento; los grupos Claude de StarAI usan medium por defecto y las nuevas tareas se crean en el proyecto activo.",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "Busca en la web y lee páginas públicas gratis desde el chat. No necesitas una clave de API de búsqueda.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "Los chats nuevos heredan el grupo y el modelo de la última conversación. Puedes cambiar de proyecto desde el cuadro de texto.",
      "La memoria local está activada por defecto. La IA sigue necesitando permiso para escribir y se respetan tus preferencias guardadas.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Inicia sesión en StarAI para elegir modelos por servicio y grupo de facturación. Los chats nuevos usan el modo totalmente automático.",
    ],
  },
];
