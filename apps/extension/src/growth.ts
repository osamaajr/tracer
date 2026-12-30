// This state belongs to the local profile. No install identifier, URL,
// browsing history, product or account data enters the reporting surface.
export const growthKey = 'tracerParticipationV1';
const day = 86_400_000;
export type Milestone = 'enrol' | 'first_save' | 'second_save' | 'verified_check' | 'return_2_7';
export type Action = 'install' | 'allow' | 'stop' | 'save' | 'check' | 'reopen' | 'dismiss' | 'reviewed';
export interface Progress {
  installed?: number;
  installVersion?: string;
  choice?: boolean;
  saves: number;
  dismissed?: boolean;
  reviewed?: boolean;
  attempted: Milestone[];
  sent: Milestone[];
}
export function interrupted(state: Progress | undefined) {
  return !!state?.attempted?.some(event =>
    (event === 'enrol' || event === 'first_save') && !state.sent.includes(event));
}
export function canJoin(state: Progress | undefined, now: number) {
  return state?.installed !== undefined && !state.saves && now >= state.installed &&
    now - state.installed < day && !state.sent.includes('enrol') && !interrupted(state);
}
export function step(prev: Progress | undefined, action: Action, now: number) {
  const next: Progress = prev
    ? { ...prev, sent: [...prev.sent], attempted: [...(prev.attempted ?? prev.sent)] }
    : { saves: 0, sent: [], attempted: [] };
  const outgoing: Milestone[] = [];
  const age = next.installed === undefined ? Infinity : now - next.installed;
  // A worker killed mid-request may leave an ambiguous write. Never repeat it
  // or count a later milestone against an unconfirmed denominator.
  if (interrupted(next)) next.choice = false;
  const emit = (e: Milestone) => {
    if (!next.choice || next.attempted.includes(e) || age < 0 || age >= 24 * 7 * day) return;
    next.attempted.push(e);
    outgoing.push(e);
  };
  if (action === 'install' && !prev) next.installed = now;
  if (action === 'allow' && !interrupted(next)) {
    if (canJoin(next, now)) {
      next.choice = true;
      emit('enrol');
    } else if (next.sent.includes('enrol')) next.choice = true;
  }
  if (action === 'stop') next.choice = false;
  if (action === 'reviewed') next.reviewed = true;
  if (action === 'dismiss') next.dismissed = true;
  if (action === 'save') {
    next.saves = Math.min(3, next.saves + 1);
    next.dismissed = true;
    if (next.saves === 1 && age < day && next.sent.includes('enrol')) emit('first_save');
    if (next.saves === 2 && next.sent.includes('first_save')) emit('second_save');
  }
  if (action === 'check' && next.sent.includes('first_save')) emit('verified_check');
  // Day 1 = first 24 hours. A background check is never an intentional return.
  if ((action === 'save' || action === 'reopen') && age >= day && age < 7 * day &&
      next.sent.includes('first_save')) emit('return_2_7');
  return { next, outgoing };
}
export function installWeek(timestamp: number) {
  const date = new Date(timestamp);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0,10);
}
export function createRecorder(api: string) {
  let queue = Promise.resolve();
  let pending: AbortController | undefined;
  let generation = 0;
  return (action: Action) => {
    // Revoke immediately, even with a storage operation or a previous save
    // still queued. Product actions never await this independent worker queue.
    if (action === 'stop') {
      generation++;
      pending?.abort();
    }
    const current = generation;
    const now = Date.now();
    const result = queue.then(async () => {
      const old = (await chrome.storage.local.get(growthKey))[growthKey] as Progress | undefined;
      if (current !== generation && action === 'allow') return;
      const { next, outgoing } = step(current !== generation && old ? { ...old, choice: false } : old, action, now);
      if (!old && action === 'install') next.installVersion = chrome.runtime.getManifest().version;
      if (current !== generation) next.choice = false;
      // Reserve before sending, then persist only confirmed 2xx acknowledgements.
      if (!old || JSON.stringify(old) !== JSON.stringify(next)) await chrome.storage.local.set({ [growthKey]: next });
      if (!outgoing.length || next.installed === undefined) return;
      if (chrome.runtime.id === 'dhefgfndmihnonnclclmmjmgnhidgokm') {
        const version = next.installVersion ?? chrome.runtime.getManifest().version;
        for (const event of outgoing) {
          if (current !== generation) break;
          const controller = new AbortController();
          pending = controller;
          const timer = setTimeout(() => controller.abort(), 5000);
          try {
            const response = await fetch(api + '/api/growth', {
              method:'POST', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
              headers:{'Content-Type':'application/json'}, signal:controller.signal,
              body:JSON.stringify({ event, week:installWeek(next.installed), version }),
            });
            if (response.ok) next.sent.push(event);
          } catch {
            // Never retry an ambiguous write. The local reservation survives restarts.
          } finally {
            clearTimeout(timer);
            pending = undefined;
          }
        }
      }
      if (current !== generation || interrupted(next)) next.choice = false;
      await chrome.storage.local.set({ [growthKey]: next });
    });
    queue = result.catch(() => undefined);
    return result;
  };
}
