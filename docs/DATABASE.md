# قاعدة البيانات

المرجع: `reference-implementation/db/migrations/0001…0005`. شغّل `npm run migrate` فقط مع `MIGRATION_DATABASE_URL` بدور مالك القاعدة. لم يعد مسموحًا بالرجوع تلقائيًا إلى `DATABASE_URL` حتى لا تُنفّذ الهجرات بدور التطبيق.

## أدوار التشغيل (إلزامية)

الهجرة `0004` تنشئ مجموعة `nabd_app`، والهجرة `0005` تنشئ مجموعة `nabd_worker` وتفصل صلاحيات الـ API عن مهام العامل. بعد الهجرات، أنشئ حسابي الدخول مرة واحدة بدور المالك:

```sql
CREATE ROLE nabd_api_login LOGIN PASSWORD '<قوية>' IN ROLE nabd_app;
CREATE ROLE nabd_worker_login LOGIN PASSWORD '<قوية>' IN ROLE nabd_worker;
```

استخدم `DATABASE_URL` للـ API فقط و`WORKER_DATABASE_URL` للعامل. لا تستخدم مالك القاعدة أو superuser في أي خدمة. إذا كان حساب موجود مسبقًا، افحص عضوياته وصلاحياته المباشرة قبل تعديلها؛ لا تستخدم حسابًا عضوًا في `neondb_owner` أو دورًا واسعًا مثل `neondb_readwrite`/`read_write`. الحساب السابق `nabd_login` لا يُستخدم تلقائيًا؛ استخدم `nabd_api_login` جديدًا بهذه العضوية المحددة فقط.

`nabd_app` يستطيع الوصول إلى بيانات المستأجر ضمن RLS، وإدخال Webhooks/Outbox، وقراءة مؤشرات العامل. لا يستطيع استدعاء وظائف المطالبات أو الاحتفاظ الشامل. `nabd_worker` يستطيع تنفيذ مهام الطوابير والاحتفاظ عبر الوظائف المحددة، ويعمل على بيانات المستأجر ضمن RLS. كلا الدورين لا يملكان صلاحية تعديل/حذف سجل التدقيق أو أحداث الموافقة/حالة الرسائل.

## إنشاء أول مستأجر ومدير

بعد `npm install` و`npm run migrate`، عيّن مؤقتًا المتغيرات التالية في البيئة (لا تحفظها في المستودع ولا ترسلها في المحادثة):

- `BOOTSTRAP_TENANT_NAME`
- `BOOTSTRAP_ADMIN_EMAIL`
- `BOOTSTRAP_ADMIN_PASSWORD` (12 حرفًا على الأقل)

ثم شغّل `npm run bootstrap`. يستخدم السكربت `MIGRATION_DATABASE_URL`، ويعمل مرة واحدة فقط عندما تكون جداول المستأجرين والمستخدمين فارغة، ويكتب حدث تدقيق. لا يطبع كلمة المرور. بعد نجاحه احذف متغيرات التهيئة المؤقتة.

## اختبار عزل RLS (مطلوب قبل الإنتاج)

```sql
-- بدور nabd_api_login:
BEGIN; SELECT set_config('app.tenant_id','<A>',true); SELECT count(*) FROM messages; ROLLBACK;  -- رسائل A فقط
BEGIN; SELECT count(*) FROM messages; ROLLBACK;                                               -- 0 (بلا مستأجر)
```

كرّر الاختبار بحساب `nabd_worker_login`. لا يكفي نجاحه مع مالك القاعدة؛ المالك يتجاوز RLS.

## الاحتفاظ والخصوصية

`webhook_events.raw_body` يُمحى بعد 14 يومًا من الاكتمال · الرسائل حسب `tenants.retention_days` (7–3650) · الجلسات المنتهية بعد 7 أيام · التدقيق 730 يومًا عبر `purge_audit_logs` التي أصبحت للعامل فقط. وضع الخصوصية الصارم: فهرس أعمى (HMAC) + `value_enc`.

## النسخ الاحتياطي والاستعادة

`pg_dump -Fc` مجدول (مشفّر ومخزَّن خارج المنصة) + **تمرين استعادة** ربع سنوي على قاعدة معزولة يُسجَّل في `backup_records` (الحجم، البصمة، النتيجة). لا تعتبر النسخة صالحة قبل استعادتها فعليًا. أهداف مقترحة: RPO ≤ 15 دقيقة (WAL/PITR إن توفر) وRTO ≤ ساعتين.

## صيانة

`ANALYZE` بعد الاستيراد الكبير · راقب حجم `messages`/`webhook_events` · تجزئة شهرية عند ~50 مليون صف · فهرس trigram على `text_normalized` للبحث.
