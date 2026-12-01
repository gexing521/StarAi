import type { ChangelogEntry } from "./changelog.js";

export const trEntries: ChangelogEntry[] = [
  {
    version: "0.0.3",
    highlights: [
      "Sohbet içinde ücretsiz olarak web'de arama yapın ve herkese açık sayfaları okuyun. Arama için API anahtarı gerekmez.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "Yeni sohbetler son konuşmanın grubunu ve modelini kullanır. Mesaj kutusundan proje değiştirebilirsiniz.",
      "Yerel bellek varsayılan olarak açıktır. Yapay zekânın yazması için izin gerekir ve kayıtlı tercihler korunur.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Hizmete ve ücretlendirme grubuna göre model seçmek için StarAI hesabınızla oturum açın. Yeni sohbetlerde varsayılan mod tam otomatiktir.",
    ],
  },
];
