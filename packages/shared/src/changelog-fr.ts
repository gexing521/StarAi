import type { ChangelogEntry } from "./changelog.js";

export const frEntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "Sur le nouveau canevas infini, l’agent peut disposer de gauche à droite les étapes de génération d’images et de vidéos. Les tâches se poursuivent quand vous quittez le canevas.",
      "Vos projets partagent désormais une bibliothèque de ressources. Vous pouvez ainsi réutiliser vos ressources d’un projet à l’autre.",
      "Pour générer une vidéo, choisissez parmi les modèles disponibles pour votre compte.",
      "La fonctionnalité « Employés numériques » a été supprimée. Vous pouvez à nouveau déléguer des tâches de programmation.",
      "La récupération après l’échec d’une mise à jour sur macOS a été améliorée. Pour passer de la version 0.0.30 à la version 0.0.31, vous devez télécharger le programme d’installation depuis la page officielle de téléchargement et effectuer cette mise à jour manuellement.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Décrivez un objectif et joignez des fichiers. Vérifiez le plan de l’équipe avant le début du travail dans le projet choisi.",
      "Faites un clic droit sur un fichier du chat pour afficher un aperçu dans le volet latéral. Parcourez les gros fichiers par pages et lisez les médias locaux pendant leur chargement.",
      "Précisez 4K dans votre demande pour créer des images en 4K avec les modèles compatibles.",
      "Les liens vers les dossiers et les chemins contenant des espaces fonctionnent à nouveau sous Windows et macOS. Les images collées dans les anciennes conversations sont plus faciles à ouvrir.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Défilement plus fluide dans les longues conversations riches en images et vidéos : recyclage des blocs Markdown hors écran, aperçus redimensionnés et lecture média conservant la position de pause.",
      "Les références @chemin adjacentes ou de dossier s’affichent en puces interactives, et la citation ou le téléchargement d’images préserve leur format d’origine.",
      "Les entrées de collaboration deviennent Star Agent et Star Team, la limite d’images en groupe est supprimée et les cartes de confirmation sont améliorées.",
      "Des aperçus de navigation et de planification Open Skydive sont intégrés au contrôle de l’ordinateur, et la recherche manuelle de mises à jour repropose les versions ignorées.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Transformez une conversation privée en discussion de groupe sans perdre l’historique. Répondez aux questions sur les cartes et consultez les fichiers et l’activité du groupe.",
      "Planifiez des tâches récurrentes dans un groupe. Elles attendent la fin du tour en cours et se mettent en pause après plusieurs échecs consécutifs.",
      "Utilisez les commandes commençant par / pour lancer des compétences en groupe. Vérifiez les modifications proposées avant d’enregistrer un processus comme compétence.",
      "Le contrôle de l’ordinateur utilise le modèle de la conversation. Reprenez la main à tout moment : à la reprise, l’assistant vérifie à nouveau l’écran.",
      "Actualiser la liste des modèles n’interrompt plus une conversation utilisant des outils si son modèle reste disponible.",
      "Si un fichier du projet a été déplacé, son ancien lien peut proposer plusieurs fichiers du même nom pour vous laisser choisir.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Sept employés prédéfinis utilisent désormais Gemini 4 Neon dans le groupe stable à cache élevé au lieu de MiniMax M4. Vos choix manuels de modèles sont conservés.",
      "Lors des relais en groupe, StarAI tente de corriger les affectations non valides et explique les pauses. Sélectionnez « Continuer » pour vérifier à nouveau le dernier résultat.",
      "Le responsable peut examiner le travail en lecture seule avant les corrections. Si vous demandez une vidéo finale, StarAI vérifie le fichier pour ne pas accepter un simple aperçu.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Un clic droit sur un message, une sélection ou une image permet de les citer dans une question. Retirez chaque citation sans perdre votre brouillon.",
      "Sept profils passent d’Opus 5.5 à MiniMax M4 au tarif réduit. Les membres prédéfinis et les nouveaux membres utilisent par défaut le niveau de raisonnement le plus élevé de leur modèle.",
      "Dans les discussions de groupe, dépliez les résumés de raisonnement fournis par le modèle. Tant que le serveur envoie des signaux de présence, trois minutes sans texte ne coupent plus la connexion.",
      "La zone de saisie affiche les @chemins sous forme de noms de fichiers ou de dossiers abrégés. Survolez un nom pour voir le chemin complet ou cliquez pour le modifier.",
      "Par défaut, le relais ne limite plus les tours ni les interventions. Consultez les compteurs, repassez en mode standard ou fixez un budget de jetons dans les informations du groupe. Le travail s’interrompt si une confirmation est nécessaire ou si les rapports se répètent sans progrès.",
      "Le relais attendait parfois votre réponse alors qu’un membre de l’équipe devait décider. En cas de pause, choisissez Continuer pour réexaminer le dernier résultat sans refaire le travail.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "Dans les discussions de groupe, chaque membre utilise la fenêtre de contexte de son modèle. Les anciens messages ne sont condensés qu’en cas de besoin.",
      "Les tâches longues peuvent dépasser 16 cycles ou 32 appels d’outils. Vous pouvez toujours les arrêter à tout moment.",
      "Si une réponse est tronquée, StarAI peut réessayer sans exécuter les appels d’outils incomplets. L’équipe sait qui n’a pas pu répondre.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Créez des coéquipiers IA avec leurs propres connaissances et leur propre mémoire, ou choisissez une équipe prête à réaliser des clips en pixel art ou des mini-séries.",
      "Mentionnez des membres, partagez des images et suivez la répartition des tâches dans les discussions de groupe. Reprenez le travail après une pause.",
      "Écoutez des extraits de voix, créez des voix off et de la musique ou sonorisez vos vidéos dans la discussion. StarAI vous demande de confirmer le coût avant toute génération payante.",
      "Combinez plusieurs types de références pour générer une vidéo. Le délai d’attente peut atteindre 60 minutes pour les tâches longues.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "StarAI reçoit désormais directement du relais les limites de contexte mises à jour, les modèles d'image et de vidéo par défaut de Studio ainsi que les modèles recommandés. Les groupes Gemini utilisent une fenêtre de contexte de 1M par défaut et les modèles recommandés s'affichent épinglés avec une icône de flamme dans le menu des modèles.",
      "Les longues conversations restent fluides lors du défilement vers le haut ou le bas : le contenu hors écran est recyclé tout en conservant un texte lisible plutôt que de clignoter en blanc.",
      "Les simples noms de fichiers mentionnés dans la discussion sont vérifiés dans l'espace de travail de la session active avant de devenir des liens cliquables ; les noms introuvables ou ambigus restent en texte brut.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Prévisualisez vos fichiers locaux DOCX, XLSX, PPTX, PDF, CSV, TSV et Markdown hors ligne dans la discussion, même sans projet ouvert.",
      "Parcourez les pages des PDF et les diapositives ou changez de feuille de calcul. La mise en page de Word et PowerPoint est simplifiée. Ouvrez le fichier dans votre application par défaut pour voir la mise en page originale.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "Avec votre compte StarAI, utilisez la compétence intégrée Grok Imagine 1.5 pour demander une vidéo 720p en format paysage (16:9), portrait (9:16) ou carré (1:1).",
      "Si votre session expire avant le traitement du message, StarAI la renouvelle et réessaie une fois. Les erreurs de connexion indiquent comment vous reconnecter.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Correction des erreurs lorsque l’IA propose ou recherche des préférences globales. Les nouvelles préférences restent à confirmer dans les paramètres de mémoire.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "Si le modèle StarAI sélectionné disparaît après un problème de connexion, StarAI actualise la liste des modèles avant l’envoi du message sans changer de groupe.",
      "Les nouveaux profils autorisent par défaut l’IA à enregistrer des souvenirs en mode Agent. Vos réglages actuels restent inchangés.",
      "Sur macOS, le bouton de fermeture de l’aperçu des images générées ne chevauche plus les commandes de la fenêtre.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "Vous pouvez désormais envoyer des images par défaut à tous les modèles de chat StarAI, y compris les nouveaux. La capacité à interpréter les images dépend du modèle.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Les erreurs réseau et les erreurs temporaires du fournisseur sont désormais relancées jusqu'à ce que la réponse aboutisse ou que vous cliquiez sur Arrêter. Désactivez-le dans les paramètres pour revenir à 10 tentatives au maximum.",
      "Les souvenirs sont enregistrés en fichiers Markdown, et l'outil de mémoire ajoute des notes quotidiennes par projet et un bloc-notes. Les souvenirs existants se chargent sans changement.",
      "L'IA ne peut enregistrer des souvenirs qu'en mode Agent.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Les versions de paquets et les commandes restent du texte dans le chat. Un lien web dont le libellé est un nom de fichier ouvre la page au lieu de rechercher le fichier.",
      "Les liens de fichiers ouvrent le bon fichier à la ligne indiquée, y compris sur les partages réseau Windows et pour les noms contenant @ ou #.",
      "Seuls les liens de conversation complets permettent d’ouvrir ou de joindre une conversation. Un lien intégré à une adresse web ne sélectionne plus de conversation.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "Au démarrage, StarAI ne demande une mise à jour que si la version installée est inférieure à la version minimale prise en charge.",
      "Pour GPT, StarAI privilégie le canal « gpt顶级渠道 », même si son nom comporte un suffixe comme -Pro.",
      "Une tâche en mode Agent peut reprendre là où elle a été interrompue. Si vous l’arrêtez vous-même, elle ne redémarre pas automatiquement.",
      "Votre position de lecture reste stable pendant que le raisonnement s’affiche en continu.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "Au démarrage, StarAI ne demande une mise à jour que si la version installée est inférieure à la version minimale prise en charge.",
      "Pour GPT, StarAI privilégie le canal « gpt顶级渠道 », même si son nom comporte un suffixe comme -Pro.",
      "Une tâche en mode Agent peut reprendre là où elle a été interrompue. Si vous l’arrêtez vous-même, elle ne redémarre pas automatiquement.",
      "Votre position de lecture reste stable pendant que le raisonnement s’affiche en continu.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Correction de la perte récurrente de contexte lors de la réouverture ou reprise de longues sessions après interruption : les entrées système internes orphelines ne dérivent plus en fin d’historique, la compaction s’ancre uniquement sur des messages non système et les sessions déjà affectées sont automatiquement réparées au chargement.",
      "L’effort de raisonnement par défaut des groupes StarAI Claude passe à high, la mention résiduelle de l’identité StarAI est retirée des prompts système des canaux Claude, et un redimensionnement automatique à 2000 px avec note d’échelle de coordonnées et cache par empreinte s’active lorsque les requêtes Anthropic/Claude dépassent 20 images.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "Les nouvelles conversations démarrent en mode Agent par défaut avec un prompt renforcé d’exécution autonome de bout en bout, la fenêtre de contexte par défaut passe à 256K avec prise en charge des fournisseurs StarAI renommés et les canaux Claude utilisent le prompt officiel Claude Code CLI.",
      "Computer Use ajoute le diff visuel, le recadrage zoomé, le micro-traitement par lots, les repères OCR natifs du système et l’isolation de la souris sous Windows ; icônes redessinées en bichromie aurore, fenêtre Windows soignée, messages d’erreur plus clairs et ordre persistant dans la barre latérale.",
      "Correction du défilement automatique qui ramenait vers le bas en remontant pendant la génération, préservation des antislashs Windows dans les liens et images Markdown, suppression de la barre de statut redondante au-dessus de la saisie et correction des boucles de reprise en mode Objectif.",
    ],
  },
  {
    version: "0.0.6",
    highlights: [
      "Les groupes de modèles chinois StarAI utilisent désormais un contexte de 1M et le raisonnement max par défaut, adapté aux niveaux pris en charge. Les autres groupes conservent leurs limites et réglages précédents.",
      "Les tâches Objectif bloquées peuvent essayer jusqu’à trois approches alternatives dans le budget restant. Un message de suivi peut remplacer une exécution bloquée, dont le statut n’occupe plus la zone de saisie.",
      "Les indicateurs de tâches planifiées non lues sont harmonisés dans la barre latérale et la liste des tâches, et disparaissent à l’ouverture de l’exécution.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "Les nouvelles conversations démarrent par défaut en mode Objectif et y restent après l'achèvement, l'arrêt ou la suppression d'une exécution, en affichant le résumé final hors des étapes repliées tout en gardant la barre d'état discrète jusqu'à une intervention nécessaire ; les liens vers des dossiers hors projet s'ouvrent, s'affichent et se copient directement dans le gestionnaire de fichiers du système.",
      "Le contrôle du bureau Computer Use a été amélioré avec le lancement d'applications, les repères Set-of-Marks, le mappage HiDPI, l'assistance à l'élévation sous Windows, un mouvement de souris incurvé et naturel sous Windows et macOS, ainsi qu'une meilleure accessibilité web Chrome/Electron et des diagnostics de capture plus clairs sous macOS.",
    ],
  },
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
