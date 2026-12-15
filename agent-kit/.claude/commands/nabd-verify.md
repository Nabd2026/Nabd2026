---
description: تحقق شامل: أنواع + اختبارات + حارس الانجراف + فحص الثوابت

---
شغّل بالترتيب وأرفق المخرج الحرفي: `cd reference-implementation && npm run typecheck && npm test`. ثم ابحث في المستودع عن مخالفات الثوابت: `grep -RIn --include=package.json -E 'baileys|whatsapp-web\.js' .` (يجب أن تكون النتيجة فارغة)، وعن أي `console.log` يطبع token/secret/authorization، وعن استخدام `new Pool` بدور المالك في الإنتاج. اختم بجدول: الفحص ← النتيجة ← الدليل. لا تقل «تم» دون مخرج.
