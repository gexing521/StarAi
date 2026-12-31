import type { ChangelogEntry } from "./changelog.js";

export const deEntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "Auf der neuen unendlichen Leinwand kann der Agent die Schritte zur Bild- und Videoerstellung von links nach rechts anordnen. Aufgaben laufen weiter, wenn du die Leinwand verlässt.",
      "Alle Projekte nutzen jetzt dieselbe Medienbibliothek. So kannst du Medien projektübergreifend wiederverwenden.",
      "Wähle beim Erstellen von Videos eines der Modelle aus, die für dein Konto verfügbar sind.",
      "Die Funktion „Digitale Mitarbeiter“ wurde entfernt. Du kannst Programmieraufgaben wieder delegieren.",
      "Die Wiederherstellung nach fehlgeschlagenen Updates unter macOS wurde verbessert. Für den Wechsel von 0.0.30 auf 0.0.31 musst du das Installationsprogramm von der offiziellen Downloadseite herunterladen und das Update einmalig manuell installieren.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Beschreibe ein Ziel und füge Dateien hinzu. Prüfe den Teamplan, bevor die Arbeit im ausgewählten Projekt beginnt.",
      "Öffne per Rechtsklick auf eine Datei im Chat die Seitenvorschau. Blättere durch große Dateien und streame lokale Audio- und Videodateien.",
      "Gib im Prompt 4K an, um mit unterstützten Modellen Bilder in 4K zu erstellen.",
      "Links zu Ordnern und Pfaden mit Leerzeichen funktionieren unter Windows und macOS wieder. In ältere Chats eingefügte Bilder lassen sich leichter öffnen.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Flüssigeres Scrollen in langen Chats mit vielen Bildern und Videos: Recycling von Markdown-Abschnitten außerhalb des Sichtfelds, skalierte Vorschauen und Medienwiedergabe mit gemerkter Pausenposition.",
      "Direkt angrenzende sowie Verzeichnis-@Pfadverweise werden als interaktive Chips dargestellt; beim Zitieren oder Herunterladen von Bildern bleibt das Originalformat erhalten.",
      "Zusammenarbeitsbereiche heißen jetzt Star Agent und Star Team, die Bildbegrenzung in Gruppen wurde aufgehoben und Bestätigungskarten wurden verbessert.",
      "Open-Skydive-Navigations- und Planungsvorschauen sind jetzt in der Computersteuerung eingebettet, und manuelle Update-Prüfungen zeigen zuvor ausgeblendete Versionen wieder an.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Einzelchats lassen sich mit ihrem Verlauf in Gruppenchats umwandeln. Fragen können Sie direkt auf Karten beantworten, Dateien und Aktivitäten in der Gruppenansicht prüfen.",
      "Wiederkehrende Aufgaben lassen sich in Gruppen planen. Sie warten das Ende der laufenden Runde ab und pausieren nach mehreren Fehlern in Folge automatisch.",
      "Rufen Sie Skills im Gruppenchat per Schrägstrichbefehl auf. Prüfen Sie vorgeschlagene Änderungen, bevor Sie einen Ablauf als Skill speichern.",
      "Die Computersteuerung verwendet das Chatmodell. Sie können jederzeit übernehmen. Beim Fortsetzen prüft der Assistent den Bildschirm erneut.",
      "Das Aktualisieren der Modellliste unterbricht Chats mit Werkzeugaufrufen nicht mehr, solange das verwendete Modell verfügbar bleibt.",
      "Wenn eine Projektdatei verschoben wurde, können Sie über den alten Link eine gleichnamige Datei am neuen Ort auswählen.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Sieben voreingestellte Mitarbeiter nutzen jetzt Gemini 4 Neon in der stabilen Gruppe mit hoher Cache-Nutzung statt MiniMax M4. Manuell ausgewählte Modelle bleiben unverändert.",
      "Bei Gruppenübergaben versucht StarAI, ungültige Zuweisungen zu korrigieren, und erklärt Pausen. Mit „Fortsetzen“ lässt sich das letzte Ergebnis erneut prüfen.",
      "Die Teamleitung kann Ergebnisse vor einer Überarbeitung im Lesemodus prüfen. Wenn ein fertiges Video angefordert ist, prüft StarAI die Ausgabedatei, damit eine Vorschau nicht als Endfassung zählt.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Zitiere eine Nachricht, markierten Text oder ein Bild per Rechtsklick für eine Rückfrage. Entferne einzelne Zitate über dem Eingabefeld, ohne deinen Entwurf zu verlieren.",
      "Sieben Vorlagen nutzen jetzt MiniMax M4 im Sondertarif statt Opus 5.5. Neue und voreingestellte Teammitglieder verwenden standardmäßig die höchste vom Modell unterstützte Denkstufe.",
      "Im Gruppenchat kannst du Denkzusammenfassungen des Modells aufklappen. Solange die Verbindung Lebenszeichen sendet, bricht sie nach drei Minuten ohne Text nicht mehr ab.",
      "Im Eingabefeld erscheinen @Pfade als kurze Datei- oder Ordnernamen. Zeige mit der Maus darauf, um den ganzen Pfad zu sehen, oder klicke zum Bearbeiten.",
      "Übergaben haben standardmäßig kein Runden- oder Beitragslimit mehr. Die Gruppeninfo zeigt die Zahlen und bietet den Standardmodus und ein Tokenbudget. Bei Rückfragen oder Wiederholungen ohne Fortschritt pausiert die Arbeit.",
      "Bei einer Übergabe wurde fälschlich auf deine Antwort gewartet, obwohl ein Teammitglied entscheiden sollte. Mit „Fortsetzen“ lässt du das letzte Ergebnis erneut prüfen, ohne die Arbeit zu wiederholen.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "Im Gruppenchat nutzt jedes Teammitglied das Kontextfenster seines Modells. Ältere Nachrichten werden nur bei Bedarf gekürzt.",
      "Lange Aufgaben können über 16 Werkzeugrunden oder 32 Aufrufe hinaus fortgesetzt werden. Du kannst sie jederzeit stoppen.",
      "Wird eine Antwort abgeschnitten, kann StarAI einen neuen Versuch starten, ohne unvollständige Werkzeugaufrufe auszuführen. Das Team sieht, wessen Antwort fehlt.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Erstelle KI-Teammitglieder mit eigenem Wissen und Gedächtnis oder starte mit einem fertigen Team für Pixelart-Musikvideos oder Kurzserien.",
      "Erwähne Teammitglieder im Gruppenchat, teile Bilder und sieh nach, wer welche Aufgaben übernimmt. Nach einer Pause kannst du weiterarbeiten.",
      "Höre Stimmproben im Chat an, erstelle Sprechertexte als Audio und Musik oder vertone Videos. Vor der kostenpflichtigen Generierung bittet StarAI dich, die Kosten zu bestätigen.",
      "Kombiniere verschiedene Referenzmedien für Videos. Bei längeren Aufträgen kannst du bis zu 60 Minuten warten.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "StarAI übernimmt aktualisierte Modell-Kontextlimits, Standard-Studio-Bild- und -Videomodelle sowie empfohlene Modelle direkt vom Relay. Gemini-Gruppen nutzen standardmäßig ein 1M-Kontextfenster, und empfohlene Modelle erscheinen angepinnt mit Flammen-Symbol in der Modellauswahl.",
      "Lange Unterhaltungen scrollen jetzt nach oben und unten flüssig: Inhalte außerhalb des sichtbaren Bereichs werden recycelt, während lesbarer Text sichtbar bleibt statt kurz weiß aufzublitzen.",
      "Im Chat genannte einfache Dateinamen werden vor dem Verlinken im aktiven Sitzungs-Workspace geprüft; fehlende oder mehrdeutige Namen bleiben normaler Text.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Lokale Dateien lassen sich auch ohne geöffnetes Projekt direkt im Chat offline ansehen: DOCX, XLSX, PPTX, PDF, CSV, TSV und Markdown.",
      "Blättere durch PDFs und Folien oder wechsle das Tabellenblatt. Word und PowerPoint werden vereinfacht dargestellt. Öffne die Datei für das Originallayout in deiner Standard-App.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "Mit dem integrierten Skill Grok Imagine 1.5 kannst du über dein StarAI-Konto 720p-Videos im Querformat (16:9), Hochformat (9:16) oder Quadrat (1:1) anfordern.",
      "Läuft deine Anmeldung vor der Verarbeitung einer Nachricht ab, erneuert StarAI sie und versucht es einmal erneut. Bei Anmeldefehlern erhältst du Hinweise zur erneuten Anmeldung.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Fehler beim Vorschlagen und Abrufen globaler Präferenzen durch die KI wurden behoben. Neue Präferenzen müssen weiterhin in den Speichereinstellungen bestätigt werden.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "Fehlt das ausgewählte StarAI-Modell nach einem Verbindungsproblem, aktualisiert StarAI vor dem Senden die Modellliste, ohne die Gruppe zu wechseln.",
      "In neuen Profilen darf die KI im Agent-Modus standardmäßig Erinnerungen speichern. Bestehende Einstellungen bleiben unverändert.",
      "Unter macOS überlappt die Schließen-Schaltfläche in der Vorschau generierter Bilder nicht mehr die Fenstersteuerung.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "Sie können jetzt standardmäßig Bilder an alle StarAI-Chatmodelle senden, auch an neu hinzugefügte. Ob das Modell Bilder verstehen kann, hängt vom jeweiligen Modell ab.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Netzwerkfehler und vorübergehende Anbieterfehler werden jetzt wiederholt, bis die Antwort gelingt oder du auf Stopp klickst. In den Einstellungen abschaltbar; dann gelten höchstens 10 Wiederholungen.",
      "Erinnerungen werden als Markdown-Dateien gespeichert, und das Memory-Tool bietet Tagesnotizen pro Projekt sowie einen Notizblock. Vorhandene Erinnerungen werden unverändert geladen.",
      "Die KI kann Erinnerungen nur im Agent-Modus speichern.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Paketversionen und Befehle im Chat bleiben Text. Ein Weblink mit einem Dateinamen als Linktext öffnet die Webseite statt der Dateisuche.",
      "Dateilinks öffnen die richtige Datei an der angegebenen Zeile, auch bei Windows-Netzwerkfreigaben und Dateinamen mit @ oder #.",
      "Nur vollständige Chatlinks öffnen einen Chat oder fügen ihn als Referenz hinzu. Ein in eine Webadresse eingebetteter Chatlink wählt keinen Chat aus.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "Beim Start fordert StarAI nur dann zum Update auf, wenn die installierte Version unter der unterstützten Mindestversion liegt.",
      "Für GPT bevorzugt StarAI den Kanal „gpt顶级渠道“, auch wenn sein Name einen Zusatz wie -Pro trägt.",
      "Unterbrochene Agent-Aufgaben können an derselben Stelle fortgesetzt werden. Manuell gestoppte Aufgaben bleiben angehalten.",
      "Die Leseposition bleibt erhalten, während neuer Text zum Denkprozess eingeblendet wird.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "Beim Start fordert StarAI nur dann zum Update auf, wenn die installierte Version unter der unterstützten Mindestversion liegt.",
      "Für GPT bevorzugt StarAI den Kanal „gpt顶级渠道“, auch wenn sein Name einen Zusatz wie -Pro trägt.",
      "Unterbrochene Agent-Aufgaben können an derselben Stelle fortgesetzt werden. Manuell gestoppte Aufgaben bleiben angehalten.",
      "Die Leseposition bleibt erhalten, während neuer Text zum Denkprozess eingeblendet wird.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Wiederkehrender Kontextverlust beim erneuten Öffnen oder Fortsetzen langer Sitzungen wurde behoben: verwaiste interne Systemzeilen wandern nicht mehr ans Verlaufsende, Komprimierungspunkte verankern sich nur noch an regulären Nachrichten und bereits betroffene Sitzungen werden beim Laden automatisch geheilt.",
      "Die Standard-Denkstärke für StarAI-Claude-Gruppen steigt auf high, verbleibender StarAI-Identitätstext wird aus Claude-Systemprompts entfernt und bei Anthropic-/Claude-Anfragen mit mehr als 20 Bildern werden größere Bilder automatisch auf maximal 2000 px skaliert – samt Koordinatenhinweis und inhaltsbasiertem Cache.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "Neue Chats starten standardmäßig im Agent-Modus mit verbessertem Prompt für eigenständige End-to-End-Ausführung; das Standard-Kontextfenster steigt auf 256K samt Kompatibilität für umbenannte StarAI-Anbieter, und Claude-Kanäle nutzen den offiziellen Claude-Code-CLI-Identitätsprompt.",
      "Computer Use wurde um visuelle Diffs, Zoom-Zuschnitte, Micro-Batching, native OS-OCR-Markierungen und isolierte Windows-Mauseingaben erweitert; neue Aurora-Duoton-Symbole, verfeinerte Windows-Fensterdarstellung, verständlichere Fehler- und Wiederholungshinweise sowie dauerhafte Seitenleisten-Sortierung.",
      "Das Zurückziehen nach unten beim Hochscrollen während des Streamings wurde behoben; Windows-Backslashes in Markdown-Datei- und Bildlinks bleiben erhalten, die redundante Modus-Statusleiste über dem Eingabefeld entfällt und Fortsetzungsschleifen im Ziel-Modus wurden korrigiert.",
    ],
  },
  {
    version: "0.0.6",
    highlights: [
      "StarAI-Gruppen chinesischer Modelle verwenden jetzt ein Kontextfenster von 1M und standardmäßig die Denkstufe max, angepasst an die unterstützten Stufen. Andere Gruppen behalten ihre bisherigen Grenzen und Standardwerte.",
      "Bei einer Blockade können Zielaufgaben innerhalb des verbleibenden Budgets bis zu drei alternative Ansätze versuchen. Folgenachrichten können einen blockierten Lauf ersetzen; der Blockierungsstatus belegt nicht mehr das Eingabefeld.",
      "Ungelesene geplante Aufgaben werden einheitlich in der Seitenleiste und Aufgabenliste markiert. Beim Öffnen des Laufs wird die Markierung entfernt.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "Neue Chats starten im Ziel-Modus und bleiben auch nach Abschluss, Stopp oder Entfernen eines Laufs aktiv, zeigen Endergebnisse direkt außerhalb eingeklappter Schritte und blenden die Statusleiste nur bei Bedarf ein; Verzeichnislinks außerhalb von Projekten lassen sich direkt im System-Dateimanager öffnen, anzeigen und kopieren.",
      "Computer Use wurde erweitert um App-Start, Set-of-Marks-Markierungen, HiDPI-Koordinatenabbildung, Windows-Rechtehinweise, natürliche gekrümmte Mausbewegungen unter Windows und macOS sowie bessere Web-Barrierefreiheit für Chrome/Electron und klarere Aufnahmediagnosen unter macOS.",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "Dateien lassen sich überall im Chat-Bereich ablegen, große Markdown-Vorschauen rendern Inline-Bilder automatisch, und der Dateimanager bietet Projektsuche mit 20-MiB-Vorschaulimit.",
      "Das OpenCode-Theme ist integriert, Seitenleiste und Reasoning-Regler wurden verfeinert; StarAI-Claude-Gruppen nutzen standardmäßig Medium und neue Aufgaben starten im Projekt des aktiven Chats.",
    ],
  },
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
