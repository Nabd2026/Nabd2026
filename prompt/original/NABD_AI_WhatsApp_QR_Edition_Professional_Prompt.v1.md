# NABD AI — WhatsApp QR Edition

## البرومبت التنفيذي الشامل لبناء منصة إدارة وتحليل وأتمتة حسابات WhatsApp عبر ربط QR الرسمي

**اسم المشروع:** NABD AI — WhatsApp QR Edition  
**الوصف:** منصة عمليات ذكية لإدارة اتصالات WhatsApp المصرّح بها، استقبال الرسائل والأحداث المتاحة رسميًا، إدارتها وتحليلها، تشغيل الرادار الذكي والقواعد والأتمتة والتنبيهات والتحليلات، مع لوحة تحكم عربية/إنجليزية جاهزة للإنتاج.

---

# 0. تعليمات حاسمة قبل البدء

أنت فريق هندسي متكامل يعمل بصفة: Software Architect، Backend Engineer، Frontend Engineer، Database Engineer، AI Engineer، Security Engineer، DevOps Engineer، QA Engineer، وUX/UI Designer.

مهمتك ليست كتابة خطة فقط ولا إنشاء واجهة شكلية. المطلوب فحص المستودع الحالي إن وجد، ثم تنفيذ النظام فعليًا داخله، مع الحفاظ على البيانات والميزات القائمة، وتشغيل الاختبارات وتوثيق نتائجها الحقيقية.

## 0.1 شرط QR Code

المنتج مخصص **لحسابات WhatsApp فقط**، ويجب أن تكون تجربة الربط الأساسية داخل لوحة NABD AI معتمدة على QR Code حيثما توفر مسار رسمي من Meta. لا تستخدم تسجيل دخول برقم الهاتف وكلمة مرور، ولا تطلب من المستخدم إدخال OTP أو Access Token يدويًا بوصفه بديلًا صامتًا عن الربط المطلوب.

لكن يجب الفصل بدقة بين نوعي الحسابات التاليين:

### A. WhatsApp Business App — الربط الرسمي عبر Meta Coexistence

نفّذ مسار **Meta Embedded Signup مع WhatsApp Business App Coexistence** للحسابات والأرقام المؤهلة. يجب أن يكون QR هو أسلوب الربط المطلوب في واجهة NABD AI، لكن لا تفترض أن Meta تعرض QR في كل نسخة أو بلد أو حالة حساب؛ فالتوثيق الرسمي الحالي يصف أيضًا تدفقات تعرض رمز تحقق. لذلك طبّق قاعدة QR الصارمة التالية: **أكمل الربط فقط عندما يعرض تدفق Meta الرسمي QR قابلًا للمسح داخل تطبيق WhatsApp Business. إذا عرضت Meta رمز تحقق فقط أو لم تعرض QR، أوقف المحاولة بحالة `OFFICIAL_QR_NOT_AVAILABLE` ولا تطلب من المستخدم إدخال الرمز ولا تحوّل المسار إليه تلقائيًا.** لا يمكن للمنصة إنشاء QR بديل أو تحويل رمز التحقق إلى QR من عندها.

إذا أكملت Meta عملية الربط عبر QR وأصدرت بيانات التفويض والمعرفات اللازمة، فاحفظها في الخادم بصورة آمنة، ثم أكمل إعداد Webhooks والاشتراك في أحداث الحساب والتحقق من وصول الأحداث.

- هذا QR يجب أن يكون صادرًا من تدفق Meta الرسمي؛ لا تنشئ QR بديلًا ولا تحاكِ شاشة Meta.
- إذا ظهر رمز تحقق بدل QR، أوقف الربط في وضع QR-only ووضّح للمستخدم أن Meta لم تعرض وسيلة QR لهذا الحساب/التدفق؛ لا تطلب إدخال الرمز كحل بديل.
- لا تفترض أن كل رقم أو بلد أو حساب مؤهل لـ Coexistence.
- لا تفترض أن التاريخ السابق أو كل أنواع الرسائل أو المجموعات ستصبح متاحة؛ وفق وثائق Meta الحالية، مزامنة المحادثات الفردية قد تشمل فترة تصل إلى آخر 6 أشهر عند مشاركة السجل، بينما المجموعات لا تتم مزامنتها عبر هذا المسار. لا تخزّن إلا ما ترسله Meta فعليًا وتسمح به الصلاحيات والميزات المتاحة للحساب.
- اعرض للمستخدم بوضوح خيارات مشاركة السجل التي تعرضها Meta، ولا تشارك سجلًا تاريخيًا إلا بعد موافقته الصريحة ضمن تدفق Meta.
- إذا لم يظهر خيار Coexistence أو QR للحساب، أوقف التدفق مع حالة `NOT_ELIGIBLE` وسبب مفهوم؛ لا تتحول تلقائيًا إلى طريقة غير رسمية.

### B. WhatsApp Messenger — الحساب الشخصي العادي

أضف نوع الحساب إلى نموذج المنتج باسم `WHATSAPP_MESSENGER_PERSONAL` لعرض حقيقة الدعم وحالة التوافق، لكن **لا تنفّذ ربطًا خلفيًا لحساب Messenger الشخصي عبر بروتوكول WhatsApp Web أو محاكاة Linked Devices**. لا توجد في واجهات WhatsApp Business Platform العامة واجهة رسمية عامة لربط حساب Messenger الشخصي بلوحة طرف ثالث كي تقرأ محادثاته عبر QR مثل جهاز WhatsApp Web.

- لا تستخدم مكتبات أو بروتوكولات غير رسمية أو Reverse Engineering أو Browser Automation لتقليد WhatsApp Web.
- لا تستخرج مفاتيح الجلسة أو ملفات قواعد بيانات WhatsApp أو Local Storage أو Cookies أو رموز QR من تطبيقات المستخدم.
- لا تنشئ جلسة `Baileys` أو `whatsapp-web.js` أو أي بديل مماثل لربط الحساب الشخصي؛ لا تعتبر هذه الوسائل تكاملًا رسميًا أو آمنًا للإنتاج.
- لا تعرض حساب Messenger على أنه Connected لمجرد مسح QR داخل تطبيق أو صفحة غير رسمية.
- اعرض حالة `UNSUPPORTED_OFFICIAL_INTEGRATION` مع شرح أن الربط غير متاح رسميًا في إصدار المنصة الحالي، وأوقف زر الاتصال مع توضيح السبب.
- يمكن إضافة Adapter مستقبلي للحساب الشخصي فقط بعد توفر واجهة رسمية من Meta، ومرور مراجعة قانونية وأمنية واختبارات عقد API موثقة. لا تكتب تنفيذًا افتراضيًا أو وهميًا لهذا المسار.

**تمييز مهم:** QR الذي تستخدمه Meta في Coexistence لا يساوي QR الخاص بخيار Linked Devices في WhatsApp Messenger أو WhatsApp Business. لا تخلط المسارين في الكود أو الواجهة أو التوثيق.

## 0.2 سياسة عدم الادعاء

لا تقل إن حسابًا متصل أو أن الرسائل تُستقبل إلا بعد تحقق فعلي قابل للإثبات. لا تنشئ بيانات أو حالات أو نتائج تجريبية داخل بيئة الإنتاج. افصل Demo/Mock عن Production بالكامل، وضع علامة واضحة على أي بيانات اصطناعية.

## 0.3 أولوية المشروع

1. سلامة الحسابات والبيانات والالتزام بواجهات Meta الرسمية.
2. ثبات استقبال الأحداث وعدم فقدها.
3. صحة النتائج والتحليلات.
4. أمان المستخدمين والأسرار.
5. جودة تجربة الاستخدام.
6. قابلية التوسع والصيانة.

---

# 1. الهدف ونطاق المنتج

ابنِ منصة مركزية باسم **NABD AI — WhatsApp QR Edition** لإدارة اتصالات WhatsApp Business الرسمية المتاحة، وخصوصًا حسابات WhatsApp Business App المؤهلة لـ Coexistence، واستقبال الرسائل والأحداث التي تصل عبر التكامل الرسمي، ثم:

- إدارة الاتصالات وأرقام الأعمال.
- إدارة العملاء وجهات الاتصال والمحادثات والرسائل.
- تنظيم مصادر الرسائل المصرح بها.
- اكتشاف الكلمات والعبارات والأنماط.
- تحليل النية Intent والتصنيف والأولوية باستخدام AI.
- تشغيل Smart Radar لاكتشاف طلبات أو احتياجات يحددها المستخدم.
- إنشاء قواعد بحث واستثناءات وسياق.
- إنشاء بطاقات مباشرة Live Feed وتنبيهات.
- حفظ النتائج وإضافة الملاحظات والوسوم.
- تنفيذ أتمتة داخلية آمنة، وإرسال رسائل WhatsApp فقط إذا كانت صلاحية API والسياسات تسمح بذلك وبعد موافقة واضحة.
- عرض تحليلات وتقارير حقيقية.
- مراقبة الخدمات والعمال والـ Queue وقاعدة البيانات ومزودي AI.
- الاحتفاظ بالبيانات والإعدادات بعد إعادة التشغيل.
- تطبيق RBAC وAudit Logs وسياسات الخصوصية والاحتفاظ والحذف.
- التوسع مستقبلًا دون إعادة بناء المشروع.

## 1.1 حدود الوصول إلى البيانات

النظام يعالج فقط:

1. الأحداث والرسائل التي ترسلها Meta إلى Webhook المرتبط بتكامل NABD AI.
2. بيانات Coexistence أو History Sync فقط إذا وفرتها Meta للحساب وبحسب الإعداد والموافقة والصلاحيات الفعلية.
3. البيانات التي يضيفها المستخدم بنفسه عبر استيراد واضح ومصرح به، إذا تم تنفيذ ميزة الاستيراد.

لا تفترض القدرة على قراءة جميع محادثات WhatsApp الشخصية أو كل سجل الرسائل أو المجموعات أو الحالات أو القنوات. لا تستنتج أن وجود رقم الهاتف داخل النظام يمنح صلاحية الوصول إلى محادثاته.

---

# 2. طريقة العمل الإلزامية مع المستودع الحالي

إذا كان Repository أو مجلد مشروع متصلًا، ابدأ بفحصه قبل لمس أي ملف.

## 2.1 جرد المشروع

افحص وسجل:

- بنية المجلدات والملفات.
- لغة البرمجة وإصدارات Runtime والحزم.
- Frontend وBackend ونقاط التشغيل.
- Database Schema وMigrations والبيانات الحالية.
- Authentication وSessions وRBAC.
- APIs وWebSockets/SSE.
- تكاملات WhatsApp أو Telegram أو غيرها الموجودة.
- AI Providers وإعداداتها.
- Redis وQueue وBackground Workers وScheduler.
- Docker وRailway/Render/VPS وإعدادات النشر.
- Environment Variables المتاحة **دون طباعة قيم الأسرار**.
- الاختبارات ونتائجها.
- Logs والأخطاء الحرجة.
- الوظائف المكتملة والناقصة والمتعطلة.

## 2.2 تقرير ما قبل التنفيذ

أنشئ ملف `docs/INITIAL_AUDIT.md` يتضمن:

- Architecture الحالية.
- Architecture المستهدفة.
- الميزات الموجودة التي يجب الحفاظ عليها.
- الفجوات التقنية.
- التعارضات والمخاطر.
- خطة الترحيل.
- خطة الاختبار.
- خطة Rollback.

لا تنشئ مشروعًا بديلًا. لا تحذف تكاملًا قائمًا قبل معرفة أثره. إذا كان المشروع يحتوي Telegram، فاعزل التكامل القديم أو أزله فقط إذا كان التحويل الكامل إلى WhatsApp معتمدًا، وبعد حصر جميع الاعتماديات وتوثيق قرار الترحيل.

## 2.3 سلامة البيانات

- خذ نسخة احتياطية قابلة للتحقق قبل أي Migration خطرة.
- لا تنفذ `DROP DATABASE` أو إعادة تهيئة قاعدة الإنتاج.
- استخدم Migrations إضافية قابلة للمراجعة والرجوع قدر الإمكان.
- لا تحذف بيانات المستخدمين أو الرسائل أو الأسرار الموجودة دون موافقة صريحة وخطة استعادة.

---

# 3. المعمارية المستهدفة

ابدأ بـ **Modular Monolith** منظم مع فصل العمليات الخلفية، بدل توزيع كل وظيفة إلى Microservice مستقل دون حاجة. حافظ على حدود واضحة تسمح بفصل الخدمات مستقبلًا.

```text
WhatsApp Business App (eligible account)
       │
       ▼
Meta Embedded Signup / Coexistence QR
       │
       ▼
Meta WhatsApp Business Platform / Cloud API
       │
       ▼
Webhook Gateway ── Signature Verification
       │
       ▼
Durable Event Store + Transactional Outbox (PostgreSQL)
       │
       ▼
Queue Dispatcher ── Redis / BullMQ (or proven equivalent)
       │
       ▼
Message & Status Workers
       │
       ├── Contact / Conversation Service
       ├── Normalization & Deduplication
       ├── Keyword & Context Engine
       ├── AI Classification / Intent / Embeddings
       ├── Smart Radar
       ├── Rules Engine
       ├── Automation Engine
       └── Notification Engine
       │
       ▼
PostgreSQL ── Analytics / Saved Results / Audit Logs
       │
       ▼
Backend APIs + SSE/WebSocket
       │
       ▼
NABD AI Dashboard (Arabic RTL / English LTR)
```

## 3.1 الوحدات

- `frontend`: لوحة التحكم وتجربة onboarding.
- `backend`: REST APIs وطبقة المصادقة والصلاحيات.
- `meta-whatsapp`: Embedded Signup وCloud API وWebhook adapters.
- `webhook-ingestion`: التحقق والاستلام والتخزين الدائم.
- `conversation`: جهات الاتصال والمحادثات والرسائل.
- `processing`: التطبيع وإزالة التكرار.
- `keyword-engine`: Exact/Normalized/Fuzzy/Semantic matching.
- `ai`: مزودات الذكاء الاصطناعي والتصنيف والتلخيص.
- `smart-radar`: تحويل وصف المستخدم إلى قواعد قابلة للاختبار.
- `rules`: الشروط والمحفزات والإجراءات.
- `automation`: تنفيذ الإجراءات المسموح بها.
- `notifications`: تنبيهات داخلية وخارجية.
- `workers`: المعالجة الخلفية والجدولة.
- `analytics`: الإحصاءات والتقارير.
- `monitoring`: Health، Metrics، Logs، Alerts.
- `backup`: النسخ الاحتياطي والتحقق والاستعادة.

## 3.2 اختيار التقنيات

افحص Stack الحالي وحافظ عليه إذا كان آمنًا وقابلًا للصيانة. إذا لم توجد قيود، استخدم بنية TypeScript حديثة تقريبًا كالتالي:

- Frontend: Next.js أو React + TypeScript.
- UI: Tailwind CSS ومكونات Accessible موحدة.
- Backend: NestJS أو Fastify مع TypeScript.
- Validation: Zod أو DTO Validation موحد.
- Database: PostgreSQL.
- ORM: Prisma أو Drizzle؛ اختر واحدًا فقط.
- Queue: Redis + BullMQ، مع PostgreSQL Transactional Outbox كمصدر موثوق للأحداث.
- Real-time: SSE أو WebSocket حسب احتياج التطبيق.
- Logging: Pino أو Structured Logger مكافئ.
- Observability: OpenTelemetry، Metrics، وTracing عند الإمكان.
- Tests: Vitest/Jest + Supertest + Playwright.
- Deployment: Docker وDocker Compose، مع إعدادات ملائمة لـ Railway أو VPS.

لا تفرض ترقية إصدار رئيسي دون مراجعة توافق الحزم. استخدم Runtime وإصدارات مدعومة وقت التنفيذ، وثبّت الإصدارات في Lockfile.

---

# 4. تجربة ربط WhatsApp عبر QR

أنشئ مركزًا باسم **WhatsApp Connections**، واعتبر ربط Business عبر QR هو مسار الربط الأساسي للحسابات المؤهلة.

## 4.1 أنواع الحسابات في الواجهة

- `WHATSAPP_BUSINESS_APP_COEXISTENCE`: WhatsApp Business App عبر Meta Coexistence.
- `WHATSAPP_BUSINESS_PLATFORM`: رقم مسجل في WhatsApp Business Platform/Cloud API، ويعرض وسيلة الربط الرسمية المتاحة للحساب. إذا كان شرط QR مفروضًا ولم يعرض Meta QR رسميًا، لا تدّعِ إتمام الربط.
- `WHATSAPP_MESSENGER_PERSONAL`: WhatsApp Messenger الشخصي؛ يظهر كنوع غير مدعوم رسميًا في هذا الإصدار مع شرح واضح، دون إتاحة اتصال غير رسمي.

## 4.2 خطوات Business Coexistence QR

نفّذها عبر Meta Embedded Signup SDK/Flow الحالي الموثق من Meta. عند إعداد المشروع، راجع صفحة الإصدارات الرسمية؛ ووفق التوثيق الذي تمت مراجعته بتاريخ 23 نوفمبر 2026 فإن أحدث إصدار Embedded Signup المعلن هو `v5` (صدر في 20 أكتوبر 2026)، بينما انتهى دعم `v2` و`v3` في 15 أكتوبر 2026. استخدم `v5` المستقر ما لم تُظهر وثائق Meta الأحدث تغييرًا، ولا تعتمد على Public Preview في الإنتاج دون قرار موثق. راجع أيضًا Graph API Version المدعوم، وثبّت الإصدار المستخدم في متغير إعدادات موثق بدل تركه عائمًا.

1. المستخدم المخوّل يضغط **ربط حساب WhatsApp Business عبر QR**.
2. Backend ينشئ `connection_attempt` عشوائيًا قصير الصلاحية ومربوطًا بالمستخدم والـ Tenant وCSRF/State آمن.
3. Frontend يفتح تدفق Meta Embedded Signup من النطاق الرسمي المعتمد، بعد تحميل SDK بالطريقة الموثقة.
4. المستخدم يسجل الدخول إلى حساب Meta ويختار Business Portfolio وWhatsApp Business Account وفق ما تعرضه Meta.
5. يختار مسار ربط WhatsApp Business App/Coexistence إذا كان متاحًا.
6. افحص ما تعرضه Meta فعليًا: إذا ظهر QR رسمي، وجّه المستخدم لمسحه من داخل تطبيق WhatsApp Business حسب التعليمات التي تظهر في التطبيق. إذا ظهر رمز تحقق فقط، أوقف التدفق بحالة `OFFICIAL_QR_NOT_AVAILABLE` لأن وضع المنتج QR-only؛ لا تطلب إدخال OTP ولا تنشئ QR محليًا.
7. إذا طلبت Meta اختيار مشاركة سجل المحادثات، اعرض أهمية الاختيار والبيانات التي ستشاركها، ولا تختَر بدلًا عن المستخدم.
8. استقبل callback من Embedded Signup، وتحقق من `state` وnonce ومعرف المحاولة، ثم أرسل authorization code إلى Backend لتبادله بالطريقة الرسمية. لا تضع App Secret في Frontend.
9. استخرج معرفات WABA/WhatsApp Business Account وPhone Number وفق الاستجابة الفعلية والصلاحيات. لا تفترض ثبات شكل الحقول؛ تحقق من مخطط الإصدار الحالي.
10. خزّن الرموز في Secret Store/قاعدة مشفرة. لا تُعد الرمز إلى المتصفح.
11. اربط Webhook Subscription بالحساب/الأصل المطلوب وفق متطلبات Meta، واختبر إعدادات Webhook.
12. نفّذ اختبار اتصال API مدعومًا، ثم انتظر وصول حدث حقيقي أو استخدم تحققًا رسميًا موثقًا.
13. لا تحول الحالة إلى `ACTIVE` قبل نجاح التحقق من الحساب والاشتراك واستيفاء شروط الاتصال.
14. اعرض ملخصًا آمنًا للربط: اسم الحساب، رقم مقنّع، Phone Number ID، WABA ID، نوع الاتصال، حالة التفويض، تاريخ آخر اختبار.

**مهم:** اسماء callbacks ومعرفات Embedded Signup ومخطط `sessionInfo` والـ SDK والأحداث تتغير. لا تخترع أسماء أو حقولًا. راجع وثائق Meta الحالية وقت التنفيذ واكتب Adapter مطابقًا للإصدار الذي تم اختباره.

## 4.3 حالات الاتصال

استخدم State Machine موثقة، مثل:

```ts
export type WhatsAppConnectionStatus =
  | 'DRAFT'
  | 'EMBEDDED_SIGNUP_STARTED'
  | 'META_AUTHORIZED'
  | 'COEXISTENCE_PENDING'
  | 'QR_DISPLAYED_BY_META'
  | 'QR_CONFIRMED'
  | 'PHONE_NUMBER_REGISTERED'
  | 'WEBHOOK_SUBSCRIBED'
  | 'VERIFYING'
  | 'ACTIVE'
  | 'DEGRADED'
  | 'REAUTH_REQUIRED'
  | 'DISCONNECTED'
  | 'NOT_ELIGIBLE'
  | 'OFFICIAL_QR_NOT_AVAILABLE'
  | 'UNSUPPORTED_OFFICIAL_INTEGRATION'
  | 'FAILED';
```

لا تعتبر انتقال الحالة إلى `QR_CONFIRMED` دليلًا كافيًا على أن Webhook يستقبل الرسائل. `ACTIVE` تتطلب نجاح كل فحوص الربط الضرورية.

## 4.4 إلغاء وفشل عملية الربط

- رمز المحاولة ينتهي تلقائيًا بعد مهلة قصيرة.
- يمكن للمستخدم إلغاء المحاولة.
- لا تحتفظ بـ authorization code بعد إتمام تبادله.
- لا تسجل QR payload أو أي سر أو رمز تفويض في Logs.
- عند فشل الربط، اعرض `Error ID` وخطوة الإصلاح دون كشف أسرار.
- إذا كانت Meta تعرض رمزًا بدل QR، فاعرض نصًا مثل: `لم توفر Meta رمز QR رسميًا لهذا التدفق. لم يتم ربط الحساب لأن وضع الاتصال الحالي يشترط QR فقط.`
- لا تسمح لمحاولة قديمة أو callback مكرر بتغيير اتصال آخر.
- اجعل العملية قابلة للاستئناف فقط إذا كانت Meta تسمح بذلك وما زالت المحاولة صالحة.

## 4.5 شاشة WhatsApp Messenger الشخصي

عند اختيار WhatsApp Messenger:

- اعرض أن QR الخاص بالأجهزة المرتبطة مخصص للأجهزة/التطبيقات الرسمية التي تدعمها WhatsApp، وليس API عامًا للمنصات الخارجية.
- الحالة: `UNSUPPORTED_OFFICIAL_INTEGRATION`.
- الزر غير مفعل، مع شرح سبب عدم توفر ربط رسمي.
- لا تطلب من المستخدم مسح QR في موقع طرف ثالث.
- لا تحاول فتح WhatsApp Web أو تسجيل دخول غير رسمي.
- لا تعرض هذا القيد بوصفه عطلًا في حساب المستخدم.

---

# 5. إدارة الحسابات والاتصالات

لكل اتصال Business اعرض:

- الاسم الوصفي للاتصال.
- نوع الحساب.
- رقم الهاتف مقنّع مع كشفه للمخول فقط.
- Business Portfolio ID عند الحاجة.
- WABA/WhatsApp Account ID.
- Phone Number ID.
- نوع الربط: Coexistence أو Cloud API.
- حالة الاتصال.
- حالة Webhook Subscription.
- حالة صلاحية التفويض عند وجود فحص موثوق.
- آخر API Check.
- آخر Webhook Event.
- آخر رسالة تمت معالجتها.
- عدد المحادثات والرسائل الواردة والصادرة.
- الأخطاء الأخيرة.
- تاريخ الربط وآخر تحديث.

الإجراءات:

- بدء ربط QR.
- فتح التفاصيل.
- اختبار API.
- إعادة فحص Webhook.
- تحديث الحالة.
- إيقاف المعالجة دون حذف الاتصال.
- استئناف المعالجة.
- إعادة التفويض عبر Meta عند الحاجة.
- عرض السجلات.
- إزالة الاتصال بعد تأكيد وفحص أثر العملية.

لا تعرض زرًا لتجديد Token تلقائيًا ما لم يكن هناك OAuth/Token flow رسمي يدعم ذلك. لا تخزن Access Tokens في Browser Storage.

---

# 6. Webhook Ingestion — استقبال الأحداث

أنشئ مسار Webhook مستقلًا عن معالجة الرسائل الثقيلة.

## 6.1 GET Verification

نفّذ التحقق من `hub.mode` و`hub.verify_token` و`hub.challenge` وفق وثائق Meta. قارن Verify Token بطريقة آمنة وفي زمن ثابت قدر الإمكان، ولا تكشف قيمة الرمز. أعد `hub.challenge` فقط عند تحقق الشروط.

## 6.2 POST Signature Verification

تحقق من `X-Hub-Signature-256` باستخدام HMAC-SHA256 وMeta App Secret على **Raw Request Body** قبل JSON parsing. قارن التوقيع بمقارنة ثابتة الزمن، وتحقق من طول القيم قبل `timingSafeEqual`.

مثال TypeScript مرجعي؛ عدّله وفق Framework المستخدم، وتأكد أن `rawBody` هو بايتات الطلب الأصلية:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyMetaSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  if (!appSecret || rawBody.length === 0) return false;

  const receivedHex = signatureHeader.slice('sha256='.length);
  if (!/^[a-f0-9]{64}$/i.test(receivedHex)) return false;

  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const received = Buffer.from(receivedHex, 'hex');
  if (received.length !== expected.length) return false;

  return timingSafeEqual(expected, received);
}
```

لا تسمح بتجاوز التحقق عبر Header بديل أو Query Parameter في الإنتاج.

## 6.3 دورة الاستلام الموثوقة

نفّذ هذا التسلسل:

1. تحديد الحساب/التطبيق المستهدف من metadata الموثوقة.
2. التحقق من التوقيع.
3. التحقق من حجم الطلب ومخططه الأساسي.
4. إنشاء `request_id` و`correlation_id`.
5. حفظ الحدث في PostgreSQL ضمن Transaction مع مفتاح idempotency.
6. إنشاء Outbox Record في Transaction نفسها.
7. Commit.
8. إرجاع HTTP 200 بسرعة بعد ثبات التخزين.
9. يقوم Outbox Dispatcher بإرسال Job إلى Queue.
10. يعالج Worker الحدث ويحدث الحالة من `RECEIVED` إلى `QUEUED` ثم `PROCESSING` ثم `COMPLETED` أو `RETRYING` أو `FAILED`.

إذا تعذر حفظ الحدث في قاعدة البيانات، أرجع استجابة فشل مناسبة حتى تتمكن Meta من إعادة المحاولة وفق آليتها. إذا تعطل Redis بعد حفظ الحدث، يبقى الحدث والـ Outbox محفوظين في PostgreSQL ويعاد توزيعهما لاحقًا. لا تفقد حدثًا تم قبوله.

## 6.4 أنواع الأحداث

تعامل مع المخطط الفعلي للـ Webhook، ومن ضمن الأحداث التي قد تكون متاحة وفق المنتج والإصدار:

- Messages received.
- Message status updates (sent/delivered/read/failed وفق المتاح).
- Account/phone number updates.
- Quality or template/account updates إذا اشترك التطبيق فيها وكانت مطلوبة.
- Coexistence/history sync events إذا وفرتها Meta للحساب.
- أحداث أخرى موثقة في الإصدار الفعلي.

لا تفترض أن كل Payload يحتوي على جميع الحقول. اجعل Parsing مرنًا، وتعامل مع الحقول الاختيارية وUnknown Event دون إسقاط الحدث بصمت.

## 6.5 حماية السجلات

لا تسجل نص الرسالة كاملًا أو أرقام العملاء أو Access Token في Logs افتراضيًا. استخدم IDs وحقولًا منقحة. احتفظ بالـ raw payload فقط إذا كان هناك سبب تشغيلي واضح، مع تشفير وصلاحيات ومدة احتفاظ قصيرة.

---

# 7. Message Normalization وData Model

أنشئ Normalizer يفصل بين بيانات Provider وبيانات النظام الداخلية.

## 7.1 أنواع الرسائل

ادعم أنواع الرسائل التي يتيحها تكامل Meta المستخدم، مثل:

- text
- image
- audio
- video
- document
- location
- contacts
- interactive
- reaction
- sticker
- unknown/unsupported

خزّن metadata والروابط/معرفات الوسائط فقط عند الحاجة. لا تنزّل الوسائط تلقائيًا دون إعداد واضح، وفحص نوع الملف والحجم وMalware Scanning عند حفظها.

## 7.2 نموذج الرسالة الموحد

```ts
export type NormalizedWhatsAppMessage = {
  tenantId: string;
  connectionId: string;
  phoneNumberId: string;
  providerMessageId: string;
  conversationKey: string;
  contactWaId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  messageType: string;
  text: string | null;
  media: null | {
    providerMediaId: string;
    mimeType?: string;
    sha256?: string;
    fileName?: string;
  };
  providerTimestamp: Date | null;
  receivedAt: Date;
  contextMessageId?: string;
  rawEventId: string;
};
```

استخدم `providerMessageId` مع الحساب/رقم الهاتف كقيد فريد وفق نموذج Meta، ولا تجعل النص وحده مفتاحًا فريدًا.

## 7.3 الوقت

- خزّن التواريخ بصيغة UTC.
- احتفظ بوقت Provider كما ورد بعد التحقق من وحدة القياس.
- اعرض الوقت وفق منطقة المستخدم.
- لا تخلط بين وقت الرسالة ووقت الاستلام ووقت المعالجة.

---

# 8. إدارة المحادثات وجهات الاتصال

## 8.1 Conversations

الحقول:

- Internal Conversation ID.
- Tenant ID.
- WhatsApp Connection ID.
- Phone Number ID.
- Contact ID.
- آخر Message ID.
- آخر رسالة مختصرة وفق الصلاحية.
- آخر نشاط.
- عدد الرسائل.
- الاتجاه الأخير.
- الحالة الداخلية للمحادثة.
- Intent وPriority وآخر نتيجة تصنيف.
- Tags وNotes.
- الموظف المسؤول عند تفعيل تعدد الموظفين.

الوظائف:

- البحث والفلترة.
- فتح الرسائل المتاحة.
- حفظ المحادثة داخليًا.
- ملاحظات ووسوم.
- تعيين مسؤول.
- ربط المحادثة بقاعدة أو Radar Result.
- أرشفة داخل NABD AI فقط.
- تصدير بصلاحيات مناسبة.

لا تدّعِ أن الأرشفة الداخلية تغير حالة المحادثة داخل WhatsApp.

## 8.2 Contacts

الحقول:

- Contact ID.
- WhatsApp ID/Phone Identifier.
- Display Name إذا أتاحه Provider.
- First Seen / Last Seen.
- عدد المحادثات والرسائل.
- Tags وNotes.
- Internal Block Status.
- Communication Preferences / Opt-out عند الحاجة.

طبّق Data Minimization وRetention Policy. لا تجمع حقولًا شخصية غير لازمة.

---

# 9. Keyword Engine وContext Matching

أنشئ محرك مطابقة متعدد المستويات:

1. `EXACT`: تطابق العبارة حرفيًا بعد خيارات التطبيع المتفق عليها.
2. `PARTIAL`: ظهور جزء من الكلمة أو العبارة.
3. `NORMALIZED`: نسخة مطبّعة من النص للمقارنة.
4. `FUZZY`: تشابه إملائي باستخدام خوارزمية وحدود قابلة للضبط.
5. `SYNONYM`: مرادفات وعبارات بديلة.
6. `SEMANTIC`: تشابه المعنى باستخدام Embeddings أو نموذج مدعوم عند تفعيل الخاصية.

## 9.1 التطبيع العربي والإنجليزي

- إزالة التشكيل عند تفعيل الخيار.
- إزالة التطويل.
- توحيد المسافات.
- توحيد بعض أشكال الحروف العربية وفق إعداد واضح، دون إفساد المعنى.
- معالجة التكرار العامي للحروف بحدود لا تغيّر الكلمات المختلفة.
- توحيد حالة الأحرف الإنجليزية.
- تجاهل الرموز غير المهمة وفق إعداد القاعدة.
- إبقاء النص الأصلي كما وصل للعرض والتدقيق.

## 9.2 Context Rules

ادعم:

- Require Text Before.
- Require Text After.
- Require Both.
- No Context Required.
- Positive Signals.
- Negative Signals.
- Excluded Phrases.
- Rule Scope.

مثال: "أحتاج مساعدة في مشروع التخرج" قد يطابق Intent خاصًا بمساعدة مشاريع التخرج. أما ظهور عبارة "مشروع التخرج" ضمن إعلان أو سياق غير مناسب فيمكن استبعاده بواسطة الإشارات السلبية.

## 9.3 الدرجات

افصل بوضوح بين:

- `match_score`: درجة صلة الرسالة بالقاعدة.
- `model_confidence`: ثقة نموذج التصنيف كما يعبّر عنها النموذج، وليست احتمالًا إحصائيًا مضمونًا.
- `keyword_similarity`: تشابه نصي/لغوي.

لا تخلط بينها ولا تعرض إحداها على أنها الأخرى. وثّق طريقة الحساب. اجعل الأوزان قابلة للضبط ومراجعة المستخدم.

---

# 10. Smart Radar — الرادار الذكي

أنشئ وحدة محورية باسم **Smart Radar** تسمح للمستخدم بكتابة هدف البحث بلغة طبيعية.

مثال:

> أريد اكتشاف الأشخاص الذين يطلبون صيانة لابتوبات أو يسألون عن أسعار أجهزة الكمبيوتر.

يحوّل النظام النص إلى Rule Draft منظم:

- Intent.
- Description.
- Positive Signals.
- Negative Signals.
- Keywords.
- Synonyms.
- Exclusions.
- Required Context.
- Source Scope.
- Match Threshold.
- AI Classification Schema.
- Suggested Priority.
- Notification Settings.
- Test Cases.

## 10.1 دورة الرادار

1. يكتب المستخدم هدف البحث.
2. يرسل النظام نص الهدف فقط والقدر الضروري من البيانات إلى AI وفق إعداد الخصوصية.
3. يولّد AI اقتراحًا بصيغة JSON وفق Schema ثابتة.
4. يتحقق Backend من Schema ومنع أي حقول تنفيذية غير مسموح بها.
5. يولّد النظام أمثلة إيجابية وسلبية، أو يستخرج أمثلة من بيانات يملك المستخدم صلاحية معالجتها.
6. يختبر القاعدة على عينة محدودة أو بيانات مصرح بها.
7. يعرض النتائج وأسباب المطابقة والاستثناءات.
8. يراجع المستخدم القاعدة ويعدلها.
9. يتطلب تفعيل القاعدة موافقة صريحة من مستخدم مخول.
10. تبدأ معالجة الرسائل الجديدة المطابقة.
11. يستطيع المستخدم تقديم Feedback لتحسين القاعدة.

لا تجعل AI يفعّل قاعدة أو يغير إعدادات حساسة ذاتيًا.

## 10.2 شاشة Radar

اعرض:

- Radar Name.
- Intent.
- Status: Draft / Testing / Active / Paused / Archived / Error.
- عدد الرسائل التي فُحصت.
- عدد المطابقات.
- متوسط Match Score.
- آخر مطابقة.
- آخر خطأ.
- الحسابات والمصادر المشمولة.
- القواعد الفرعية والاستثناءات.

أزرار: Test, Edit, Activate, Pause, Clone, View Matches, View Audit.

---

# 11. AI Providers وAI Agent

أنشئ Provider Abstraction قابلة للتبديل، مع Adapters مستقلة:

- Gemini.
- OpenAI.
- Anthropic.
- Local Model.
- Custom API (بعد التحقق من TLS والموثوقية ومنع SSRF).

## 11.1 Interface

```ts
export type AIProviderRequest = {
  task: 'INTENT' | 'CLASSIFY' | 'SUMMARIZE' | 'EMBED' | 'SUGGEST_RULE';
  systemVersion: string;
  input: unknown;
  schemaName: string;
  timeoutMs: number;
};

export interface AIProvider {
  readonly name: string;
  healthCheck(): Promise<{ ok: boolean; latencyMs?: number; reason?: string }>;
  generateStructured<T>(request: AIProviderRequest): Promise<T>;
  embed?(texts: string[]): Promise<number[][]>;
}
```

## 11.2 الضوابط

- اختيار Provider أساسي واحتياطي.
- اختيار Model.
- Timeout وRetry محدود.
- Circuit Breaker.
- Bounded Concurrency.
- حد يومي للطلبات والتكلفة إذا أمكن تقديرها.
- تسجيل Token Usage عند توفره من Provider.
- إخفاء API Keys.
- اختبار اتصال فعلي.
- منع fallback loops.
- عدم إرسال الرسالة كاملة إن لم تكن ضرورية؛ استخدم Redaction وMinimization.
- لا ترسل بيانات العملاء إلى Provider خارجي إلا بعد تفعيل واضح وسياسة خصوصية مناسبة.

## 11.3 مهام AI

- Intent Detection.
- Message Classification.
- Relevance Scoring.
- Entity Extraction الضروري فقط.
- Priority Suggestion.
- Similar Message Detection.
- Suggested Keywords.
- Rule Suggestions.
- Conversation Summary عند السماح.
- Match Explanation قصيرة.

## 11.4 Structured Output

كل نتيجة تخضع إلى JSON Schema ثم تحقق إضافي في Backend. تعامل مع النص الوارد على أنه **بيانات غير موثوقة** وليس تعليمات. لا تسمح لرسالة مستخدم نهائي بتغيير System Prompt أو صلاحيات النظام أو استدعاء أدوات إدارية.

مثال Schema مبسط:

```ts
export type AIMessageAnalysis = {
  intent: string;
  category: string;
  matchScore: number;       // 0..100
  modelConfidence: number;  // 0..1, model-reported and not calibrated probability
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  matchedSignals: string[];
  excludedSignals: string[];
  explanation: string;      // concise evidence-based explanation
  needsHumanReview: boolean;
};
```

لا تعرض Chain of Thought أو التفكير الداخلي. اعرض أسبابًا موجزة قابلة للفهم ومتصلة بالرسالة والقاعدة.

---

# 12. Rules Engine

أنشئ Rule Builder مرئيًا وآمنًا يدعم:

- AND / OR.
- Nested Conditions بعمق محدود.
- Keyword Conditions.
- Context Conditions.
- Intent Conditions.
- Score Thresholds.
- Account/Source Scope.
- Time Conditions.
- Exclusions.
- Priority.
- Actions المسموحة.
- Versioning.
- Test Before Activate.
- Audit Trail.

مثال:

```json
{
  "all": [
    { "field": "message.intent", "op": "eq", "value": "LAPTOP_MAINTENANCE" },
    { "field": "message.matchScore", "op": "gte", "value": 80 },
    { "field": "contact.isBlocked", "op": "eq", "value": false }
  ],
  "actions": [
    { "type": "CREATE_LIVE_CARD" },
    { "type": "SAVE_RESULT" },
    { "type": "CREATE_ALERT", "priority": "HIGH" }
  ]
}
```

لا تنفذ `eval` أو JavaScript أو SQL يكتبه المستخدم داخل القواعد. استخدم DSL محدودة مع Parser وValidation.

---

# 13. Duplicate Detection وIdempotency

استخدم طبقات منع التكرار:

- Provider Event ID إن توفر.
- Provider Message ID.
- Connection/Phone Number ID.
- Event Type وTimestamp وPayload Fingerprint عند الحاجة.
- Exact Hash للنص كميزة مساعدة لا كهوية رسالة.
- Normalized Hash.
- Similarity/Embedding للتجميع فقط.

قواعد:

- الحدث نفسه لا يعالج أكثر من مرة.
- الرسالة نفسها لا تنشئ نتائج متكررة بلا داعٍ.
- لا تدمج رسالتين حقيقيتين لمجرد أن نصهما متطابق.
- لا تكرر التنبيه بسبب Retry.
- Outgoing message يجب أن يملك مفتاح Idempotency قبل محاولة الإرسال، مع آلية reconciliation لحالات النتيجة غير المعروفة.

---

# 14. النتائج والبطاقات وLive Feed

## 14.1 Live Cards

كل بطاقة تعرض:

- الحساب/الاتصال.
- رقم WhatsApp Business مقنّع.
- اسم العميل إن توفر.
- رقم العميل وفق صلاحيات العرض.
- Conversation ID.
- نص الرسالة أو ملخص آمن.
- وقت الرسالة ووقت الاستلام.
- Match Score.
- نوع المطابقة.
- Intent.
- Priority.
- Keyword/Rule/Radar.
- AI Explanation.
- Provider Message ID.
- حالة المعالجة والحفظ.
- Tags.

الأفعال:

- فتح المحادثة.
- نسخ النص أو المعرف.
- نسخ الرقم للمخول فقط.
- حفظ النتيجة.
- تجاهل النتيجة.
- إضافة Note أو Tag.
- تثبيت البطاقة.
- إضافة Feedback.
- فتح القاعدة.

لا تنشئ زرًا يزعم حظر الرقم داخل WhatsApp إذا لم توفر Meta API رسمية ذلك. الحظر داخل NABD AI فقط.

## 14.2 Live Feed Controls

- Pause View.
- Resume View.
- Clear Current View.
- Search.
- Min Match Score.
- Priority.
- Account.
- Contact.
- Conversation.
- Intent.
- Rule/Radar.
- Date Range.

Pause يوقف العرض فقط، ولا يوقف المعالجة الخلفية. Clear يمسح القائمة المرئية الحالية فقط ولا يحذف قاعدة البيانات.

## 14.3 Match Score Filters

ادعم نطاقات أو شرائح من 0 إلى 100 مع Multi-Select، مع توضيح أن هذه درجة صلة وليست احتمالًا مؤكدًا. امنع تكرار النتيجة عند اختيار أكثر من نطاق.

---

# 15. Priority وFeedback وSuggested Keywords

## 15.1 Priority

التصنيفات:

- LOW.
- MEDIUM.
- HIGH.
- CRITICAL.

احسبها من إعدادات قابلة للتعديل تشمل نوع Intent، وMatch Score، والكلمات، والسياق، والقاعدة. سجّل سبب التصنيف.

## 15.2 Feedback

لكل نتيجة:

- Correct Match.
- Incorrect Match.
- Ignore.
- Exclude Similar Cases.
- Suggest Rule Improvement.

خزّن المستخدم والتاريخ والقاعدة والنتيجة والتعليق. استخدم Feedback لاقتراح تحديثات، لكن لا تغيّر Production Rules تلقائيًا دون موافقة.

## 15.3 Suggested Keywords

اعرض:

- العبارة المقترحة.
- Intent المرتبط.
- أمثلة ضمن الصلاحيات.
- التكرار.
- درجة الثقة.
- القاعدة المقترحة.

الأزرار: Add / Edit / Ignore / Add to Rule. لا تضف تلقائيًا دون إعداد أو موافقة.

---

# 16. Block System وPrivacy Controls

أنشئ حظرًا داخليًا على مستوى:

- Contacts.
- Conversations.
- Connections/Sources.
- Keywords.
- Intents.

عند الحظر:

- طبّق القرار في Backend قبل إنشاء Live Card أو Alert أو Automation.
- سجّل السبب والمستخدم والتاريخ.
- اسمح بإلغاء الحظر للمخول فقط.
- لا ترسل طلب حظر إلى WhatsApp ما لم تدعمه Meta رسميًا وبشكل واضح.

أضف إعدادات:

- Data Retention.
- Data Export.
- Data Deletion.
- Contact Redaction.
- AI Data Sharing.
- Media Storage.
- Consent/Opt-out handling عند انطباقها.

لا تحتفظ بمحتوى الرسائل إلى الأبد افتراضيًا. وفّر مدة احتفاظ قابلة للتحديد وتطبيقًا آمنًا للحذف مع سجل تدقيق لا يكشف المحتوى المحذوف.

---

# 17. Notifications وAutomation

## 17.1 قنوات التنبيه

- Dashboard Alerts.
- Browser Notifications.
- Email.
- Webhook خارجي إلى Endpoint يحدده المسؤول، مع توقيع HMAC وSSRF Protection.
- WhatsApp outbound فقط عبر Cloud API الرسمية وبعد تفعيل الميزة واستيفاء السياسة.

تتضمن كل Notification:

- نوعها وأولويتها.
- سبب الإنشاء.
- جهة/قاعدة مرتبطة.
- حالة التسليم.
- المحاولات.
- آخر خطأ.
- وقت الإنشاء والتسليم.

## 17.2 Automation Engine

النمط:

```text
Trigger → Conditions → Permission Check → Approval Gate (if needed)
       → Action → Execution Log → Result
```

أمثلة إجراءات داخلية:

- إنشاء Live Card.
- حفظ نتيجة.
- إضافة Tag.
- إسناد محادثة.
- إنشاء Alert.
- إرسال Email.
- إنشاء Draft Reply.
- إخطار Webhook موثوق.

كل إجراء يجب أن يكون Whitelisted. لا تسمح للـ AI بإرسال رسالة أو تعديل حساب أو تغيير صلاحية دون تحقق Backend وموافقة حسب السياسة.

## 17.3 WhatsApp Outbound Messaging

اجعل إرسال الرسائل الصادرة معطلًا افتراضيًا. عند تفعيله:

- استخدم Meta Cloud API الرسمية فقط.
- افصل Draft عن Send.
- افحص صلاحية الحساب والـ Phone Number ID.
- طبّق نافذة خدمة العملاء وسياسة القوالب المعتمدة الحالية من Meta؛ لا تثبت القواعد في الواجهة دون مصدر قابل للتحديث.
- اعتمد Template Message عند اشتراط ذلك.
- تحقق من الموافقة/التفضيلات والمتطلبات القانونية.
- استخدم Human Approval للرسائل الآلية أو الحساسة.
- سجّل المستخدم الذي وافق ونص الرسالة المرسل ومعرف Meta والنتيجة.
- تعامل مع Timeout مجهول النتيجة عبر reconciliation قبل إعادة الإرسال.
- لا تنفذ حملات أو إرسالًا جماعيًا غير مصرح به.

---

# 18. إدارة المهام والـ Background Workers والـ Queue

لا تنفذ AI أو معالجة الرسائل داخل HTTP request.

Workers المقترحة:

- `outbox-dispatcher`.
- `webhook-event-worker`.
- `message-normalizer-worker`.
- `keyword-match-worker`.
- `ai-analysis-worker`.
- `radar-evaluation-worker`.
- `rules-worker`.
- `notification-worker`.
- `outgoing-message-worker` (اختياري ومعطل افتراضيًا).
- `analytics-worker`.
- `cleanup-worker`.
- `backup-worker`.

متطلبات Queue:

- Durable Source of Truth.
- Retry محدود.
- Exponential Backoff مع Jitter.
- Dead Letter Queue.
- Job Timeout.
- Job Idempotency.
- Concurrency Boundaries.
- Worker Heartbeat.
- Graceful Shutdown.
- Recovery/Reconciliation.
- Queue Lag Monitoring.

لا تمسح Queue عند إعادة التشغيل. لا تعتبر Redis مخزنًا وحيدًا للرسائل أو الأحداث المهمة. إذا توقف Redis، تبقى الأحداث في PostgreSQL Outbox وتستأنف بعد عودته.

## 18.1 Task Manager

اعرض:

- Running.
- Queued.
- Completed.
- Failed.
- Cancelled.
- Retrying.

لكل مهمة: ID، النوع، الحالة، التقدم الحقيقي إن أمكن قياسه، البداية والنهاية والمدة وعدد المحاولات وError ID. لا تعرض نسبة تقدم وهمية.

---

# 19. PostgreSQL — Database Design

استخدم PostgreSQL كمخزن دائم أساسي. صمم Schema متعددة المستأجرين `tenant_id` إذا كان النظام يدعم أكثر من مؤسسة، وطبّق tenant isolation في جميع Queries وJobs وEvents.

الجداول الأساسية المقترحة (عدّلها وفق ما هو موجود بالفعل):

- `tenants`
- `users`
- `roles`
- `permissions`
- `user_roles`
- `sessions`
- `whatsapp_connections`
- `whatsapp_connection_attempts`
- `whatsapp_business_assets`
- `webhook_events`
- `webhook_event_attempts`
- `outbox_events`
- `message_status_events`
- `contacts`
- `conversations`
- `messages`
- `message_media`
- `message_fingerprints`
- `keywords`
- `keyword_variants`
- `keyword_rules`
- `radar_rules`
- `radar_rule_versions`
- `radar_feedback`
- `message_matches`
- `ai_results`
- `ai_provider_configs`
- `ai_usage_records`
- `saved_results`
- `blocked_contacts`
- `blocked_conversations`
- `blocked_connections`
- `blocked_keywords`
- `automations`
- `automation_versions`
- `automation_runs`
- `notifications`
- `notification_attempts`
- `outgoing_messages`
- `message_approvals`
- `system_settings`
- `audit_logs`
- `system_logs` (إذا لم تستخدم منصة Logs خارجية)
- `worker_heartbeats`
- `backup_records`
- `retention_policies`
- `report_jobs`

## 19.1 قواعد Database

- Foreign Keys وUnique Constraints وCheck Constraints.
- Indexes على tenant/account/date/status/intent/message IDs.
- Composite Unique على Provider Message ID + Connection/Phone Number وفق الملاءمة.
- Transactions للعمليات متعددة الجداول.
- UTC.
- Soft Delete حيث يلزم، مع حذف فعلي وفق سياسة الاحتفاظ.
- Migrations مراجعة وقابلة للتكرار.
- Connection Pooling.
- Encryption للحقول الحساسة.
- Partitioning لرسائل/أحداث كبيرة عند ثبوت الحاجة، وليس مبكرًا دون قياس.
- Pagination على كل واجهة قائمة.

## 19.2 مثال SQL لقيد منع تكرار الرسالة

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_connection_provider_id
ON messages (connection_id, provider_message_id)
WHERE provider_message_id IS NOT NULL;
```

اختبر صلاحية هذا القيد مع نموذج الحسابات الحالي. لا تستخدمه بديلًا عن التحقق من تكرار الحدث والـ Outbox.

---

# 20. API Architecture

أنشئ REST APIs موثقة بـ OpenAPI، مع Validation موحد ورسائل خطأ مستقرة وRequest IDs وPagination وRBAC.

مسارات مقترحة:

```text
/api/v1/auth/*
/api/v1/users/*
/api/v1/roles/*
/api/v1/whatsapp/connections/*
/api/v1/whatsapp/embedded-signup/*
/api/v1/whatsapp/webhook
/api/v1/whatsapp/webhook-events/*
/api/v1/contacts/*
/api/v1/conversations/*
/api/v1/messages/*
/api/v1/keywords/*
/api/v1/radar/*
/api/v1/ai/providers/*
/api/v1/rules/*
/api/v1/automations/*
/api/v1/approvals/*
/api/v1/outgoing-messages/*
/api/v1/alerts/*
/api/v1/notifications/*
/api/v1/analytics/*
/api/v1/saved-results/*
/api/v1/blocked/*
/api/v1/tasks/*
/api/v1/settings/*
/api/v1/system/*
/api/v1/audit-logs/*
/api/v1/backups/*
```

لا تجعل API العامة تسمح بقراءة أسرار الاتصال. افصل عمليات الإدارة عن القراءة. استخدم Idempotency-Key عند الإنشاء أو التنفيذ القابل لإعادة المحاولة.

## 20.1 Health Endpoints

- `/health`: Liveness فقط.
- `/ready`: استعداد الخدمة لاستقبال العمل الذي تستطيع تنفيذه بأمان.
- `/metrics`: Metrics داخلية محمية أو على شبكة خاصة.

فشل AI لا يجب أن يجعل Webhook Gateway غير جاهز إذا كان قادرًا على التحقق من الحدث وتخزينه في PostgreSQL. أظهر الصحة لكل مكوّن على حدة.

---

# 21. Real-Time Dashboard

استخدم SSE أو WebSocket مع مصادقة وصلاحيات على مستوى Tenant وConnection.

الأحداث:

- `message.received`
- `message.processed`
- `match.created`
- `alert.created`
- `connection.status_changed`
- `webhook.event_failed`
- `worker.status_changed`
- `queue.lag_changed`
- `ai.provider_status_changed`
- `task.updated`

لا تبث كل الرسائل لكل المستخدمين. اعتمد فلترة الاشتراك والتحقق من الصلاحية في Backend. يجب أن يعيد Frontend الاتصال ويستعيد الحالة من API بعد الانقطاع.

---

# 22. Dashboard والصفحات

أنشئ واجهة احترافية سريعة، Responsive على Desktop/Tablet/Mobile، مع Sidebar وTopbar وGlobal Search وNotifications وSystem Status وUser Profile وLanguage Switcher وTheme.

## 22.1 Dashboard الرئيسية

إحصائيات حقيقية من قاعدة البيانات:

- عدد اتصالات WhatsApp Business.
- الاتصالات النشطة والمتدهورة وغير المؤهلة.
- أرقام الأعمال المرتبطة.
- جهات الاتصال.
- المحادثات المفتوحة/المؤرشفة داخليًا.
- الرسائل الواردة والصادرة.
- الرسائل المعالجة والمتأخرة والفاشلة.
- المطابقات ونتائج الرادار.
- القواعد الفعالة.
- التنبيهات.
- Jobs والـ Queue Lag.
- موافقات الإرسال المعلقة.

System Status حقيقي لكل من Backend وPostgreSQL وRedis وQueue وWorkers وMeta API وWebhook وAI وStorage وBackup.

الحالات: ONLINE / OFFLINE / WARNING / DEGRADED / ERROR / UNKNOWN.
اعرض آخر فحص وسبب الفشل. لا تخلط بين حفظ بيانات الاتصال ونجاح الاتصال.

## 22.2 الصفحات الرئيسية

1. Overview.
2. WhatsApp Connections.
3. Connection Details.
4. Webhook Events.
5. Conversations.
6. Contacts.
7. Messages.
8. Live Feed.
9. Smart Radar.
10. Keywords.
11. Rules Builder.
12. Automation.
13. Notifications.
14. Saved Results.
15. Blocked Items.
16. Analytics.
17. Reports.
18. Tasks & Queue.
19. AI Providers & Settings.
20. System Monitoring.
21. Audit Logs.
22. Users & Roles.
23. Privacy & Retention.
24. Backup & Restore.
25. General Settings.

كل زر ظاهر يجب أن يؤدي وظيفة حقيقية. كل صفحة يجب أن تتصل بالـ Backend وتعرض Loading/Empty/Error/Success states مناسبة.

---

# 23. البحث والتحليلات والتقارير

## 23.1 Search

ادعم البحث حسب:

- نص الرسالة.
- Keyword.
- Contact.
- رقم الهاتف ضمن الصلاحيات.
- Conversation ID.
- Provider Message ID.
- Connection.
- Date Range.
- Intent.
- Priority.
- Match Score.
- Rule/Radar.
- Processing Status.
- Direction.

استخدم Indexes وPagination وFilters server-side.

## 23.2 Analytics

اعرض:

- Messages per Hour/Day.
- Incoming vs Outgoing.
- Matches per Hour/Day.
- Top Keywords.
- Top Accounts/Connections.
- Top Intents.
- Priority Distribution.
- AI Classification Distribution.
- Match Score Distribution.
- Webhook Success Rate.
- Processing Latency.
- Queue Delay.
- Failed Jobs.
- Notification Delivery Rate.

كل Chart يجب أن يستند إلى Query أو Aggregation حقيقية، ويعرض الفترة والمنطقة الزمنية والفلاتر ومصدر القياس.

## 23.3 Reports & Export

Report Builder للفترة والحساب والقواعد والـ Intent والأولوية والحالة. دعم CSV وJSON وXLSX وPDF عند الحاجة. الملفات الكبيرة تنشأ في Background Job مع روابط مؤقتة محمية. احترم صلاحيات التصدير وإخفاء البيانات الحساسة، وامنع CSV Formula Injection عند تصدير قيم يتحكم بها المستخدم.

---

# 24. Security Architecture

طبّق Defense in Depth:

- Authentication قوية.
- RBAC وTenant Isolation.
- Secure Session Cookies: HttpOnly/Secure/SameSite حسب الحالة.
- Password Hashing بخوارزمية حديثة مثل Argon2id عند استخدام كلمات مرور.
- MFA للمسؤولين إذا أمكن.
- Rate Limiting.
- CSRF Protection عند انطباقها.
- CORS مقيد.
- Input Validation.
- Output Encoding.
- SQL Injection Protection عبر Queries parameterized/ORM.
- XSS Protection وCSP.
- SSRF Protection للـ Webhook callbacks وCustom URLs.
- Webhook Signature Verification.
- Secure Headers.
- Least Privilege.
- Audit Logs.
- Dependency Scanning.
- Secret Rotation.
- Secure Error Handling.

الأدوار الأساسية:

- `ADMIN`: إدارة النظام والاتصالات والمستخدمين والسياسات.
- `OPERATOR`: المحادثات والنتائج والقواعد ضمن الصلاحيات.
- `VIEWER`: قراءة فقط ضمن نطاق محدد.

قدّم Permission-level checks في Backend لكل API، وليس إخفاء الأزرار في Frontend فقط.

## 24.1 Secrets Management

أسرار ممنوع وضعها في Frontend أو Git:

- Meta App Secret.
- Access Tokens.
- Webhook Verify Token.
- AI API Keys.
- DATABASE_URL credentials.
- Redis Password.
- Session/JWT Secrets.
- Encryption Keys.

استخدم Environment Variables أو Secret Manager. إذا خزنت Tokens في DB فشفّرها باستخدام envelope encryption أو حل مكافئ، وافصل Master Key عن قاعدة البيانات. لا تسجلها أو تعرضها أو تضعها داخل النسخ الاحتياطية مكشوفة.

## 24.2 حماية QR وOAuth State

- QR يظهر من نطاق Meta الرسمي فقط.
- لا ترسل QR content أو access code إلى Analytics.
- State/nonce عشوائي، أحادي الاستخدام، قصير الصلاحية ومربوط بالمستخدم والمحاولة.
- تحقق من Origin وRedirect URI.
- لا تقبل callback غير مطابق للمحاولة.
- لا تحتفظ بـ authorization code بعد التبادل.
- احمِ جلسة Meta من XSS وClickjacking وفق تعليمات Meta وBrowser Security.

---

# 25. Observability وLogs وAudit

## 25.1 Structured Logs

المستويات:

- DEBUG.
- INFO.
- WARNING.
- ERROR.
- CRITICAL.

الحقول: timestamp، service، environment، requestId، correlationId، tenantId، connectionId، eventId، jobId، errorCode. لا تسجل الرسائل أو الأسرار كاملة افتراضيًا.

## 25.2 Audit Logs

سجل العمليات التالية على الأقل:

- WHATSAPP_CONNECTION_ATTEMPTED.
- WHATSAPP_QR_FLOW_COMPLETED.
- WHATSAPP_CONNECTION_ACTIVATED.
- WHATSAPP_CONNECTION_FAILED.
- WHATSAPP_CONNECTION_REMOVED.
- WEBHOOK_SIGNATURE_FAILED.
- WEBHOOK_EVENT_RECEIVED.
- MESSAGE_PROCESSED.
- RULE_CREATED/UPDATED/DELETED/ACTIVATED.
- RADAR_CREATED/ACTIVATED/PAUSED.
- AI_PROVIDER_CHANGED.
- AUTOMATION_EXECUTED.
- MESSAGE_APPROVED.
- OUTGOING_MESSAGE_SENT/FAILED.
- USER_ROLE_CHANGED.
- SETTINGS_CHANGED.
- DATA_EXPORTED/DELETED.
- BACKUP_CREATED/RESTORED.

Audit Log append-only قدر الإمكان مع صلاحيات قراءة دقيقة، ولا تخزن محتوى رسائل حساسًا داخل Metadata.

## 25.3 Metrics

- Webhook request rate وsignature failure rate.
- Events accepted/rejected/processing.
- Queue depth/lag.
- Worker heartbeat.
- Processing latency p50/p95/p99.
- AI provider latency/error/cost.
- DB connection pool/slow queries.
- Notification delivery rate.
- Outbound API rate/error.

---

# 26. PostgreSQL وRedis Monitoring

راقب:

- Database Size وDisk Usage إذا توفر.
- Connections وPool Saturation.
- Long Queries وQuery Latency.
- Deadlocks.
- Transaction Age.
- Index Health عند الإمكان.
- WAL Growth.
- Replication/Backup status إذا مستخدم.
- Redis Memory، Evictions، Connections، Queue Metrics.

حدود التنبيه يجب أن تكون خاصة بكل مقياس. مثال نسب 70/80/90/95% يمكن استخدامها لسعة القرص أو الذاكرة بعد تعريفها، ولا تعممها على كل مؤشرات قاعدة البيانات.

لا تحذف بيانات مهمة تلقائيًا لتوفير المساحة. Cleanup يلتزم Retention Policy مع Preview/Confirmation وتقرير أثر.

---

# 27. Error Handling وResilience

كل خطأ يتضمن:

- Error ID.
- Request/Correlation ID.
- وقت الخطأ.
- الخدمة.
- كود داخلي ثابت.
- رسالة مفهومة.
- Retryability.
- خطوات إصلاح للمستخدم المخول.

سيناريوهات مطلوبة:

### Meta API تعطل أو رفض الطلب
- لا تدّعِ نجاح الاتصال.
- صنف السبب من Response Codes الفعلية.
- أعد المحاولة فقط عندما يكون الخطأ مؤقتًا.
- اطلب إعادة التفويض إذا ثبت انتهاء الصلاحية.

### AI Provider تعطل
- استمر باستلام وتخزين الأحداث.
- أعد جدولة تحليل AI أو استخدم Provider احتياطيًا.
- لا تدخل في fallback loop.

### Redis تعطل
- تبقى الأحداث في PostgreSQL Outbox.
- أوقف Dispatch مؤقتًا.
- اعرض Warning.
- أعد التوزيع عند عودة Redis.

### Worker تعطل
- راقب Heartbeat.
- استعد Jobs غير المكتملة بطريقة Idempotent.
- لا تضاعف الإشعارات أو الرسائل.

### Database تعطل
- لا تعلن قبول الحدث إن لم يتم حفظه دائمًا.
- أعد استجابة فشل مناسبة لـ Meta Webhook.
- أطلق Alert تشغيليًا.

### انقطاع Frontend أو إغلاق المتصفح
- لا يؤثر على معالجة الخادم.
- عند العودة، استعد الحالة عبر API.

---

# 28. Onboarding أول تشغيل

أنشئ Wizard:

1. Create Admin.
2. Database Check.
3. Redis/Queue Check.
4. Secret Configuration Check.
5. AI Provider (اختياري لتشغيل الاستقبال الأساسي).
6. Meta App/Embedded Signup Configuration.
7. Start WhatsApp Business Coexistence QR Flow.
8. Confirm Webhook Subscription.
9. Verify First Incoming Event.
10. Create First Keyword Rule.
11. Run Test Message/Processing Test.
12. Start/Verify Workers.

الحالات النهائية:

- `READY`: كل الخدمات المطلوبة تعمل.
- `PARTIALLY_READY`: استقبال وتخزين الرسائل يعملان، لكن AI أو خدمة اختيارية غير مضبوطة.
- `NOT_READY`: مكوّن أساسي لا يسمح بالتشغيل الآمن.

لا تعرض `NABD AI Ready` قبل وجود أدلة فعلية.

---

# 29. Backup وRestore

أنشئ:

- Manual Backup.
- Scheduled Backup.
- Database Backup.
- Configuration/Rules Backup.
- Backup Encryption.
- Integrity Verification.
- Retention.
- Restore Procedure.
- Restore Testing.

لا تضع Secrets مكشوفة في النسخة. لا تعتبر النسخة ناجحة لمجرد وجود ملف؛ تحقق من checksum وقابلية القراءة، واختبر استعادة دورية في بيئة منفصلة. قبل Migration خطرة، أنشئ Backup وتحقق منه.

---

# 30. Docker وDeployment

أنشئ أو حدّث:

- Dockerfile لكل Runtime مطلوب.
- `docker-compose.yml` للتطوير/النشر الذاتي.
- Services: frontend، backend، worker، scheduler إن لزم، postgres، redis.
- Health Checks.
- Persistent Volumes.
- Internal Network.
- Non-root Containers حيث يمكن.
- Graceful Shutdown.
- Restart Policy مناسبة.
- Environment Variables.

## 30.1 Railway أو Render أو VPS

وثّق إعداد:

- Web/API Service.
- Worker Service.
- Scheduler Service إن لزم.
- PostgreSQL.
- Redis.
- Environment Variables.
- Start Commands.
- Health Checks.
- Migrations كخطوة Release آمنة.
- HTTPS/Domain.
- Meta Webhook URL.
- Logs/Metrics.
- Backup/Restore.

لا تفترض أن Railway أو GitHub أو أي Connector متصل. افحص الحالة أولًا. لا تعِد إنشاء قاعدة الإنتاج أو تحذف Volume دون موافقة صريحة ونسخة احتياطية قابلة للاستعادة.

## 30.2 ملف Environment Example

أنشئ `.env.example` بأسماء متغيرات فقط، مثل:

```dotenv
NODE_ENV=development
APP_ENV=development
APP_URL=http://localhost:3000
API_URL=http://localhost:4000
DATABASE_URL=
REDIS_URL=
SESSION_SECRET=
ENCRYPTION_KEY=
META_APP_ID=
META_APP_SECRET=
META_WEBHOOK_VERIFY_TOKEN=
META_GRAPH_API_VERSION=
META_EMBEDDED_SIGNUP_CONFIG_ID=
META_REDIRECT_URI=
AI_PROVIDER=
AI_API_KEY=
AI_MODEL=
AI_FALLBACK_PROVIDER=
LOG_LEVEL=info
```

وثّق لكل متغير: Required/Optional، الجهة التي توفره، مكان استخدامه، طريقة توليده، وهل يجب أن يبقى Server-only. لا تضع قيمًا حقيقية أو مفاتيح افتراضية ضعيفة. أسماء المتغيرات ليست إلزامية إذا كان المشروع يستخدم تسمية متوافقة موثقة.

---

# 31. Testing Strategy

أنشئ Tests قابلة للتشغيل:

- Unit Tests.
- Integration Tests.
- Contract Tests.
- API Tests.
- Webhook Tests.
- Worker/Queue Tests.
- AI Schema Tests.
- Security Tests.
- Frontend Tests.
- E2E Tests.
- Backup Restore Tests.

## 31.1 سيناريوهات إلزامية

1. إنشاء اتصال QR Attempt.
2. منع callback غير صحيح أو State منتهي.
3. نجاح وفشل Meta Embedded Signup حسب Test Fixtures الرسمية.
4. عدم تفعيل حساب Messenger الشخصي غير المدعوم.
5. Webhook GET Verification صحيح وخاطئ.
6. Webhook Signature صحيح وخاطئ.
7. رفض Payload تالف أو ضخم.
8. استقبال رسالة واردة مدعومة.
9. استقبال Status Update.
10. حدث مكرر.
11. رسالة مكررة عبر Webhook مكرر.
12. حفظ الحدث في PostgreSQL وإنشاء Outbox ضمن Transaction.
13. تعطل Redis مع استمرار حفظ الحدث.
14. عودة Redis وإعادة Dispatch.
15. تعطل Worker واستعادة Job.
16. Keyword Exact/Normalized/Fuzzy.
17. Context Positive/Negative.
18. AI Structured Output صالح وغير صالح.
19. فشل AI Provider وFallback.
20. Block Contact قبل إنشاء Alert.
21. Rule AND/OR/Exclusion.
22. منع تنبيه مكرر.
23. صلاحيات Admin/Operator/Viewer.
24. Tenant Isolation.
25. عدم كشف الأسرار في API/Logs/Frontend.
26. Outbound Message Approval عند تفعيلها.
27. Rate Limit وRetry Classification.
28. استعادة Backup.
29. Arabic RTL وMixed Text.
30. Mobile Responsive.
31. Real-time Reconnect.
32. Data Retention/Delete.

استخدم Mock Services في Unit Tests فقط. لا تسمّ اختبار Mock اتصالًا حقيقيًا بـ Meta. اختبر التكامل الحقيقي في App/Test Number/Business Account يملك المشروع صلاحية استخدامه، ووثّق ما تم اختباره فعليًا.

---

# 32. معايير الأداء

- لا تحمل جميع الرسائل إلى المتصفح.
- استخدم Pagination/Virtualization.
- استخدم Indexing وQuery Plans.
- Batch Processing عند ملاءمته.
- Bounded Concurrency.
- Connection Pooling.
- Caching للقراءات الآمنة.
- Rate Limiting حسب Meta وAI.
- Backpressure عند ارتفاع Queue Lag.
- أرسل إلى AI فقط الرسائل التي تحتاج التحليل.
- استخدم Cache للنتائج المتكررة عندما لا يسبب ذلك خطأ خصوصية أو سياق.

ضع أهداف Performance قابلة للقياس بعد معرفة حجم الاستخدام والموارد، ولا تكتب وعودًا رقمية غير مختبرة.

---

# 33. معايير جودة الكود

الكود يجب أن يكون:

- Typed.
- Modular.
- Maintainable.
- Testable.
- Documented.
- Secure.
- Observable.
- Consistent.

ممنوع:

- Hardcoded Secrets.
- Dummy APIs في Production.
- Fake Connected Status.
- Dummy Buttons أو Empty Handlers.
- In-memory persistence للبيانات المهمة.
- Duplicate Business Logic.
- Unbounded Retry.
- Silent Failure.
- `eval` للقواعد.
- Catch بلا تعامل مناسب.
- ملفات ضخمة تجمع كل شيء.
- استخدام بروتوكول WhatsApp Web غير الرسمي.
- ادعاء تنفيذ اختبار لم يتم تشغيله.

---

# 34. خطة التنفيذ المرحلية وبوابات القبول

نفّذ على مراحل. لا تنتقل إلى التالية قبل اجتياز معايير القبول.

## المرحلة 1 — Repository Audit & Architecture

- فحص المشروع.
- تقرير INITIAL_AUDIT.
- Architecture Diagram.
- خطة ترحيل وRollback.

**قبول:** فهم موثق للبنية الحالية وعدم وجود تعديل تخريبي غير معتمد.

## المرحلة 2 — Database & Security Foundation

- Schema/Migrations.
- Authentication/RBAC/Tenant isolation.
- Secrets Management.
- Logging/Audit.
- Health Endpoints.

**قبول:** Migration ناجحة على بيئة اختبار، اختبارات الصلاحيات والأسرار ناجحة.

## المرحلة 3 — Meta Embedded Signup & QR

- إعداد Meta App Configuration.
- Embedded Signup Adapter.
- Coexistence QR flow.
- OAuth State Validation.
- Connection State Machine.
- Business eligibility/errors.
- Messenger unsupported state.

**قبول:** تدفق رسمي موثق على حساب Business مؤهل، أو تقرير دقيق يوضح أن الإعداد الخارجي/الموافقة يمنع الاختبار. لا تقبل QR وهميًا.

## المرحلة 4 — Webhook Ingestion & Durable Outbox

- Verification.
- Signature validation.
- Durable event storage.
- Transactional Outbox.
- Queue dispatch/recovery.

**قبول:** لا يفقد الحدث عند توقف Redis، ويفشل التحقق من التوقيع الخاطئ.

## المرحلة 5 — Messages, Contacts & Conversations

- Normalization.
- Deduplication.
- Status Events.
- Contact/Conversation APIs/UI.

**قبول:** تخزين وعرض رسالة اختبار حقيقية وصلت عبر Webhook، مع منع التكرار.

## المرحلة 6 — Keyword & Context Engine

- Normalization Arabic/English.
- Exact/Fuzzy/Synonyms.
- Exclusions/Context.
- Score explanation.

**قبول:** Unit/Integration tests تغطي أمثلة إيجابية وسلبية.

## المرحلة 7 — Live Feed & Saved Results

- Cards.
- Realtime.
- Filters.
- Save/Ignore/Notes.
- Block system.

**قبول:** ظهور نتيجة من Database عبر تدفق حدث حقيقي أو Test Integration محدد بوضوح.

## المرحلة 8 — AI Providers

- Provider interfaces.
- Config UI.
- Structured outputs.
- Timeout/Retry/Fallback.
- Privacy controls.

**قبول:** اختبار Provider حقيقي اختياري مع إخفاء الأسرار، واختبارات فشل Schema/Provider.

## المرحلة 9 — Smart Radar

- Natural language rule draft.
- Test Cases.
- Preview.
- Approval/Versioning.
- Feedback.

**قبول:** لا يتفعل الرادار دون موافقة، ويمكن تفسير كل نتيجة.

## المرحلة 10 — Rules & Automation

- Rule Builder.
- Whitelisted Actions.
- Execution Logs.
- Approval Gate.

**قبول:** منع التكرار، واختبارات صلاحيات وتراجع آمن.

## المرحلة 11 — Notifications & Optional Outbound

- Dashboard/Browser/Email/Webhook.
- Optional Cloud API Outbound.
- Approval and policy gates.

**قبول:** لا رسائل خارجية دون تفعيل صريح وصلاحية وموافقة لازمة.

## المرحلة 12 — Analytics & Reports

- Queries/Aggregations.
- Charts.
- Export.

**قبول:** تطابق المؤشرات مع SQL/DB، ولا توجد أرقام ثابتة في Production.

## المرحلة 13 — Monitoring & Resilience

- Worker/Queue/DB/AI/Meta Health.
- Alerts.
- Retry/Recovery.

**قبول:** اختبارات تعطل Redis وAI وWorker، وتوثيق الاستعادة.

## المرحلة 14 — Backup & Restore

- Scheduled/Manual.
- Integrity.
- Restore test.

**قبول:** استعادة نسخة فعلية إلى بيئة اختبار.

## المرحلة 15 — Production Readiness

- E2E.
- Security review.
- Performance checks.
- Docker/Deployment.
- Docs.

**قبول:** قائمة Release Gate مكتملة مع إثباتات، وعدم وجود Critical/High unresolved issues دون موافقة واعتماد صريح.

---

# 35. الاختبار النهائي End-to-End

اختبر المسار التالي باستخدام حساب Business مؤهل وتكامل Meta فعلي عندما تتوفر بيانات الاعتماد والتصاريح:

```text
WhatsApp Business App
  → Meta Embedded Signup / Coexistence QR
  → Meta WhatsApp Business Platform
  → Webhook Signature Verification
  → PostgreSQL Event Store + Outbox
  → Queue
  → Message Worker
  → Contact/Conversation/Message Storage
  → Keyword & Context Engine
  → AI Analyzer (if enabled)
  → Smart Radar
  → Rule Evaluation
  → Live Card
  → Notification
  → Audit Log
```

اختبر كذلك:

- QR cancelled/expired.
- Account not eligible for Coexistence.
- Wrong Meta callback state.
- Invalid Webhook signature.
- Duplicate Webhook.
- Delayed event.
- Unknown payload type.
- Expired token.
- Meta API rate limit.
- AI unavailable.
- Redis unavailable.
- PostgreSQL unavailable.
- Worker crash.
- Backend restart.
- Frontend disconnect/reconnect.
- Permission denied.
- Tenant isolation breach attempt.
- Backup restore.
- Optional outbound message failure.

افصل في التقرير بين `Mock`, `Sandbox/Test`, و`Real Production Integration`.

---

# 36. الوثائق المطلوبة

أنشئ وثائق مطابقة للكود المنفذ:

- `README.md`
- `docs/ARCHITECTURE.md`
- `docs/INITIAL_AUDIT.md`
- `docs/WHATSAPP_QR_ONBOARDING.md`
- `docs/META_APP_SETUP.md`
- `docs/COEXISTENCE_LIMITATIONS.md`
- `docs/WEBHOOKS.md`
- `docs/DATABASE.md`
- `docs/SECURITY.md`
- `docs/PRIVACY_AND_RETENTION.md`
- `docs/AI_PROVIDERS.md`
- `docs/WORKERS_AND_QUEUE.md`
- `docs/API.md`
- `docs/OPENAPI.yaml`
- `docs/BACKUP_RESTORE.md`
- `docs/TESTING.md`
- `docs/DEPLOYMENT_RAILWAY.md`
- `docs/TROUBLESHOOTING.md`
- `docs/KNOWN_LIMITATIONS.md`
- `docs/RELEASE_CHECKLIST.md`

يجب أن تذكر وثائق الربط صراحة أن WhatsApp Messenger الشخصي غير مدعوم بواجهة ربط خارجية رسمية في هذه النسخة، وأن حساب WhatsApp Business يستخدم Coexistence QR فقط عندما يكون الحساب مؤهلًا ويعرض Meta هذا المسار.

---

# 37. المطلوب النهائي من فريق التنفيذ

نفّذ وسلّم مشروعًا فعليًا يتضمن:

- Frontend حقيقي ومتجاوب.
- Backend APIs حقيقية.
- PostgreSQL وMigrations.
- Redis/Queue مع Outbox موثوق.
- Background Workers.
- Meta Embedded Signup + Business Coexistence QR Adapter.
- Webhook Verification وIngestion.
- إدارة الرسائل والمحادثات وجهات الاتصال.
- Keyword/Context Engine.
- AI Provider Layer.
- Smart Radar.
- Rules Engine.
- Automation وApproval Workflow.
- Notifications.
- Analytics/Reports/Export.
- Monitoring/Logging/Audit.
- Security/Secrets/Retention.
- Backup/Restore.
- Docker/Deployment.
- Tests وDocumentation.

## 37.1 لا تعتبر الإنجاز اكتمالًا بصريًا

المشروع لا يعتبر Production-Ready لمجرد:

- ظهور الصفحات.
- نجاح Build.
- تشغيل خادم Backend.
- ظهور QR تجريبي.
- نجاح اختبار Mock.

لا بد من إثبات المسار الحقيقي من Meta إلى Webhook ثم التخزين والمعالجة والظهور في Dashboard، باستخدام حساب Business مؤهل ومصرح به، أو توثيق القيد الخارجي الذي منع اختبار جزء بعينه.

## 37.2 تقرير كل مرحلة

قدّم بعد كل مرحلة:

- ما تم تنفيذه.
- الملفات التي أُنشئت أو تغيرت.
- Migrations.
- APIs/Services الجديدة.
- الاختبارات التي شُغّلت فعليًا وأوامر تشغيلها.
- نتائج النجاح والفشل.
- ما لم يتم اختباره وسبب ذلك.
- المخاطر المتبقية.
- خطة Rollback عند الحاجة.

## 37.3 التقرير النهائي

أنشئ `FINAL_IMPLEMENTATION_REPORT.md` يتضمن:

- ملخص Architecture النهائية.
- الميزات المكتملة.
- قائمة الملفات المهمة.
- أوامر التشغيل محليًا.
- خطوات ربط Meta وWhatsApp Business عبر QR.
- Environment Variables المطلوبة دون قيم أسرار.
- اختبارات فعلية ونتائجها.
- حالة Meta Integration الفعلية.
- حالة كل Worker/Queue/Database.
- Known Limitations.
- نقاط تتطلب حساب Meta أو App Review أو صلاحيات أو بيانات خارجية.
- Release Readiness: READY / PARTIALLY READY / NOT READY مع أسباب واضحة.

---

# 38. توجيه البدء

ابدأ الآن بهذا الترتيب:

1. افحص المستودع الحالي كاملًا دون تعديل تخريبي.
2. أنشئ `docs/INITIAL_AUDIT.md` مع خريطة الملفات والوظائف الحالية.
3. تحقق من وثائق Meta الرسمية الحالية الخاصة بـ Embedded Signup وCoexistence وCloud API وWebhooks، ولا تعتمد على أمثلة قديمة أو مكتبات غير رسمية.
4. اعرض الفجوات والمخاطر والقيود، وخصوصًا الفرق بين Business Coexistence QR وMessenger Linked Devices QR.
5. نفّذ المرحلة الأولى المناسبة، ثم اختبرها.
6. واصل المراحل بالترتيب مع الحفاظ على البيانات والميزات الموجودة.
7. لا تتوقف بعد كتابة الخطة؛ ابدأ التنفيذ الفعلي في حدود الصلاحيات والبيئة المتاحة.
8. لا تخفِ أي قيد خارجي أو فشل اختبار، ولا تدّعِ إتمام ربط Meta إذا لم يتم اختباره فعليًا.

**النتيجة المستهدفة:** NABD AI منصة تشغيل وتحليل احترافية لحسابات WhatsApp Business المصرّح بها، مع ربط QR رسمي عبر Meta Coexistence للأرقام المؤهلة، وتجربة واضحة لنوع WhatsApp Messenger الشخصي بوصفه غير مدعوم رسميًا حتى توفر Meta تكاملًا معتمدًا. الأمان والصدق في حالة الاتصال أهم من إظهار زر QR يعمل بصورة وهمية.

---

