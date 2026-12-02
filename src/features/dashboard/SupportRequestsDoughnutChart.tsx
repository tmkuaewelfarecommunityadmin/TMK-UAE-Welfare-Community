import React, { useMemo } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';

export interface SupportRequestsStats {
  received: number;
  pending: number;
  approved: number;
  awaitingPayout: number;
  paid: number;
  rejected: number;
  cancelled: number;
  emergency: number;
  normal: number;
}

interface DoughnutSlice {
  key: 'approved' | 'rejected' | 'pending';
  name: string;
  value: number;
  color: string;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: DoughnutSlice }>;
  total: number;
}

const DoughnutTooltip: React.FC<CustomTooltipProps> = ({ active, payload, total }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  const pct = total > 0 ? ((item.value / total) * 100).toFixed(1) : '0.0';
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center gap-2">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-xs"
          style={{ backgroundColor: item.color }}
        />
        <span className="font-medium text-slate-900 dark:text-white">{item.name}</span>
      </div>
      <div className="mt-1 font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
        {item.value} ({pct}%)
      </div>
    </div>
  );
};

export const SupportRequestsDoughnutChart: React.FC<{
  stats: SupportRequestsStats;
  periodLabel: string;
  lang: Language;
  pendingAssistanceQueue?: number;
  awaitingPayoutQueue?: number;
  onOpenAssistance: () => void;
}> = ({
  stats,
  periodLabel,
  lang,
  pendingAssistanceQueue,
  awaitingPayoutQueue,
  onOpenAssistance,
}) => {
  const t = translations[lang];

  const slices: DoughnutSlice[] = useMemo(
    () => [
      {
        key: 'approved',
        name: t.requestsApproved,
        value: stats.approved,
        color: '#15803d',
      },
      {
        key: 'rejected',
        name: t.requestsRejected,
        value: stats.rejected,
        color: '#b91c1c',
      },
      {
        key: 'pending',
        name: t.requestsPendingReview,
        value: stats.pending,
        color: '#d97706',
      },
    ],
    [stats.approved, stats.rejected, stats.pending, t]
  );

  const nonZeroSlices = useMemo(() => slices.filter((s) => s.value > 0), [slices]);
  const hasData = nonZeroSlices.length > 0;
  const chartTotal = stats.approved + stats.rejected + stats.pending;

  const pctOf = (value: number) =>
    chartTotal > 0 ? `${Math.round((value / chartTotal) * 100)}%` : '0%';

  return (
    <section className="flex flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t.supportRequestsTitle}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {periodLabel} · {t.normalRequest}: {stats.normal} · {t.emergencyRequest}:{' '}
            {stats.emergency}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAssistance}
          className="text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0 hover:underline dark:text-emerald-400"
        >
          {t.viewAllRequests} →
        </button>
      </div>

      <div className="flex flex-1 flex-col items-center gap-6 p-5 sm:flex-row">
        {/* Doughnut Chart with Total Request Center Readout */}
        <div className="relative h-48 w-48 shrink-0">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              {hasData ? (
                <Pie
                  data={nonZeroSlices}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={82}
                  paddingAngle={nonZeroSlices.length > 1 ? 2 : 0}
                  strokeWidth={0}
                >
                  {nonZeroSlices.map((entry) => (
                    <Cell key={entry.key} fill={entry.color} />
                  ))}
                </Pie>
              ) : (
                <Pie
                  data={[{ name: t.noData, value: 1 }]}
                  dataKey="value"
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={82}
                  strokeWidth={0}
                  isAnimationActive={false}
                >
                  <Cell fill="#cbd5e1" className="dark:fill-slate-800" />
                </Pie>
              )}
              {hasData && (
                <Tooltip content={<DoughnutTooltip total={chartTotal} />} />
              )}
            </PieChart>
          </ResponsiveContainer>

          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t.totalRequestsLabel}
            </span>
            <span className="font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {stats.received}
            </span>
          </div>
        </div>

        {/* Structured Legend & Breakdown */}
        <div className="w-full min-w-0 flex-1 divide-y divide-slate-100 text-xs dark:divide-slate-800">
          <div className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
            <span className="font-medium text-slate-700 dark:text-slate-200">
              {t.totalRequestsLabel}
            </span>
            <span className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
              {stats.received}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-xs bg-emerald-700" />
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {t.requestsApproved}
                </span>
              </div>
              <div className="mt-0.5 pl-4 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {t.paidOutCount}: {stats.paid} · {t.awaitingPayout}: {stats.awaitingPayout}
              </div>
            </div>
            <div className="text-right font-mono tabular-nums">
              <span className="text-sm font-semibold text-emerald-800 dark:text-emerald-400">
                {stats.approved}
              </span>
              <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {pctOf(stats.approved)}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-xs bg-red-700" />
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {t.requestsRejected}
              </span>
            </div>
            <div className="text-right font-mono tabular-nums">
              <span className="text-sm font-semibold text-red-700 dark:text-red-400">
                {stats.rejected}
              </span>
              <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {pctOf(stats.rejected)}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 py-2.5 last:pb-0">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-xs bg-amber-600" />
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {t.requestsPendingReview}
              </span>
            </div>
            <div className="text-right font-mono tabular-nums">
              <span className="text-sm font-semibold text-amber-700 dark:text-amber-400">
                {stats.pending}
              </span>
              <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {pctOf(stats.pending)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {(pendingAssistanceQueue !== undefined || awaitingPayoutQueue !== undefined) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-5 py-3 text-xs dark:border-slate-800">
          {pendingAssistanceQueue !== undefined && (
            <button
              type="button"
              onClick={onOpenAssistance}
              className="font-medium text-slate-700 whitespace-nowrap shrink-0 hover:text-emerald-800 hover:underline dark:text-slate-300 dark:hover:text-emerald-400"
            >
              {t.pendingAssistance}:{' '}
              <span className="font-mono font-semibold tabular-nums">
                {pendingAssistanceQueue}
              </span>{' '}
              →
            </button>
          )}
          {awaitingPayoutQueue !== undefined && (
            <button
              type="button"
              onClick={onOpenAssistance}
              className="font-medium text-emerald-800 whitespace-nowrap shrink-0 hover:underline dark:text-emerald-400"
            >
              {t.awaitingPayout}:{' '}
              <span className="font-mono font-semibold tabular-nums">
                {awaitingPayoutQueue}
              </span>{' '}
              →
            </button>
          )}
        </div>
      )}
    </section>
  );
};
