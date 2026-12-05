import type { ChangelogEntry } from "./changelog.js";

export const esEntries: ChangelogEntry[] = [
  {
    version: "0.0.6",
    highlights: [
      "Los grupos de modelos chinos de StarAI ahora usan una ventana de contexto de 1M y razonamiento max por defecto, ajustado a los niveles compatibles. Los demás grupos conservan sus límites y valores predeterminados.",
      "Las tareas de objetivo bloqueadas pueden probar hasta tres enfoques alternativos dentro del presupuesto restante. Los mensajes de seguimiento pueden sustituir una ejecución bloqueada, cuyo estado ya no ocupa el cuadro de entrada.",
      "Los indicadores de tareas programadas no leídas se muestran de forma coherente en la barra lateral y la lista de tareas, y desaparecen al abrir la ejecución.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "Los chats nuevos usan el modo Objetivo por defecto y permanecen en él tras completar, detener o quitar una ejecución, mostrando el resumen final fuera de los pasos plegados y manteniendo la barra de estado discreta hasta requerir intervención; los enlaces a carpetas fuera del proyecto ahora se abren, muestran y copian directamente en el explorador del sistema.",
      "Se mejoró el control de escritorio Computer Use con inicio de aplicaciones, superposiciones Set-of-Marks, mapeo de coordenadas HiDPI, guía de elevación en Windows, movimiento curvo y natural del ratón en Windows y macOS, y mejor accesibilidad web en Chrome/Electron junto con diagnósticos de captura más claros en macOS.",
    ],
  },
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
