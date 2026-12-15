export type Locale = 'ar' | 'en';
export const dir = (l: Locale): 'rtl' | 'ltr' => (l === 'ar' ? 'rtl' : 'ltr');

/** One table of [Arabic, English] pairs: a missing translation is impossible by construction. */
const D = {
  app: ['نبض', 'NABD'], login: ['تسجيل الدخول', 'Sign in'], email: ['البريد الإلكتروني', 'Email'], password: ['كلمة المرور', 'Password'], invalid: ['بيانات الدخول غير صحيحة', 'Invalid credentials'], logout: ['خروج', 'Sign out'],
  overview: ['نظرة عامة', 'Overview'], live: ['البطاقات المباشرة', 'Live cards'], conversations: ['المحادثات', 'Conversations'], rules: ['القواعد', 'Rules'], radar: ['الرادار الذكي', 'Smart Radar'],
  outbound: ['الموافقات', 'Approvals'], connections: ['الحسابات', 'Accounts'], settings: ['الإعدادات', 'Settings'], system: ['المراقبة', 'System'],
  connect: ['ربط جهاز واتساب عبر QR مباشر', 'Link a WhatsApp device with a direct QR'], connecting: ['جارٍ الربط…', 'Connecting…'], metaNotConfigured: ['إعدادات Meta غير مكتملة. أضف META_APP_ID وMETA_EMBEDDED_SIGNUP_CONFIG_ID في Railway ثم أعد المحاولة.', 'Meta is not configured. Add META_APP_ID and META_EMBEDDED_SIGNUP_CONFIG_ID in Railway, then try again.'],
  qrHint: ['افتح واتساب في هاتفك ثم الإعدادات ← الأجهزة المرتبطة ← ربط جهاز، وامسح الرمز الذي يظهر هنا.', 'In WhatsApp on your phone, open Settings → Linked devices → Link a device, then scan the QR shown here.'],
  qrRisk: ['تنبيه: هذا الربط يستخدم بروتوكول WhatsApp Web غير الرسمي، وليس تكامل Meta المعتمد. قد تنتهي الجلسة أو يُقيّد الحساب؛ امسح الرمز لحساب تملكه أو لديك تفويض صريح لإدارته فقط.', 'Warning: this uses the unofficial WhatsApp Web protocol, not Meta’s approved integration. Sessions may end or accounts may be restricted; scan only an account you own or are explicitly authorized to manage.'],
  qrWaiting: ['ربط حساب واتساب جديد', 'Link a new WhatsApp account'], qrScanNow: ['افتح واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز، ثم امسح الرمز. لا تشاركه مع أي شخص.', 'Open WhatsApp → Settings → Linked devices → Link a device, then scan this code. Do not share it.'],
  qrImageAlt: ['رمز QR مؤقت لربط جهاز واتساب', 'Temporary QR code to link a WhatsApp device'], qrConnected: ['تم ربط حساب واتساب بنجاح، وأصبح جاهزًا للاستخدام.', 'WhatsApp account linked successfully and is ready to use.'], qrRefresh: ['تحديث رمز QR', 'Refresh QR code'], qrExpired: ['انتهت صلاحية رمز QR، يرجى تحديث الرمز والمحاولة مجددًا.', 'The QR code expired. Refresh it and try again.'],
  qrDisconnected: ['تم فصل الجهاز وحذف بيانات الجلسة المحفوظة.', 'Device disconnected and saved session credentials deleted.'], qrFailed: ['تعذّر إنشاء/استعادة جلسة QR. افصل الاتصال وحاول مجددًا.', 'Could not create or restore the QR session. Disconnect and try again.'], disconnect: ['فصل الجهاز', 'Disconnect device'],
  handle: ['تمت المعالجة', 'Mark handled'], empty: ['لا توجد بيانات بعد', 'Nothing here yet'], loading: ['جارٍ التحميل…', 'Loading…'], failed: ['تعذّر التنفيذ', 'Action failed'],
  days: ['الأيام', 'Days'], inbound: ['رسائل واردة', 'Inbound'], cards: ['البطاقات', 'Cards'], openCards: ['مفتوحة', 'Open'], hot: ['عالية/حرجة', 'High/Critical'], p50: ['وسيط زمن المعالجة (د)', 'Median handling (min)'],
  hourly: ['الرسائل الواردة حسب الساعة (توقيت المنشأة)', 'Inbound by hour (tenant time)'], topIntents: ['أكثر النوايا', 'Top intents'], historyNote: ['السجل التاريخي لا يُحتسب هنا', 'History sync is excluded'],
  search: ['بحث في الرسائل…', 'Search messages…'], pick: ['اختر محادثة', 'Select a conversation'], window: ['نافذة الخدمة 24 ساعة', '24h service window'], winOpen: ['مفتوحة', 'open'], winClosed: ['مغلقة: يلزم قالب معتمد', 'closed: approved template required'],
  compose: ['اكتب ردًّا…', 'Write a reply…'], send: ['إرسال', 'Send'], queued: ['وُضعت في طابور الإرسال', 'Queued for sending'], blocked: ['لن تُرسل الآن للأسباب:', 'Will not send now because:'],
  name: ['الاسم', 'Name'], keywords: ['الكلمات (كلمة أو عبارة في كل سطر)', 'Keywords (one phrase per line)'], synonyms: ['مرادفات', 'Synonyms'], excluded: ['عبارات مستبعدة', 'Excluded phrases'],
  threshold: ['عتبة المطابقة', 'Match threshold'], minAlert: ['أقل درجة للتنبيه', 'Minimum score to alert'], priority: ['الأولوية', 'Priority'], sample: ['نص تجريبي', 'Sample text'],
  test: ['اختبار جاف', 'Dry-run'], saveDraft: ['حفظ كمسودة', 'Save draft'], wouldAlert: ['سيُنشئ تنبيهًا', 'Would alert'], wouldNot: ['لن يُنشئ تنبيهًا', 'Would NOT alert'], score: ['الدرجة', 'Score'], why: ['السبب', 'Why'],
  activate: ['تفعيل (بموافقتي)', 'Activate (my approval)'], pause: ['إيقاف مؤقت', 'Pause'], status: ['الحالة', 'Status'], adminOnly: ['التفعيل للمدير فقط', 'Only admins can activate'],
  radarHint: ['صف ما تريد اكتشافه وأضف أمثلة. النموذج يقترح مسودة فقط، ويُختبر تلقائيًا، ولا يُفعَّل إلا بموافقة مدير.', 'Describe what to detect and add examples. The model only drafts, the draft is auto-tested, and only an admin can activate it.'],
  description: ['الوصف', 'Description'], examples: ['أمثلة (سطر لكل رسالة)', 'Examples (one per line)'], draft: ['اقترح مسودة', 'Draft a rule'], saveTesting: ['حفظ للاختبار', 'Save for testing'], noAi: ['الذكاء الاصطناعي غير مُهيّأ', 'AI is not configured'],
  passRate: ['نسبة النجاح', 'Pass rate'], injection: ['⚠ رُصدت محاولة حقن في النص', '⚠ Prompt-injection signals detected'],
  pending: ['بانتظار موافقتك', 'Awaiting your approval'], approve: ['موافقة', 'Approve'], cancel: ['إلغاء', 'Cancel'], stale: ['تغيّر المحتوى، حدّث الصفحة', 'Content changed, refresh'],
  outboundEnabled: ['تفعيل الإرسال الصادر', 'Enable outbound sending'], aiMode: ['وضع الذكاء الاصطناعي', 'AI mode'], retention: ['مدة الاحتفاظ (يوم)', 'Retention (days)'], timezone: ['المنطقة الزمنية', 'Time zone'],
  save: ['حفظ', 'Save'], endpoints: ['نقاط Webhook للإشعارات', 'Notification webhooks'], add: ['إضافة', 'Add'], secretOnce: ['السر يظهر مرة واحدة فقط، انسخه الآن:', 'The secret is shown once, copy it now:'],
  users: ['المستخدمون', 'Users'], role: ['الدور', 'Role'], create: ['إنشاء', 'Create'], tempPw: ['كلمة مرور مؤقتة (تظهر مرة واحدة):', 'Temporary password (shown once):'],
  deactivate: ['تعطيل', 'Deactivate'], resetPw: ['إعادة تعيين كلمة المرور', 'Reset password'], inactive: ['معطّل', 'Inactive'],
  useTemplate: ['إرسال قالب معتمد', 'Send an approved template'], tplParams: ['معاملات القالب', 'Template parameters'], noTemplates: ['لا قوالب معتمدة: زامن القوالب من صفحة الحسابات', 'No approved templates: sync them from Accounts'],
  syncTpl: ['مزامنة القوالب', 'Sync templates'], synced: ['تمت المزامنة', 'Synced'], exportCards: ['تصدير البطاقات (CSV)', 'Export cards (CSV)'], exportMessages: ['تصدير الرسائل (CSV)', 'Export messages (CSV)'],
  changePw: ['تغيير كلمة المرور', 'Change password'], currentPw: ['كلمة المرور الحالية', 'Current password'], newPw: ['الجديدة (12 حرفًا على الأقل)', 'New (min 12 chars)'], done: ['تم', 'Done'],
  workers: ['العمال النشطون', 'Active workers'], lag: ['أقدم حدث معلّق (ث)', 'Oldest pending event (s)'], audit: ['سجل التدقيق', 'Audit log'],
} as const;
export type Key = keyof typeof D;
export const t = (l: Locale, k: Key): string => D[k][l === 'ar' ? 0 : 1];

const R: Record<string, readonly [string, string]> = {
  OUTBOUND_DISABLED: ['الإرسال الصادر معطّل للمنشأة', 'Outbound is disabled for this tenant'], CONNECTION_NOT_ACTIVE: ['الحساب غير نشط', 'Connection is not active'],
  RECIPIENT_BLOCKED: ['الجهة محظورة', 'Recipient is blocked'], NO_ADDRESS: ['لا يوجد رقم أو معرّف', 'No phone or BSUID'],
  WINDOW_CLOSED_TEMPLATE_REQUIRED: ['انتهت نافذة 24 ساعة: يلزم قالب معتمد', '24h window closed: approved template required'], TEMPLATE_NOT_APPROVED: ['القالب غير معتمد', 'Template not approved'],
  MARKETING_OPT_IN_REQUIRED: ['التسويق يتطلب موافقة صريحة', 'Marketing needs explicit opt-in'], RECIPIENT_OPTED_OUT: ['العميل أوقف رسائل التسويق', 'Recipient opted out'],
  APPROVAL_REQUIRED: ['يحتاج موافقة بشرية', 'Needs human approval'], APPROVAL_STALE: ['تغيّر المحتوى بعد الموافقة', 'Content changed after approval'],
  BUDGET_EXCEEDED: ['تجاوز الميزانية', 'Budget exceeded'], RATE_LIMITED: ['حد المعدل (سيُعاد قريبًا)', 'Rate limited (will retry)'],
  AMBIGUOUS_SEND: ['إرسال غير مؤكّد: راجع يدويًا', 'Ambiguous send: review manually'], WINDOW_CLOSED: ['رفضتها Meta: النافذة مغلقة', 'Rejected by Meta: window closed'], REAUTH_REQUIRED: ['يلزم إعادة ربط الحساب', 'Account re-authorization required'],
};
export const reason = (l: Locale, code: string): string => R[code]?.[l === 'ar' ? 0 : 1] ?? code;

/** Human-readable explanation for EVERY connection status (the UI never shows a raw enum). */
export const STATUS_LABEL: Record<string, { ar: string; en: string; tone: 'ok' | 'warn' | 'bad' | 'info' }> = {
  DRAFT: { ar: 'مسودة', en: 'Draft', tone: 'info' }, EMBEDDED_SIGNUP_STARTED: { ar: 'بدأ الربط', en: 'Signup started', tone: 'info' },
  META_AUTHORIZED: { ar: 'تم تفويض Meta', en: 'Authorized by Meta', tone: 'info' }, COEXISTENCE_PENDING: { ar: 'بانتظار مسح QR', en: 'Waiting for QR scan', tone: 'info' },
  QR_DISPLAYED_BY_META: { ar: 'Meta عرضت رمز QR', en: 'QR shown by Meta', tone: 'info' }, QR_CONFIRMED: { ar: 'تم تأكيد QR', en: 'QR confirmed', tone: 'info' },
  PHONE_NUMBER_REGISTERED: { ar: 'تم تسجيل الرقم', en: 'Number registered', tone: 'info' }, WEBHOOK_SUBSCRIBED: { ar: 'تم الاشتراك في الأحداث', en: 'Webhook subscribed', tone: 'info' },
  VERIFYING: { ar: 'جارٍ التحقق (بانتظار أول حدث)', en: 'Verifying (waiting for first event)', tone: 'warn' }, ACTIVE: { ar: 'نشط', en: 'Active', tone: 'ok' },
  DEGRADED: { ar: 'أداء متدهور', en: 'Degraded', tone: 'warn' }, REAUTH_REQUIRED: { ar: 'يلزم إعادة التفويض', en: 'Re-authorization required', tone: 'bad' },
  OFFBOARDED: { ar: 'قطعت Meta الاتصال (افتح تطبيق Business)', en: 'Offboarded by Meta (open the Business app)', tone: 'bad' }, RECONNECT_PENDING: { ar: 'إعادة الاتصال قيد التحقق', en: 'Reconnect pending', tone: 'warn' },
  DISCONNECTED: { ar: 'غير متصل', en: 'Disconnected', tone: 'bad' }, CANCELLED: { ar: 'أُلغي', en: 'Cancelled', tone: 'info' }, EXPIRED: { ar: 'انتهت المحاولة', en: 'Attempt expired', tone: 'info' },
  NOT_ELIGIBLE: { ar: 'غير مؤهل', en: 'Not eligible', tone: 'bad' }, OFFICIAL_QR_NOT_AVAILABLE: { ar: 'لم توفر Meta رمز QR رسميًا', en: 'Official QR not available', tone: 'bad' },
  UNSUPPORTED_OFFICIAL_INTEGRATION: { ar: 'لا يوجد تكامل رسمي لهذا النوع', en: 'No official integration for this account type', tone: 'bad' }, FAILED: { ar: 'فشل', en: 'Failed', tone: 'bad' },
  LINKED_DEVICE_CONNECTING: { ar: 'جارٍ فتح جلسة الجهاز', en: 'Opening linked-device session', tone: 'info' },
  LINKED_DEVICE_QR_PENDING: { ar: 'بانتظار مسح QR', en: 'Waiting for QR scan', tone: 'warn' },
  LINKED_DEVICE_CONNECTED: { ar: 'جهاز مقترن (غير رسمي)', en: 'Device paired (unofficial)', tone: 'warn' },
};
