// Localise the extension popup only. No content script reads or changes a shop.
// User-entered text, product names and URLs are never translation keys.
export function isArabicUI(): boolean {
  const language = typeof chrome === 'undefined' ? '' : chrome.i18n?.getUILanguage?.() ?? '';
  return /^ar(?:[-_]|$)/i.test(language);
}

const labels: Readonly<Record<string, string>> = {
  'Back': 'رجوع',
  'Active': 'نشط',
  'Menu': 'القائمة',
  'Settings': 'الإعدادات',
  'Help': 'المساعدة',
  'Save a product': 'حفظ منتج',
  'Save for later.': 'احفظه لوقت لاحق',
  'One less tab to keep open.': 'يمكنك إغلاق علامة التبويب بعد الحفظ.',
  'Save to Tracer': 'حفظ في Tracer',
  'View saved items': 'عرض المحفوظات',
  'Continue browsing': 'متابعة التصفح',
  'Your items': 'منتجاتك',
  'Item type': 'نوع المنتج',
  'Saved': 'المحفوظات',
  'Collections': 'المجموعات',
  'Purchased': 'المشتريات',
  'Purchase details': 'تفاصيل الشراء',
  '● Watching': '● قيد المتابعة',
  'Stop watching this item': 'إيقاف متابعة هذا المنتج',
  'Purchase price': 'سعر الشراء',
  'Current price': 'السعر الحالي',
  'Tracer checks this item automatically.': 'يتحقق Tracer من سعر هذا المنتج تلقائيًا.',
  'Item price': 'سعر المنتج',
  'Item actions': 'خيارات المنتج',
  'Price alerts': 'تنبيهات الأسعار',
  'Get notified when Tracer finds a lower price.': 'تلقَّ إشعارًا عندما يجد Tracer سعرًا أقل.',
  'Price drop alerts': 'تنبيهات انخفاض الأسعار',
  'Open product page': 'فتح صفحة المنتج',
  'View product': 'عرض المنتج',
  'Open the original store page': 'فتح الصفحة الأصلية في المتجر',
  'Monitoring': 'متابعة الأسعار',
  'Waiting for first price check': 'في انتظار التحقق الأول من السعر',
  'Waiting for the first price check': 'في انتظار التحقق الأول من السعر',
  'Automatic': 'تلقائي',
  'Finding your item...': 'جارٍ البحث عن المنتج…',
  'This usually takes a moment.': 'يستغرق هذا عادةً بضع لحظات.',
  'Hang tight.': 'يرجى الانتظار.',
  'This usually takes a moment. Hang tight.': 'يرجى الانتظار قليلًا.',
  'Maybe later': 'ربما لاحقًا',
  'Nothing to save here': 'لا يوجد منتج لحفظه هنا',
  'This doesn’t look like a product page.': 'لا تبدو هذه صفحة منتج.',
  'When you’re on a product, you can save it to Tracer.': 'افتح صفحة منتج لحفظه في Tracer.',
  'Tip': 'نصيحة',
  'Visit a product page (e.g. on Amazon, H&M, etc.)': 'افتح صفحة منتج في أحد المتاجر',
  'and click the Tracer icon to save it.': 'واضغط على أيقونة Tracer لحفظه.',
  'View your items': 'عرض منتجاتك',
  'How it works': 'طريقة الاستخدام',
  'Detected purchase': 'عملية شراء مكتشفة',
  'Purchase detected.': 'وجدنا عملية شراء',
  'Purchase detected': 'وجدنا عملية شراء',
  'Tracer found a recent purchase.': 'وجد Tracer عملية شراء حديثة.',
  'We can keep watching it for you.': 'يمكننا متابعة السعر بعد الشراء.',
  'Detected purchase summary': 'ملخص عملية الشراء المكتشفة',
  'Ordered': 'تاريخ الطلب',
  'Unknown': 'غير معروف',
  'Ready to protect': 'جاهز للحماية',
  'Needs review': 'بحاجة إلى مراجعة',
  'Item subtotal': 'المجموع الفرعي',
  'Captured': 'تم التسجيل',
  'Retailer': 'المتجر',
  'Store': 'المتجر',
  'Product URL': 'رابط المنتج',
  'Unavailable': 'غير متاح',
  'Monitoring window': 'فترة المتابعة',
  'Eligible window': 'فترة الأهلية',
  'Ready': 'جاهز',
  'Review purchase details': 'مراجعة تفاصيل الشراء',
  'Product name': 'اسم المنتج',
  'Item price at checkout': 'سعر المنتج عند الدفع',
  'Final order total paid (after discounts and delivery)': 'إجمالي المبلغ المدفوع بعد الخصومات والتوصيل',
  'Purchase date': 'تاريخ الشراء',
  'Save details': 'حفظ التفاصيل',
  'Protect this purchase': 'حماية هذا الشراء',
  'Protecting sends these purchase details to Tracer for price monitoring.': 'عند تفعيل الحماية، تُرسل تفاصيل الشراء هذه إلى Tracer لمتابعة السعر.',
  'Privacy': 'الخصوصية',
  'Review details': 'مراجعة التفاصيل',
  'Protected purchase': 'عملية شراء محمية',
  'Purchase protected': 'تمت حماية عملية الشراء',
  'Tracer is now watching this purchase for price drops.': 'يتابع Tracer الآن أي انخفاض في سعر مشترياتك.',
  'Protected purchase summary': 'ملخص عملية الشراء المحمية',
  'Monitoring active': 'المتابعة مفعّلة',
  'We’re now watching for price drops.': 'نتابع الآن أي انخفاض في السعر.',
  'We’ll let you know when it changes.': 'سنخبرك عند تغيره.',
  'View protected items': 'عرض المنتجات المحمية',
  'Only the details needed to track this purchase are saved.': 'تُحفظ فقط التفاصيل اللازمة لمتابعة عملية الشراء هذه.',
  'Get notified when a saved or protected item drops in price.': 'تلقَّ إشعارًا عند انخفاض سعر منتج محفوظ أو محمي.',
  'Pause or resume checks for protected purchases and any enabled saved item checks.': 'أوقف التحقق من أسعار المشتريات المحمية والمحفوظات المفعّلة مؤقتًا أو استأنفه.',
  'Saved item checks': 'متابعة أسعار المحفوظات',
  'Let Tracer check prices while Chrome is closed. Turn off to remove your saved list from the server on the next sync.': 'اسمح لـ Tracer بالتحقق من الأسعار حتى عند إغلاق Chrome. أوقف الخيار لحذف قائمة المحفوظات من الخادم عند المزامنة التالية.',
  'Clear protected purchases': 'مسح المشتريات المحمية',
  'Remove all Purchased items.': 'إزالة كل المنتجات من المشتريات.',
  'Confirm clearing purchases': 'تأكيد مسح المشتريات',
  'Cancel clearing purchases': 'إلغاء مسح المشتريات',
  'Clear all purchases?': 'مسح كل المشتريات؟',
  'This can’t be undone.': 'لا يمكن التراجع عن ذلك.',
  'Confirm': 'تأكيد',
  'Clear saved items': 'مسح المحفوظات',
  'Remove everything from your Saved list.': 'إزالة كل المنتجات المحفوظة.',
  'Remove all saved items. Your empty collections stay.': 'إزالة جميع المحفوظات مع إبقاء المجموعات فارغة.',
  'Confirm clearing saved items': 'تأكيد مسح المحفوظات',
  'Cancel clearing saved items': 'إلغاء مسح المحفوظات',
  'Clear all saved items?': 'مسح كل المحفوظات؟',
  'Save API URL': 'حفظ رابط واجهة البرمجة',
  'Open dashboard': 'فتح لوحة التحكم',
  'Scan current tab': 'فحص علامة التبويب الحالية',
  'Watch saved prices?': 'متابعة أسعار المحفوظات؟',
  'Tracer can check prices while Chrome is closed. This sends your current and future saved items’ names, shops, links, prices, identifiers and save times to Tracer’s server using a randomly generated installation ID.': 'يمكن لـ Tracer التحقق من الأسعار حتى عند إغلاق Chrome. عند السماح بذلك، تُرسل أسماء المنتجات التي حفظتها والتي ستحفظها لاحقًا، ومتاجرها وروابطها وأسعارها ومعرّفاتها وأوقات حفظها إلى خادم Tracer باستخدام معرّف تثبيت يُنشأ عشوائيًا.',
  'Collections stay in Chrome. You can change this choice in Settings.': 'تبقى المجموعات في Chrome. يمكنك تغيير اختيارك في الإعدادات.',
  'Allow background checks': 'السماح بالتحقق في الخلفية',
  'Keep saved items on this device': 'الاحتفاظ بالمحفوظات على هذا الجهاز فقط',
  'Collections are unavailable. Please try again.': 'تعذر الوصول إلى المجموعات. حاول مجددًا.',
  'Get notified when a saved item drops in price.': 'تلقَّ إشعارًا عندما ينخفض سعر منتج محفوظ.',
  'Tracer checks your saved items automatically, including those in collections.': 'يتحقق Tracer تلقائيًا من أسعار المحفوظات بما فيها منتجات المجموعات.',
  'Settings saved.': 'تم حفظ الإعدادات.',
  'Tracer will use this API URL.': 'سيستخدم Tracer رابط واجهة البرمجة هذا.',
  'Review the details.': 'راجع التفاصيل.',
  'Edit anything Tracer should track more accurately.': 'عدّل التفاصيل التي تود أن يتابعها Tracer بدقة أكبر.',
  'Review it once, then protect it.': 'راجع التفاصيل ثم فعّل الحماية.',
  'One detail needs attention.': 'هناك تفصيل يحتاج إلى مراجعة.',
  'Details updated.': 'تم تحديث التفاصيل.',
  'Tracer will use these fields to protect the purchase.': 'سيستخدم Tracer هذه البيانات لحماية عملية الشراء.',
  'We need a little more detail.': 'نحتاج إلى مزيد من التفاصيل.',
  'Tracer could not read enough purchase details from this page yet.': 'تعذر على Tracer قراءة ما يكفي من تفاصيل الشراء من هذه الصفحة.',
  'Protecting...': 'جارٍ تفعيل الحماية…',
  'Check these details.': 'تحقق من هذه التفاصيل.',
  'Tracer could not protect this purchase yet.': 'تعذرت حماية عملية الشراء حاليًا.',
  'Already protected': 'محمية مسبقًا',
  'Purchase saved': 'تم حفظ عملية الشراء',
  'Open Tracer on a product page to save it for later.': 'افتح Tracer على صفحة منتج لحفظه لوقت لاحق.',
  'Open Tracer after your order is complete.': 'افتح Tracer بعد إتمام طلبك.',
  'Ready to protect this purchase.': 'عملية الشراء جاهزة للحماية.',
  'No purchase found': 'لم نجد عملية شراء',
  'We couldn’t find a recent purchase on this page.': 'لم نجد عملية شراء حديثة في هذه الصفحة.',
  'We couldn’t read this page yet.': 'تعذرت قراءة هذه الصفحة حاليًا.',
  'Refresh the order page, then scan again.': 'حدّث صفحة الطلب ثم أعد الفحص.',
  'Open the completed order page and scan again.': 'افتح صفحة تأكيد الطلب ثم أعد الفحص.',
  'Purchase found': 'وجدنا عملية شراء',
  'We’ll keep an eye on the price and notify you if it drops.': 'سنتابع السعر ونخبرك عند انخفاضه.',
  'Order total paid': 'إجمالي المبلغ المدفوع',
  'Saved on this device. Monitoring will start automatically when it’s back online.': 'تم الحفظ على هذا الجهاز. ستبدأ المتابعة تلقائيًا عند عودة الاتصال.',
  'We’re already watching this purchase for price drops.': 'نتابع بالفعل أي انخفاض في سعر مشترياتك.',
  'We’re now watching for price drops. We’ll let you know when it changes.': 'نتابع الآن انخفاض السعر وسنخبرك عند تغيّره.',
  'Watching': 'قيد المتابعة',
  'Protected': 'محمي',
  'Price tracking enabled': 'متابعة السعر مفعّلة',
  'Ends today': 'تنتهي اليوم',
  'Tracer needs at least one product before it can protect this order.': 'أضف منتجًا واحدًا على الأقل قبل حماية الطلب.',
  'Add a product name before protecting this purchase.': 'أدخل اسم المنتج قبل حماية الشراء.',
  'Add the price paid using a supported format, such as GBP 349.99.': 'أدخل السعر المدفوع بصيغة معتمدة، مثل GBP 349.99.',
  'Add a valid final order total in the item currency.': 'أدخل إجماليًا صحيحًا للطلب بعملة المنتج.',
  'Add a valid purchase date.': 'أدخل تاريخ شراء صحيحًا.',
  'Use a full product URL beginning with http or https.': 'أدخل رابط المنتج كاملًا بدءًا من http أو https.',
  'Purchase scan timed out.': 'انتهت مهلة فحص الشراء.',
  'Keep this purchase ready.': 'احتفظ بتفاصيل عملية الشراء.',
  'Tracer could not save to this browser yet. Check the details and try once more.': 'تعذر الحفظ في هذا المتصفح. راجع التفاصيل وحاول مجددًا.',
  'Wireless Noise Cancelling Headphones': 'سماعات رأس لاسلكية عازلة للضوضاء',
  'Exact match': 'تطابق تام',
  'Product identified': 'تم التعرف على المنتج',
  'No protected purchases': 'لا توجد مشتريات محمية',
  'Items you protect will appear here.': 'ستظهر هنا المنتجات التي تحميها.',
  'Refresh': 'تحديث',
  'Local purchases cleared. Reconnect to clear server purchases.': 'تم مسح المشتريات محليًا. اتصل بالإنترنت لمسحها من الخادم.',
  'Couldn’t reach or update your purchases. Check the server connection, then retry.': 'تعذر الوصول إلى مشترياتك أو تحديثها. تحقق من الاتصال بالخادم ثم أعد المحاولة.',
  'Couldn’t clear saved items. Try again.': 'تعذر مسح المحفوظات. حاول مجددًا.',
  'Protected purchases': 'المشتريات المحمية',
  'Refreshing purchases…': 'جارٍ تحديث المشتريات…',
  'Loading purchases…': 'جارٍ تحميل المشتريات…',
  'Couldn’t load purchases': 'تعذر تحميل المشتريات',
  'Your offline data has been kept. Try again.': 'بياناتك المحفوظة محليًا ما زالت موجودة. حاول مجددًا.',
  'No purchases saved offline': 'لا توجد مشتريات محفوظة محليًا',
  'Reconnect to check synced items.': 'اتصل بالإنترنت لعرض المنتجات المتزامنة.',
  '● Paused': '● متوقف مؤقتًا',
  'Try again': 'إعادة المحاولة',
  'Refresh protected purchases': 'تحديث المشتريات المحمية',
  'Try loading purchases again': 'إعادة تحميل المشتريات',
  '● Price checked': '● تم التحقق من السعر',
  'Last checked price': 'آخر سعر تم التحقق منه',
  'Paused': 'متوقف مؤقتًا',
  'Unable to check': 'تعذر التحقق',
  'Price monitoring is paused.': 'متابعة الأسعار متوقفة مؤقتًا.',
  'We’ll try checking again automatically.': 'سنعيد المحاولة تلقائيًا.',
  'Price listed by the store; this item is currently out of stock.': 'هذا سعر المتجر. المنتج غير متوفر حاليًا.',
  'This item is currently out of stock.': 'هذا المنتج غير متوفر حاليًا.',
  'Current price verified on the store’s product page.': 'تم التحقق من السعر الحالي على صفحة المنتج في المتجر.',
  'No price drop found since purchase.': 'لم نرصد انخفاضًا في السعر منذ الشراء.',
  'Connect to sync this purchase before checking.': 'اتصل بالإنترنت لمزامنة الشراء قبل التحقق من السعر.',
  'No current price available yet.': 'السعر الحالي غير متاح بعد.',
  'Monitoring is paused.': 'المتابعة متوقفة مؤقتًا.',
  'The store currently reports this item out of stock.': 'يفيد المتجر بأن المنتج غير متوفر حاليًا.',
  'Price from the store’s product page.': 'السعر المعروض على صفحة المنتج في المتجر.',
  'Out of stock': 'نفدت الكمية',
  'Retrying': 'جارٍ إعادة المحاولة',
  'Checked': 'تم التحقق',
  'Checking': 'جارٍ التحقق',
  'Checking the store’s latest price…': 'جارٍ التحقق من آخر سعر في المتجر…',
  'The store blocked this price request. Open the product page, then reopen this item to retry.': 'منع المتجر طلب السعر. افتح صفحة المنتج ثم أعد فتحه هنا للمحاولة مجددًا.',
  'The saved link couldn’t be verified as this product’s page. Check the View product link.': 'تعذر التأكد من أن الرابط المحفوظ يخص هذا المنتج. تحقق من رابط «عرض المنتج».',
  'The store took too long to respond. Reopen this item to retry.': 'تأخر المتجر في الرد. أعد فتح المنتج للمحاولة مجددًا.',
  'The store removed or redirected this product page. Its current price can no longer be verified.': 'حذف المتجر صفحة المنتج أو غيّر وجهتها. تعذر التحقق من السعر الحالي.',
  'The page didn’t provide an unambiguous price for this item and variant. Open the product page to check.': 'لم يظهر سعر واضح لهذا المنتج بالمواصفات المحددة. افتح صفحته للتحقق.',
  'Couldn’t load the store’s price. Open the product page, then reopen this item to retry.': 'تعذر تحميل السعر من المتجر. افتح صفحة المنتج ثم أعد فتحه هنا للمحاولة مجددًا.',
  '● Price dropped': '● انخفض السعر',
  '● Monitoring paused': '● المتابعة متوقفة مؤقتًا',
  '● Unable to check': '● تعذر التحقق',
  '● Out of stock': '● نفدت الكمية',
  'Couldn’t remove this item. Try again.': 'تعذرت إزالة هذا المنتج. حاول مجددًا.',
  'Saved items are unavailable. Please try again.': 'تعذر الوصول إلى المحفوظات. حاول مجددًا.',
  'Product scan timed out.': 'انتهت مهلة فحص المنتج.',
  'Already saved': 'محفوظ مسبقًا',
  'Already saved.': 'محفوظ مسبقًا',
  'Saving…': 'جارٍ الحفظ…',
  'This page changed. Reopen Tracer to save the current item.': 'تغيّرت الصفحة. أعد فتح Tracer لحفظ المنتج الحالي.',
  'Saved.': 'تم الحفظ',
  'Find it in Your items → Saved.': 'ستجده في «منتجاتك» ضمن «المحفوظات».',
  'Could not save this item.': 'تعذر حفظ هذا المنتج.',
  'Try saving again': 'إعادة محاولة الحفظ',
  '● Price watching is off': '● متابعة السعر غير مفعّلة',
  '● Unable to check price': '● تعذر التحقق من السعر',
  '● Watching for price drops': '● نتابع انخفاض السعر',
  'Previous product image': 'صورة المنتج السابقة',
  'Next product image': 'صورة المنتج التالية',
  'Loading…': 'جارٍ التحميل…',
  'Couldn’t sync prices. Showing the last saved prices.': 'تعذرت مزامنة الأسعار. تظهر آخر الأسعار المحفوظة.',
  'Couldn’t load your items.': 'تعذر تحميل منتجاتك.',
  'Your saved data is still here. Try again.': 'ما زالت بياناتك محفوظة. حاول مجددًا.',
  'A place for every kind of find.': 'مجموعة لكل ما يعجبك.',
  'Start a collection.': 'أنشئ مجموعتك الأولى',
  'Group your saved finds into outfits, wishlists, or whatever you have in mind.': 'رتّب محفوظاتك حسب الإطلالات أو قوائم الأمنيات أو بالطريقة التي تفضّلها.',
  'Rename': 'إعادة التسمية',
  'Delete': 'حذف',
  'Add items': 'إضافة منتجات',
  'All your finds, together.': 'كل ما أعجبك في مكان واحد.',
  'Your collection starts here.': 'ابدأ بإضافة منتجات إلى مجموعتك',
  'A place for your maybes.': 'احفظ ما تفكر في شرائه',
  'Choose Add items to pick from your Saved list.': 'اختر «إضافة منتجات» للاختيار من المحفوظات.',
  'Open Tracer on a product page and choose Save to Tracer.': 'افتح Tracer على صفحة منتج واختر «حفظ في Tracer».',
  'Collection': 'مجموعة',
  'New collection': 'مجموعة جديدة',
  'Open item': 'فتح المنتج',
  'Organise': 'تنظيم',
  'Remove': 'إزالة',
  'Remove from collection': 'إزالة من المجموعة',
  'Remove from Saved': 'إزالة من المحفوظات',
  'Collection name': 'اسم المجموعة',
  'Rename collection': 'إعادة تسمية المجموعة',
  'Save name': 'حفظ الاسم',
  'Create collection': 'إنشاء مجموعة',
  'Delete collection?': 'حذف المجموعة؟',
  'Delete collection': 'حذف المجموعة',
  'Search saved items': 'البحث في المحفوظات',
  'No matching saved items.': 'لا توجد منتجات مطابقة في المحفوظات.',
  'Save a product first, then add it here.': 'احفظ منتجًا أولًا ثم أضفه هنا.',
  'Choose saved items': 'اختيار منتجات محفوظة',
  'Save items': 'حفظ المنتجات',
  'Create your first collection below.': 'أنشئ مجموعتك الأولى أدناه.',
  'New collection name': 'اسم المجموعة الجديدة',
  'Create': 'إنشاء',
  'An item can live in more than one collection.': 'يمكن إضافة المنتج إلى أكثر من مجموعة.',
  'Add to collections': 'إضافة إلى المجموعات',
  'Save collections': 'حفظ المجموعات',
  'Cancel': 'إلغاء',
  'Couldn’t update your items. Please try again.': 'تعذر تحديث منتجاتك. حاول مجددًا.',
  'Enter a collection name.': 'أدخل اسمًا للمجموعة.',
  'Use a name without hidden characters.': 'اختر اسمًا خاليًا من المحارف المخفية.',
  'You already have a collection with that name.': 'لديك مجموعة بهذا الاسم بالفعل.',
  'Choose valid saved items or collections.': 'اختر منتجات محفوظة أو مجموعات صالحة.',
  'Collections could not be read. Your saved data has been kept.': 'تعذرت قراءة المجموعات. ما زالت بياناتك محفوظة.',
  'Saved items could not be read. The original data has been kept.': 'تعذرت قراءة المحفوظات. ما زالت بياناتك الأصلية محفوظة.',
  'This collection no longer exists.': 'لم تعد هذه المجموعة موجودة.',
  'An item was removed from Saved. Reopen the item picker.': 'أُزيل منتج من المحفوظات. أعد فتح قائمة اختيار المنتجات.',
  'This item is no longer in Saved.': 'لم يعد هذا المنتج ضمن المحفوظات.',
  'A collection was removed. Reopen the collection picker.': 'أُزيلت مجموعة. أعد فتح قائمة اختيار المجموعات.',
  'Choose a saved item.': 'اختر منتجًا محفوظًا.',
  'A product name is required.': 'اسم المنتج مطلوب.',
};

const digits = new Intl.NumberFormat('ar-EG', { useGrouping: false });
const n = (value: string) => digits.format(Number(value));
// Unicode first-strong isolation preserves mixed Arabic, brand and currency text.
const isolate = (s: string) => '\u2068' + s + '\u2069';
const date = (s: string) => s === 'previously' ? 'سابقًا' : s === 'Unknown' ? 'غير معروف' : isolate(s);
const items = (value: string) => 'عدد المنتجات ' + n(value);
const collections = (value: string) => 'عدد المجموعات ' + n(value);
const templates: Array<[RegExp, (...groups: string[]) => string]> = [
  [/^(\d+) items?$/, items],
  [/^(\d+) collections?$/, collections],
  [/^(\d+) days left$/, count => 'الأيام المتبقية ' + n(count)],
  [/^(\d+) items in this order$/, count => 'عدد منتجات الطلب ' + n(count)],
  [/^(\d+) items from (.+)$/, (count, shop) => items(count) + ' من ' + isolate(shop)],
  [/^Open product page at (.+)$/, shop => 'فتح صفحة المنتج في ' + isolate(shop)],
  [/^Open on (.+)$/, shop => 'فتح في ' + isolate(shop)],
  [/^Ordered (.+)$/, when => 'تاريخ الطلب ' + date(when)],
  [/^● Price dropped (?:by )?(.+)$/, price => '● انخفض السعر بمقدار ' + isolate(price)],
  [/^(.+) less than you paid$/, price => 'أقل مما دفعته بمقدار ' + isolate(price)],
  [/^Last verified (.+); latest check failed\.$/, when => 'آخر تحقق ناجح ' + date(when) + '. تعذر التحقق مؤخرًا.'],
  [/^Last verified on the store’s product page (.+)\.$/, when => 'آخر تحقق على صفحة المتجر ' + date(when)],
  [/^Last checked (.+)$/, when => 'آخر تحقق ' + date(when)],
  [/^Unable to check(?: · Last attempt (.+))?; Tracer will retry\.$/, when =>
    'تعذر التحقق.' + (when ? ' آخر محاولة ' + date(when) + '.' : '') + ' سيعيد Tracer المحاولة.'],
  [/^(.+) · last checked price$/, price => isolate(price) + ' · آخر سعر تم التحقق منه'],
  [/^(.+) · current price$/, price => isolate(price) + ' · السعر الحالي'],
  [/^(.+) · price when saved$/, price => isolate(price) + ' · السعر عند الحفظ'],
  [/^(.+), (\d+) items?$/, (name, count) => isolate(name) + '، ' + items(count)],
  [/^Open item: (.+)$/, name => 'فتح المنتج ' + isolate(name)],
  [/^Organise (.+) into collections$/, name => 'تنظيم ' + isolate(name) + ' ضمن المجموعات'],
  [/^Organise · (\d+) collections?$/, count => 'تنظيم · ' + collections(count)],
  [/^Remove (.+) from this collection$/, name => 'إزالة ' + isolate(name) + ' من هذه المجموعة'],
  [/^Remove (.+) from Saved and all collections$/, name => 'إزالة ' + isolate(name) + ' من المحفوظات وكل المجموعات'],
  [/^(\d+) character limit reached\.$/, count => 'بلغت الحد الأقصى للأحرف وهو ' + n(count) + '.'],
  [/^“(.+)” will be removed\. Every item stays in Saved and in your other collections\.$/, name =>
    'ستُحذف مجموعة «' + isolate(name) + '». ستبقى المنتجات في المحفوظات والمجموعات الأخرى.'],
  [/^(\d+) selected · Items stay in Saved\.$/, count => 'عدد المنتجات المحددة ' + n(count) + ' · ستبقى في المحفوظات.'],
  [/^Add to “(.+)”\. You can include an item in more than one collection\.$/, name =>
    'إضافة إلى «' + isolate(name) + '». يمكنك إضافة المنتج إلى أكثر من مجموعة.'],
  [/^Keep the name to (\d+) characters\.$/, count => 'الحد الأقصى لأحرف الاسم هو ' + n(count) + '.'],
  [/^You can create up to (\d+) collections\.$/, count => 'الحد الأقصى لعدد المجموعات هو ' + n(count) + '.'],
];

function arabicLabel(text: string): string {
  if (Object.hasOwn(labels, text)) return labels[text]!;
  for (const [pattern, translate] of templates) {
    const match = text.match(pattern);
    if (match) return translate(...match.slice(1));
  }
  // A failed refresh may append an explanation to a previously localised price note.
  if (text.includes(' ')) {
    const end = text.match(/\s((?:The store |The saved link |The page |Couldn’t load the store’s ).+)$/)?.[1];
    if (end && Object.hasOwn(labels, end)) return text.slice(0, -end.length) + labels[end];
  }
  return text;
}

export function popupLabel(text: string): string {
  return isArabicUI() ? arabicLabel(text) : text;
}

const attributes = ['aria-label', 'placeholder', 'title'];
const skip = [
  '[translate="no"]', 'style', 'script', 'svg', '.confetti', 'textarea', '[contenteditable="true"]',
  '.saved-copy strong', '.saved-copy p:not(.saved-price):not(.saved-monitoring-status)',
  '.item-row-copy strong', '.collection-card-copy strong', '.collection-choice strong',
  '#detailName', '#detailRetailerText', '#productName', '#summaryProductName', '#retailer',
].join(',');
function translateNode(node: Node) {
  if (node.nodeType === 3) {
    const raw = node.nodeValue ?? '';
    const text = raw.trim();
    if (!text || node.parentElement?.closest(skip)) return;
    const translated = text === 'Saved' && node.parentElement?.id === 'saveToTracer' ? 'تم الحفظ' : arabicLabel(text);
    if (translated !== text) node.nodeValue = raw.replace(text, () => translated);
  } else if (node.nodeType === 1) {
    const element = node as Element;
    if (element.closest(skip)) return;
    for (const key of attributes) {
      const value = element.getAttribute(key);
      if (!value) continue;
      const translated = arabicLabel(value);
      if (translated !== value) element.setAttribute(key, translated);
    }
    for (const child of element.childNodes) translateNode(child);
  }
}

// Re-rendering a screen replaces its English template and controls. Translate
// only added nodes and label attributes, preserving listeners, input values,
// focus, accessible names, nested markup, and data used for price comparison.
export function localisePopup(doc: Document = document): (() => void) | undefined {
  if (!isArabicUI()) return;
  doc.documentElement.lang = 'ar';
  doc.documentElement.dir = 'rtl';
  doc.body.normalize();
  translateNode(doc.body);
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer) return;
  const observer = new Observer(changes => {
    for (const change of changes) {
      if (change.type === 'childList') {
        for (const node of change.addedNodes) if (node.isConnected) translateNode(node);
      } else if (change.target.isConnected) {
        translateNode(change.target);
      }
    }
  });
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attributes });
  return () => observer.disconnect();
}
