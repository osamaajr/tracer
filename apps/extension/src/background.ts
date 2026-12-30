import { createRecorder } from './growth';
import { clearSavedWatches, createSyncQueue, syncSavedItems } from './savedSync';
import { WatchlistRepository } from "./watchlistRepository";
import type { SavedProduct } from "@tracer/core";
import {
  cleanupOrphanedMonitoringTabs,
  cleanupOrphanedMonitoringTab,
} from "./savedItemMonitor";
import { savedMonitorReadyAtKey, shouldRunSavedMonitorAlarm } from "./savedMonitorAlarm";
import { fetchTracer, configuredBaseUrl, defaultApiBaseUrl } from "./config";
import { collectionMessage } from './collectionsMessages';
import { getTracerUserId } from "./identity";

void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const backgroundTraceEnabled = import.meta.env.MODE !== "production" || import.meta.env.VITE_TRACER_STARTUP_TRACE === true;
if (backgroundTraceEnabled) {
  console.debug(`[Tracer startup] service worker module evaluation began (timeOrigin ${performance.timeOrigin})`);
}

const savedMonitorAlarmName = "TRACER_SAVED_ITEM_MONITOR";
const savedMonitorPeriodMinutes = 360;
let apiBaseUrlPromise: Promise<string> | null = null;
let userIdPromise: Promise<string> | null = null;
let priceDropAlertsEnabledPromise: Promise<boolean> | null = null;

// Register listeners synchronously so Chrome can deliver startup events.
const record = createRecorder(defaultApiBaseUrl);
chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === 'install') void record('install');
  void startSavedMonitoring();
});

chrome.runtime.onStartup.addListener(() => {
  void startSavedMonitoring();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === savedMonitorAlarmName) {
    void chrome.storage.session.get(savedMonitorReadyAtKey).then((stored) => {
      if (shouldRunSavedMonitorAlarm(alarm.scheduledTime, stored[savedMonitorReadyAtKey])) {
        return syncSavedWatchlist();
      }
      // An overdue alarm can arrive before onStartup, even in a fresh worker.
      if (stored[savedMonitorReadyAtKey] === undefined) return resetSavedMonitorAlarm();
    }).catch(() => undefined);
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId.startsWith("tracer-saved-drop:")) {
    void record('reopen');
    void chrome.action.openPopup();
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  // Remove only explicitly marked tabs left by an older extension version.
  if (changeInfo.url || changeInfo.status === "loading" || changeInfo.status === "complete") {
    void cleanupOrphanedMonitoringTab(tab);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.tracerSavedSyncChoice) {
    void syncSavedWatchlist().catch(() => undefined);
  }
  if (areaName === "sync" && changes.apiBaseUrl) {
    apiBaseUrlPromise = null;
    void syncSavedWatchlist().catch(() => undefined);
  }
  if (areaName === "sync" && changes.priceDropAlertsEnabled) {
    priceDropAlertsEnabledPromise = null;
  }
  if (areaName === "sync" && changes.monitoringEnabled) {
    void syncSavedWatchlist().catch(() => undefined);
  }
  if (areaName === "local" && changes.tracerUserId) {
    userIdPromise = null;
  }
});

const watchlist = new WatchlistRepository(chrome.storage.local);
const monitoringDependencies = {
  getPriceDropAlertsEnabled,
  createNotification,
};
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'TRACER_MILESTONE') {
    if (sender.tab || sender.url !== chrome.runtime.getURL('popup.html') ||
        !['reopen','allow','stop','reviewed','dismiss'].includes(message.action)) return false;
    void record(message.action).then(() => respond({ok:true}), () => respond({ok:false}));
    return true;
  }
  if (String(message?.type).startsWith('TRACER_COLLECTIONS_')) {
    if (sender.tab || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
    const task = collectionMessage(watchlist, message);
    if (!task) return false;
    void task.then(result => respond({ ok: true, result })).catch((error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : 'Could not update collections. Please try again.' }));
    return true;
  }
  if (!String(message?.type).startsWith('TRACER_WATCHLIST_')) return false;
  // Writes are only accepted from extension pages, never website content scripts.
  if (sender.tab || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  let task: Promise<unknown>;
  switch (message.type) {
    case 'TRACER_WATCHLIST_LIST': task = watchlist.list(); break;
    case 'TRACER_WATCHLIST_SAVE': task = watchlist.save(message.product as SavedProduct).then(result => { if (!result.duplicate) void record('save'); void syncSavedWatchlist().catch(() => undefined); return result; }); break;
    case 'TRACER_WATCHLIST_REMOVE': task = watchlist.remove(message.id).then(() => { void syncSavedWatchlist().catch(() => undefined); }); break;
    case 'TRACER_WATCHLIST_CLEAR': task = watchlist.clearSaved().then(() => { void syncSavedWatchlist().catch(() => undefined); }); break;
    case 'TRACER_WATCHLIST_MONITOR': task = syncSavedWatchlist(); break;
    default: return false;
  }
  void task.then(result => respond({ok:true, result})).catch(() => respond({ok:false, error:'Could not update saved items. Please try again.'}));
  return true;
});

async function createNotification(input: {
  id: string;
  title: string;
  message: string;
}): Promise<void> {
  await chrome.notifications.create(input.id, {
    type: "basic",
    iconUrl: "assets/icons/icon-128.png",
    title: input.title,
    message: input.message,
  });
}

async function startSavedMonitoring(): Promise<void> {
  // Clear the obsolete periodic alarm on upgrades without modifying stored records.
  await Promise.allSettled([
    chrome.alarms.clear("TRACER_OPPORTUNITY_SYNC"),
    resetSavedMonitorAlarm(),
    cleanupOrphanedMonitoringTabs(),
    syncSavedWatchlist(),
  ]);
}

async function resetSavedMonitorAlarm(): Promise<void> {
  const readyAt = Date.now() + savedMonitorPeriodMinutes * 60_000;
  await chrome.storage.session.set({ [savedMonitorReadyAtKey]: readyAt });
  await chrome.alarms.create(savedMonitorAlarmName, {
    delayInMinutes: savedMonitorPeriodMinutes,
    periodInMinutes: savedMonitorPeriodMinutes,
  });
}

async function savedSyncAllowed() {
  const [local, settings] = await Promise.all([
    chrome.storage.local.get('tracerSavedSyncChoice'), chrome.storage.sync.get('monitoringEnabled'),
  ]);
  return local.tracerSavedSyncChoice === 'allow' && settings.monitoringEnabled !== false;
}

const syncSavedWatchlist = createSyncQueue(async () => {
  const { tracerSavedSyncChoice: choice } = await chrome.storage.local.get('tracerSavedSyncChoice');
  if (choice !== 'allow' && choice !== 'removing') return;
  const [settings, apiBaseUrl, userId] = await Promise.all([
    chrome.storage.sync.get('monitoringEnabled'), getApiBaseUrl(), getUserId(),
  ]);
  const enabled = settings.monitoringEnabled !== false;
  const send = async (body: string) => {
    const response = await fetchApi(`${apiBaseUrl}/api/saved-watchlist`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-tracer-user-id': userId },
      body,
    });
    if (!response.ok) throw new Error(`Saved monitoring returned ${response.status}`);
    return response.json();
  };
  try {
    await syncChoice();
    if ((await chrome.storage.local.get('tracerSavedSyncFailed')).tracerSavedSyncFailed) {
      await chrome.storage.local.set({ tracerSavedSyncFailed: false });
    }
  } catch (error) {
    await chrome.storage.local.set({ tracerSavedSyncFailed: true });
    throw error;
  }
  async function syncChoice() {
    if (choice === 'removing') {
      await clearSavedWatches(enabled, send);
      // Keep deletion pending across offline restarts until the server confirms it.
      if ((await chrome.storage.local.get('tracerSavedSyncChoice')).tracerSavedSyncChoice === 'removing') {
        await chrome.storage.local.set({ tracerSavedSyncChoice: 'local' });
      }
      return;
    }
    await syncSavedItems(watchlist, enabled, async body => {
      if (enabled && !await savedSyncAllowed()) return { items: [] };
      return send(body);
    }, monitoringDependencies, savedSyncAllowed, () => { void record('check'); });
  }
});

function getApiBaseUrl(): Promise<string> {
  apiBaseUrlPromise ??= chrome.storage.sync.get("apiBaseUrl").then((stored) => {
    return configuredBaseUrl(stored.apiBaseUrl, defaultApiBaseUrl);
  }).catch((error: unknown) => {
    apiBaseUrlPromise = null;
    throw error;
  });
  return apiBaseUrlPromise;
}

function getPriceDropAlertsEnabled(): Promise<boolean> {
  priceDropAlertsEnabledPromise ??= chrome.storage.sync.get("priceDropAlertsEnabled")
    .then((stored) => stored.priceDropAlertsEnabled !== false)
    .catch((error: unknown) => {
      priceDropAlertsEnabledPromise = null;
      throw error;
    });
  return priceDropAlertsEnabledPromise;
}

function getUserId(): Promise<string> {
  userIdPromise ??= getTracerUserId().catch((error: unknown) => {
    userIdPromise = null;
    throw error;
  });
  return userIdPromise;
}

async function fetchApi(url: string, options: RequestInit): Promise<Response> {
  const local = ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
  let lastError: unknown;
  const attempts = local ? 2 : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const requestStartedAt = performance.now();
    try {
      const response = await fetchTracer(url, { ...options, signal: AbortSignal.timeout(local ? 2_000 : 5_000) });
      if (backgroundTraceEnabled) {
        console.debug(`[Tracer startup] network ${new URL(url).pathname}: ${(performance.now() - requestStartedAt).toFixed(1)}ms (HTTP ${response.status})`);
      }
      return response;
    } catch (error) {
      if (backgroundTraceEnabled) {
        console.debug(`[Tracer startup] network ${new URL(url).pathname} failed: ${(performance.now() - requestStartedAt).toFixed(1)}ms`);
      }
      lastError = error;
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  throw new Error(local
    ? "Tracer’s local service is offline."
    : "Cannot connect to Tracer. Check your connection and retry.", { cause: lastError });
}
