import type { ChangelogEntry } from "./changelog.js";

export const esEntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "En el nuevo lienzo infinito, el agente puede ordenar de izquierda a derecha los pasos para generar imágenes y vídeos. Las tareas siguen en marcha cuando sales del lienzo.",
      "Ahora los proyectos comparten una biblioteca de recursos para que puedas reutilizarlos en distintos proyectos.",
      "Al generar vídeos, elige entre los modelos disponibles para tu cuenta.",
      "Se eliminó la función «Empleados digitales». Ya puedes volver a delegar tareas de programación.",
      "Mejoramos la recuperación tras una actualización fallida en macOS. Para pasar de la versión 0.0.30 a la 0.0.31, debes descargar el instalador desde la página oficial de descargas y realizar la instalación manualmente por esta vez.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Describe un objetivo y adjunta archivos. Revisa el plan del equipo antes de empezar a trabajar en el proyecto elegido.",
      "Haz clic derecho en un archivo del chat para verlo en el panel lateral. Consulta archivos grandes por páginas y reproduce audio y vídeo locales mientras se cargan.",
      "Indica 4K en tu solicitud para generar imágenes en 4K con los modelos compatibles.",
      "Se corrigieron los enlaces a carpetas y rutas con espacios en Windows y macOS. Ahora es más fácil abrir las imágenes pegadas en chats antiguos.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Desplazamiento más fluido en conversaciones largas con imágenes y videos: reciclaje de bloques Markdown fuera de pantalla, vistas previas reducidas y reproducción multimedia que recuerda el punto de pausa.",
      "Las referencias @ruta adyacentes y de directorio ahora se muestran como etiquetas interactivas, y citar o descargar imágenes conserva su formato original.",
      "Las entradas de colaboración pasan a llamarse Star Agent y Star Team, se eliminó el límite de imágenes en grupos y se mejoraron las tarjetas de confirmación.",
      "Se integraron vistas previas de navegación y planificación de Open Skydive en el control del equipo, y las comprobaciones manuales de actualización vuelven a mostrar versiones descartadas.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Convierte un chat individual en uno de grupo sin perder el historial. Responde a las preguntas en tarjetas y consulta los archivos y la actividad del grupo.",
      "Programa tareas recurrentes en un grupo. Esperan a que termine el turno actual y se pausan automáticamente tras varios fallos consecutivos.",
      "Usa comandos con barra para ejecutar habilidades en un grupo. Revisa los cambios propuestos antes de guardar un flujo de trabajo como habilidad.",
      "El control del equipo usa el modelo del chat. Puedes tomar el control en cualquier momento. Al reanudar, el asistente vuelve a comprobar la pantalla.",
      "Actualizar la lista de modelos ya no interrumpe un chat que usa herramientas si el modelo sigue disponible.",
      "Si un archivo del proyecto se ha movido, el enlace anterior te permite elegir entre archivos con el mismo nombre.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Siete empleados predefinidos ahora usan Gemini 4 Neon en el grupo estable de alta caché en lugar de MiniMax M4. Se conservan los modelos que elegiste manualmente.",
      "En los relevos de grupo, StarAI intenta corregir las asignaciones no válidas y explica las pausas. Pulsa «Continuar» para volver a revisar la última entrega.",
      "El responsable puede revisar el trabajo en modo de solo lectura antes de las correcciones. Si pides un vídeo terminado, StarAI comprueba el archivo para no confundir una vista previa con la versión final.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Haz clic derecho en un mensaje, texto seleccionado o imagen para citarlo al preguntar. Puedes quitar cada cita sin perder el borrador.",
      "Siete perfiles pasan de Opus 5.5 a MiniMax M4 con tarifa reducida. Los miembros nuevos y predefinidos usan por defecto el nivel de razonamiento más alto que admite su modelo.",
      "En los chats de grupo puedes desplegar los resúmenes de razonamiento que ofrece el modelo. Si la conexión sigue enviando señales de actividad, ya no se corta tras tres minutos sin texto.",
      "Las @rutas se muestran como etiquetas cortas de archivo o carpeta. Pasa el cursor para ver la ruta completa o haz clic para editarla.",
      "El relevo ya no limita las rondas ni las intervenciones de forma predeterminada. En la información del grupo puedes ver los recuentos, volver al modo estándar o fijar un presupuesto de tokens. El trabajo se pausa si hace falta confirmación o se repiten informes sin avances.",
      "Corregimos un error que pedía tu respuesta cuando debía decidir otro miembro del equipo. Si el relevo se pausa, pulsa Continuar para revisar la última entrega sin repetir el trabajo.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "En los chats de grupo, cada integrante aprovecha la ventana de contexto de su modelo. Los mensajes antiguos solo se condensan cuando hace falta.",
      "Las tareas largas pueden superar las 16 rondas o 32 llamadas a herramientas. Puedes detenerlas en cualquier momento.",
      "Si se corta una respuesta, StarAI puede volver a intentarlo sin ejecutar llamadas incompletas. El equipo sabe quién no ha podido responder.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Crea compañeros de IA con conocimientos y memoria propios o elige un equipo listo para producir videoclips en pixel art o miniseries.",
      "Menciona a tus compañeros, comparte imágenes y consulta el reparto de tareas en los chats de grupo. Retoma el trabajo después de una pausa.",
      "Escucha muestras de voz, genera narraciones y música o añade sonido a tus vídeos desde el chat. StarAI te pide que confirmes el coste antes de cada generación de pago.",
      "Combina distintos tipos de referencias para generar vídeos. En las tareas más largas puedes esperar hasta 60 minutos.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "StarAI ahora recibe directamente del relay los límites de contexto actualizados, los modelos predeterminados de imagen y vídeo de Studio y los modelos recomendados. Los grupos de Gemini usan 1M de contexto por defecto y los modelos recomendados aparecen fijados en el selector con un distintivo de llama.",
      "Las conversaciones largas se desplazan con fluidez hacia arriba y hacia abajo, reciclando el contenido fuera de pantalla y manteniendo texto legible en lugar de parpadear en blanco.",
      "Los nombres de archivo simples mencionados en el chat se verifican en el espacio de trabajo activo antes de convertirse en enlaces clicables; los nombres inexistentes o ambiguos permanecen como texto sin formato.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Previsualiza archivos locales DOCX, XLSX, PPTX, PDF, CSV, TSV y Markdown sin conexión desde el chat, incluso sin abrir un proyecto.",
      "Pasa de página en un PDF, recorre diapositivas o cambia de hoja de cálculo. Word y PowerPoint se muestran con un diseño simplificado. Abre el archivo en la aplicación predeterminada para ver el diseño original.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "Con tu cuenta de StarAI y la habilidad integrada de Grok Imagine 1.5 puedes solicitar vídeos de 720p en formato horizontal (16:9), vertical (9:16) o cuadrado (1:1).",
      "Si tu sesión caduca antes de procesar el mensaje, StarAI la renueva y lo reintenta una vez. Los errores de inicio de sesión ahora indican cómo volver a conectarte.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Se corrigieron errores al proponer o consultar preferencias globales con la IA. Aún debes confirmar las nuevas preferencias en los ajustes de memoria.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "Si el modelo de StarAI seleccionado desaparece tras un problema de conexión, StarAI actualiza la lista de modelos antes de enviar el mensaje sin cambiar de grupo.",
      "Los perfiles nuevos permiten que la IA guarde recuerdos en el modo Agente de forma predeterminada. Se conservan los ajustes existentes.",
      "En macOS, el botón de cierre del visor de imágenes generadas ya no se superpone a los controles de la ventana.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "Ahora puedes enviar imágenes de forma predeterminada a todos los modelos de chat de StarAI, incluidos los nuevos. La capacidad de interpretarlas depende del modelo.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Los errores de red y los errores temporales del proveedor ahora se reintentan hasta que la respuesta se complete o pulses Detener. Puedes desactivarlo en la configuración para volver a un máximo de 10 reintentos.",
      "Los recuerdos se guardan como archivos Markdown y la herramienta de memoria añade notas diarias por proyecto y un bloc de notas. Los recuerdos existentes se cargan sin cambios.",
      "La IA solo puede guardar recuerdos en el modo Agent.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Las versiones de paquetes y los comandos del chat se mantienen como texto. Un enlace web cuyo texto es un nombre de archivo abre la página en vez de buscar el archivo.",
      "Los enlaces a archivos abren el archivo y la línea indicados, incluso en recursos compartidos de Windows o si el nombre contiene @ o #.",
      "Solo los enlaces de conversación completos permiten abrir o adjuntar un chat. Un enlace incluido en una dirección web ya no selecciona una conversación.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "Al iniciarse, StarAI solo solicita una actualización si la versión instalada es anterior a la mínima compatible.",
      "Para GPT, StarAI da prioridad al canal «gpt顶级渠道», incluso si su nombre lleva un sufijo como -Pro.",
      "Las tareas del modo Agente pueden continuar desde el punto de interrupción. Las que detienes manualmente no se reanudan solas.",
      "La posición de lectura se mantiene mientras se muestra el razonamiento en tiempo real.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "Al iniciarse, StarAI solo solicita una actualización si la versión instalada es anterior a la mínima compatible.",
      "Para GPT, StarAI da prioridad al canal «gpt顶级渠道», incluso si su nombre lleva un sufijo como -Pro.",
      "Las tareas del modo Agente pueden continuar desde el punto de interrupción. Las que detienes manualmente no se reanudan solas.",
      "La posición de lectura se mantiene mientras se muestra el razonamiento en tiempo real.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Se corrigió la pérdida recurrente de contexto al reabrir o reanudar sesiones largas tras interrupciones: las filas internas huérfanas del sistema ya no se desplazan al final del historial, la compactación se ancla solo a mensajes no del sistema y las sesiones afectadas anteriormente se reparan automáticamente al cargar.",
      "El esfuerzo de razonamiento predeterminado para los grupos StarAI Claude sube a high, se eliminó el texto residual de identidad StarAI de los prompts del canal Claude y se añadió reescalado automático a 2000 px con aviso de escala de coordenadas y caché por hash cuando una solicitud Anthropic/Claude supera las 20 imágenes.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "Los chats nuevos usan el modo Agente por defecto con un prompt reforzado de ejecución autónoma de principio a fin, la ventana de contexto predeterminada sube a 256K con compatibilidad para proveedores renombrados de StarAI y los canales Claude usan el prompt oficial de identidad de Claude Code CLI.",
      "Computer Use incorpora comparación visual, recortes con zoom, microlotes, etiquetas OCR nativas del sistema y aislamiento de entrada del ratón en Windows; nuevos iconos internos en duotono aurora, mejoras en la ventana de Windows, mensajes de error más claros y orden persistente en la barra lateral.",
      "Se corrigió el desplazamiento automático que tiraba hacia abajo al subir durante la transmisión, se conservan las barras invertidas de Windows en enlaces e imágenes Markdown, se quitó la barra de estado redundante sobre el cuadro de entrada y se corrigieron bucles de continuación en modo Objetivo.",
    ],
  },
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
