import type { ChangelogEntry } from "./changelog.js";

export const trEntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "Ajan, yeni sonsuz tuvalde görsel ve video oluşturma adımlarını soldan sağa sıralayabilir. Tuval sayfasından ayrılsanız da görevler çalışmaya devam eder.",
      "Projeler artık aynı içerik kitaplığını paylaşıyor. Böylece içerikleri farklı projelerde yeniden kullanabilirsiniz.",
      "Video oluştururken hesabınızda kullanabileceğiniz modeller arasından seçim yapabilirsiniz.",
      "Dijital Çalışanlar özelliği kaldırıldı. Kodlama görevlerini yeniden devredebilirsiniz.",
      "macOS’ta başarısız güncellemelerden sonra kurtarma işlemi iyileştirildi. 0.0.30’dan 0.0.31’e geçmek için yükleyiciyi resmî indirme sayfasından indirip kurulumu bir defaya mahsus elle yapmanız gerekir.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Hedefinizi açıklayın ve dosya ekleyin. Seçtiğiniz projede çalışma başlamadan önce ekibin planını gözden geçirin.",
      "Sohbette bir dosyaya sağ tıklayarak yan panelde önizleyin. Büyük dosyaları sayfa sayfa inceleyin, yerel ses ve video dosyalarını yüklenirken oynatın.",
      "Desteklenen modellerle 4K görsel oluşturmak için isteğinizde 4K belirtin.",
      "Windows ve macOS’ta klasör bağlantıları ve boşluk içeren yollar düzeltildi. Eski sohbetlere yapıştırılan görseller artık daha kolay açılıyor.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Çok sayıda görsel ve video içeren uzun sohbetlerde daha akıcı kaydırma: ekran dışı Markdown blok geri dönüşümü, küçültülmüş satır içi önizlemeler ve duraklatma konumunu koruyan medya yaşam döngüsü.",
      "Bitişik ve klasör biçimindeki @yol başvuruları etkileşimli etiketler olarak gösterilir; görselleri alıntılarken veya indirirken özgün biçim korunur.",
      "İş birliği girişleri Star Agent ve Star Team olarak yeniden adlandırıldı, grup görsel sayısı sınırı kaldırıldı ve onay kartları iyileştirildi.",
      "Bilgisayar denetimine Open Skydive gezinme ve planlama önizlemeleri eklendi; uygulama içi elle güncelleme denetimleri daha önce kapatılan sürümleri yeniden gösterir.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Bire bir sohbeti geçmişini koruyarak grup sohbetine dönüştürün. Soruları kartlardan yanıtlayın, grup panelinde dosyaları ve etkinlikleri inceleyin.",
      "Gruplarda yinelenen görevler planlayın. Görevler mevcut turun bitmesini bekler ve art arda başarısız olursa otomatik olarak duraklatılır.",
      "Grup sohbetinde eğik çizgi komutlarıyla becerileri çalıştırın. Bir iş akışını beceri olarak kaydetmeden önce önerilen değişiklikleri inceleyin.",
      "Bilgisayar denetimi sohbetin modelini kullanır. İstediğiniz zaman denetimi devralabilirsiniz. Devam ettiğinizde asistan ekranı yeniden kontrol eder.",
      "Kullanılan model erişilebilir kaldığı sürece model listesini yenilemek artık araç kullanan sohbetleri kesintiye uğratmaz.",
      "Bir proje dosyası taşındıysa eski bağlantıya tıklayıp aynı adlı dosyalar arasından yeni konumu seçebilirsiniz.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Önceden MiniMax M4 kullanan yedi hazır çalışan artık kararlı, yüksek önbellekli grupta Gemini 4 Neon kullanıyor. Elle seçtiğiniz modeller değişmedi.",
      "StarAI, grup içi görev devirlerinde geçersiz atamaları düzeltmeye çalışır ve duraklamaların nedenini açıklar. Son teslimi yeniden incelemek için “Devam”ı seçin.",
      "Ekip lideri, düzeltmelerden önce çalışmayı salt okunur modda inceleyebilir. Tamamlanmış bir video istediğinizde StarAI, önizlemeyi son sürüm olarak kabul etmemek için çıktı dosyasını kontrol eder.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Bir mesaja, seçili metne veya görsele sağ tıklayıp alıntı yaparak soru sorun. Taslağı kaybetmeden alıntıları tek tek kaldırabilirsiniz.",
      "Yedi hazır profil artık Opus 5.5 yerine indirimli gruptaki MiniMax M4’ü kullanıyor. Hazır ve yeni ekip üyeleri varsayılan olarak modelin desteklediği en yüksek akıl yürütme düzeyini kullanır.",
      "Grup sohbetlerinde modelin sunduğu düşünme özetlerini genişletebilirsiniz. Bağlantı sinyali gelmeye devam ettiği sürece üç dakika metin gelmemesi bağlantıyı kesmez.",
      "Mesaj alanında @yollar kısa dosya veya klasör adlarıyla gösterilir. Tam yolu görmek için üzerine gelin, düzenlemek için tıklayın.",
      "Görev devrinde artık varsayılan olarak tur ve söz hakkı sınırı yok. Sayıları görmek, standart moda dönmek veya token bütçesi belirlemek için grup bilgilerini açın. Onay gerektiğinde veya ilerleme olmadan raporlar tekrarlandığında çalışma duraklar.",
      "Bir ekip üyesinin karar vermesi gerekirken sizden yanıt istenmesine neden olan sorunu düzelttik. Görev devri duraklarsa işi tekrarlamadan son teslimi yeniden incelemek için Devam et’i seçin.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "Grup sohbetlerinde her ekip üyesi kendi modelinin bağlam penceresini kullanır. Eski mesajlar yalnızca gerektiğinde kısaltılır.",
      "Uzun görevler artık 16 turdan veya 32 araç çağrısından sonra da devam edebilir. Çalışmayı istediğiniz an durdurabilirsiniz.",
      "Yanıt yarıda kesilirse StarAI eksik araç çağrılarını çalıştırmadan yeniden deneyebilir. Ekip hangi üyenin yanıt veremediğini görebilir.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Kendi bilgisi ve belleği olan yapay zekâ ekip arkadaşları oluşturun veya piksel sanatı tarzında müzik klipleri ya da kısa diziler için hazır bir ekiple başlayın.",
      "Grup sohbetlerinde ekip arkadaşlarınızı etiketleyin, görsel paylaşın ve görev dağılımını takip edin. Duraklattığınız işe kaldığınız yerden devam edin.",
      "Sohbette ses örneklerini dinleyin, anlatım ve müzik üretin veya videolara ses ekleyin. StarAI, ücretli üretimden önce tutarı onaylamanızı ister.",
      "Video üretiminde farklı referansları birleştirin. Uzun süren işler için 60 dakikaya kadar bekleyebilirsiniz.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "StarAI artık güncel model bağlam sınırlarını, varsayılan Studio görsel ve video modellerini ve önerilen modelleri doğrudan aktarıcıdan alır. Gemini grupları varsayılan olarak 1M bağlam penceresi kullanır ve önerilen modeller model listesinde alev simgesiyle üstte sabitlenir.",
      "Uzun sohbetlerde yukarı veya aşağı kaydırma artık akıcıdır; ekran dışındaki içerik çift yönlü geri dönüştürülürken boş ekran yanıp sönmesi yerine okunabilir metin korunur.",
      "Sohbette geçen yalın dosya adları tıklanabilir bağlantıya dönüştürülmeden önce etkin oturum çalışma alanında doğrulanır; bulunmayan veya belirsiz adlar düz metin olarak kalır.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Bir proje açmadan da yerel DOCX, XLSX, PPTX, PDF, CSV, TSV ve Markdown dosyalarını doğrudan sohbette çevrimdışı önizleyin.",
      "PDF sayfaları ve slaytlar arasında gezinin veya çalışma sayfasını değiştirin. Word ve PowerPoint dosyaları sadeleştirilmiş bir düzende gösterilir. Özgün düzen için dosyayı varsayılan uygulamada açın.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "StarAI hesabınızla yerleşik Grok Imagine 1.5 becerisini kullanarak yatay (16:9), dikey (9:16) veya kare (1:1) biçiminde 720p video isteyebilirsiniz.",
      "Mesaj işlenmeden önce oturumunuzun süresi dolarsa StarAI oturumu yeniler ve bir kez daha dener. Oturum açma hatalarında nasıl yeniden bağlanacağınız gösterilir.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Yapay zekânın genel tercihleri önerirken veya ararken karşılaştığı hatalar düzeltildi. Yeni tercihleri bellek ayarlarında onaylamanız gerekiyor.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "Bağlantı sorunundan sonra seçtiğiniz StarAI modeli kaybolursa StarAI mesajınızı göndermeden önce grubu değiştirmeden model listesini yeniler.",
      "Yeni profillerde yapay zekâ varsayılan olarak Ajan modunda anıları kaydedebilir. Mevcut ayarlarınız değişmez.",
      "macOS’ta oluşturulan görsellerin önizlemesindeki kapatma düğmesi artık pencere denetimleriyle çakışmıyor.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "Artık yeni eklenenler dahil tüm StarAI sohbet modellerine varsayılan olarak görsel gönderebilirsiniz. Görselleri yorumlama desteği modele bağlıdır.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Ağ hataları ve sağlayıcıdaki geçici hatalar artık yanıt başarılı olana veya Durdur'a basana kadar yeniden denenir. Ayarlardan kapatırsanız en fazla 10 deneme sınırına dönülür.",
      "Anılar Markdown dosyaları olarak saklanır; bellek aracına proje başına günlük notlar ve bir karalama defteri eklendi. Mevcut anılar değişmeden yüklenir.",
      "Yapay zekâ anıları yalnızca Agent modunda kaydedebilir.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Sohbetteki paket sürümleri ve komutlar metin olarak kalır. Bağlantı metni bir dosya adı olsa bile web bağlantısı dosyayı aramak yerine web sayfasını açar.",
      "Dosya bağlantıları doğru dosyayı belirtilen satırda açar. Windows ağ paylaşımları ve adında @ veya # bulunan dosyalar da desteklenir.",
      "Bir sohbeti açmak veya iletiye eklemek için tam bir sohbet bağlantısı gerekir. Web adresine gömülü bir sohbet bağlantısı artık sohbet seçmez.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "StarAI, açılışta yalnızca yüklü sürüm desteklenen en düşük sürümden eskiyse güncelleme ister.",
      "StarAI, GPT için adında -Pro gibi bir son ek olsa bile gpt顶级渠道 kanalına öncelik verir.",
      "Kesintiye uğrayan Ajan görevleri kaldıkları yerden devam edebilir. Elle durdurduğunuz görevler kendiliğinden yeniden başlamaz.",
      "Akıl yürütme metni ekrana aktıkça okuduğunuz yer sabit kalır.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "StarAI, açılışta yalnızca yüklü sürüm desteklenen en düşük sürümden eskiyse güncelleme ister.",
      "StarAI, GPT için adında -Pro gibi bir son ek olsa bile gpt顶级渠道 kanalına öncelik verir.",
      "Kesintiye uğrayan Ajan görevleri kaldıkları yerden devam edebilir. Elle durdurduğunuz görevler kendiliğinden yeniden başlamaz.",
      "Akıl yürütme metni ekrana aktıkça okuduğunuz yer sabit kalır.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Kesintiler sonrası uzun oturumları yeniden açarken veya sürdürürken yaşanan tekrarlayan bağlam kaybı giderildi: sahipsiz dahili sistem satırları artık geçmişin sonuna kaymıyor, sıkıştırma sınırları yalnızca kalıcı sistem dışı mesajlara sabitleniyor ve daha önce etkilenen oturumlar yükleme sırasında otomatik olarak onarılıyor.",
      "StarAI Claude gruplarının varsayılan akıl yürütme düzeyi high olarak yükseltildi, Claude kanalı sistem istemlerindeki artık StarAI kimlik metni temizlendi ve Anthropic/Claude istekleri 20 görseli aştığında koordinat ölçeği notu ve içerik özeti önbelleğiyle 2000 px sınırına otomatik küçültme eklendi.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "Yeni sohbetler varsayılan olarak güçlendirilmiş uçtan uca özerk yürütme istemiyle Ajan kipinde başlar; varsayılan bağlam penceresi yeniden adlandırılan StarAI sağlayıcı uyumluluğuyla 256K'ya yükselir ve Claude kanalları resmi Claude Code CLI kimlik istemini kullanır.",
      "Computer Use; görsel fark karşılaştırma, yakınlaştırmalı kırpma, mikro toplu işlem, işletim sistemi yerel OCR SoM ve yalıtılmış Windows fare girişiyle geliştirildi. Aurora çift tonlu iç simgeler, cilalanmış Windows pencere görünümü, anlaşılır hata rehberliği ve kalıcı kenar çubuğu sırası eklendi.",
      "Akış sırasında yukarı kaydırırken aşağı çekme sorunu düzeltildi, Windows Markdown dosya bağlantıları ve görsellerindeki ters eğik çizgiler korundu, giriş alanı üstündeki gereksiz kip durum çubuğu kaldırıldı ve Hedef kipi devam döngüleri giderildi.",
    ],
  },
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
