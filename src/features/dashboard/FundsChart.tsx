import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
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

export interface AmountInHandSeriesPoint {
  periodKey: string;
  label: string;
  inrAmountInHand: number;
  aedAmountInHand: number;
}

interface ChartDatum {
  periodKey: string;
  label: string;
  amount: number;
  currency: 'INR' | 'AED';
  color: string;
}

type FundsCurrency = 'INR' | 'AED';

function formatCompactAxis(value: number): string {
  if (value === 0) return '0';
  if (Math.abs(value) >= 100000) return `${(value / 100000).toFixed(1)}L`;
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

const FundsTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload: ChartDatum }>;
  inHandLabel: string;
}> = ({ active, payload, inHandLabel }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-xs"
          style={{ backgroundColor: item.color }}
        />
        <span>{item.periodKey}</span>
      </div>
      <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{inHandLabel}</div>
      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
        {formatMoney(item.amount, item.currency)}
      </div>
    </div>
  );
};

export const FundsChart: React.FC<{
  lang: Language;
  period: 'all_time' | 'yearly' | 'monthly';
  periodLabel: string;
  inHandInr: string;
  inHandAed: string;
  series?: AmountInHandSeriesPoint[];
}> = ({ lang, period, periodLabel, inHandInr, inHandAed, series = [] }) => {
  const t = translations[lang];
  const [currency, setCurrency] = useState<FundsCurrency>('INR');
  const [chartType, setChartType] = useState<'line' | 'bar'>('line');

  const isInr = currency === 'INR';
  const strokeColor = isInr ? '#059669' : '#0284c7';
  const activeDotFill = isInr ? '#047857' : '#0369a1';
  const headlineAmount = isInr ? inHandInr : inHandAed;

  const chartData = useMemo<ChartDatum[]>(() => {
    const points =
      series.length > 0
        ? series
        : [
            {
              periodKey: periodLabel,
              label: periodLabel,
              inrAmountInHand: Number(inHandInr) || 0,
              aedAmountInHand: Number(inHandAed) || 0,
            },
          ];

    return points.map((pt) => ({
      periodKey: pt.periodKey,
      label: pt.label,
      amount: isInr ? Number(pt.inrAmountInHand) || 0 : Number(pt.aedAmountInHand) || 0,
      currency,
      color: strokeColor,
    }));
  }, [series, periodLabel, inHandInr, inHandAed, isInr, currency, strokeColor]);

  const hasNonZeroValues = chartData.some((d) => d.amount !== 0);
  const axisTickInterval = period === 'monthly' && chartData.length > 15 ? 2 : 0;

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

          {/* Currency switch: INR (default) vs AED */}
          <div
            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950"
            role="group"
            aria-label="Funds currency view"
          >
            {(
              [
                { id: 'INR', label: t.inrOnly },
                { id: 'AED', label: t.aedOnly },
              ] as const
            ).map((opt) => {
              const active = currency === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`funds-currency-${opt.id.toLowerCase()}`}
                  aria-pressed={active}
                  onClick={() => setCurrency(opt.id)}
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

      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              {isInr ? 'INR Funds' : 'AED Funds'}
            </span>
            {!hasNonZeroValues && (
              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                ({t.noFundsData})
              </span>
            )}
          </div>
          <span
            className={`font-mono text-xs font-semibold tabular-nums ${
              isInr
                ? 'text-emerald-800 dark:text-emerald-400'
                : 'text-sky-800 dark:text-sky-400'
            }`}
          >
            {t.fundInHandLabel}: {formatMoney(headlineAmount, currency)}
          </span>
        </div>

        <div className="h-72 w-full min-h-[280px]">
          <ResponsiveContainer width="100%" height="100%" minHeight={260}>
            {chartType === 'line' ? (
              <LineChart data={chartData} margin={{ top: 12, right: 16, left: 4, bottom: 4 }}>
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
                  interval={axisTickInterval}
                />
                <YAxis
                  domain={[0, 'auto']}
                  tickFormatter={(v: number) =>
                    isInr ? `₹${formatCompactAxis(v)}` : `AED ${formatCompactAxis(v)}`
                  }
                  tick={{ fontSize: 11, fill: strokeColor }}
                  axisLine={false}
                  tickLine={false}
                  width={isInr ? 60 : 66}
                />
                <Tooltip
                  cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                  content={<FundsTooltip inHandLabel={t.fundInHandLabel} />}
                />
                <Line
                  type="monotone"
                  dataKey="amount"
                  stroke={strokeColor}
                  strokeWidth={3}
                  dot={{ r: period === 'monthly' ? 2.5 : 4, strokeWidth: 2, fill: '#ffffff', stroke: strokeColor }}
                  activeDot={{ r: 6, fill: activeDotFill, stroke: '#ffffff', strokeWidth: 2 }}
                />
              </LineChart>
            ) : (
              <BarChart data={chartData} margin={{ top: 12, right: 16, left: 4, bottom: 4 }}>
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
                  interval={axisTickInterval}
                />
                <YAxis
                  domain={[0, 'auto']}
                  tickFormatter={(v: number) =>
                    isInr ? `₹${formatCompactAxis(v)}` : `AED ${formatCompactAxis(v)}`
                  }
                  tick={{ fontSize: 11, fill: strokeColor }}
                  axisLine={false}
                  tickLine={false}
                  width={isInr ? 60 : 66}
                />
                <Tooltip
                  cursor={{ fill: '#94a3b8', fillOpacity: 0.1 }}
                  content={<FundsTooltip inHandLabel={t.fundInHandLabel} />}
                />
                <Bar
                  dataKey="amount"
                  fill={strokeColor}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={period === 'monthly' ? 18 : 38}
                />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  );
};
