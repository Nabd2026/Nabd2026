# NABD AI — WhatsApp QR Edition · الحزمة المتكاملة v2.2

نسخة مطوّرة من البرومبت الأصلي، مع **كود مرجعي مُختبَر** و**حزمة وكيل** و**وثائق تشغيلية** — بتاريخ مراجعة **23 نوفمبر 2026**.

```text
nabd-ai-v2/
├── README.md · CHANGELOG_V1_TO_V2.md · VERIFICATION_REPORT.md      ← ابدأ من هنا
├── prompt/
│   ├── 00_COMPACT_ENTRYPOINT.md            البرومبت المختصر (يُلصق في الوكيل)
│   ├── NABD_AI_MASTER_PROMPT_v2_FULL.md    المرجع الكامل (A عقد · B واقع 2026 · C أقسام v1+ترقيات · D مستقبل)
│   ├── APPENDIX_REFERENCE_SOURCE.md        كل الكود المرجعي في مستند واحد (مولَّد)
│   ├── original/…v1.md · parts/ · build_master_prompt.py     الأصل + مصادر البناء
├── reference-implementation/               monorepo: packages/core · packages/db · apps/api|worker|web (لوحة من 10 صفحات) · db/migrations · Docker/Railway/CI
├── agent-kit/                              AGENTS.md · CLAUDE.md · .claude/{agents,commands,settings.json} · .mcp.json.example
└── docs/                                   14 وثيقة تشغيلية + openapi.yaml
```

## البدء السريع
**أ) مع وكيل برمجي (Claude Code وغيره):** انسخ محتويات `agent-kit/` (بما فيها المجلد المخفي `.claude/`) إلى جذر مستودعك، وضع `prompt/` و`reference-implementation/` و`docs/` فيه، ثم الصق `prompt/00_COMPACT_ENTRYPOINT.md` (أو شغّل `/nabd-audit`). الوكيل سيبدأ بالجرد دون تعديل.

**ب) في محادثة عادية:** ارفق `NABD_AI_MASTER_PROMPT_v2_FULL.md` (أو المختصر ثم الأقسام حسب المرحلة).

**ج) تشغيل الكود المرجعي:**
```bash
cd reference-implementation
npm install
npm run typecheck && npm test && npm run eval   # 141 اختبارًا للنواة، بلا شبكة ولا قاعدة بيانات
npm run keys                         # أسرار جديدة   ·   cp .env.example .env
docker compose up -d db redis && npm run migrate
# أنشئ nabd_api_login وnabd_worker_login حسب docs/DATABASE.md، ثم اضبط BOOTSTRAP_* مؤقتًا:
npm run bootstrap                    # أول مستأجر ومدير مرة واحدة فقط
npm run dev:api & npm run dev:worker & npm run dev:web
```

## ما الجديد جوهريًا
**لوحة NABD (v2.2):** 10 صفحات عربية RTL/إنجليزية (نظرة عامة مع تصدير CSV · بطاقات مباشرة · محادثات بمؤلِّف يشرح سبب الحجب ويرسل **قوالب Meta المعتمدة** · قواعد باختبار جاف وتفعيل بموافقة المدير · رادار ذكي · موافقات الإرسال · حسابات ومزامنة القوالب · إعدادات وWebhooks وتغيير كلمة المرور · **مستخدمون** · مراقبة وتدقيق) + 44 مسار API بصلاحيات صريحة، ومزوّدا AI (Anthropic وOpenAI-compatible بما فيه المحلي). تفاصيلها: `docs/DASHBOARD.md`.

**تدفق الإضافة الحالي:** ربط جهاز واتساب عبر QR للأجهزة المرتبطة مباشرةً، باستخدام Baileys غير الرسمي بعد موافقة صاحب المشروع على المخاطر. Meta ليس مطلوبًا لبدء هذا المسار؛ يبقى مطلوبًا للميزات القديمة المعتمدة على Graph API/Webhooks. الاقتران لا يدمج الرسائل أو السجل أو الإرسال مع محادثات NABD.

بوابة QR قابلة للاختبار · هوية BSUID-aware (usernames) · Embedded Signup v5 + Coexistence · استقبال Webhook ذرّي (outbox) لا يفقد حدثًا · AI آمن (تنقية، مخرجات صارمة، لا تفعيل ذاتي حتى على مستوى قاعدة البيانات) · سياسات إرسال (نافذة 24h، opt-in، ميزانية، موافقة ببصمة المحتوى) · RLS وأقل صلاحية · تغطية لتغييرات Meta 2026 (التسعير، سياسة AI، mTLS). التفاصيل: `CHANGELOG_V1_TO_V2.md`.

## الصدق: ما تحقّقنا منه وما لا
- ✅ **فحوص محلية (16 ديسمبر 2026):** `npm run typecheck` لكل مساحات العمل، `npm test` (142/142)، `npm run eval`، `npm run build:web`، و`npm audit` (0 ثغرات) كلها نجحت بعد تثبيت الاعتماديات. فحص QR على بيئة/حساب حقيقي لم يُنفذ.
- 🟡 **فحص SQL الساكن:** حارس انجراف الأنواع مع الترحيلات يمر؛ لم تُطبَّق الترحيلات على PostgreSQL فعلي ولم تُختبر صلاحيات RLS هنا.
- ❌ **يحتاج بيئة حية:** ربط جهاز QR فعليًا، Redis/BullMQ، PostgreSQL/RLS والترحيل `0006`، والاختبارات التشغيلية تحت حمل.
- 🟡 **وقائع Meta 2026:** بعضها من ملخّصات مزوّدين/مجتمع؛ أعد التحقق من المصدر الرسمي (`docs/SOURCES.md`, `docs/POLICY_WATCH.md`).
التفصيل الكامل: `VERIFICATION_REPORT.md` و`docs/KNOWN_LIMITATIONS.md`. راجع أيضًا `AUDIT_AND_RELEASE_STATUS.md` لتغييرات المراجعة الأخيرة وبنود ما قبل الإنتاج.

- ⏳ **لم يُبنَ بعد:** قناة البريد، إعداد مزوّد AI لكل مستأجر (واجهة)، التقارير المجدولة، محوّل Gemini، Evals المصنِّف الحي — انظر `docs/KNOWN_LIMITATIONS.md`.

> **تنبيه مهم:** Baileys مسار غير رسمي وغير معتمد من WhatsApp أو Meta؛ قد يتوقف أو يقيّد الحساب، ولا يوجد ضمان توافق. الاستعمال محصور بالاقتران للأجهزة المرتبطة فقط في التنفيذ الحالي؛ الرسائل الواردة/الصادرة ومزامنة السجل غير مدعومة، ولا ترسل رسائل عبره. لا تمسح إلا رمز حساب تملكه أو لديك تفويض لإدارته. هذه ليست استشارة قانونية (PDPL/GDPR/شروط Meta).
