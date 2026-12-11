import { apiFetch } from '../api/client';

export type WebPushState =
  | 'unsupported'
  | 'denied'
  | 'prompt'
  | 'subscribed'
  | 'unsubscribed';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    (window.isSecureContext || window.location.hostname === 'localhost')
  );
}

async function resolveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error('Service worker registration timed out.')), 4000)
      ),
    ]);
  } catch {
    try {
      return await navigator.serviceWorker.register('/sw.js');
    } catch {
      return await navigator.serviceWorker.register('/sw-push.js');
    }
  }
}

export async function getWebPushStatus(): Promise<WebPushState> {
  if (!isWebPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) return 'subscribed';
    }
  } catch {
    // Ignore registration query failures
  }
  return Notification.permission === 'granted' ? 'unsubscribed' : 'prompt';
}

export async function enableWebPushNotifications(): Promise<{
  ok: boolean;
  state: WebPushState;
  error?: string;
}> {
  if (!isWebPushSupported()) {
    return { ok: false, state: 'unsupported', error: 'Web Push is not supported on this browser.' };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission === 'denied') {
    return { ok: false, state: 'denied', error: 'Notification permission was denied.' };
  }
  if (permission !== 'granted') {
    return { ok: false, state: 'prompt' };
  }

  const keyRes = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
  const registration = await resolveServiceWorkerRegistration();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
    });
  }

  await apiFetch('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });

  return { ok: true, state: 'subscribed' };
}

export async function disableWebPushNotifications(): Promise<WebPushState> {
  if (!isWebPushSupported()) return 'unsupported';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    const endpoint = sub?.endpoint;
    if (sub) {
      await sub.unsubscribe();
    }
    await apiFetch('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    // Best-effort cleanup
  }
  return Notification.permission === 'denied' ? 'denied' : 'unsubscribed';
}
