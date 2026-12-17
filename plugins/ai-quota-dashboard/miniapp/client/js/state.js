export const $ = (id) => document.getElementById(id);

export const DEFAULT_SETTINGS = { themeColor: 'auto', backgroundColor: 'auto', language: 'auto' };

export let settings = { ...DEFAULT_SETTINGS };
export let quotaCache = [];

export let configuredSet = new Set();

export let modalProvider = null;

export function setSettings(next) {
  settings = next;
}

export function setQuotaCache(next) {
  quotaCache = next;
}

export function setConfiguredSet(providers) {
  configuredSet = new Set(providers);
}

export function setModalProvider(provider) {
  modalProvider = provider;
}
