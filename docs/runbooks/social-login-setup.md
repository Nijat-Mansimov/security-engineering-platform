# Sosial giriş: GitHub, Google və Microsoft (Outlook) üçün Client ID / Secret almaq

Bu sənəd SEP-in Keycloak giriş səhifəsində görünən "Continue with GitHub / Google /
Microsoft" düymələrini **real işlək** etmək üçün lazım olan bütün addımları təsvir edir.

> Provayderlərin idarə panellərinin menyu adları vaxtaşırı dəyişir. Aşağıdakı yollar
> 2026-cı ilin sonuna uyğundur; bir menyunu tapmasanız, panelin axtarış sahəsində
> "OAuth", "Clients" və ya "App registrations" yazın.

## 0. Ümumi məlumat

| Provayder | Alias | Redirect (callback) URI — lokal |
|---|---|---|
| GitHub | `github` | `http://localhost:18080/realms/sep/broker/github/endpoint` |
| Google | `google` | `http://localhost:18080/realms/sep/broker/google/endpoint` |
| Microsoft | `microsoft` | `http://localhost:18080/realms/sep/broker/microsoft/endpoint` |

- Redirect URI **simvolu-simvoluna** eyni olmalıdır (sonunda `/` yoxdur, `http`, port `18080`).
- İstehsalda (production) URI belə olur:
  `https://<keycloak-hostu>/realms/<realm>/broker/<alias>/endpoint` — o URI-ni də
  provayderə əlavə edin (ya da istehsal üçün ayrıca OAuth tətbiqi yaradın — tövsiyə olunur).
- Secret-lər **yalnız** `.env` faylına yazılır (git-ə düşmür). Heç vaxt commit etməyin,
  chat/e-poçtla göndərməyin.
- Hər provayderdən **iki dəyər** lazımdır: **Client ID** və **Client Secret**.

---

## 1. GitHub

Lazım olan: istənilən GitHub hesabı. Pulsuzdur, yoxlama (review) tələb olunmur.

1. <https://github.com> → sağ yuxarıda profil şəkli → **Settings**.
2. Sol menyunun ən aşağısı → **Developer settings** → **OAuth Apps** → **New OAuth App**
   (ilk dəfədirsə düymə **Register a new application** adlanır).
   - Təşkilat adından yaratmaq istəsəniz: Organization → **Settings** → **Developer settings** → **OAuth Apps**.
3. Formu doldurun:
   - **Application name**: `SEP (local)` — istifadəçi icazə ekranında bu adı görür.
   - **Homepage URL**: `http://localhost:5173`
   - **Application description**: istəyə bağlı.
   - **Authorization callback URL**: `http://localhost:18080/realms/sep/broker/github/endpoint`
   - **Enable Device Flow**: işarələməyin.
4. **Register application** basın.
5. Açılan səhifədə **Client ID** görünür — kopyalayın.
6. **Generate a new client secret** basın (GitHub parolunuzu/2FA-nı təsdiqləyə bilər).
   Secret **yalnız bir dəfə** göstərilir — dərhal kopyalayın.
7. İstəyə bağlı: **Upload new logo** ilə SEP loqosunu əlavə edin.

Qeydlər:
- GitHub OAuth App-da yalnız **bir** callback URL olur. İstehsal üçün ayrıca OAuth App yaradın.
- SEP `user:email` icazəsi istəyir; GitHub yalnız **təsdiqlənmiş əsas e-poçtu** qaytarır.

---

## 2. Google

Lazım olan: Google hesabı. Pulsuzdur. Test rejimində yoxlama tələb olunmur.

### 2.1 Layihə

1. <https://console.cloud.google.com> → yuxarıda layihə seçicisi → **New project**.
2. Ad: `SEP` → **Create** → yaradılan layihəni seçin.

### 2.2 İcazə ekranı (Google Auth Platform)

1. Menyu → **APIs & Services** → **OAuth consent screen** (yeni interfeysdə
   **Google Auth Platform** açılır) → **Get started**.
2. **App information**: App name `SEP`, User support email — öz e-poçtunuz.
3. **Audience**: **External** (istənilən Google hesabı daxil ola bilsin).
   - Yalnız öz Google Workspace domeninizin istifadəçiləri üçünsə: **Internal**.
4. **Contact information**: e-poçtunuz → razılaşmanı qəbul edin → **Create**.
5. **Data access** (Scopes): `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
   kifayətdir (Keycloak bunları özü istəyir; əlavə etmək məcburi deyil). Bunlar
   "həssas olmayan" icazələrdir — Google-un uzun yoxlamasına ehtiyac yoxdur.

### 2.3 Client yaratmaq

1. **Google Auth Platform** → **Clients** → **Create client**
   (köhnə interfeys: **APIs & Services** → **Credentials** → **Create credentials** → **OAuth client ID**).
2. **Application type**: **Web application**. Name: `SEP Keycloak (local)`.
3. **Authorized JavaScript origins**: boş saxlayın.
4. **Authorized redirect URIs** → **Add URI** →
   `http://localhost:18080/realms/sep/broker/google/endpoint`
5. **Create** → açılan pəncərədə **Client ID** və **Client secret** görünür.
   **Secret-i dərhal kopyalayın / JSON-u yükləyin** — Google artıq secret-i sonradan
   tam göstərmir (itirsəniz yenisini yaradırsınız).

### 2.4 Test rejimi və istehsal

- Yeni tətbiq **Testing** statusundadır: yalnız **Audience → Test users** siyahısına
  əlavə etdiyiniz hesablar (100-ə qədər) daxil ola bilər. Öz hesabınızı əlavə edin.
- Hamı üçün açmaq: **Audience** → **Publish app**. Yalnız `openid/email/profile`
  istifadə olunduğu üçün adətən sadəcə brend (ad, loqo, domen, məxfilik siyasəti
  linki) yoxlanılır. İstehsalda domen (`https://...`) tələb olunur — `localhost` yalnız testdə.
- Redirect URI dəyişikliyinin qüvvəyə minməsi bir neçə dəqiqə çəkə bilər.

---

## 3. Microsoft (Outlook.com, Hotmail, Live, iş/məktəb hesabları)

Lazım olan: Microsoft Entra ID **tenant**-ı (pulsuz). Şəxsi Outlook hesabı ilə birbaşa
tətbiq qeydiyyatı artıq dəstəklənmir — əvvəlcə tenant lazımdır:
- Şirkətinizin Microsoft 365 / Azure tenant-ı varsa, ondan istifadə edin
  (amma tətbiq qeydiyyatı icazəsi admin tərəfindən söndürülmüş ola bilər — IT-dən soruşun);
- yoxdursa, <https://azure.microsoft.com/free> ilə pulsuz Azure hesabı açın — tenant avtomatik yaranır.

### 3.1 Tətbiq qeydiyyatı

1. <https://entra.microsoft.com> → **Entra ID** (və ya **Identity**) → **App registrations** → **New registration**.
   (Alternativ: <https://portal.azure.com> → "App registrations" axtarın.)
2. **Name**: `SEP`.
3. **Supported account types** — vacib seçim:
   **Accounts in any organizational directory (Any Microsoft Entra ID tenant – Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)**.
   Outlook.com/Hotmail girişi üçün məhz bu seçim lazımdır.
4. **Redirect URI**: platforma **Web** →
   `http://localhost:18080/realms/sep/broker/microsoft/endpoint`
5. **Register**.
6. **Overview** səhifəsində **Application (client) ID** — bu sizin **Client ID**-dir. Kopyalayın.
   (Directory (tenant) ID lazım deyil — `.env`-də `MICROSOFT_OAUTH_TENANT=common` qalır.)

### 3.2 Client secret

1. Sol menyu → **Certificates & secrets** → **Client secrets** → **New client secret**.
2. Description: `SEP Keycloak`; **Expires**: məsələn 12 və ya 24 ay.
3. **Add** → cədvəldə **Value** sütununu kopyalayın (**Secret ID deyil!**).
   Value yalnız indi göstərilir.
4. Bitmə tarixini təqvimə qeyd edin — vaxtı bitəndə Microsoft girişi dayanır;
   yeni secret yaradıb `.env`-i yeniləyin və `make social-login` işə salın.

### 3.3 İcazələr

- **API permissions**-da `Microsoft Graph → User.Read (Delegated)` artıq var — kifayətdir.
- Admin consent lazım deyil.
- Başqa şirkətlərin iş hesabları üçün: bəzi tenant-lar "yoxlanılmamış nəşriyyatçı"
  tətbiqlərinə icazəni bloklayır. İstehsalda **Branding & properties** →
  **Publisher verification** (Microsoft Partner hesabı ilə) tamamlayın.

---

## 4. Dəyərləri SEP-ə yazmaq

1. `security-engineering-platform/.env` faylını açın (sahələr artıq boş halda var):

   ```dotenv
   GITHUB_OAUTH_CLIENT_ID=<GitHub Client ID>
   GITHUB_OAUTH_CLIENT_SECRET=<GitHub Client secret>
   GOOGLE_OAUTH_CLIENT_ID=<...>.apps.googleusercontent.com
   GOOGLE_OAUTH_CLIENT_SECRET=<Google Client secret>
   MICROSOFT_OAUTH_CLIENT_ID=<Application (client) ID>
   MICROSOFT_OAUTH_CLIENT_SECRET=<Client secret Value>
   MICROSOFT_OAUTH_TENANT=common
   ```

   Yalnız bəzilərini qurmaq olar — açarı yazılmamış provayderin düyməsi gizlənir.

2. Terminalda:

   ```sh
   cd ~/develop/security-engineering-platform
   make social-login
   ```

   Hər provayder üçün `enabled` və ya `skipped/disabled` yazılır. Secret-lər çap olunmur.
   Skripti istənilən qədər təkrar işə salmaq təhlükəsizdir.

3. Yoxlama: <http://localhost:5173> → **Sign in** → **Continue with …** → provayderdə
   icazə verin → SEP-ə qayıtmalısınız. İlk girişdə Keycloak profil məlumatlarını
   (istifadəçi adı, ad) təsdiqləməyi istəyə bilər.

## 5. Hesabların birləşdirilməsi

- **GitHub / Google**: e-poçt provayder tərəfindən təsdiqlənib. Eyni e-poçtla SEP hesabı
  varsa, Keycloak onu təsdiq üçün mövcud parolu soruşub birləşdirir.
- **Microsoft**: multi-tenant e-poçt iddiaları təsdiqlənməmiş ola bilər (nOAuth riski),
  ona görə e-poçta etibar edilmir; mövcud hesabla birləşdirmə əlavə təsdiq tələb edir.
- SEP istifadəçi adı `preferred_username`-dan götürülür: GitHub login adı, və ya
  e-poçtun `@`-dan əvvəlki hissəsi.

## 6. Problemlərin həlli

| Xəta | Səbəb / həll |
|---|---|
| `redirect_uri_mismatch` (Google), `The redirect_uri is not associated with this application` (GitHub), `AADSTS50011` (Microsoft) | Provayderdəki Redirect URI bölmə 0-dakı ilə eyni deyil (port, `http`/`https`, sondakı `/`). |
| `invalid_client` / `AADSTS7000215` | Client ID və ya secret səhvdir; Microsoft-da **Secret ID** əvəzinə **Value** yazılmalıdır. |
| `AADSTS7000222` | Microsoft secret-in vaxtı bitib — yenisini yaradın. |
| `Access blocked: app has not completed verification` / `403 access_denied` (Google) | Tətbiq Testing rejimindədir və hesab Test users-da yoxdur. |
| `AADSTS50020` və ya personal hesab qəbul edilmir | Supported account types "personal Microsoft accounts" daxil deyil — **Authentication** bölməsində dəyişin (və ya tətbiqi yenidən yaradın). |
| Düymə görünmür | `.env`-də həm ID, həm secret yazılmayıb və ya `make social-login` işə salınmayıb. |

## 7. Təhlükəsizlik

- Secret sızarsa: provayderdə dərhal ləğv edin (GitHub: secret-i sil; Google: client secret-i
  dəyiş; Microsoft: secret-i sil), yenisini `.env`-ə yazın, `make social-login`.
- Lokal və istehsal üçün **ayrı** OAuth tətbiqləri istifadə edin.
- İstehsal secret-lərini secret manager-da saxlayın (bax `docs/runbooks/secret-rotation.md`).
