import type { ChangelogEntry } from "./changelog.js";

export const esEntries: ChangelogEntry[] = [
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
