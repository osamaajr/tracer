import { canJoin, growthKey, interrupted, type Progress, type Action } from './growth';

export async function mountGrowth() {
  const readState = async () => (await chrome.storage.local.get(growthKey))[growthKey] as Progress | undefined;
  const state = await readState();
  const id = (name:string) => document.getElementById(name)!;
  const send = async (action:Action) => {
    const result = await chrome.runtime.sendMessage({type:'TRACER_MILESTONE', action});
    return result?.ok === true;
  };
  const title = 'Share usage counts';
  const details = 'Optional. Send counts for joining, saving your first item within a day, saving a second, the first verified check and returning on days 2–7. Reports include install week and version only, without product details or a user ID. Turn off in Settings at any time.';
  const toggle = id('growthToggle') as HTMLButtonElement;
  id('growthTitle').textContent = title;
  toggle.setAttribute('aria-label',title);
  const showOptions = (progress: Progress | undefined) => {
    const pending = interrupted(progress);
    const failed = pending && !progress?.choice;
    id('growthOptions').hidden = !pending && !canJoin(progress, Date.now()) && !progress?.sent.includes('enrol');
    toggle.setAttribute('aria-checked',String(!!progress?.choice));
    toggle.disabled = failed;
    id('growthDetails').textContent = failed ? 'Sharing is off. We could not confirm a count for this installation. Your saved items are unaffected.' : pending ? 'The latest count is unconfirmed. You can turn off sharing now.' : details;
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
    id('growthHeading').textContent = 'Save your first find';
    id('growthGuideText').textContent = 'Open a product page, choose Tracer and select Save to Tracer. You can keep it on this device or turn on background price checks after saving.';
    id('growthOptInText').textContent = title;
    id('growthGuideDetails').textContent = details;
    const box = id('growthOptIn') as HTMLInputElement;
    box.checked = false;
    const done = id('growthDone') as HTMLButtonElement;
    done.textContent = 'Got it';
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
    review.textContent = 'Review Tracer';
    review.hidden = false;
    review.onclick = () => { void send('reviewed'); };
    // Show a neutral link once, in place of the active badge. No rating filter.
    if (review.getClientRects().length) void send('reviewed');
  }
}
