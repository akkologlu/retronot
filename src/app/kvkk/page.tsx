import Link from 'next/link'
import { Logo } from '@/components/layout/logo'
import { ArrowLeft } from 'lucide-react'
import { ContactEmail } from '@/components/legal/contact-email'
import { liveReactionsOn } from '@/lib/engagement/flags'

export default function KVKKPage() {
  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border px-8 py-4">
        <div className="mx-auto max-w-4xl flex items-center justify-between">
          <Link href="/" className="hover:opacity-80 transition-opacity">
            <Logo size="sm" />
          </Link>
          <Link
            href="/"
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Home
          </Link>
        </div>
      </header>

      {/* Content */}
      <main id="main-content" className="mx-auto max-w-4xl px-8 py-16">
        <div className="space-y-2 mb-12">
          <h1 className="text-4xl font-bold tracking-tight text-foreground">
            KVKK Aydınlatma Metni
          </h1>
          <p className="text-muted-foreground text-sm">Son güncelleme: 25 Aralık 2026</p>
        </div>

        <div className="prose prose-neutral dark:prose-invert max-w-none space-y-10 text-foreground/90 leading-relaxed">
          {/* Giriş */}
          <section className="space-y-4">
            <p>
              İşbu Aydınlatma Metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu (&quot;KVKK&quot;)
              kapsamında, RetroNot platformunu (&quot;Platform&quot;) kullanan siz değerli
              kullanıcılarımızı, kişisel verilerinizin işlenmesine ilişkin bilgilendirmek amacıyla
              hazırlanmıştır.
            </p>
          </section>

          {/* 1 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">1. Veri Sorumlusu</h2>
            <p>
              KVKK kapsamında veri sorumlusu sıfatıyla hareket eden taraf:
            </p>
            <div className="bg-muted/50 rounded-lg p-6 space-y-1">
              <p className="font-medium text-foreground">RetroNot</p>
              <ContactEmail label="E-posta" />
              <p className="text-foreground/80">Web: retronot.com</p>
            </div>
          </section>

          {/* 2 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              2. İşlenen Kişisel Veriler
            </h2>
            <p>
              Platform üzerinden aşağıdaki kişisel verileriniz işlenmektedir:
            </p>

            <h3 className="text-lg font-medium text-foreground">2.1 Kimlik Bilgileri</h3>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>Ad ve soyad</li>
              <li>Profil fotoğrafı</li>
            </ul>

            <h3 className="text-lg font-medium text-foreground">2.2 İletişim Bilgileri</h3>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>E-posta adresi</li>
            </ul>

            <h3 className="text-lg font-medium text-foreground">2.3 Kullanıcı İşlem Verileri</h3>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>Retrospektif oturumlarında oluşturulan kartlar, yorumlar ve aksiyon maddeleri</li>
              <li>Oylama verileri</li>
              <li>Takım üyeliği ve davet bilgileri</li>
              <li>Oturum geçmişi, kullanım tercihleri ve gördüğünüz son yenilik duyurusu</li>
            </ul>

            <h3 className="text-lg font-medium text-foreground">2.4 İşlem Güvenliği Verileri</h3>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>IP adresi</li>
              <li>Tarayıcı türü ve sürümü</li>
              <li>İşletim sistemi bilgisi</li>
              <li>Oturum açma zaman damgaları</li>
              <li>Çerez ve yerel depolama verileri</li>
            </ul>

            <h3 id="bildirimler" className="scroll-mt-8 text-lg font-medium text-foreground">
              2.5 Bildirim Verileri (İsteğe Bağlı)
            </h3>
            <p>
              RetroNot, takımınızda yeni bir retrospektif başlatıldığında size bildirim gönderebilir.
              Bu özellik, siz bir tarayıcıda açana ve tarayıcınızın sorduğu izni verene kadar
              kapalıdır. Açtığınızda aşağıdaki veriler işlenir:
            </p>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>
                <strong>Tarayıcı aboneliği:</strong> Tarayıcınızın bildirim servisinin, bu tarayıcı
                için mesaj kabul ettiği adres ve mesajları şifrelemekte kullanılan iki anahtar;
                bunlarla birlikte hesabınız, geçerli oturumunuz ve kayıt zamanı. Bildirimleri
                açtığınız her tarayıcı için ayrı bir abonelik tutulur.
              </li>
              <li>
                <strong>Tercihleriniz:</strong> Bildirimlerin hesabınız için açık olup olmadığı,
                kapattığınız takımlar, bildirim sorumuzu ne zaman kapattığınız (&quot;Maybe
                later&quot;) ve kendinize en son ne zaman deneme bildirimi gönderdiğiniz. Tarayıcıya
                ilişkin tercihiniz, o tarayıcının yerel depolamasında da tutulur.
              </li>
              <li>
                <strong>Duyuru kaydı:</strong> Her retrospektifin yalnızca bir kez duyurulması için,
                hangi retrospektifin, hangi takımda, kim tarafından ve ne zaman duyurulduğu.
                Bildirimin kimlere gönderildiğinin listesi tutulmaz.
              </li>
            </ul>
            <p>
              Bildirimleri Ayarlar (Settings) sayfasından dilediğiniz zaman tek bir tarayıcı, tek bir
              takım veya hesabınızın tamamı için kapatabilirsiniz. Platform, bildirimler olmadan da
              aynı şekilde çalışır.
            </p>

            <h3 id="ruh-hali-ve-anketler" className="scroll-mt-8 text-lg font-medium text-foreground">
              2.6 Ruh Hali, Tepki ve Anket Verileri (İsteğe Bağlı)
            </h3>
            <p>
              Retrospektiflerde kullanılması zorunlu olmayan bazı ek özellikler bulunur. Bunları
              kullanırsanız aşağıdaki veriler işlenir:
            </p>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>
                <strong>Ruh hali yanıtı:</strong> Lobide seçtiğiniz ruh hali; hesabınız ve ilgili
                retrospektifle birlikte tutulur. Retrospektif başladığında yanıtlar sayılır ve tek
                tek yanıtlar silinir. Başlamazsa yanıtınız 24 saat içinde silinir ve sayılmaz.
              </li>
              <li>
                <strong>Anket yanıtı:</strong> Seçtiğiniz seçenek; hesabınız ve ilgili anketle
                birlikte tutulur. Anket kapatıldığında yanıtlar sayılır ve tek tek yanıtlar silinir.
                Açık kalırsa yanıtınız 24 saat içinde silinir ve sayılmaz. Anketin sorusunu ve seçeneklerini moderatör yazar; bunlar
                retrospektifle birlikte saklanır.
              </li>
              <li>
                <strong>Kart tepkileri:</strong> Hangi karta hangi tepkileri verdiğiniz. Tepkinizi
                geri alabilmeniz ve her tepkinin bir kez sayılması için hesabınızla birlikte tutulur.
              </li>
              <li>
                <strong>Kart görünümü:</strong> Bir kart için seçtiğiniz görünüm, kartla birlikte
                tutulur.
              </li>
            </ul>
            <p>
              Platform, hangi ruh halini, anket seçeneğini veya tepkiyi kimin seçtiğini moderatör
              dahil diğer kişilere göstermez. Retrospektifteki herkes kaç kişinin yanıt verdiğini
              görür. Ruh hali ve anket toplamları, yanıt verme süresi sona erdikten sonra ve yalnızca
              en az üç yanıt varsa gösterilir. Kart tepkileri ilk tepkiden itibaren sayı olarak
              görünür. Küçük gruplarda toplamlardan kimin ne seçtiği yine de tahmin edilebilir.
              Kartın görünümü, metniyle birlikte, yazma aşaması bittiğinde diğer kişilere görünür.
            </p>
            {liveReactionsOn() && (
              <p>
                Ekranda süzülen canlı tepkiler, adınız olmadan, o anda retrospektifi açık olan
                kişilere iletilir ve saklanmaz.
              </p>
            )}
          </section>

          {/* 3 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              3. Kişisel Verilerin İşlenme Amaçları
            </h2>
            <p>
              Kişisel verileriniz aşağıdaki amaçlarla işlenmektedir:
            </p>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>Platformun sunulması, işletilmesi ve sürdürülmesi</li>
              <li>Kullanıcı kimlik doğrulama ve hesap yönetimi</li>
              <li>Retrospektif oturumlarında gerçek zamanlı işbirliği sağlanması</li>
              <li>
                Kullanılması halinde, ruh hali toplamlarının, kart görünümlerinin, tepkilerin ve
                anket sonuçlarının retrospektifte gösterilmesi
              </li>
              <li>
                Şifre sıfırlama, takım davetleri gibi işlemsel e-postaların gönderilmesi
              </li>
              <li>
                Bildirimleri açtıysanız, takımlarınızdaki yeni retrospektiflerin size bildirilmesi ve
                istediğiniz deneme bildirimlerinin gönderilmesi
              </li>
              <li>Platformun güvenliğinin sağlanması ve kötüye kullanımın önlenmesi</li>
              <li>Kullanım trendlerinin analiz edilerek hizmet kalitesinin artırılması</li>
              <li>Yasal yükümlülüklerin yerine getirilmesi</li>
            </ul>
          </section>

          {/* 4 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              4. Kişisel Verilerin İşlenme Hukuki Sebepleri
            </h2>
            <p>
              Kişisel verileriniz, KVKK&apos;nın 5. maddesi kapsamında aşağıdaki hukuki sebeplere
              dayanılarak işlenmektedir:
            </p>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>
                <strong>Açık rızanız:</strong> Analitik çerezlerin ayarlanması
              </li>
              <li>
                <strong>Sözleşmenin ifası:</strong> Platform hizmetlerinin sunulması, hesap
                oluşturulması ve yönetilmesi
              </li>
              <li>
                <strong>Hukuki yükümlülük:</strong> Yasal düzenlemelere uyum sağlanması
              </li>
              <li>
                <strong>Meşru menfaat:</strong> Platformun güvenliğinin sağlanması, hata takibi ve
                hizmet kalitesinin artırılması
              </li>
            </ul>
          </section>

          {/* 5 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              5. Kişisel Verilerin Aktarılması
            </h2>
            <p>
              Kişisel verileriniz, KVKK&apos;nın 8. ve 9. maddeleri çerçevesinde aşağıdaki
              taraflara aktarılabilmektedir:
            </p>

            <h3 className="text-lg font-medium text-foreground">5.1 Yurt İçi Aktarım</h3>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>Yasal düzenlemeler gereği yetkili kamu kurum ve kuruluşlarına</li>
            </ul>

            <h3 className="text-lg font-medium text-foreground">5.2 Yurt Dışı Aktarım</h3>
            <p className="text-foreground/80">
              Platform altyapısı gereği, kişisel verileriniz aşağıdaki yurt dışında bulunan hizmet
              sağlayıcılarına aktarılabilmektedir:
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border border-border rounded-lg overflow-hidden">
                <thead>
                  <tr className="bg-muted/50">
                    <th className="text-left px-4 py-3 font-medium text-foreground border-b border-border">
                      Hizmet Sağlayıcı
                    </th>
                    <th className="text-left px-4 py-3 font-medium text-foreground border-b border-border">
                      Amaç
                    </th>
                    <th className="text-left px-4 py-3 font-medium text-foreground border-b border-border">
                      Konum
                    </th>
                  </tr>
                </thead>
                <tbody className="text-foreground/80">
                  <tr className="border-b border-border">
                    <td className="px-4 py-3 font-medium">Supabase</td>
                    <td className="px-4 py-3">Veritabanı, kimlik doğrulama ve gerçek zamanlı altyapı</td>
                    <td className="px-4 py-3">ABD / AB</td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-4 py-3 font-medium">Vercel</td>
                    <td className="px-4 py-3">Uygulama barındırma ve edge fonksiyonları</td>
                    <td className="px-4 py-3">Global CDN</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium">Sentry</td>
                    <td className="px-4 py-3">Hata izleme ve performans takibi</td>
                    <td className="px-4 py-3">ABD</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h3 className="text-lg font-medium text-foreground">5.3 Tarayıcı Bildirim Servisleri</h3>
            <p className="text-foreground/80">
              Bildirimleri açtıysanız, bildirimler tarayıcınızın kendi bildirim servisi üzerinden
              iletilir: Google (Chrome ve onu temel alan çoğu tarayıcı), Microsoft (Edge), Mozilla
              (Firefox) veya Apple (Safari ile iPhone ve iPad&apos;deki tüm tarayıcılar). Hangi
              servisin kullanılacağını tarayıcınız belirler. Bu servisler verileri yurt dışında
              işleyebilir ve kendi koşullarına tabidir; 5.2&apos;deki tabloda yer almazlar.
            </p>
            <p className="text-foreground/80">
              Bildirimde retrospektifi başlatan kişinin görünen adı, retrospektifin ve takımın adı ile
              retrospektifin bağlantısı yer alır. İçerik tarayıcınız için şifrelenir; bildirim servisi
              içeriği okuyamaz. Servis, bildirimin hangi tarayıcıya gönderildiğini, RetroNot&apos;tan
              geldiğini, gönderim zamanını ve boyutunu görebilir.
            </p>
          </section>

          {/* 6 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              6. Kişisel Verilerin Saklanma Süresi
            </h2>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>
                <strong>Hesap verileri:</strong> Hesabınız aktif olduğu sürece saklanır. Hesap
                silinmesi halinde 30 gün içinde kaldırılır.
              </li>
              <li>
                <strong>Retrospektif içerikleri:</strong> İlgili takım veya retrospektif var olduğu
                sürece saklanır. Arşivlenen retrospektifler, takım yöneticisi tarafından silinene
                kadar muhafaza edilir.
              </li>
              <li>
                <strong>Ruh hali ve anket yanıtları:</strong> Tek tek yanıtlar, retrospektif lobiden
                çıktığında veya anket kapatıldığında silinir; retrospektif biterken açık olan anket
                onunla birlikte kapanır. O zamana kadar bir yanıt en fazla 24 saat tutulur: daha eski
                yanıtlar saatte bir silinir ve sayılmaz. Geriye yanıt sayısı ve en az üç
                yanıt varsa toplamlar kalır; bunlar retrospektif var olduğu sürece saklanır.
              </li>
              <li>
                <strong>Kart tepkileri ve görünümleri:</strong> Kart var olduğu sürece saklanır.
                Tepkinizi retrospektif bitene kadar geri alabilirsiniz. Tepkileriniz hesabınızla
                birlikte de silinir.
              </li>
              <li>
                <strong>Bildirim abonelikleri:</strong> O tarayıcıda bildirimleri kapattığınızda,
                çıkış yaptığınızda veya başka bir hesap kullandığınızda, bildirim servisi aboneliğin
                artık var olmadığını bildirdiğinde ve hesabınızla birlikte silinir. Hesap başına en
                fazla on abonelik tutulur. Her durumda, RetroNot&apos;u o tarayıcıda 90 gün boyunca
                açmazsanız abonelik silinir; bu kontrol günde bir kez yapılır. Çıkış yapmak tüm
                cihazlarınızdaki oturumları sonlandırır ve oturumu sona ermiş bir tarayıcıya bildirim
                gönderilmez. Bildirimleri yalnızca tarayıcınızın ayarlarından engellerseniz artık
                bildirim gösterilmez, ancak abonelik bu durumlardan biri gerçekleşene kadar kayıtlı
                kalır.
              </li>
              <li>
                <strong>Bildirim tercihleri ve duyuru kayıtları:</strong> Tercihleriniz hesabınızla
                birlikte, bir takıma ilişkin tercihiniz en fazla takım var olduğu sürece saklanır.
                Duyuru kaydı, ilgili retrospektifle birlikte silinir.
              </li>
              <li>
                <strong>İletilemeyen bildirimler:</strong> Bildirim servisinden, 15 dakika içinde
                iletilemeyen bildirimi silmesi istenir. Servisin kendi tuttuğu kayıtlar, kendi
                politikasına tabidir.
              </li>
              <li>
                <strong>Günlük kayıtları:</strong> Sunucu günlükleri ve anonimleştirilmiş analitik
                veriler, operasyonel ve güvenlik amaçlarıyla 90 güne kadar saklanabilir.
              </li>
              <li>
                <strong>Yedeklemeler:</strong> Silme işleminden önce alınmış bir veritabanı yedeği,
                silinen veriyi içermeye devam edebilir.
              </li>
            </ul>
          </section>

          {/* 7 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              7. İlgili Kişinin Hakları (KVKK md. 11)
            </h2>
            <p>
              KVKK&apos;nın 11. maddesi uyarınca, kişisel verilerinize ilişkin aşağıdaki haklara
              sahipsiniz:
            </p>
            <ul className="list-disc pl-6 space-y-2 text-foreground/80">
              <li>Kişisel verilerinizin işlenip işlenmediğini öğrenme</li>
              <li>Kişisel verileriniz işlenmişse buna ilişkin bilgi talep etme</li>
              <li>
                Kişisel verilerinizin işlenme amacını ve bunların amacına uygun kullanılıp
                kullanılmadığını öğrenme
              </li>
              <li>
                Yurt içinde veya yurt dışında kişisel verilerinizin aktarıldığı üçüncü kişileri
                bilme
              </li>
              <li>
                Kişisel verilerinizin eksik veya yanlış işlenmiş olması hâlinde bunların
                düzeltilmesini isteme
              </li>
              <li>
                KVKK&apos;nın 7. maddesinde öngörülen şartlar çerçevesinde kişisel verilerinizin
                silinmesini veya yok edilmesini isteme
              </li>
              <li>
                Düzeltme ve silme işlemlerinin, kişisel verilerinizin aktarıldığı üçüncü kişilere
                bildirilmesini isteme
              </li>
              <li>
                İşlenen verilerin münhasıran otomatik sistemler vasıtasıyla analiz edilmesi
                suretiyle aleyhinize bir sonucun ortaya çıkmasına itiraz etme
              </li>
              <li>
                Kişisel verilerinizin kanuna aykırı olarak işlenmesi sebebiyle zarara uğramanız
                hâlinde zararın giderilmesini talep etme
              </li>
            </ul>
          </section>

          {/* 8 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">8. Başvuru Yöntemi</h2>
            <p>
              Yukarıda sayılan haklarınızı kullanmak için aşağıdaki yöntemlerle başvuruda
              bulunabilirsiniz:
            </p>
            <div className="bg-muted/50 rounded-lg p-6 space-y-3">
              <div>
                <p className="font-medium text-foreground">E-posta ile başvuru:</p>
                <p className="text-foreground/80">
                  10. bölümdeki e-posta adresine, kimliğinizi doğrulayan bilgilerle birlikte
                  talebinizi içeren bir e-posta gönderebilirsiniz.
                </p>
              </div>
            </div>
            <p>
              Başvurularınız, talebinizin niteliğine göre en kısa sürede ve en geç{' '}
              <strong>30 (otuz) gün</strong> içinde ücretsiz olarak sonuçlandırılacaktır. İşlemin
              ayrıca bir maliyet gerektirmesi hâlinde, Kişisel Verileri Koruma Kurulu tarafından
              belirlenen tarifedeki ücret alınabilir.
            </p>
          </section>

          {/* 9 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">
              9. Aydınlatma Metninde Yapılacak Değişiklikler
            </h2>
            <p>
              İşbu Aydınlatma Metni, yasal düzenlemelerdeki değişiklikler veya platformdaki
              güncellemeler doğrultusunda zaman zaman güncellenebilir. Güncellemeler yapıldığında,
              sayfanın üst kısmındaki &quot;Son güncelleme&quot; tarihi değiştirilecektir.
            </p>
            <p>
              Önemli değişiklikler yapılması halinde, Platform üzerinden veya e-posta yoluyla
              bilgilendirme yapılması için makul çaba gösterilecektir.
            </p>
          </section>

          {/* 10 */}
          <section className="space-y-4">
            <h2 className="text-xl font-semibold text-foreground">10. İletişim</h2>
            <p>
              KVKK kapsamındaki haklarınız ve kişisel verilerinizin işlenmesi hakkında sorularınız
              için:
            </p>
            <div className="bg-muted/50 rounded-lg p-6 space-y-1">
              <p className="font-medium text-foreground">RetroNot — Kişisel Veri Koruma Birimi</p>
              <ContactEmail label="E-posta" />
            </div>
            <p>
              Kişisel verilerinizin korunmasına ilişkin detaylı bilgi için{' '}
              <Link
                href="/privacy"
                className="text-primary underline underline-offset-4 hover:text-primary/80 transition-colors"
              >
                Gizlilik Politikamızı
              </Link>{' '}
              inceleyebilirsiniz.
            </p>
          </section>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-border px-8 py-8">
        <div className="mx-auto max-w-4xl flex flex-col md:flex-row items-center justify-between gap-4">
          <Logo size="sm" />
          <div className="flex items-center gap-6 text-xs text-muted-foreground">
            <Link href="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link>
            <Link href="/terms" className="hover:text-foreground transition-colors">Terms of Service</Link>
            <Link href="/cookie-policy" className="hover:text-foreground transition-colors">Cookie Policy</Link>
            <Link href="/kvkk" className="text-foreground font-medium">KVKK</Link>
          </div>
          <p className="text-xs text-muted-foreground/60">© 2026 RetroNot. Tüm hakları saklıdır.</p>
        </div>
      </footer>
    </div>
  )
}
