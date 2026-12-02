import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { ShieldAlert } from 'lucide-react';
import { auth, googleAuthProvider } from '../../lib/firebase';
import { setMemorySessionToken } from '../api/client';
import type { Language } from '../i18n/translations';
import { translations } from '../i18n/translations';

export const SsoRequiredBanner: React.FC<{ lang: Language }> = ({ lang }) => {
  const t = translations[lang];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSsoUpgrade = async () => {
    setBusy(true);
    setErr(null);
    try {
      setMemorySessionToken(null);
      await signInWithPopup(auth, googleAuthProvider);
    } catch (e: any) {
      setErr(e?.message || 'Google Sign-In failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>{t.ssoRequiredNotice}</span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleSsoUpgrade}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-slate-800 disabled:opacity-60 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200"
        >
          <span>{busy ? t.loading : t.loginWithGoogle}</span>
        </button>
      </div>
      {err && <p className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">{err}</p>}
    </div>
  );
};
