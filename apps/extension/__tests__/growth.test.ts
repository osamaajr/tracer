import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { mountGrowth } from '../src/growthPopup';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canJoin, createRecorder, growthKey, installWeek, interrupted, step, type Progress } from '../src/growth';
import { priceAlert } from '../src/alertCopy';

const start = Date.parse('2026-12-29T00:00:00Z');
const day = 86_400_000;
const fresh = step(undefined, 'install', start).next;
const opted: Progress = { ...step(fresh,'allow',start).next, sent: ['enrol'] };
const saved: Progress = { ...step(opted,'save',start).next, sent: ['enrol','first_save'] };
function setupRecorder() {
  const local: Record<string,Progress> = {};
  const request = vi.fn().mockResolvedValue({ok:true});
  const getManifest = vi.fn(() => ({version:'0.1.17'}));
  const get = vi.fn(async () => structuredClone(local));
  vi.stubGlobal('fetch',request);
  vi.stubGlobal('chrome',{runtime:{id:'dhefgfndmihnonnclclmmjmgnhidgokm',getManifest},
    storage:{local:{get,set:async(o:object)=>Object.assign(local,structuredClone(o))}}});
  const startWorker = () => createRecorder('https://api.tracercart.com');
  return {record:startWorker(), startWorker, local, request, getManifest, get};
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe('optional participation', () => {
  it('defaults off and never backfills saves or enrols upgrades', () => {
    const off = step(fresh,'save',start);
    expect(off.outgoing).toEqual([]);
    expect(step(off.next,'allow',start).outgoing).toEqual([]);
    expect(step(undefined,'allow',start).outgoing).toEqual([]);
    expect(step(fresh,'allow',start+day).outgoing).toEqual([]);
    expect(step(opted,'save',start+day).outgoing).toEqual([]);
  });
  it('isolates first-day saves, checks, deliberate returns and day 8', () => {
    expect(saved.sent).toEqual(['enrol','first_save']);
    expect(step(saved,'check',start+day).outgoing).toEqual(['verified_check']);
    expect(step(saved,'reopen',start+day-1).outgoing).toEqual([]);
    expect(step(saved,'save',start+day).outgoing).toEqual(['second_save','return_2_7']);
    expect(step(saved,'reopen',start+7*day).outgoing).toEqual([]);
    expect(step(step(saved,'stop',start).next,'reopen',start+day).outgoing).toEqual([]);
    expect(installWeek(Date.parse('2027-01-03T21:00:00Z'))).toBe('2026-12-28');
  });
  it('writes once across concurrent actions and worker restarts with no account fields', async () => {
    const { record, request, local } = setupRecorder();
    await record('install');
    expect(request).not.toHaveBeenCalled();
    await Promise.all([record('allow'),record('allow'),record('save'),record('check'),record('check')]);
    await createRecorder('https://api.tracercart.com')('check');
    expect(request).toHaveBeenCalledTimes(3);
    for (const [url,opts] of request.mock.calls) {
      expect(url).toBe('https://api.tracercart.com/api/growth');
      expect(opts.credentials).toBe('omit');
      expect(opts.referrerPolicy).toBe('no-referrer');
      expect(Object.keys(JSON.parse(opts.body)).sort()).toEqual(['event','version','week']);
    }
    await record('stop');
    await record('save');
    expect(local[growthKey]?.choice).toBe(false);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('closes the opt-in window immediately after a save, even in an open popup', () => {
    const afterSave = step(fresh,'save',start).next;
    expect(canJoin(fresh,start)).toBe(true);
    expect(canJoin(afterSave,start)).toBe(false);
    expect(step(afterSave,'allow',start).next.choice).toBeFalsy();
    expect(canJoin(fresh,start+day)).toBe(false);
  });
  it('drops a cohort after a 503 without counting later events or retrying on restart', async () => {
    const { record, request, local, startWorker } = setupRecorder();
    request.mockResolvedValueOnce({ok:false,status:503});
    await record('install');
    await Promise.all([record('allow'),record('save'),record('check')]);
    const restarted = startWorker();
    await restarted('allow');
    await restarted('save');
    expect(request).toHaveBeenCalledTimes(1);
    expect(local[growthKey]).toMatchObject({choice:false, attempted:['enrol'], sent:[], saves:2});
    expect(interrupted(local[growthKey])).toBe(true);
  });
  it('requires first-save acknowledgement before a return, second save or verified check', async () => {
    const { record, request, local, startWorker } = setupRecorder();
    const clock = vi.spyOn(Date,'now').mockReturnValue(start);
    await record('install');
    await record('allow');
    request.mockRejectedValueOnce(new Error('offline'));
    await record('save');
    clock.mockReturnValue(start+day);
    const restarted = startWorker();
    await Promise.all([restarted('save'), restarted('check'), restarted('reopen')]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(local[growthKey]).toMatchObject({choice:false,attempted:['enrol','first_save'],sent:['enrol']});
  });
  it('fails closed after a worker restart during a reserved write', async () => {
    const { record, request, local } = setupRecorder();
    local[growthKey] = { ...opted, installed:Date.now(), sent:[] };
    await Promise.all([record('allow'),record('save'),record('check')]);
    expect(request).not.toHaveBeenCalled();
    expect(local[growthKey]?.choice).toBe(false);
  });
  it('cancels queued requests during a storage read without suppressing local saves', async () => {
    const { record, request, local, get } = setupRecorder();
    await record('install');
    await record('allow');
    let release!: () => void;
    get.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(structuredClone(local));
    }));
    const saving = record('save');
    await Promise.resolve();
    const stop = record('stop');
    release();
    await Promise.all([saving,stop]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(local[growthKey]).toMatchObject({choice:false,saves:1,attempted:['enrol']});
  });
  it('aborts an in-flight request and does not send a queued check after stop', async () => {
    const { record, request, local } = setupRecorder();
    await record('install');
    await record('allow');
    let started!: () => void;
    const sent = new Promise<void>(resolve => { started = resolve; });
    request.mockImplementationOnce((_, {signal}: RequestInit) => new Promise((_,reject) => {
      signal!.addEventListener('abort',() => reject(new Error('abort')));
      started();
    }));
    const saving = record('save');
    const checking = record('check');
    await sent;
    await Promise.all([saving,checking,record('stop')]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(local[growthKey]).toMatchObject({choice:false,sent:['enrol']});
  });
  it('uses the install version across upgrades and reserves ambiguous checks only once', async () => {
    const { record, request, getManifest, startWorker } = setupRecorder();
    await record('install');
    await record('allow');
    getManifest.mockReturnValue({version:'0.1.18'});
    await record('save');
    request.mockRejectedValueOnce(new Error('offline'));
    await record('check');
    await startWorker()('check');
    expect(request).toHaveBeenCalledTimes(3);
    for (const [,opts] of request.mock.calls) expect(JSON.parse(opts.body).version).toBe('0.1.17');
  });
  it('closes onboarding immediately and updates the live switch on a rejected enrolment', async () => {
    const { document } = parseHTML(readFileSync(new URL('../popup.html', import.meta.url), 'utf8'));
    vi.stubGlobal('document', document);
    const guide = document.getElementById('growthGuide')!;
    const close = vi.fn();
    Object.assign(guide, {showModal:vi.fn(),close});
    let progress: Progress = { ...fresh, installed:Date.now() };
    let refresh!: () => void;
    const sendMessage = vi.fn(async () => ({ok:true}));
    vi.stubGlobal('chrome', { runtime: { sendMessage }, storage: {
      local: { get: async () => ({ [growthKey]: progress }) },
      onChanged: { addListener: (listener: (changes:object, area:string) => void) => {
        refresh = () => listener({[growthKey]:{newValue:progress}},'local');
      } },
    } });
    await mountGrowth();
    const box = document.getElementById('growthOptIn') as HTMLInputElement;
    const toggle = document.getElementById('growthToggle') as HTMLButtonElement;
    expect(box.checked).toBe(false);
    box.checked = true;
    document.getElementById('growthDone')!.click();
    expect(close).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith({type:'TRACER_MILESTONE',action:'allow'});
    progress = step(progress,'allow',Date.now()).next;
    refresh();
    expect(toggle.disabled).toBe(false);
    expect(document.getElementById('growthDetails')?.textContent).toContain('unconfirmed');
    progress = { ...progress, choice:false };
    refresh();
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById('growthDetails')?.textContent).toContain('Sharing is off');
    expect(document.getElementById('growthOptions')?.hidden).toBe(false);
    progress = step(fresh,'save',start).next;
    refresh();
    expect(document.getElementById('growthOptions')?.hidden).toBe(true);
  });
  it('uses Arabic notification wording and preserves product and price', () => {
    vi.stubGlobal('chrome',{i18n:{getUILanguage:()=> 'ar-SA'}});
    const alert = priceAlert('XS 10','£22','£7',true);
    expect(alert.title).toBe('انخفض السعر');
    expect(alert.message).toContain('XS 10');
    expect(alert.message).toContain('£22');
  });
});
