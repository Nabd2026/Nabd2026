# النشر

## محليًا
```bash
cp reference-implementation/.env.example reference-implementation/.env   # ثم املأه (npm run keys للأسرار)
docker compose up -d db redis      # يتطلب Docker؛ بدائل: قاعدة سحابية (Railway/Neon) أو MemoryStore للاختبار
npm install && npm run migrate
# بعد إنشاء الأدوار وتعبئة متغيرات التهيئة لمرة واحدة (ثم حذفها بعد نجاح التهيئة):
npm run bootstrap
npm run dev:api & npm run dev:worker & npm run dev:web
```
## Railway (خدمتان من الصورة نفسها)
1. مشروع + PostgreSQL + Redis (`noeviction`).
2. خدمة `api` ← مسار الإعداد `deploy/railway/api.json` (تشغّل `preDeployCommand` للهجرات بدور المالك، فحص `/ready`).
3. خدمة `worker` ← `deploy/railway/worker.json`.
4. المتغيرات: انظر `.env.example`؛ `DATABASE_URL` لحساب `nabd_api_login`، و`WORKER_DATABASE_URL` لحساب `nabd_worker_login`، و`MIGRATION_DATABASE_URL` للمالك فقط. أنشئ أول مستأجر ومدير عبر `npm run bootstrap` مرة واحدة.
5. نطاق HTTPS ← اضبط Webhook في Meta ← اختبار حي (ربط ← VERIFYING ← رسالة ← ACTIVE).
6. تراجع (Rollback): أعد نشر الإصدار السابق؛ الهجرات **تقدمية فقط** — اكتب هجرة عكسية جديدة بدل تعديل قديمة.

## Termux (تطوير على أندرويد)
`pkg install nodejs-lts git` ثم `npm install && npm test`. لا وحدات أصلية في النواة. للقاعدة استعمل خدمة سحابية بدل تشغيل Postgres محليًا.

## الصورة
`node:24-slim` يشغّل TypeScript مباشرة (بلا بناء) بمستخدم غير جذري. يجب توليد وإضافة `package-lock.json` ثم استخدام `npm ci` في صورة الإنتاج قبل اعتماد الإطلاق؛ الأرشيف الحالي لا يحتوي ملف قفل.
