# المعمارية — NABD AI v2

```text
Meta ──HTTPS──▶ API/Gateway  ──(معاملة واحدة)──▶ Postgres: webhook_events + outbox_events   ← الحقيقة
                                                          │ موزّع Outbox (SKIP LOCKED + lease)
                                                          ▼
                                                  Redis/BullMQ  ──▶  Worker
   Worker: تحليل الحدث ← الهوية (BSUID/هاتف) ← محادثة ← رسالة ← [كلمات ثم قواعد DSL] ← [AI اختياري] ← بطاقة/تنبيه/طلب موافقة
   UI (React, RTL/LTR) ◀─ API (RBAC · RLS · CSRF) ◀─ Postgres (+SSE)
```

## الحدود
- `packages/core`: نطاق نقي بلا اعتماديات ولا I/O (يتعامل مع *Ports* فقط). كل المنطق الحرج هنا ومُختبَر.
- `packages/db`: محوّلات Postgres للمنافذ (`withTenant` يفرض RLS).
- `apps/api` (Fastify) · `apps/worker` (BullMQ + موزّع Outbox + احتفاظ) · `apps/web` (React).
- الاعتماد يتجه نحو النواة دومًا؛ لا يستورد النواة `pg` أو `fastify` أو `bullmq`.

## التدفقات الحرجة
1. **الاستقبال:** حجم ≤ 3MB ← HMAC على البايتات الخام ← (حدث + outbox) بمعاملة ← `200`. فشل التخزين ⇒ `500` (تعيد Meta المحاولة حتى 7 أيام).
2. **المعالجة:** كل خطوة idempotent؛ `getMatch/completeMatch` تجعل إعادة المحاولة بعد انهيار آمنة دون تكرار بطاقة أو استدعاء AI.
3. **الربط:** محاولة أحادية الاستخدام ← بوابة QR ← تبادل الرمز ← اشتراك ← `VERIFYING` ← `ACTIVE` بأدلة كاملة فقط.
4. **الإرسال:** معطّل افتراضيًا؛ `checkOutbound` + موافقة ببصمة المحتوى + ميزانية + نافذة 24h.

## قرارات
قرارات التقنية (ADR) في §3 ⬆ من البرومبت. ضمان تكافؤ المحوّلات: `runDomainStoreConformance` (يعمل على `MemoryStore` اليوم وعلى Postgres في CI — المرحلة 5).

## العمال والطابور
BullMQ: 8 محاولات، تراجع أسّي من 2 ث، الاحتفاظ بالفاشل 7 أيام، تزامن `WORKER_CONCURRENCY`. الأحداث المستنفدة تبقى `FAILED` في `webhook_events` ويمكن إعادة معالجتها بأمان. `SIGTERM` يوقف الموزّع ثم يُغلق العامل ثم الاتصالات. الاحتفاظ بالبيانات: مهمة ساعية مُجزّأة (`apps/worker/src/retention.ts`).
