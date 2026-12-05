import type { ChangelogEntry } from "./changelog.js";

export const trEntries: ChangelogEntry[] = [
  {
    version: "0.0.6",
    highlights: [
      "StarAI Çin modeli grupları artık 1M bağlam penceresi ve desteklenen düzeylere uyarlanan varsayılan max düşünme düzeyini kullanır. Diğer grupların önceki sınırları ve varsayılanları korunur.",
      "Hedef görevleri engellendiğinde kalan bütçe içinde en fazla üç alternatif yaklaşım deneyebilir. Takip mesajları engellenen çalışmanın yerini alabilir; engel durumu artık giriş alanını kaplamaz.",
      "Zamanlanmış görevlerin okunmamış göstergeleri kenar çubuğunda ve görev listesinde tutarlı biçimde gösterilir ve çalışma açıldığında temizlenir.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "Yeni sohbetler varsayılan olarak Hedef kipinde başlar ve bir çalıştırma tamamlandığında, durdurulduğunda veya kaldırıldığında bu kipte kalır; son özet daraltılmış adımların dışında doğrudan gösterilir ve durum çubuğu yalnızca müdahale gerektiğinde görünür. Proje dışı ve geçici klasör bağlantıları artık doğrudan sistem dosya yöneticisinde açılır, gösterilir ve kopyalanır.",
      "Computer Use masaüstü denetimi; uygulama başlatma, Set-of-Marks etiketleri, HiDPI koordinat eşleme, Windows yetki yükseltme rehberliği, Windows ve macOS'ta doğal kavisli fare hareketi ile macOS Chrome/Electron web erişilebilirliği ve daha net ekran yakalama tanılamasıyla geliştirildi.",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "Dosyaları sohbet alanının herhangi bir yerine sürükleyin, büyük Markdown önizlemelerinde satır içi görselleri otomatik işleyin ve Dosya Yöneticisi'nde 20 MiB sınırıyla proje araması yapın.",
      "OpenCode teması eklendi, kenar çubuğu ve akıl yürütme kaydırıcısı iyileştirildi; StarAI Claude grupları varsayılan olarak medium kullanır ve yeni görevler aktif oturumun projesinde açılır.",
    ],
  },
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
