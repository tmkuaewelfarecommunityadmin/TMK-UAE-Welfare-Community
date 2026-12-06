import React, { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { Language } from '../i18n/translations';
import { translations } from '../i18n/translations';
import { GoogleSignInButton } from './GoogleSignInButton';

export const SsoRequiredBanner: React.FC<{ lang: Language }> = ({ lang }) => {
  const t = translations[lang];
  const [err, setErr] = useState<string | null>(null);

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>{t.ssoRequiredNotice}</span>
        </div>
        <GoogleSignInButton lang={lang} compact onError={setErr} />
      </div>
      {err && <p className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">{err}</p>}
    </div>
  );
};
