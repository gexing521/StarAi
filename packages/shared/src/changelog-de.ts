import type { ChangelogEntry } from "./changelog.js";

export const deEntries: ChangelogEntry[] = [
  {
    version: "0.0.3",
    highlights: [
      "Das Web durchsuchen und öffentliche Webseiten lesen – kostenlos und direkt im Chat, ohne API-Schlüssel für die Suche.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "Neue Chats übernehmen Gruppe und Modell des letzten Gesprächs. Projekte lassen sich im Eingabefeld wechseln.",
      "Der lokale Speicher ist standardmäßig aktiviert. KI-Schreibzugriffe erfordern weiterhin eine Freigabe; gespeicherte Einstellungen bleiben erhalten.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Melde dich bei StarAI an, um Modelle nach Dienst und Abrechnungsgruppe auszuwählen. Neue Chats starten im vollautomatischen Modus.",
    ],
  },
];
