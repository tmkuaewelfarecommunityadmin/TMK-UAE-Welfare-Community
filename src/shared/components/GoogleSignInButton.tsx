import React, { useEffect, useRef, useState } from 'react';
import { apiFetch, notifyAuthUpdated, setMemorySessionToken } from '../api/client';
import type { Language } from '../i18n/translations';
import { translations } from '../i18n/translations';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill' | 'circle' | 'square';
              width?: number;
              logo_alignment?: 'left' | 'center';
              locale?: string;
            }
          ) => void;
          prompt: () => void;
          disableAutoSelect?: () => void;
        };
      };
    };
  }
}

let gisLoadPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve();
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script.')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Failed to load Google Sign-In script.'));
    };
    document.head.appendChild(script);
  });
  return gisLoadPromise;
}

interface GoogleSignInButtonProps {
  lang: Language;
  googleClientId?: string;
  compact?: boolean;
  onSuccess?: () => Promise<void> | void;
  onError?: (message: string | null) => void;
}

export const GoogleSignInButton: React.FC<GoogleSignInButtonProps> = ({
  lang,
  googleClientId,
  compact = false,
  onSuccess,
  onError,
}) => {
  const t = translations[lang];
  const buttonContainerRef = useRef<HTMLDivElement | null>(null);
  const [resolvedClientId, setResolvedClientId] = useState<string>(
    () => googleClientId || import.meta.env.VITE_GOOGLE_CLIENT_ID || ''
  );
  const [gisReady, setGisReady] = useState(false);
  const [busy, setBusy] = useState(false);

  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);
  onSuccessRef.current = onSuccess;
  onErrorRef.current = onError;

  useEffect(() => {
    if (googleClientId) {
      setResolvedClientId(googleClientId);
      return;
    }
    if (resolvedClientId) return;
    let active = true;
    apiFetch<{ googleClientId?: string }>('/api/auth/google-config', { skipAuth: true })
      .then((res) => {
        if (active && res.googleClientId) {
          setResolvedClientId(res.googleClientId);
        }
      })
      .catch(() => {
        // Ignore gracefully if offline
      });
    return () => {
      active = false;
    };
  }, [googleClientId, resolvedClientId]);

  useEffect(() => {
    if (!resolvedClientId) return;
    let cancelled = false;

    loadGoogleIdentityScript()
      .then(() => {
        if (cancelled || !buttonContainerRef.current || !window.google?.accounts?.id) return;
        window.google.accounts.id.initialize({
          client_id: resolvedClientId,
          auto_select: false,
          callback: async (response) => {
            if (!response.credential) {
              onErrorRef.current?.('Google Sign-In did not return a valid credential.');
              return;
            }
            setBusy(true);
            onErrorRef.current?.(null);
            try {
              const data = await apiFetch<{ token: string }>('/api/auth/google', {
                method: 'POST',
                skipAuth: true,
                body: JSON.stringify({ credential: response.credential }),
              });
              setMemorySessionToken(data.token);
              notifyAuthUpdated();
              await onSuccessRef.current?.();
            } catch (err: any) {
              onErrorRef.current?.(err?.message || 'Google Sign-In failed.');
            } finally {
              setBusy(false);
            }
          },
        });

        buttonContainerRef.current.innerHTML = '';
        const containerWidth = buttonContainerRef.current.clientWidth;
        window.google.accounts.id.renderButton(buttonContainerRef.current, {
          theme: 'outline',
          size: compact ? 'medium' : 'large',
          text: 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          locale: lang === 'ta' ? 'ta' : 'en',
          ...(compact ? {} : { width: Math.min(Math.max(containerWidth || 320, 220), 400) }),
        });
        setGisReady(true);
      })
      .catch(() => {
        if (!cancelled) setGisReady(false);
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedClientId, compact, lang]);

  const handleFallbackClick = () => {
    onErrorRef.current?.(null);
    if (!resolvedClientId) {
      onErrorRef.current?.('Google OAuth Client ID is not configured.');
      return;
    }
    if (window.google?.accounts?.id) {
      window.google.accounts.id.prompt();
      return;
    }
    onErrorRef.current?.(
      'Unable to load Google Sign-In script. Please check network/CSP settings or sign in with your username and password.'
    );
  };

  return (
    <div
      data-testid="google-sso-button"
      className={compact ? 'inline-flex flex-col items-end gap-1' : 'w-full'}
    >
      <div
        ref={buttonContainerRef}
        className={
          gisReady
            ? compact
              ? 'min-h-[36px]'
              : 'flex min-h-[44px] w-full justify-center'
            : 'hidden'
        }
      />
      {!gisReady && (
        <button
          type="button"
          disabled={busy}
          onClick={handleFallbackClick}
          className={
            compact
              ? 'inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-slate-800 disabled:opacity-60 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200'
              : 'flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700'
          }
        >
          <span>{busy ? t.loading : t.loginWithGoogle}</span>
        </button>
      )}
    </div>
  );
};
