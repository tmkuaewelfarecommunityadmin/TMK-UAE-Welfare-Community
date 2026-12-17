import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiFetch } from '../../shared/api/client';
import { StatusText, formatMoney } from '../../shared/components/StatusText';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';
import { hasAdminRole, type RoleCode } from '../../shared/roles';
import { FundsChart } from './FundsChart';
import {
  MonthlyContributionTrendsChart,
  type MonthlyTrendPoint,
} from './MonthlyContributionTrendsChart';
import { SupportRequestsDoughnutChart } from './SupportRequestsDoughnutChart';

export interface UserSession {
  userAccountId: string;
  memberId: string | null;
  username: string;
  email: string | null;
  fullNameEn: string;
  fullNameTa: string | null;
  avatarUrl?: string | null;
  preferredLanguage?: 'en' | 'ta';
  roles: RoleCode[];
  authMethod?: 'sso' | 'password';
}

type DashboardPeriod = 'all_time' | 'yearly' | 'monthly';

interface DashboardData {
  period: DashboardPeriod;
  year: string;
  month: string;
  balances: {
    inrTotal: string;
    aedTotal: string;
    accounts: Array<{
      accountId: string;
      accountCode: string;
      accountName: string;
      accountNameTa: string;
      accountType: string;
      currencyCode: string;
      balance: string;
    }>;
  };
  amountInHand?: {
    inrTotal: string;
    aedTotal: string;
    indiaBankInr?: string;
    indiaCashInr?: string;
    uaeCollectionAed?: string;
  };
  amountReleased?: {
    inrTotal: string;
    aedTotal: string;
    payoutCount: number;
    operationalExpensesInr?: string;
    otherInflowsInr?: string;
  };
  supportRequests?: {
    received: number;
    pending: number;
    approved: number;
    awaitingPayout: number;
    paid: number;
    rejected: number;
    cancelled: number;
    emergency: number;
    normal: number;
  };
  communitySummary: {
    activeMembers: number;
    totalMembers?: number;
    inactiveMembers?: number;
    pendingPayments?: number;
    pendingAssistance?: number;
    approvedAwaitingPayout?: number;
    openDues?: {
      count: number;
      inrTotal: string;
      aedTotal: string;
    };
    uaeSettlementSummary?: {
      confirmedCount: number;
      totalAedSettled: string;
      totalNetInr: string;
      latest: {
        settlementMonth: string;
        totalAedCollected: string;
        netInrAmount: string;
        exchangeRateInrPerAed: string;
      } | null;
    };
    monthlyCollections: Array<{ currencyCode: string; total: string; count: number }>;
    periodCollections?: Array<{ currencyCode: string; total: string; count: number }>;
    monthlyTrends: MonthlyTrendPoint[];
  };
  ownSummary: {
    hasMemberRole?: boolean;
    isNonContributor?: boolean;
    member: {
      memberNumber: string;
      fullNameEn: string;
      fullNameTa: string | null;
      contributionFrequency: string;
      expectedContributionAmount: string;
      expectedContributionCurrency: string;
    } | null;
    latestFiveConfirmed: Array<{
      id: string;
      paymentDate: string;
      amount: string;
      currencyCode: string;
      paymentMethod: string;
      transactionReference: string;
    }>;
    recentDues: Array<{
      id: string;
      periodStart: string;
      periodEnd: string;
      dueAmount: string;
      currencyCode: string;
      dueDate: string;
      status: string;
    }>;
  };
}

export const DashboardView: React.FC<{
  user: UserSession;
  lang: Language;
  onNavigate: (tab: string) => void;
}> = ({ user, lang, onNavigate }) => {
  const t = translations[lang];
  const currentYear = new Date().getUTCFullYear();
  const yearOptions = Array.from({ length: 6 }, (_, idx) => String(currentYear - idx));

  const [period, setPeriod] = useState<DashboardPeriod>('all_time');
  const [year, setYear] = useState(() => String(currentYear));
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ period, year, month });
      const res = await apiFetch<DashboardData>(`/api/dashboard?${params.toString()}`);
      setData(res);
    } catch (err: any) {
      setError(err.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [period, year, month]);

  useEffect(() => {
    load();
  }, [load]);

  const activeCollections =
    data?.communitySummary.periodCollections ?? data?.communitySummary.monthlyCollections ?? [];
  const inrCollection = activeCollections.find((c) => c.currencyCode === 'INR');
  const aedCollection = activeCollections.find((c) => c.currencyCode === 'AED');

  const activePeriodLabel =
    period === 'yearly' ? year : period === 'monthly' ? month : t.periodAllTime;
  const verifiedSubLabel =
    period === 'all_time' ? t.allTimeVerified : `${activePeriodLabel} ${t.periodVerified}`;

  const canViewTreasury =
    hasAdminRole(user.roles) ||
    user.roles.some((r) => ['treasurer', 'auditor'].includes(r));
  const showOwnDues =
    data?.ownSummary.hasMemberRole !== false && !data?.ownSummary.isNonContributor;

  const inHandInr = data?.amountInHand?.inrTotal ?? data?.balances.inrTotal ?? '0.00';
  const inHandAed = data?.amountInHand?.aedTotal ?? data?.balances.aedTotal ?? '0.00';
  const releasedInr = data?.amountReleased?.inrTotal ?? '0.00';
  const releasedAed = data?.amountReleased?.aedTotal ?? '0.00';
  const supportStats = data?.supportRequests ?? {
    received: 0,
    pending: 0,
    approved: 0,
    awaitingPayout: 0,
    paid: 0,
    rejected: 0,
    cancelled: 0,
    emergency: 0,
    normal: 0,
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {t.dashboard}
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {lang === 'ta' && user.fullNameTa ? user.fullNameTa : user.fullNameEn} ·{' '}
            {user.roles.map((r) => t.roles[r]).join(' / ')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-900"
            role="group"
            aria-label="Dashboard time period"
          >
            {(
              [
                { id: 'all_time', label: t.periodAllTime },
                { id: 'yearly', label: t.periodYearly },
                { id: 'monthly', label: t.periodMonthly },
              ] as const
            ).map((opt) => {
              const active = period === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPeriod(opt.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {period === 'yearly' && (
            <select
              value={year}
              onChange={(e) => setYear(e.target.value)}
              aria-label="Select year"
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}

          {period === 'monthly' && (
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="Select month"
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          )}

          <button
            type="button"
            onClick={load}
            disabled={loading}
            aria-label={lang === 'ta' ? 'புதுப்பி' : 'Refresh'}
            title={lang === 'ta' ? 'புதுப்பி' : 'Refresh'}
            className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : (
        data && (
          <>
            {/* Primary KPI Strip: Amount in Hand (INR & AED), Amount Released, Support Requests */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t.amountInHandInr}
                </div>
                <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-emerald-900 dark:text-emerald-400">
                  {formatMoney(inHandInr, 'INR')}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {canViewTreasury &&
                  data.amountInHand?.indiaBankInr !== undefined &&
                  data.amountInHand?.indiaCashInr !== undefined
                    ? `${t.indiaBankShort}: ${formatMoney(data.amountInHand.indiaBankInr, 'INR')} · ${t.indiaCashShort}: ${formatMoney(data.amountInHand.indiaCashInr, 'INR')}`
                    : `${verifiedSubLabel}: ${formatMoney(inrCollection?.total || '0', 'INR')}`}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t.amountInHandAed}
                </div>
                <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatMoney(inHandAed, 'AED')}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {verifiedSubLabel}: {formatMoney(aedCollection?.total || '0', 'AED')}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t.amountReleased}
                  {period !== 'all_time' ? ` (${activePeriodLabel})` : ''}
                </div>
                <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatMoney(releasedInr, 'INR')}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {Number(releasedAed) > 0
                    ? `${formatMoney(releasedAed, 'AED')} · `
                    : ''}
                  {data.amountReleased?.payoutCount ?? 0} {t.payoutsCountLabel}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t.supportRequestsTitle}
                  {period !== 'all_time' ? ` (${activePeriodLabel})` : ''}
                </div>
                <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {supportStats.received}
                </div>
                <div className="mt-2 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {t.requestsApproved}:{' '}
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {supportStats.approved}
                  </span>{' '}
                  · {t.requestsRejected}:{' '}
                  <span className="font-mono font-semibold text-red-700 dark:text-red-400">
                    {supportStats.rejected}
                  </span>{' '}
                  · {t.requestsPendingReview}:{' '}
                  <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                    {supportStats.pending}
                  </span>
                </div>
              </div>
            </div>

            {/* Support Requests Doughnut Chart & Fund/Community Details */}
            <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
              <SupportRequestsDoughnutChart
                stats={supportStats}
                periodLabel={activePeriodLabel}
                lang={lang}
                pendingAssistanceQueue={data.communitySummary.pendingAssistance}
                awaitingPayoutQueue={data.communitySummary.approvedAwaitingPayout}
                onOpenAssistance={() => onNavigate('assistance')}
              />

              <section className="flex flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t.fundCommunityDetails}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {activePeriodLabel}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate(canViewTreasury ? 'treasury' : 'contributions')}
                    className="text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0 hover:underline dark:text-emerald-400"
                  >
                    {canViewTreasury ? t.openTreasury : t.contributions} →
                  </button>
                </div>

                <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                  <div className="flex items-center justify-between gap-4 px-5 py-3">
                    <span className="text-slate-600 dark:text-slate-300">{t.activeMembers}</span>
                    <div className="text-right">
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {data.communitySummary.activeMembers}
                      </span>
                      {data.communitySummary.totalMembers !== undefined &&
                        data.communitySummary.inactiveMembers !== undefined &&
                        data.communitySummary.inactiveMembers > 0 && (
                          <span className="ml-2 text-slate-500 dark:text-slate-400">
                            / {data.communitySummary.totalMembers}
                          </span>
                        )}
                      {data.communitySummary.pendingPayments !== undefined && (
                        <button
                          type="button"
                          onClick={() => onNavigate('contributions')}
                          className="ml-3 font-medium text-emerald-800 hover:underline dark:text-emerald-400"
                        >
                          {t.pendingPayments}: {data.communitySummary.pendingPayments} →
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 px-5 py-3">
                    <span className="text-slate-600 dark:text-slate-300">
                      {t.verifiedContributionsLabel} ({verifiedSubLabel})
                    </span>
                    <span className="text-right font-mono font-semibold tabular-nums text-emerald-800 dark:text-emerald-400">
                      {formatMoney(inrCollection?.total || '0', 'INR')} ·{' '}
                      {formatMoney(aedCollection?.total || '0', 'AED')}
                    </span>
                  </div>

                  {canViewTreasury && data.amountReleased?.otherInflowsInr !== undefined && (
                    <div className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="text-slate-600 dark:text-slate-300">
                        {t.otherInflowsLabel}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {formatMoney(data.amountReleased.otherInflowsInr, 'INR')}
                      </span>
                    </div>
                  )}

                  {canViewTreasury && data.amountReleased?.operationalExpensesInr !== undefined && (
                    <div className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="text-slate-600 dark:text-slate-300">
                        {t.operationalExpensesLabel}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {formatMoney(data.amountReleased.operationalExpensesInr, 'INR')}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-4 px-5 py-3">
                    <span className="text-slate-600 dark:text-slate-300">{t.openDuesLabel}</span>
                    <span className="text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {data.communitySummary.openDues?.count ?? 0} ·{' '}
                      {formatMoney(data.communitySummary.openDues?.inrTotal || '0', 'INR')} ·{' '}
                      {formatMoney(data.communitySummary.openDues?.aedTotal || '0', 'AED')}
                    </span>
                  </div>

                  {canViewTreasury && data.communitySummary.uaeSettlementSummary && (
                    <div className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="text-slate-600 dark:text-slate-300">
                        {t.uaeSettlementsLabel}
                      </span>
                      <span className="text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {data.communitySummary.uaeSettlementSummary.confirmedCount} ·{' '}
                        {formatMoney(data.communitySummary.uaeSettlementSummary.totalNetInr, 'INR')}
                      </span>
                    </div>
                  )}

                  {canViewTreasury && data.communitySummary.uaeSettlementSummary?.latest && (
                    <div className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="text-slate-600 dark:text-slate-300">
                        {t.latestSettlementLabel}
                      </span>
                      <span className="text-right font-mono text-slate-700 tabular-nums dark:text-slate-300">
                        {data.communitySummary.uaeSettlementSummary.latest.settlementMonth.slice(
                          0,
                          7
                        )}{' '}
                        ·{' '}
                        {formatMoney(
                          data.communitySummary.uaeSettlementSummary.latest.totalAedCollected,
                          'AED'
                        )}{' '}
                        →{' '}
                        {formatMoney(
                          data.communitySummary.uaeSettlementSummary.latest.netInrAmount,
                          'INR'
                        )}
                      </span>
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Funds Chart */}
            <FundsChart
              lang={lang}
              periodLabel={activePeriodLabel}
              canViewTreasury={canViewTreasury}
              inHandInr={inHandInr}
              inHandAed={inHandAed}
              indiaBankInr={data.amountInHand?.indiaBankInr}
              indiaCashInr={data.amountInHand?.indiaCashInr}
              uaeCollectionAed={data.amountInHand?.uaeCollectionAed}
              collectionsInr={inrCollection?.total || '0.00'}
              collectionsAed={aedCollection?.total || '0.00'}
              releasedInr={releasedInr}
              releasedAed={releasedAed}
              operationalExpensesInr={data.amountReleased?.operationalExpensesInr}
              openDuesInr={data.communitySummary.openDues?.inrTotal || '0.00'}
              openDuesAed={data.communitySummary.openDues?.aedTotal || '0.00'}
            />

            {/* Verified Contribution Trends */}
            <MonthlyContributionTrendsChart
              trends={data.communitySummary.monthlyTrends || []}
              lang={lang}
              loading={loading}
              period={data.period || period}
              periodLabel={period === 'yearly' ? year : period === 'monthly' ? month : undefined}
            />

            {/* Own Latest 5 Confirmed Contributions + Recent Dues (Dues scoped to Member role) */}
            {(showOwnDues || data.ownSummary.latestFiveConfirmed.length > 0) && (
              <div className={`grid grid-cols-1 gap-6 ${showOwnDues ? 'lg:grid-cols-2' : ''}`}>
                <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {t.latestFiveConfirmed}
                    </h2>
                    {showOwnDues && (
                      <button
                        type="button"
                        onClick={() => onNavigate('contributions')}
                        className="text-xs font-medium text-emerald-800 hover:underline dark:text-emerald-400"
                      >
                        {t.submitPayment} →
                      </button>
                    )}
                  </div>
                  {data.ownSummary.latestFiveConfirmed.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs text-slate-500">{t.noData}</p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {data.ownSummary.latestFiveConfirmed.map((p) => (
                        <div key={p.id} className="flex items-center justify-between px-5 py-3.5">
                          <div>
                            <div className="font-mono text-xs font-medium text-slate-900 dark:text-white">
                              {p.transactionReference}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                              {p.paymentDate} · {p.paymentMethod}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono text-sm font-semibold tabular-nums text-emerald-800 dark:text-emerald-400">
                              {formatMoney(p.amount, p.currencyCode)}
                            </div>
                            <StatusText status="approved" lang={lang} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {showOwnDues && (
                  <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Your Expected Contribution &amp; Dues
                      </h2>
                      {data.ownSummary.member && (
                        <span className="font-mono text-xs text-slate-500">
                          {data.ownSummary.member.memberNumber} ·{' '}
                          {data.ownSummary.member.contributionFrequency}
                        </span>
                      )}
                    </div>
                    {data.ownSummary.recentDues.length === 0 ? (
                      <p className="px-5 py-8 text-center text-xs text-slate-500">{t.noData}</p>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {data.ownSummary.recentDues.map((d) => (
                          <div key={d.id} className="flex items-center justify-between px-5 py-3.5">
                            <div>
                              <div className="font-mono text-xs font-medium text-slate-900 dark:text-white">
                                {d.periodStart} → {d.periodEnd}
                              </div>
                              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                                Due by {d.dueDate}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                                {formatMoney(d.dueAmount, d.currencyCode)}
                              </div>
                              <StatusText status={d.status} lang={lang} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}

            {/* Privileged Account Balances Breakdown (Treasury Roles Only) */}
            {canViewTreasury && data.balances.accounts.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Ledger Account Balances · {activePeriodLabel} (INR &amp; AED Separated)
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('treasury')}
                    className="text-xs font-medium text-emerald-800 hover:underline dark:text-emerald-400"
                  >
                    Open Treasury →
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                      <tr>
                        <th className="px-5 py-3 font-medium">Code</th>
                        <th className="px-5 py-3 font-medium">Account</th>
                        <th className="px-5 py-3 font-medium">Type</th>
                        <th className="px-5 py-3 text-right font-medium">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {data.balances.accounts.map((acc) => (
                        <tr key={acc.accountId} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                          <td className="px-5 py-3 font-mono text-slate-600 dark:text-slate-400">
                            {acc.accountCode}
                          </td>
                          <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">
                            {lang === 'ta' ? acc.accountNameTa : acc.accountName}
                          </td>
                          <td className="px-5 py-3 text-slate-500 capitalize dark:text-slate-400">
                            {acc.accountType}
                          </td>
                          <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                            {formatMoney(acc.balance, acc.currencyCode)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )
      )}

      {/* App Version Footer */}
      <div className="mt-8 border-t border-slate-200 pt-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <span>{t.appVersionLabel}: <strong className="font-mono font-semibold">v1.0.0</strong></span>
      </div>
    </div>
  );
};
