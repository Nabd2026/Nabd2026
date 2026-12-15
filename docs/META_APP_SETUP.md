# إعداد تطبيق Meta (قائمة تحقق قبل أي ربط)

> حدّد وضعك أولًا واكتبه هنا: ☐ **SaaS** (ربط حسابات عملاء عبر Embedded Signup — يتطلب Tech Provider) ☐ **شركة واحدة** (حسابات شركتك فقط).

1. **حساب مطوّر + تطبيق Business**؛ فعّل منتج WhatsApp. سجّل `META_APP_ID` و`META_APP_SECRET`.
2. **Business Verification** للشركة المالكة للتطبيق.
3. **Tech Provider** (للوضع SaaS) و**App Review** بوصول متقدم لـ `whatsapp_business_management` و`whatsapp_business_messaging`. جهّز: تسجيل شاشة للتدفق، سياسة خصوصية، شرح استخدام البيانات.
4. **Facebook Login for Business**: أنشئ إعدادًا لـ Embedded Signup (WhatsApp) وسجّل `config_id` في `META_EMBEDDED_SIGNUP_CONFIG_ID`. أضف نطاق المنصة إلى النطاقات المسموحة للـ JS SDK.
5. **Webhook:** Callback `https://<domain>/webhooks/whatsapp` + `META_WEBHOOK_VERIFY_TOKEN`؛ اشترك في: `messages` · `history` · `smb_app_state_sync` · `smb_message_echoes` · `account_update` (+ أي حقل جديد للـ Coexistence).
6. **الإصدارات:** `META_GRAPH_API_VERSION=v26.0` · `META_ES_VERSION=v5`. راجع سجلات التغيير قبل كل إصدار (`POLICY_WATCH.md`).
7. **اختبار الحياة:** استخدم رقم تطبيق WhatsApp Business حقيقيًا (ليس رقمًا شخصيًا) على هاتف فعلي.

**ملاحظات:** وضع التطوير (Development mode) يقيّد بعض الـ Webhooks؛ انتقل إلى Live. لا تضع `META_APP_SECRET` في الواجهة أو السجلات أو المستودع. للتدوير: §24 ⬆.
