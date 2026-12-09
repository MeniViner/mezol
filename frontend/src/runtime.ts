import type { DataMode } from './api';

export type FirebaseConfig = {
  projectId: string;
  apiKey: string;
  authDomain?: string;
  appId: string;
  authEmulator?: string;
  firestoreEmulator?: string;
};
export type RuntimeConfig = {
  dataMode: DataMode;
  firebase?: FirebaseConfig;
  regions?: string[];
  hostedIntegration?: { origin: string };
  publicApi?: { origin: string };
};
const defaultConfig: RuntimeConfig = { dataMode: 'online' };
const configCacheKey = 'mezol-v07:runtime-public';
const approvedPublicApiOrigin = 'https://p01--mezol-retailer-api--2h52f6452ygr.code.run';
const approvedIntegrationOrigin = 'https://mezol-backend-integration.onrender.com';

export function validateRuntimeConfig(value: unknown): RuntimeConfig {
  if (!value || typeof value !== 'object') return defaultConfig;
  const raw = value as Partial<RuntimeConfig>;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const hosted = location.protocol === 'https:' &&
    raw.dataMode === 'fixture' &&
    raw.hostedIntegration?.origin === approvedIntegrationOrigin;
  const dataMode = raw.dataMode === 'fixture' && (local || hosted) ? 'fixture' : 'online';
  const result: RuntimeConfig = { dataMode };
  if (hosted) result.hostedIntegration = { origin: approvedIntegrationOrigin };
  const publicApi = location.protocol === 'https:' &&
    raw.dataMode !== 'fixture' && raw.publicApi?.origin === approvedPublicApiOrigin;
  if (publicApi) result.publicApi = { origin: approvedPublicApiOrigin };
  if (Array.isArray(raw.regions)) {
    result.regions = raw.regions.filter(entry => typeof entry === 'string' && entry.length > 0 && entry.length <= 100).slice(0, 10);
  }
  const f = raw.firebase;
  if (typeof f?.projectId === 'string' && typeof f.apiKey === 'string' && typeof f.appId === 'string') {
    const demo = local && dataMode === 'fixture' && f.projectId.startsWith('demo-');
    const authEmulator = demo && typeof f.authEmulator === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(f.authEmulator) ? f.authEmulator : undefined;
    const firestoreEmulator = demo && typeof f.firestoreEmulator === 'string' && /^(127\.0\.0\.1|localhost):[0-9]+$/.test(f.firestoreEmulator) ? f.firestoreEmulator : undefined;
    if ((hosted || publicApi) ? f.projectId === 'me-zol' : demo ? authEmulator : !f.projectId.startsWith('demo-')) {
      result.firebase = { projectId: f.projectId, apiKey: f.apiKey, appId: f.appId, authDomain: typeof f.authDomain === 'string' ? f.authDomain : undefined, authEmulator, firestoreEmulator };
    }
  }
  return result;
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const response = await fetch('/mezol-config.json', {
      cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(2500),
    });
    const value = response.ok && response.headers.get('content-type')?.includes('json')
      ? validateRuntimeConfig(await response.json()) : defaultConfig;
    try { localStorage.setItem(configCacheKey, JSON.stringify(value)); } catch { /* Sessions do not require cached configuration. */ }
    return value;
  } catch {
    try { return validateRuntimeConfig(JSON.parse(localStorage.getItem(configCacheKey) ?? 'null')); }
    catch { return defaultConfig; }
  }
}
