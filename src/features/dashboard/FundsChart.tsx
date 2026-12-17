import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMoney } from '../../shared/components/StatusText';
import type { Language } from '../../shared/i18n/translations';
import { translations } from '../../shared/i18n/translations';

interface FundDatum {
  key: string;
  label: string;
  amount: number;
  currency: 'INR' | 'AED';
  color: string;
}

type FundsViewMode = 'both' | 'INR' | 'AED';

function formatCompactAxis(value: number): string {
  if (value === 0) return '0';
  if (Math.abs(value) >= 100000) return `${(value / 100000).toFixed(1)}L`;
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

const FundsTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload: FundDatum }>;
}> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-xs"
          style={{ backgroundColor: item.color }}
        />
        <span>{item.label}</span>
      </div>
      <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
        {formatMoney(item.amount, item.currency)}
      </div>
    </div>
  );
};

export const FundsChart: React.FC<{
  lang: Language;
  periodLabel: string;
  canViewTreasury: boolean;
  inHandInr: string;
  inHandAed: string;
  indiaBankInr?: string;
  indiaCashInr?: string;
  uaeCollectionAed?: string;
  collectionsInr: string;
  collectionsAed: string;
  releasedInr: string;
  releasedAed: string;
  operationalExpensesInr?: string;
  openDuesInr: string;
  openDuesAed: string;
}> = ({
  lang,
  periodLabel,
  canViewTreasury,
  inHandInr,
  inHandAed,
  indiaBankInr,
  indiaCashInr,
  uaeCollectionAed,
  collectionsInr,
  collectionsAed,
  releasedInr,
  releasedAed,
  operationalExpensesInr,
  openDuesInr,
  openDuesAed,
}) => {
  const t = translations[lang];
  const [viewMode, setViewMode] = useState<FundsViewMode>('both');
  const [chartType, setChartType] = useState<'line' | 'bar'>('line');

  const inrData = useMemo<FundDatum[]>(() => {
    const items: FundDatum[] = [];
    if (canViewTreasury && indiaBankInr !== undefined && indiaCashInr !== undefined) {
      items.push(
        {
          key: 'india_bank',
          label: t.fundIndiaBankLabel,
          amount: Math.max(0, Number(indiaBankInr) || 0),
          currency: 'INR',
          color: '#047857',
        },
        {
          key: 'india_cash',
          label: t.fundIndiaCashLabel,
          amount: Math.max(0, Number(indiaCashInr) || 0),
          currency: 'INR',
          color: '#10b981',
        }
      );
    } else {
      items.push({
        key: 'in_hand_inr',
        label: t.fundInHandLabel,
        amount: Math.max(0, Number(inHandInr) || 0),
        currency: 'INR',
        color: '#059669',
      });
    }

    items.push(
      {
        key: 'collections_inr',
        label: t.fundInflowsLabel,
        amount: Math.max(0, Number(collectionsInr) || 0),
        currency: 'INR',
        color: '#0d9488',
      },
      {
        key: 'released_inr',
        label: t.fundReleasedLabel,
        amount: Math.max(0, Number(releasedInr) || 0),
        currency: 'INR',
        color: '#d97706',
      }
    );

    if (canViewTreasury && operationalExpensesInr !== undefined) {
      items.push({
        key: 'expenses_inr',
        label: t.fundExpensesLabel,
        amount: Math.max(0, Number(operationalExpensesInr) || 0),
        currency: 'INR',
        color: '#e11d48',
      });
    }

    items.push({
      key: 'dues_inr',
      label: t.fundOpenDuesLabel,
      amount: Math.max(0, Number(openDuesInr) || 0),
      currency: 'INR',
      color: '#64748b',
    });

    return items;
  }, [
    canViewTreasury,
    indiaBankInr,
    indiaCashInr,
    inHandInr,
    collectionsInr,
    releasedInr,
    operationalExpensesInr,
    openDuesInr,
    t,
  ]);

  const aedData = useMemo<FundDatum[]>(() => {
    return [
      {
        key: 'in_hand_aed',
        label:
          canViewTreasury && uaeCollectionAed !== undefined
            ? t.fundUaeCollectionLabel
            : t.fundInHandLabel,
        amount: Math.max(
          0,
          Number(
            canViewTreasury && uaeCollectionAed !== undefined ? uaeCollectionAed : inHandAed
          ) || 0
        ),
        currency: 'AED',
        color: '#0284c7',
      },
      {
        key: 'collections_aed',
        label: t.fundInflowsLabel,
        amount: Math.max(0, Number(collectionsAed) || 0),
        currency: 'AED',
        color: '#0891b2',
      },
      {
        key: 'released_aed',
        label: t.fundReleasedLabel,
        amount: Math.max(0, Number(releasedAed) || 0),
        currency: 'AED',
        color: '#d97706',
      },
      {
        key: 'dues_aed',
        label: t.fundOpenDuesLabel,
        amount: Math.max(0, Number(openDuesAed) || 0),
        currency: 'AED',
        color: '#64748b',
      },
    ];
  }, [canViewTreasury, uaeCollectionAed, inHandAed, collectionsAed, releasedAed, openDuesAed, t]);

  const hasInrValues = inrData.some((d) => d.amount > 0);
  const hasAedValues = aedData.some((d) => d.amount > 0);

  return (
    <section
      data-testid="funds-overview-chart"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t.fundsChartTitle} ({periodLabel})
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {t.fundsChartSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Chart Type: Line (default) vs Bar */}
          <div
            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950"
            role="group"
            aria-label="Funds chart style"
          >
            {(
              [
                { id: 'line', label: t.lineChart },
                { id: 'bar', label: t.barChart },
              ] as const
            ).map((opt) => {
              const active = chartType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setChartType(opt.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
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

          {/* Currency view toggle */}
          <div
            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950"
            role="group"
            aria-label="Funds currency view"
          >
            {(
              [
                { id: 'both', label: 'INR & AED' },
                { id: 'INR', label: t.inrOnly },
                { id: 'AED', label: t.aedOnly },
              ] as const
            ).map((opt) => {
              const active = viewMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setViewMode(opt.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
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
        </div>
      </div>

      <div
        className={`grid grid-cols-1 gap-6 p-5 ${viewMode === 'both' ? 'lg:grid-cols-2' : ''}`}
      >
        {(viewMode === 'both' || viewMode === 'INR') && (
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  INR Funds
                </span>
                {!hasInrValues && (
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">
                    ({t.noFundsData})
                  </span>
                )}
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-emerald-800 dark:text-emerald-400">
                {t.fundInHandLabel}: {formatMoney(inHandInr, 'INR')}
              </span>
            </div>

            <div className="h-64 w-full min-h-[256px]">
              <ResponsiveContainer width="100%" height="100%" minHeight={240}>
                {chartType === 'line' ? (
                  <LineChart data={inrData} margin={{ top: 12, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="#94a3b8"
                      strokeOpacity={0.22}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={{ stroke: '#cbd5e1', strokeOpacity: 0.4 }}
                      tickLine={false}
                      interval={0}
                    />
                    <YAxis
                      domain={[0, 'auto']}
                      tickFormatter={(v: number) => `₹${formatCompactAxis(v)}`}
                      tick={{ fontSize: 11, fill: '#059669' }}
                      axisLine={false}
                      tickLine={false}
                      width={58}
                    />
                    <Tooltip
                      cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                      content={<FundsTooltip />}
                    />
                    <Line
                      type="monotone"
                      dataKey="amount"
                      stroke="#059669"
                      strokeWidth={3}
                      dot={{ r: 4.5, strokeWidth: 2, fill: '#ffffff', stroke: '#059669' }}
                      activeDot={{ r: 6.5, fill: '#047857', stroke: '#ffffff', strokeWidth: 2 }}
                    />
                  </LineChart>
                ) : (
                  <BarChart data={inrData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="#94a3b8"
                      strokeOpacity={0.22}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={{ stroke: '#cbd5e1', strokeOpacity: 0.4 }}
                      tickLine={false}
                      interval={0}
                    />
                    <YAxis
                      domain={[0, 'auto']}
                      tickFormatter={(v: number) => `₹${formatCompactAxis(v)}`}
                      tick={{ fontSize: 11, fill: '#059669' }}
                      axisLine={false}
                      tickLine={false}
                      width={58}
                    />
                    <Tooltip
                      cursor={{ fill: '#94a3b8', fillOpacity: 0.1 }}
                      content={<FundsTooltip />}
                    />
                    <Bar dataKey="amount" radius={[4, 4, 0, 0]} maxBarSize={38}>
                      {inrData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {(viewMode === 'both' || viewMode === 'AED') && (
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  AED Funds
                </span>
                {!hasAedValues && (
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">
                    ({t.noFundsData})
                  </span>
                )}
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-sky-800 dark:text-sky-400">
                {t.fundInHandLabel}: {formatMoney(inHandAed, 'AED')}
              </span>
            </div>

            <div className="h-64 w-full min-h-[256px]">
              <ResponsiveContainer width="100%" height="100%" minHeight={240}>
                {chartType === 'line' ? (
                  <LineChart data={aedData} margin={{ top: 12, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="#94a3b8"
                      strokeOpacity={0.22}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={{ stroke: '#cbd5e1', strokeOpacity: 0.4 }}
                      tickLine={false}
                      interval={0}
                    />
                    <YAxis
                      domain={[0, 'auto']}
                      tickFormatter={(v: number) => `AED ${formatCompactAxis(v)}`}
                      tick={{ fontSize: 11, fill: '#0284c7' }}
                      axisLine={false}
                      tickLine={false}
                      width={62}
                    />
                    <Tooltip
                      cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                      content={<FundsTooltip />}
                    />
                    <Line
                      type="monotone"
                      dataKey="amount"
                      stroke="#0284c7"
                      strokeWidth={3}
                      dot={{ r: 4.5, strokeWidth: 2, fill: '#ffffff', stroke: '#0284c7' }}
                      activeDot={{ r: 6.5, stroke: '#0369a1', strokeWidth: 2, fill: '#ffffff' }}
                    />
                  </LineChart>
                ) : (
                  <BarChart data={aedData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="#94a3b8"
                      strokeOpacity={0.22}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={{ stroke: '#cbd5e1', strokeOpacity: 0.4 }}
                      tickLine={false}
                      interval={0}
                    />
                    <YAxis
                      domain={[0, 'auto']}
                      tickFormatter={(v: number) => `AED ${formatCompactAxis(v)}`}
                      tick={{ fontSize: 11, fill: '#0284c7' }}
                      axisLine={false}
                      tickLine={false}
                      width={62}
                    />
                    <Tooltip
                      cursor={{ fill: '#94a3b8', fillOpacity: 0.1 }}
                      content={<FundsTooltip />}
                    />
                    <Bar dataKey="amount" radius={[4, 4, 0, 0]} maxBarSize={42}>
                      {aedData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
