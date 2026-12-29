import { canJoin, growthKey, interrupted, type Progress, type Action } from './growth';
import { isArabicUI } from './arabic';

export async function mountGrowth() {
  const readState = async () => (await chrome.storage.local.get(growthKey))[growthKey] as Progress | undefined;
  const state = await readState();
  const ar = isArabicUI();
  const text = (en:string, arabic:string) => ar ? arabic : en;
  const id = (name:string) => document.getElementById(name)!;
  const send = async (action:Action) => {
    const result = await chrome.runtime.sendMessage({type:'TRACER_MILESTONE', action});
    return result?.ok === true;
  };
  const title = text('Share usage counts', 'مشاركة إحصاءات الاستخدام');
  const details = text(
    'Optional. Send counts for joining, saving your first item within a day, saving a second, the first verified check and returning on days 2–7. Reports include install week and version only, without product details or a user ID. Turn off in Settings at any time.',
    'اختياري. نحصي الاشتراك وحفظ أول منتج خلال يوم وحفظ منتج ثانٍ وأول تحقق ناجح من السعر والعودة في الأيام ٢–٧. تتضمن التقارير أسبوع التثبيت والإصدار فقط، دون تفاصيل المنتجات أو معرّف المستخدم. يمكنك الإيقاف من الإعدادات.');
  const toggle = id('growthToggle') as HTMLButtonElement;
  id('growthTitle').textContent = title;
  toggle.setAttribute('aria-label',title);
  const showOptions = (progress: Progress | undefined) => {
    const pending = interrupted(progress);
    const failed = pending && !progress?.choice;
    id('growthOptions').hidden = !pending && !canJoin(progress, Date.now()) && !progress?.sent.includes('enrol');
    toggle.setAttribute('aria-checked',String(!!progress?.choice));
    toggle.disabled = failed;
    id('growthDetails').textContent = failed ? text(
      'Sharing is off. We could not confirm a count for this installation. Your saved items are unaffected.',
      'المشاركة متوقفة. تعذر تأكيد إحصاءات هذا التثبيت. لم تتأثر منتجاتك المحفوظة.'
    ) : pending ? text(
      'The latest count is unconfirmed. You can turn off sharing now.',
      'لم يتم تأكيد الإحصاء الأخير. يمكنك إيقاف المشاركة الآن.'
    ) : details;
  };
  // Keep Settings current after saves, withdrawals and outages. An in-flight
  // report can still be cancelled from here while awaiting acknowledgement.
  showOptions(state);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[growthKey]) return;
    showOptions(changes[growthKey].newValue as Progress | undefined);
  });
  const change = async (enable: boolean) => {
    toggle.disabled = true;
    try {
      await send(enable ? 'allow' : 'stop');
    } finally {
      showOptions(await readState());
    }
  };
  toggle.onclick = () => { void change(toggle.getAttribute('aria-checked') !== 'true').catch(() => undefined); };
  document.addEventListener('click', event => {
    if ((event.target as Element)?.closest?.('a.collection-item-action-open')) void send('reopen');
  }, true);
  if (!state) return;
  const dialog = id('growthGuide') as HTMLDialogElement;
  if (canJoin(state, Date.now()) && !state.dismissed && !document.querySelector('dialog[open]')) {
    id('growthHeading').textContent = text('Save your first find', 'احفظ أول منتج');
    id('growthGuideText').textContent = text('Open a product page, choose Tracer and select Save to Tracer. You can keep it on this device or turn on background price checks after saving.', 'افتح صفحة منتج، ثم افتح Tracer واختر «حفظ في Tracer». بعد الحفظ، يمكنك إبقاء المنتج على جهازك أو تفعيل التحقق من الأسعار في الخلفية.');
    id('growthOptInText').textContent = title;
    id('growthGuideDetails').textContent = details;
    const box = id('growthOptIn') as HTMLInputElement;
    box.checked = false;
    const done = id('growthDone') as HTMLButtonElement;
    done.textContent = text('Got it', 'فهمت');
    done.onclick = () => {
      done.disabled = true;
      if (box.checked) void change(true).catch(() => undefined);
      dialog.close();
    };
    dialog.addEventListener('close', () => { void send('dismiss'); }, {once:true});
    dialog.showModal();
  }
  if (state.saves >= 3 && !state.reviewed) {
    const review = id('growthReview') as HTMLAnchorElement;
    review.textContent = text('Review Tracer', 'قيّم Tracer');
    review.hidden = false;
    review.onclick = () => { void send('reviewed'); };
    // Show a neutral link once, in place of the active badge. No rating filter.
    if (review.getClientRects().length) void send('reviewed');
  }
}
