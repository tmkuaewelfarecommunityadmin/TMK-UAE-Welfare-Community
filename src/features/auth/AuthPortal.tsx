import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Globe,
  HandHeart,
  LogIn,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiFetch, fileToBase64Attachment, setMemorySessionToken } from '../../shared/api/client';
import { GoogleSignInButton } from '../../shared/components/GoogleSignInButton';
import { StatusText, formatMoney } from '../../shared/components/StatusText';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';
import { PWAInstallButton } from '../../shared/pwa/PWAInstall';
import type { SiteConfig } from '../../shared/siteConfig';
import {
  buildRequestNumberFromDateAndSequence,
  getUtcDateIso,
  parseSimpleRequestNumber,
} from '../../shared/assistanceNumber';

interface AuthPortalProps {
  lang: Language;
  siteConfig: SiteConfig | null;
  googleClientId?: string;
  onToggleLang: () => void;
  onPasswordLoginSuccess: () => Promise<void>;
  externalError?: string | null;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({
  lang,
  siteConfig,
  googleClientId,
  onToggleLang,
  onPasswordLoginSuccess,
  externalError,
}) => {
  const t = translations[lang];
  const [section, setSection] = useState<'overview' | 'signin' | 'assistance' | 'track'>('overview');
  const [slideIndex, setSlideIndex] = useState(0);
  const [sliderPaused, setSliderPaused] = useState(false);

  // Sign-In & First-Run Setup state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [setupStatus, setSetupStatus] = useState<{
    requiresAdminSetup: boolean;
    requiresBootstrapToken?: boolean;
  } | null>(null);
  const [setupToken, setSetupToken] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupEmail, setSetupEmail] = useState('');

  // Forgot / Reset Password modal state
  const [showForgot, setShowForgot] = useState(false);
  const [forgotMode, setForgotMode] = useState<'request' | 'reset'>('request');
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [resetUsername, setResetUsername] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);

  // Public Assistance Request state
  const [pubReqName, setPubReqName] = useState('');
  const [pubReqPhone, setPubReqPhone] = useState('');
  const [benName, setBenName] = useState('');
  const [familyNameEn, setFamilyNameEn] = useState('');
  const [streetMode, setStreetMode] = useState<'select' | 'other'>('select');
  const [streetEn, setStreetEn] = useState('');
  const [streetOptions, setStreetOptions] = useState<
    Array<{ id: string; nameEn: string; nameTa: string }>
  >([]);
  const [reqAmount, setReqAmount] = useState('');
  const [reasonOptions, setReasonOptions] = useState<
    Array<{ id: string; nameEn: string; nameTa: string; status: string }>
  >([]);
  const [reqReasonId, setReqReasonId] = useState('');
  const [reqReason, setReqReason] = useState('');
  const [reqAttachment, setReqAttachment] = useState<{
    fileName: string;
    mimeType: string;
    fileDataBase64: string;
  } | null>(null);
  const [pubBusy, setPubBusy] = useState(false);
  const [pubError, setPubError] = useState<string | null>(null);
  const [pubReceipt, setPubReceipt] = useState<{
    requestNumber: string;
    status: string;
  } | null>(null);
  const [copiedRequestNumber, setCopiedRequestNumber] = useState(false);

  // Public Status Tracker state
  const [trackDate, setTrackDate] = useState(() => getUtcDateIso());
  const [trackSequence, setTrackSequence] = useState('');
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [trackResult, setTrackResult] = useState<{
    requestNumber: string;
    status: string;
    requestType: string;
    currencyCode: string;
    requestedAmount: string;
    createdAt: string;
    paidAt: string | null;
  } | null>(null);

  const displayedAuthError = useMemo(() => authError || externalError, [authError, externalError]);

  const composedTrackPreview = useMemo(() => {
    const cleanSeq = trackSequence.replace(/\D/g, '');
    if (!trackDate || !cleanSeq) return '';
    return `${trackDate.replace(/-/g, '')}${cleanSeq.padStart(6, '0')}`;
  }, [trackDate, trackSequence]);

  const maxPublicAssistanceInr = useMemo(() => {
    const val = Number(siteConfig?.maxPublicAssistanceInr);
    return Number.isFinite(val) && val > 0 ? Math.floor(val) : 25000;
  }, [siteConfig]);
  const publicAssistanceEnabled = siteConfig?.publicAssistanceEnabled !== false;

  useEffect(() => {
    if (!publicAssistanceEnabled && section === 'assistance') {
      setSection('overview');
    }
  }, [publicAssistanceEnabled, section]);

  const slides = useMemo(() => siteConfig?.sliderPhotos || [], [siteConfig]);
  const highlights = useMemo(() => siteConfig?.highlights || [], [siteConfig]);
  const appTitle =
    lang === 'ta'
      ? siteConfig?.appTitleTa || t.appName
      : siteConfig?.appTitleEn || t.appName;
  const heroBadge =
    lang === 'ta'
      ? siteConfig?.heroBadgeTa || 'தமிழ் & English · INR & AED'
      : siteConfig?.heroBadgeEn || 'English & தமிழ் · INR & AED';
  const heroSubtitle =
    lang === 'ta'
      ? siteConfig?.heroSubtitleTa || t.appSubtitle
      : siteConfig?.heroSubtitleEn || t.appSubtitle;

  useEffect(() => {
    if (slides.length <= 1 || sliderPaused || section !== 'overview') return;
    const timer = window.setInterval(() => {
      setSlideIndex((prev) => (prev + 1) % slides.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [slides.length, sliderPaused, section]);

  useEffect(() => {
    if (slideIndex >= slides.length) {
      setSlideIndex(0);
    }
  }, [slides.length, slideIndex]);

  useEffect(() => {
    if (section !== 'signin') return;
    let active = true;
    apiFetch<{
      requiresAdminSetup: boolean;
      requiresBootstrapToken?: boolean;
    }>('/api/auth/setup-status', { skipAuth: true })
      .then((res) => {
        if (active) setSetupStatus(res);
      })
      .catch(() => {
        // Ignore gracefully if offline
      });
    return () => {
      active = false;
    };
  }, [section]);

  useEffect(() => {
    if (section !== 'assistance') return;
    let active = true;
    Promise.all([
      apiFetch<{ reasons: Array<{ id: string; nameEn: string; nameTa: string; status: string }> }>(
        '/api/public/assistance-reasons',
        { skipAuth: true }
      ).catch(() => ({ reasons: [] })),
      apiFetch<{ streets: Array<{ id: string; nameEn: string; nameTa: string }> }>(
        '/api/public/streets',
        { skipAuth: true }
      ).catch(() => ({ streets: [] })),
    ]).then(([reasonRes, streetRes]) => {
      if (!active) return;
      setReasonOptions(reasonRes.reasons || []);
      setStreetOptions(streetRes.streets || []);
    });
    return () => {
      active = false;
    };
  }, [section]);

  const handleUsernameLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const data = await apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ username, password }),
      });
      setMemorySessionToken(data.token);
      await onPasswordLoginSuccess();
    } catch (err: any) {
      setAuthError(err?.message || 'Invalid username or password.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleInitialAdminSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (setupStatus?.requiresBootstrapToken && setupToken.trim().length < 24) {
      setAuthError(t.bootstrapTokenRequired);
      return;
    }
    if (setupPassword.length < 8) {
      setAuthError(t.passwordMinChars);
      return;
    }
    if (setupPassword !== setupConfirm) {
      setAuthError(t.passwordsDoNotMatch);
      return;
    }
    setAuthBusy(true);
    try {
      const headers: Record<string, string> = {};
      if (setupToken.trim()) {
        headers['x-bootstrap-token'] = setupToken.trim();
      }
      const res = await apiFetch<{ token?: string }>('/api/auth/setup-admin', {
        method: 'POST',
        skipAuth: true,
        headers,
        body: JSON.stringify({
          newPassword: setupPassword,
          setupToken: setupToken.trim() || undefined,
          recoveryEmail: setupEmail.trim() || undefined,
        }),
      });
      if (res.token) {
        setMemorySessionToken(res.token);
      }
      setSetupToken('');
      setSetupStatus(null);
      await onPasswordLoginSuccess();
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to complete initial administrator setup.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotBusy(true);
    setForgotMessage(null);
    try {
      if (forgotMode === 'request') {
        const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({ identifier: forgotIdentifier }),
        });
        setForgotMessage(res.message);
      } else {
        if (resetNewPassword.length < 8) {
          setForgotMessage(t.passwordMinChars);
          setForgotBusy(false);
          return;
        }
        if (resetNewPassword !== resetConfirmPassword) {
          setForgotMessage(t.passwordsDoNotMatch);
          setForgotBusy(false);
          return;
        }
        const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({
            username: resetUsername,
            resetToken,
            newPassword: resetNewPassword,
          }),
        });
        setForgotMessage(res.message);
        setResetToken('');
        setResetNewPassword('');
        setResetConfirmPassword('');
      }
    } catch (err: any) {
      setForgotMessage(err?.message || 'Unable to process recovery request.');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleAttachmentChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setReqAttachment(null);
      return;
    }
    try {
      const encoded = await fileToBase64Attachment(file);
      setReqAttachment(encoded);
      setPubError(null);
    } catch (err: any) {
      setPubError(err.message);
      e.target.value = '';
    }
  };

  const handlePublicAssistanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPubError(null);
    const parsedAmount = Number(reqAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > maxPublicAssistanceInr) {
      setPubError(
        lang === 'ta'
          ? `கோரப்படும் தொகை ${maxPublicAssistanceInr.toLocaleString('en-IN')} INR-க்கு குறைவாகவோ அல்லது சமமாகவோ இருக்க வேண்டும்.`
          : `Requested amount must be less than or equal to ${maxPublicAssistanceInr.toLocaleString('en-IN')} INR.`
      );
      return;
    }
    setPubBusy(true);
    try {
      const res = await apiFetch<{
        requestNumber: string;
        status: string;
      }>('/api/public/assistance', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          publicRequesterName: pubReqName,
          publicRequesterPhone: pubReqPhone,
          beneficiaryName: benName,
          beneficiaryNameEn: benName,
          familyNameEn,
          streetEn,
          requestedAmount: parsedAmount,
          currencyCode: 'INR',
          requestType: 'normal',
          reasonId: reqReasonId,
          reason: reqReason,
          attachment: reqAttachment,
        }),
      });
      setPubReceipt(res);
      const parsed = parseSimpleRequestNumber(res.requestNumber);
      if (parsed) {
        setTrackDate(parsed.requestDate);
        setTrackSequence(parsed.sequenceNumber);
      }
      setTrackResult(null);
      setTrackError(null);
      setPubReqName('');
      setPubReqPhone('');
      setBenName('');
      setFamilyNameEn('');
      setStreetMode('select');
      setStreetEn('');
      setReqAmount('');
      setReqReasonId('');
      setReqReason('');
      setReqAttachment(null);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err: any) {
      setPubError(err.message || 'Failed to submit request.');
    } finally {
      setPubBusy(false);
    }
  };

  const handleTrackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTrackError(null);
    setTrackResult(null);
    const requestNumber = buildRequestNumberFromDateAndSequence(trackDate, trackSequence);
    if (!requestNumber) {
      setTrackError(t.trackInvalidSequenceError);
      return;
    }
    setTrackBusy(true);
    try {
      const res = await apiFetch('/api/public/assistance/track', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          requestDate: trackDate,
          sequenceNumber: trackSequence.padStart(6, '0'),
          requestNumber,
        }),
      });
      setTrackResult(res);
    } catch (err: any) {
      setTrackError(err.message || 'No matching request found.');
    } finally {
      setTrackBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:gap-6 sm:px-6 lg:gap-8">
          <a
            href="/"
            className="flex min-w-0 items-center gap-2 font-display text-base font-bold tracking-tight text-emerald-900 sm:gap-2.5 sm:text-lg dark:text-emerald-400"
          >
            {siteConfig?.logoDataUrl && (
              <img
                src={siteConfig.logoDataUrl}
                alt={appTitle}
                className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 object-contain bg-white p-0.5 dark:border-slate-700"
              />
            )}
            <span className="truncate">{appTitle}</span>
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 lg:flex dark:text-slate-300">
            <button
              type="button"
              onClick={() => setSection('overview')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                section === 'overview' ? 'text-emerald-800 underline underline-offset-8 dark:text-emerald-400' : ''
              }`}
            >
              {t.overview}
            </button>
            {publicAssistanceEnabled && (
              <button
                type="button"
                onClick={() => setSection('assistance')}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                  section === 'assistance' ? 'text-emerald-800 underline underline-offset-8 dark:text-emerald-400' : ''
                }`}
              >
                {t.publicAssistance}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSection('track')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                section === 'track' ? 'text-emerald-800 underline underline-offset-8 dark:text-emerald-400' : ''
              }`}
            >
              {t.trackRequest}
            </button>
            <button
              type="button"
              onClick={onToggleLang}
              title={t.languageLabel}
              aria-label={t.languageLabel}
              className="inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{lang === 'en' ? 'த' : 'EN'}</span>
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0 sm:gap-2.5">
            <button
              type="button"
              onClick={onToggleLang}
              title={t.languageLabel}
              aria-label={t.languageLabel}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 lg:hidden dark:border-slate-700 dark:text-slate-200"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{lang === 'en' ? 'த' : 'EN'}</span>
            </button>
            <PWAInstallButton label={t.installApp} />
            {publicAssistanceEnabled && (
              <button
                type="button"
                onClick={() => setSection('assistance')}
                aria-label={t.publicAssistance}
                title={t.publicAssistance}
                className={`hidden h-[40px] w-[40px] items-center justify-center rounded-lg border transition sm:inline-flex shrink-0 ${
                  section === 'assistance'
                    ? 'border-emerald-800 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <HandHeart className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSection('signin')}
              aria-label={t.signIn}
              title={t.signIn}
              className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg bg-emerald-800 text-white transition hover:bg-emerald-900 shrink-0"
            >
              <LogIn className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Mobile & Tablet Quick Switcher */}
        <div className="flex border-t border-slate-200 px-2 lg:hidden dark:border-slate-800">
          {(publicAssistanceEnabled
            ? (['overview', 'assistance', 'track'] as const)
            : (['overview', 'track'] as const)
          ).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSection(tab)}
              className={`min-w-0 flex-1 truncate px-2 py-2.5 text-center text-xs font-medium ${
                section === tab
                  ? 'border-b-2 border-emerald-800 text-emerald-900 dark:border-emerald-400 dark:text-emerald-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab === 'overview'
                ? t.overview
                : tab === 'assistance'
                  ? t.publicAssistance
                  : t.trackRequest}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-12">
        {section === 'overview' && (
          <div className="mx-auto max-w-5xl space-y-8">
            {displayedAuthError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
              >
                {displayedAuthError}
              </div>
            )}

            {/* Editorial Overview */}
            <div className="min-w-0">
              {heroBadge && (
                <p className="break-words text-xs font-medium text-emerald-800 dark:text-emerald-400">
                  {heroBadge}
                </p>
              )}
              <h1 className="mt-2 max-w-2xl break-words font-display text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance] sm:text-5xl dark:text-white">
                {appTitle}
              </h1>
              <p className="mt-3 max-w-2xl break-words text-base leading-relaxed text-slate-600 dark:text-slate-300">
                {heroSubtitle}
              </p>
            </div>

            {/* Multi-Photo Slider */}
            {slides.length > 0 && (
              <div
                className="relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-900 dark:border-slate-800"
                onMouseEnter={() => setSliderPaused(true)}
                onMouseLeave={() => setSliderPaused(false)}
              >
                <div className="relative aspect-[16/9] max-h-[420px] w-full">
                  {slides.map((slide, idx) => (
                    <div
                      key={slide.id}
                      className={`absolute inset-0 transition-opacity duration-500 ${
                        idx === slideIndex ? 'opacity-100' : 'pointer-events-none opacity-0'
                      }`}
                    >
                      <img
                        src={slide.imageDataUrl}
                        alt={
                          (lang === 'ta' ? slide.captionTa : slide.captionEn) ||
                          `${appTitle} ${idx + 1}`
                        }
                        className="h-full w-full object-cover"
                      />
                      {(slide.captionEn || slide.captionTa) && (
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-5 pb-4 pt-12">
                          <p className="text-sm font-medium text-white">
                            {lang === 'ta'
                              ? slide.captionTa || slide.captionEn
                              : slide.captionEn || slide.captionTa}
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {slides.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setSlideIndex((prev) => (prev - 1 + slides.length) % slides.length)
                      }
                      aria-label="Previous slide"
                      className="absolute left-3 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-slate-950/55 text-white backdrop-blur-sm transition hover:bg-slate-950/80"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSlideIndex((prev) => (prev + 1) % slides.length)}
                      aria-label="Next slide"
                      className="absolute right-3 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-slate-950/55 text-white backdrop-blur-sm transition hover:bg-slate-950/80"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                    <div className="absolute bottom-3.5 right-4 flex items-center gap-1.5">
                      {slides.map((s, idx) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setSlideIndex(idx)}
                          aria-label={`Slide ${idx + 1}`}
                          className={`h-2 rounded-full transition-all ${
                            idx === slideIndex ? 'w-5 bg-white' : 'w-2 bg-white/45 hover:bg-white/75'
                          }`}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Highlights Grid */}
            {highlights.length > 0 && (
              <div className="grid grid-cols-1 gap-6 border-t border-slate-200 pt-7 sm:grid-cols-2 dark:border-slate-800">
                {highlights.map((item, idx) => (
                  <div key={item.id} className="min-w-0 break-words">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {String(idx + 1).padStart(2, '0')}.{' '}
                      {lang === 'ta' ? item.titleTa || item.titleEn : item.titleEn}
                    </h2>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      {lang === 'ta' ? item.bodyTa || item.bodyEn : item.bodyEn}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {section === 'signin' && (
          <div className="mx-auto max-w-md">
            <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400">
                <ShieldCheck className="h-5 w-5" />
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white">{t.signIn}</h1>
              </div>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                Authorized member accounts only. No public self-registration.
              </p>

              {displayedAuthError && (
                <div
                  role="alert"
                  className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                >
                  {displayedAuthError}
                </div>
              )}

              <div className="mt-6">
                <GoogleSignInButton
                  lang={lang}
                  googleClientId={googleClientId}
                  onError={setAuthError}
                  onSuccess={onPasswordLoginSuccess}
                />
              </div>

              <div className="my-6 flex items-center gap-3 text-xs text-slate-400">
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                <span>or</span>
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              </div>

              {setupStatus?.requiresAdminSetup ? (
                <form
                  onSubmit={handleInitialAdminSetup}
                  className="space-y-4 rounded-lg border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/30"
                >
                  <div>
                    <h2 className="text-sm font-semibold text-amber-950 dark:text-amber-200">
                      {t.firstRunAdminSetup}
                    </h2>
                    <p className="mt-1 text-xs text-amber-900 dark:text-amber-300">
                      {t.firstRunAdminDesc}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.bootstrapTokenLabel}
                    </label>
                    <input
                      type="password"
                      required={Boolean(setupStatus.requiresBootstrapToken)}
                      autoComplete="off"
                      value={setupToken}
                      onChange={(e) => setSetupToken(e.target.value)}
                      placeholder={t.bootstrapTokenPlaceholder}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.recoveryEmail}
                    </label>
                    <input
                      type="email"
                      value={setupEmail}
                      onChange={(e) => setSetupEmail(e.target.value)}
                      placeholder="Optional Google SSO / recovery email"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.newPassword}
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder={t.passwordMinChars}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.confirmPassword}
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={setupConfirm}
                      onChange={(e) => setSetupConfirm(e.target.value)}
                      placeholder={t.passwordMinChars}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-emerald-900 disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span>{authBusy ? t.loading : t.claimAdminPassword}</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleUsernameLogin} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.username}
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="e.g. kumar_uae"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        {t.password}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setShowForgot(true);
                          setForgotMode('request');
                          setForgotMessage(null);
                        }}
                        className="text-xs font-medium text-emerald-800 hover:underline dark:text-emerald-400"
                      >
                        {t.forgotPassword}
                      </button>
                    </div>
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-emerald-900 disabled:opacity-60"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>{authBusy ? t.loading : t.loginWithUsername}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {section === 'assistance' && !publicAssistanceEnabled && (
          <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              {t.publicAssistance}
            </h1>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
              {t.publicAssistanceDisabledNotice}
            </p>
            <div className="mt-5">
              <button
                type="button"
                onClick={() => setSection('track')}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-emerald-800 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-900"
              >
                <Search className="h-4 w-4" />
                <span>{t.goToTracker}</span>
              </button>
            </div>
          </div>
        )}

        {section === 'assistance' && publicAssistanceEnabled && (
          <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
            {pubReceipt ? (
              <div
                data-testid="public-assistance-confirmation"
                className="space-y-6 rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 sm:p-8 dark:border-emerald-900 dark:bg-emerald-950/40"
              >
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <div>
                    <h1 className="font-display text-2xl font-bold text-emerald-950 dark:text-emerald-100">
                      {t.requestSubmittedTitle}
                    </h1>
                    <p className="mt-1.5 text-sm text-emerald-900 dark:text-emerald-300">
                      {t.trackingNotice}
                    </p>
                  </div>
                </div>

                <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-white p-4 dark:border-emerald-800 dark:bg-slate-900">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Request Number
                    </div>
                    <div
                      data-testid="public-receipt-number"
                      className="mt-1 font-mono text-lg font-bold tracking-tight text-slate-900 dark:text-white"
                    >
                      {pubReceipt.requestNumber}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(pubReceipt.requestNumber);
                      setCopiedRequestNumber(true);
                      setTimeout(() => setCopiedRequestNumber(false), 2000);
                    }}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    title="Copy request number"
                    aria-label="Copy request number"
                  >
                    {copiedRequestNumber ? (
                      <Check className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = parseSimpleRequestNumber(pubReceipt.requestNumber);
                      if (parsed) {
                        setTrackDate(parsed.requestDate);
                        setTrackSequence(parsed.sequenceNumber);
                      }
                      setSection('track');
                    }}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-emerald-800 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-900"
                  >
                    <Search className="h-4 w-4" />
                    <span>{t.goToTracker}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPubReceipt(null);
                      setPubError(null);
                    }}
                    className="inline-flex min-h-[42px] items-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {t.submitAnotherRequest}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                  {t.publicAssistance}
                </h1>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                  {t.publicRequestIntro}
                </p>

                {pubError && (
                  <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                    {pubError}
                  </div>
                )}

                <form onSubmit={handlePublicAssistanceSubmit} className="mt-6 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.requesterName} *
                  </label>
                  <input
                    type="text"
                    required
                    value={pubReqName}
                    onChange={(e) => setPubReqName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.requesterPhone}
                  </label>
                  <input
                    type="text"
                    value={pubReqPhone}
                    onChange={(e) => setPubReqPhone(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.beneficiaryName} *
                  </label>
                  <input
                    type="text"
                    required
                    value={benName}
                    onChange={(e) => setBenName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Family Name
                  </label>
                  <input
                    type="text"
                    value={familyNameEn}
                    onChange={(e) => setFamilyNameEn(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.streetLabel}
                  </label>
                  <select
                    data-testid="public-street-select"
                    value={streetMode === 'other' ? '__other__' : streetEn}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__other__') {
                        setStreetMode('other');
                        setStreetEn('');
                      } else {
                        setStreetMode('select');
                        setStreetEn(val);
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">{t.selectStreet}</option>
                    {streetOptions.map((s) => (
                      <option key={s.id} value={s.nameEn}>
                        {lang === 'ta' ? `${s.nameTa} (${s.nameEn})` : `${s.nameEn} (${s.nameTa})`}
                      </option>
                    ))}
                    <option value="__other__">{t.otherOption}</option>
                  </select>
                </div>
                {streetMode === 'other' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {t.otherOption} ({t.streetLabel})
                    </label>
                    <input
                      type="text"
                      data-testid="public-street-other-input"
                      maxLength={120}
                      value={streetEn}
                      onChange={(e) => setStreetEn(e.target.value)}
                      placeholder={lang === 'ta' ? 'தெரு / பகுதி பெயர்' : 'Enter street / area'}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.amount} (INR) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    max={maxPublicAssistanceInr}
                    step="0.01"
                    required
                    value={reqAmount}
                    onChange={(e) => setReqAmount(e.target.value)}
                    placeholder={
                      lang === 'ta'
                        ? `தொகை (<= ₹${maxPublicAssistanceInr.toLocaleString('en-IN')})`
                        : `Enter amount (<= ${maxPublicAssistanceInr.toLocaleString('en-IN')} INR)`
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {t.currency}
                  </label>
                  <input
                    type="text"
                    readOnly
                    value="INR (Indian Rupee)"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.reason} *
                </label>
                <select
                  required
                  value={reqReasonId}
                  onChange={(e) => setReqReasonId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">{t.selectReason}</option>
                  {reasonOptions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {lang === 'ta' ? r.nameTa : r.nameEn}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.reasonDetails}
                </label>
                <textarea
                  rows={3}
                  value={reqReason}
                  onChange={(e) => setReqReason(e.target.value)}
                  placeholder={lang === 'ta' ? 'தேவைப்பட்டால் கூடுதல் விவரங்களை உள்ளிடவும்...' : 'Optional context or case notes...'}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t.attachment}
                </label>
                <label className="mt-1 flex min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
                  <Upload className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {reqAttachment ? reqAttachment.fileName : 'Choose proof document...'}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf"
                    onChange={handleAttachmentChange}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={pubBusy}
                  className="min-h-[44px] rounded-lg bg-emerald-800 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-emerald-900 disabled:opacity-60"
                >
                  {pubBusy ? t.loading : t.submit}
                </button>
              </div>
                </form>
              </>
            )}
          </div>
        )}

        {section === 'track' && (
          <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              {t.trackRequest}
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
              {t.trackingNotice}
            </p>

            <form onSubmit={handleTrackSubmit} className="mt-6 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="track-date-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    {t.trackRequestDateLabel} *
                  </label>
                  <input
                    id="track-date-input"
                    data-testid="track-date-input"
                    type="date"
                    required
                    value={trackDate}
                    onChange={(e) => setTrackDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label
                    htmlFor="track-sequence-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    {t.trackSequenceNumberLabel} *
                  </label>
                  <input
                    id="track-sequence-input"
                    data-testid="track-sequence-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={trackSequence}
                    onChange={(e) =>
                      setTrackSequence(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="000001"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                <span>{t.trackReferencePreview}: </span>
                <span
                  data-testid="track-composed-preview"
                  className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white"
                >
                  {composedTrackPreview || 'YYYYMMDD000001'}
                </span>
              </div>
              <button
                type="submit"
                disabled={trackBusy}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                <Search className="h-4 w-4" />
                <span>{trackBusy ? t.loading : t.trackRequest}</span>
              </button>
            </form>

            {trackError && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                {trackError}
              </div>
            )}

            {trackResult && (
              <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-semibold text-slate-900 dark:text-white">
                    {trackResult.requestNumber}
                  </span>
                  <StatusText status={trackResult.status} lang={lang} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                  <span>Type: {trackResult.requestType}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(trackResult.requestedAmount, trackResult.currencyCode)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Submitted {new Date(trackResult.createdAt).toLocaleDateString()}</span>
                  {trackResult.paidAt && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Paid {new Date(trackResult.paidAt).toLocaleDateString()}</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Forgot / Reset Password Modal */}
      {showForgot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {forgotMode === 'request' ? 'Account Recovery' : t.resetPasswordAction}
            </h3>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
              {forgotMode === 'request'
                ? 'Enter your assigned username or recovery email. If no delivery channel is linked, contact your Village Fund Administrator for a temporary reset token.'
                : 'Enter your username, the reset token provided by recovery delivery or your administrator, and a new password.'}
            </p>
            <form onSubmit={handleForgotSubmit} className="mt-4 space-y-3">
              {forgotMode === 'request' ? (
                <input
                  type="text"
                  required
                  value={forgotIdentifier}
                  onChange={(e) => setForgotIdentifier(e.target.value)}
                  placeholder="Username or recovery email"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              ) : (
                <>
                  <input
                    type="text"
                    required
                    value={resetUsername}
                    onChange={(e) => setResetUsername(e.target.value)}
                    placeholder={t.username}
                    autoComplete="username"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder={`${t.resetTokenLabel} (RST-...)`}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={resetNewPassword}
                    onChange={(e) => setResetNewPassword(e.target.value)}
                    placeholder={t.newPassword}
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={resetConfirmPassword}
                    onChange={(e) => setResetConfirmPassword(e.target.value)}
                    placeholder={t.confirmPassword}
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </>
              )}
              {forgotMessage && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                  {forgotMessage}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setForgotMode((m) => (m === 'request' ? 'reset' : 'request'));
                    setForgotMessage(null);
                  }}
                  className="text-xs font-medium text-emerald-800 hover:underline dark:text-emerald-400"
                >
                  {forgotMode === 'request' ? t.haveResetToken : t.requestResetToken}
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowForgot(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                  >
                    {t.close}
                  </button>
                  <button
                    type="submit"
                    disabled={forgotBusy}
                    className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-60"
                  >
                    {forgotBusy
                      ? t.loading
                      : forgotMode === 'request'
                        ? t.submit
                        : t.resetPasswordAction}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
