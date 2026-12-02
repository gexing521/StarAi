import type { ChangelogEntry } from "./changelog.js";

export const frEntries: ChangelogEntry[] = [
  {
    version: "0.0.4",
    highlights: [
      "Déposez des fichiers partout dans le chat, affichez automatiquement les images intégrées dans les grands aperçus Markdown et recherchez dans le gestionnaire de fichiers jusqu'à 20 Mio.",
      "Le thème OpenCode est intégré avec une barre latérale et un curseur de raisonnement affinés ; les groupes Claude de StarAI utilisent medium par défaut et les nouvelles tâches héritent du projet actif.",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "Recherchez sur le Web et lisez des pages publiques gratuitement depuis une conversation, sans clé API de recherche.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "Les nouvelles conversations reprennent le groupe et le modèle de la dernière conversation. Changez de projet depuis la zone de saisie.",
      "La mémoire locale est activée par défaut. L’IA a toujours besoin de votre autorisation pour y écrire et vos préférences sont conservées.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Connectez-vous à StarAI pour choisir les modèles par service et groupe de facturation. Les nouvelles conversations utilisent le mode entièrement automatique.",
    ],
  },
];
