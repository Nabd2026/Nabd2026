# Coexistence وتجربة QR — ما يحدث فعلًا وحدوده

**الفكرة:** يبقى الرقم نشطًا على تطبيق WhatsApp Business بينما تستقبل المنصة الأحداث عبر Cloud API. الربط يتم بمسح **QR** يعرضه Meta داخل نافذته الرسمية. لا نطلب OTP.

## ما يوفره Coexistence
مزامنة جهات الاتصال (`smb_app_state_sync`) · مزامنة سجل حتى 180 يومًا **مرة واحدة** خلال 24 ساعة (`history`) · رسائل التطبيق تصل كـ `smb_message_echoes` · الرسائل الواردة تصل للتطبيق والمنصة معًا.

## حدود يجب شرحها للمستخدم
- **قاعدة 13 يومًا:** افتح تطبيق Business دوريًا وإلا قطعت Meta الاتصال (`account_offboarded` ⇒ حالة `OFFBOARDED`)؛ بعد إعادة الاتصال (`account_reconnected`) تعود الحالة إلى `VERIFYING` ثم `ACTIVE` بعد أول حدث.
- الإنتاجية الثابتة **20 رسالة/ث** لأرقام Coexistence.
- رسائل الأجهزة المرتبطة غير المدعومة قد لا تولّد echoes.
- السجل التاريخي والـ echoes **سجلات فقط**: لا تنبيهات ولا أتمتة ولا unread ولا فتح لنافذة 24h.
- إن رفض المستخدم مشاركة السجل: حالة `DECLINED` (ليست خطأ).
- الفصل يتم من تطبيق Business (الإعدادات ← الحساب ← WhatsApp Business Platform)، لا من المنصة.
- **Messenger الشخصي** غير مدعوم رسميًا ⇒ `UNSUPPORTED_OFFICIAL_INTEGRATION`.

## بوابة QR في الكود
اكتمال `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` أو `is_on_biz_app=true` ⇒ مسموح. اكتمال OTP ⇒ `OFFICIAL_QR_NOT_AVAILABLE` قبل تبادل الرمز. افتراض يُعاد التحقق منه حيًا عند كل ترقية لـ Embedded Signup.
