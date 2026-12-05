import React, { useEffect, useState } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Calendar,
  Download,
  RefreshCw,
  IndianRupee,
  ShoppingBag,
  Package,
  Users,
  CreditCard,
  AlertCircle,
  FileSpreadsheet,
  CheckCircle2,
  PieChart,
  BarChart3,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
  Clock,
  Truck,
  RotateCcw,
  Sliders,
  DollarSign,
  Edit2,
  Check,
  X,
  ShieldCheck,
  ChevronRight,
} from 'lucide-react';
import type {
  AnalyticsDatePreset,
  CompleteAnalyticsPayload,
  ProductPerformanceItem,
  SalesComparisonMetric,
  TimeSeriesInterval,
} from '../types/vexokart';

interface AdminAnalyticsDashboardProps {
  accessToken: string;
}

type AnalyticsSubTab =
  | 'overview'
  | 'sales_charts'
  | 'products'
  | 'orders'
  | 'customers'
  | 'profit_cost'
  | 'payments'
  | 'export';

const DATE_PRESETS: Array<{ id: AnalyticsDatePreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'this_month', label: 'This Month' },
  { id: '90d', label: 'Last 90 Days' },
  { id: 'ytd', label: 'Year to Date' },
  { id: 'all', label: 'All Time' },
  { id: 'custom', label: 'Custom' },
];

export const AdminAnalyticsDashboard: React.FC<AdminAnalyticsDashboardProps> = ({
  accessToken,
}) => {
  const [subTab, setSubTab] = useState<AnalyticsSubTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filter state
  const [preset, setPreset] = useState<AnalyticsDatePreset>('30d');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [interval, setInterval] = useState<TimeSeriesInterval>('daily');
  const [data, setData] = useState<CompleteAnalyticsPayload | null>(null);

  // Cost price edit modal/inline state
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [editCostValue, setEditCostValue] = useState<string>('');
  const [savingCost, setSavingCost] = useState(false);

  // CSV Export state
  const [exportType, setExportType] = useState<'sales' | 'orders' | 'products'>('sales');
  const [exportStatusFilter, setExportStatusFilter] = useState<string>('all');
  const [downloadingCsv, setDownloadingCsv] = useState(false);

  // Hover state for interactive chart tooltip
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const loadAnalytics = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('preset', preset);
      if (preset === 'custom') {
        if (customStart) params.set('startDate', customStart);
        if (customEnd) params.set('endDate', customEnd);
      }
      params.set('interval', interval);

      const res = await fetch(`/api/admin/analytics/dashboard?${params.toString()}`, {
        headers: authHeaders,
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to load business analytics data.');
      }
      setData(json.data);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch analytics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAnalytics();
  }, [preset, interval]);

  const handleApplyCustomDates = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customStart || !customEnd) {
      setError('Please select both a start date and an end date.');
      return;
    }
    loadAnalytics();
  };

  // Download CSV report
  const handleDownloadCsv = async (typeOverride?: 'sales' | 'orders' | 'products') => {
    setDownloadingCsv(true);
    setError(null);
    try {
      const targetType = typeOverride || exportType;
      const params = new URLSearchParams();
      params.set('type', targetType);
      params.set('preset', preset);
      if (preset === 'custom') {
        if (customStart) params.set('startDate', customStart);
        if (customEnd) params.set('endDate', customEnd);
      }
      if (exportStatusFilter && exportStatusFilter !== 'all') {
        params.set('status', exportStatusFilter);
      }

      const res = await fetch(`/api/admin/analytics/export?${params.toString()}`, {
        headers: authHeaders,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to download report.');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VexoKart_${targetType.toUpperCase()}_Report_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setSuccessMsg(`CSV report for ${targetType} generated and downloaded.`);
    } catch (err: any) {
      setError(err.message || 'Error downloading CSV.');
    } finally {
      setDownloadingCsv(false);
    }
  };

  // Save product purchase cost price
  const handleSaveProductCost = async (productId: string) => {
    setSavingCost(true);
    setError(null);
    try {
      const val = editCostValue.trim() === '' ? null : Number(editCostValue);
      const res = await fetch(`/api/admin/analytics/products/${productId}/cost`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ costPrice: val }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update cost price.');

      setEditingProductId(null);
      setEditCostValue('');
      setSuccessMsg(json.message || 'Product purchase cost updated.');
      await loadAnalytics();
    } catch (err: any) {
      setError(err.message || 'Failed to update cost price.');
    } finally {
      setSavingCost(false);
    }
  };

  const renderDelta = (metric?: SalesComparisonMetric) => {
    if (!metric || metric.percentChange === null) {
      return <span className="text-zinc-400 text-[11px] font-medium">— vs prev period</span>;
    }
    const isPositive = metric.percentChange >= 0;
    return (
      <span
        className={`inline-flex items-center gap-0.5 text-xs font-bold tabular-nums ${
          isPositive ? 'text-emerald-700' : 'text-rose-700'
        }`}
      >
        {isPositive ? (
          <ArrowUpRight className="w-3.5 h-3.5 stroke-[2.5]" />
        ) : (
          <ArrowDownRight className="w-3.5 h-3.5 stroke-[2.5]" />
        )}
        <span>{Math.abs(metric.percentChange)}%</span>
        <span className="text-zinc-400 font-normal ml-0.5">vs prev period</span>
      </span>
    );
  };

  const overview = data?.overview;
  const timeSeries = data?.timeSeries;
  const productAnalytics = data?.productAnalytics;
  const orderAnalytics = data?.orderAnalytics;
  const customerAnalytics = data?.customerAnalytics;
  const profitAndCost = data?.profitAndCost;
  const paymentReports = data?.paymentReports;

  // Chart computation helpers
  const buckets = timeSeries?.buckets || [];
  const maxGross = Math.max(...buckets.map((b) => b.grossSales), 1);
  const maxNet = Math.max(...buckets.map((b) => b.netSales), 1);
  const maxOrders = Math.max(...buckets.map((b) => b.orderCount), 1);
  const chartHeight = 180;
  const chartWidth = 720;

  return (
    <div className="space-y-6">
      {/* Top Banner / Notification */}
      {error && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-600 hover:text-red-800 font-bold text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-800">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-600 hover:text-emerald-800 font-bold text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Date Range & Controls Strip */}
      <div className="bg-white p-4 rounded-2xl border border-zinc-200 flex flex-col lg:flex-row gap-4 items-stretch lg:items-center justify-between shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 text-xs text-zinc-500 font-semibold mr-1">
            <Calendar className="w-4 h-4 text-[#EA580C]" />
            <span>Date Range:</span>
          </div>
          {DATE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-3 py-1.5 text-xs font-bold rounded-xl transition-colors cursor-pointer ${
                preset === p.id
                  ? 'bg-zinc-900 text-white shadow-sm'
                  : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {preset === 'custom' && (
            <form onSubmit={handleApplyCustomDates} className="flex items-center gap-2">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-xl border border-zinc-300 font-medium"
              />
              <span className="text-zinc-400 text-xs">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-xl border border-zinc-300 font-medium"
              />
              <button
                type="submit"
                className="px-3 py-1.5 bg-[#EA580C] text-white text-xs font-bold rounded-xl"
              >
                Apply
              </button>
            </form>
          )}

          <div className="flex items-center gap-1 bg-zinc-100 p-1 rounded-xl">
            {(['daily', 'weekly', 'monthly', 'yearly'] as const).map((iv) => (
              <button
                key={iv}
                type="button"
                onClick={() => setInterval(iv)}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg capitalize transition-colors ${
                  interval === iv
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900'
                }`}
              >
                {iv}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex items-center gap-1.5 p-1 bg-zinc-200/70 rounded-xl overflow-x-auto">
        {(
          [
            { id: 'overview', label: 'Sales Overview', Icon: IndianRupee },
            { id: 'sales_charts', label: 'Sales Charts & Trends', Icon: BarChart3 },
            { id: 'products', label: 'Product Performance', Icon: Package },
            { id: 'orders', label: 'Order Pipeline', Icon: ShoppingBag },
            { id: 'customers', label: 'Customer Intelligence', Icon: Users },
            { id: 'profit_cost', label: 'Profit & Cost (COGS)', Icon: DollarSign },
            { id: 'payments', label: 'Payment Reconciliation', Icon: CreditCard },
            { id: 'export', label: 'Export Reports (CSV)', Icon: FileSpreadsheet },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              subTab === id
                ? 'bg-white text-[#18181B] shadow-sm'
                : 'text-zinc-600 hover:text-[#18181B]'
            }`}
          >
            <Icon className="w-3.5 h-3.5 text-[#EA580C]" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 1: SALES OVERVIEW */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {(subTab === 'overview' || subTab === 'sales_charts') && overview && (
        <div className="space-y-4">
          {/* Main KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
            {/* 1. Gross Sales */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-zinc-500 text-xs">
                <span className="font-semibold">Gross Sales</span>
                <IndianRupee className="w-4 h-4 text-[#F5C518]" />
              </div>
              <p className="font-display text-2xl font-black text-zinc-900">
                ₹{overview.grossSales.toLocaleString('en-IN')}
              </p>
              <div>{renderDelta(overview.comparison?.grossSales)}</div>
            </div>

            {/* 2. Net Sales */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-zinc-500 text-xs">
                <span className="font-semibold">Net Sales (Excl. Refunds &amp; Cancelled)</span>
                <TrendingUp className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="font-display text-2xl font-black text-emerald-700">
                ₹{overview.netSales.toLocaleString('en-IN')}
              </p>
              <div>{renderDelta(overview.comparison?.netSales)}</div>
            </div>

            {/* 3. Total Orders */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-zinc-500 text-xs">
                <span className="font-semibold">Total Orders Placed</span>
                <ShoppingBag className="w-4 h-4 text-[#EA580C]" />
              </div>
              <p className="font-display text-2xl font-black text-zinc-900">
                {overview.totalOrders.toLocaleString('en-IN')}
              </p>
              <div>{renderDelta(overview.comparison?.totalOrders)}</div>
            </div>

            {/* 4. Average Order Value (AOV) */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-2">
              <div className="flex items-center justify-between text-zinc-500 text-xs">
                <span className="font-semibold">Average Order Value (AOV)</span>
                <Sliders className="w-4 h-4 text-purple-600" />
              </div>
              <p className="font-display text-2xl font-black text-zinc-900">
                ₹{overview.averageOrderValue.toLocaleString('en-IN')}
              </p>
              <div>{renderDelta(overview.comparison?.averageOrderValue)}</div>
            </div>
          </div>

          {/* Secondary Financial Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
            <div className="bg-zinc-50 rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Discounts Given</p>
              <p className="font-bold text-lg text-rose-700 mt-1">
                -₹{overview.totalDiscounts.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="bg-zinc-50 rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Delivery Charges Collected</p>
              <p className="font-bold text-lg text-zinc-800 mt-1">
                +₹{overview.deliveryCharges.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="bg-zinc-50 rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Refunds Processed</p>
              <p className="font-bold text-lg text-rose-700 mt-1">
                -₹{overview.refundAmount.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="bg-zinc-50 rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Cancelled Orders Value</p>
              <p className="font-bold text-lg text-zinc-700 mt-1">
                ₹{overview.cancelledOrdersAmount.toLocaleString('en-IN')}{' '}
                <span className="text-xs text-zinc-400 font-normal">({overview.cancelledOrdersCount} orders)</span>
              </p>
            </div>
          </div>

          {/* Prepaid vs COD Comparison Split */}
          <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between text-xs font-bold text-zinc-800">
              <span>Payment Channel Breakdown (Prepaid vs Cash on Delivery)</span>
              <span className="text-zinc-500 font-normal">
                Prepaid: {overview.prepaidSharePercent}% · COD: {overview.codSharePercent}%
              </span>
            </div>

            {/* Split Bar */}
            <div className="w-full h-3 bg-zinc-100 rounded-lg overflow-hidden flex">
              <div
                className="bg-blue-600 h-full transition-all duration-300"
                style={{ width: `${overview.prepaidSharePercent}%` }}
              />
              <div
                className="bg-[#F5C518] h-full transition-all duration-300"
                style={{ width: `${overview.codSharePercent}%` }}
              />
            </div>

            <div className="grid grid-cols-2 gap-4 pt-1 text-xs tabular-nums">
              <div className="p-3 bg-blue-50/60 rounded-xl border border-blue-200/60">
                <div className="flex items-center gap-1.5 text-blue-900 font-bold">
                  <div className="w-2.5 h-2.5 bg-blue-600 rounded-sm" />
                  <span>Prepaid Online (Razorpay)</span>
                </div>
                <p className="text-lg font-black text-blue-950 mt-1">
                  ₹{overview.prepaidSalesAmount.toLocaleString('en-IN')}
                </p>
                <p className="text-[11px] text-blue-700 mt-0.5">
                  {overview.prepaidOrdersCount} orders ({overview.prepaidSharePercent}% of total)
                </p>
              </div>

              <div className="p-3 bg-amber-50/60 rounded-xl border border-amber-200/60">
                <div className="flex items-center gap-1.5 text-amber-900 font-bold">
                  <div className="w-2.5 h-2.5 bg-[#F5C518] rounded-sm" />
                  <span>Cash on Delivery (COD)</span>
                </div>
                <p className="text-lg font-black text-amber-950 mt-1">
                  ₹{overview.codSalesAmount.toLocaleString('en-IN')}
                </p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  {overview.codOrdersCount} orders ({overview.codSharePercent}% of total)
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 2: SALES CHARTS & TIME-SERIES */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {(subTab === 'overview' || subTab === 'sales_charts') && (
        <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-zinc-900">
                Revenue &amp; Order Volume Trends ({interval.toUpperCase()})
              </h3>
              <p className="text-xs text-zinc-500">
                Daily, weekly, or monthly gross and net sales trends across actual order transactions.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="flex items-center gap-1 font-semibold text-zinc-700">
                <span className="w-3 h-3 bg-[#18181B] rounded-xs inline-block" />
                <span>Net Sales</span>
              </span>
              <span className="flex items-center gap-1 font-semibold text-zinc-700">
                <span className="w-3 h-3 bg-[#F5C518] rounded-xs inline-block" />
                <span>Gross Sales</span>
              </span>
            </div>
          </div>

          {/* Pure SVG Bar/Trend Chart */}
          {buckets.length === 0 ? (
            <div className="h-48 flex items-center justify-center text-xs text-zinc-400 bg-zinc-50 rounded-xl">
              No sales recorded for the selected date range.
            </div>
          ) : (
            <div className="relative pt-4">
              <div className="w-full overflow-x-auto">
                <div className="min-w-[500px]">
                  <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className="w-full h-48 overflow-visible">
                    {/* Horizontal grid lines */}
                    {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
                      const y = chartHeight - pct * (chartHeight - 30) - 15;
                      const val = Math.round(maxGross * pct);
                      return (
                        <g key={pct}>
                          <line
                            x1="0"
                            y1={y}
                            x2={chartWidth}
                            y2={y}
                            stroke="#E4E4E7"
                            strokeDasharray="3 3"
                            strokeWidth="1"
                          />
                          <text x="5" y={y - 4} fontSize="9" fill="#A1A1AA" fontFamily="monospace">
                            ₹{val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val}
                          </text>
                        </g>
                      );
                    })}

                    {/* Bars for each bucket */}
                    {buckets.map((b, idx) => {
                      const colWidth = (chartWidth - 40) / buckets.length;
                      const barW = Math.max(6, Math.min(28, colWidth * 0.45));
                      const x = 30 + idx * colWidth + (colWidth - barW * 2) / 2;

                      const grossH = Math.max(2, (b.grossSales / maxGross) * (chartHeight - 35));
                      const netH = Math.max(2, (b.netSales / maxGross) * (chartHeight - 35));
                      const grossY = chartHeight - 15 - grossH;
                      const netY = chartHeight - 15 - netH;

                      const isHovered = hoveredBucketIdx === idx;

                      return (
                        <g
                          key={idx}
                          onMouseEnter={() => setHoveredBucketIdx(idx)}
                          onMouseLeave={() => setHoveredBucketIdx(null)}
                          className="cursor-pointer"
                        >
                          {/* Hover highlight column */}
                          {isHovered && (
                            <rect
                              x={30 + idx * colWidth}
                              y="0"
                              width={colWidth}
                              height={chartHeight - 15}
                              fill="#F4F4F5"
                              opacity="0.6"
                            />
                          )}

                          {/* Gross Sales Bar */}
                          <rect
                            x={x}
                            y={grossY}
                            width={barW}
                            height={grossH}
                            fill="#F5C518"
                            rx="2"
                          />

                          {/* Net Sales Bar */}
                          <rect
                            x={x + barW + 2}
                            y={netY}
                            width={barW}
                            height={netH}
                            fill="#18181B"
                            rx="2"
                          />

                          {/* X-axis Label (spaced) */}
                          {(buckets.length <= 14 || idx % Math.ceil(buckets.length / 10) === 0) && (
                            <text
                              x={x + barW}
                              y={chartHeight}
                              fontSize="9"
                              textAnchor="middle"
                              fill="#71717A"
                              fontWeight="600"
                            >
                              {b.periodLabel}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>

              {/* Hover Tooltip display */}
              {hoveredBucketIdx !== null && buckets[hoveredBucketIdx] && (
                <div className="mt-3 p-3 bg-zinc-900 text-white rounded-xl text-xs flex flex-wrap items-center justify-between gap-4 tabular-nums">
                  <div className="font-bold text-[#F5C518]">
                    Period: {buckets[hoveredBucketIdx].periodLabel}
                  </div>
                  <div>
                    Gross Sales:{' '}
                    <strong>₹{buckets[hoveredBucketIdx].grossSales.toLocaleString('en-IN')}</strong>
                  </div>
                  <div>
                    Net Sales:{' '}
                    <strong className="text-emerald-400">
                      ₹{buckets[hoveredBucketIdx].netSales.toLocaleString('en-IN')}
                    </strong>
                  </div>
                  <div>
                    Orders: <strong>{buckets[hoveredBucketIdx].orderCount}</strong>
                  </div>
                  <div>
                    Units Sold: <strong>{buckets[hoveredBucketIdx].unitsSold}</strong>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 3: PRODUCT & CATEGORY ANALYTICS */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'products' && productAnalytics && (
        <div className="space-y-6">
          {/* Inventory Health Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Low stock alert */}
            <div className="bg-amber-50/60 border border-amber-200/80 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-amber-900">
                <span>Low-Stock Inventory Alerts ({productAnalytics.lowStockProducts.length})</span>
                <span className="text-[11px] font-normal">Stock &le; Threshold</span>
              </div>
              {productAnalytics.lowStockProducts.length === 0 ? (
                <p className="text-xs text-amber-700">All catalog products have healthy inventory levels.</p>
              ) : (
                <div className="divide-y divide-amber-200/50 max-h-40 overflow-y-auto">
                  {productAnalytics.lowStockProducts.map((p) => (
                    <div key={p.id} className="py-1.5 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-zinc-900">{p.name}</span>
                        <span className="font-mono text-[11px] text-zinc-500 ml-1.5">({p.sku})</span>
                      </div>
                      <span className="font-bold text-amber-800 tabular-nums">
                        {p.stock} units left (min {p.threshold})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Out of stock alert */}
            <div className="bg-rose-50/60 border border-rose-200/80 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-rose-900">
                <span>Out-of-Stock Items ({productAnalytics.outOfStockProducts.length})</span>
                <span className="text-[11px] font-normal">Needs Immediate Restock</span>
              </div>
              {productAnalytics.outOfStockProducts.length === 0 ? (
                <p className="text-xs text-rose-700">No products are completely out of stock.</p>
              ) : (
                <div className="divide-y divide-rose-200/50 max-h-40 overflow-y-auto">
                  {productAnalytics.outOfStockProducts.map((p) => (
                    <div key={p.id} className="py-1.5 flex items-center justify-between text-xs">
                      <span className="font-semibold text-zinc-900">{p.name}</span>
                      <span className="font-bold text-rose-700 text-[11px]">0 Stock</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Best Selling Products */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
            <div className="p-4 border-b border-zinc-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  Best-Selling Products by Revenue &amp; Units
                </h3>
                <p className="text-xs text-zinc-500">
                  Computed from actual confirmed and delivered order items.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-50 text-zinc-500 uppercase tracking-wider font-semibold border-b border-zinc-200">
                  <tr>
                    <th className="px-4 py-3">Product Name</th>
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3">Price</th>
                    <th className="px-4 py-3">Units Sold</th>
                    <th className="px-4 py-3">Revenue (INR)</th>
                    <th className="px-4 py-3">Stock Left</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 font-medium tabular-nums">
                  {productAnalytics.bestSelling.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-zinc-400">
                        No product sales recorded in this date range.
                      </td>
                    </tr>
                  ) : (
                    productAnalytics.bestSelling.map((p) => (
                      <tr key={p.id} className="hover:bg-zinc-50/70">
                        <td className="px-4 py-3 font-bold text-zinc-900">{p.name}</td>
                        <td className="px-4 py-3 font-mono text-zinc-600">{p.sku}</td>
                        <td className="px-4 py-3 text-zinc-600">{p.categoryName}</td>
                        <td className="px-4 py-3 font-bold text-zinc-900">
                          ₹{p.sellingPrice.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 font-bold text-[#EA580C]">{p.unitsSold}</td>
                        <td className="px-4 py-3 font-bold text-emerald-700">
                          ₹{p.revenue.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={
                              p.currentStock <= 0
                                ? 'text-rose-700 font-bold'
                                : p.currentStock <= 5
                                ? 'text-amber-700 font-bold'
                                : 'text-zinc-700'
                            }
                          >
                            {p.currentStock}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Category-wise Sales Breakdown */}
          <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-4">
            <h3 className="font-display text-base font-bold text-zinc-900">
              Category-Wise Revenue Share
            </h3>
            <div className="space-y-3">
              {productAnalytics.categoryBreakdown.map((c) => (
                <div key={c.categoryId} className="space-y-1 text-xs tabular-nums">
                  <div className="flex items-center justify-between font-semibold">
                    <span className="text-zinc-900">
                      {c.categoryName} ({c.productCount} products)
                    </span>
                    <span className="text-zinc-700">
                      ₹{c.revenue.toLocaleString('en-IN')} ({c.sharePercent}%)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-100 rounded-full overflow-hidden">
                    <div
                      className="bg-[#EA580C] h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.min(100, c.sharePercent)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 4: ORDER ANALYTICS & FULFILLMENT PIPELINE */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'orders' && orderAnalytics && (
        <div className="space-y-5">
          {/* Order Processing Time Banner */}
          <div className="bg-zinc-900 text-white rounded-2xl p-5 border border-zinc-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs text-zinc-400 font-semibold">Fulfillment Velocity</p>
              <h3 className="font-display text-lg font-bold text-white mt-0.5">
                Average Order Delivery Time:{' '}
                <span className="text-[#F5C518]">
                  {orderAnalytics.avgDeliveryTimeDays !== null
                    ? `${orderAnalytics.avgDeliveryTimeDays} days`
                    : 'Awaiting more completed delivery records'}
                </span>
              </h3>
              <p className="text-xs text-zinc-400 mt-1">
                Calculated from actual order placement timestamp to customer doorstep delivery event.
              </p>
            </div>
            <div className="px-4 py-2 bg-zinc-800 rounded-xl border border-zinc-700 text-xs text-zinc-300">
              Active Shiprocket Reverse &amp; Forward Tracking
            </div>
          </div>

          {/* Fulfillment Pipeline Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 tabular-nums">
            {Object.entries(orderAnalytics.byStatus).map(([statusKey, stat]) => (
              <div key={statusKey} className="bg-white rounded-2xl border border-zinc-200 p-4 space-y-1">
                <p className="text-xs text-zinc-500 font-medium">{stat.label}</p>
                <p className="font-display text-xl font-bold text-zinc-900">{stat.count} orders</p>
                <p className="text-xs text-[#EA580C] font-semibold">
                  ₹{stat.amount.toLocaleString('en-IN')}{' '}
                  <span className="text-[11px] text-zinc-400 font-normal">({stat.percent}%)</span>
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 5: CUSTOMER ANALYTICS */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'customers' && customerAnalytics && (
        <div className="space-y-5">
          {/* Metric cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 tabular-nums">
            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Total Registered Customers</p>
              <p className="font-display text-2xl font-black text-zinc-900 mt-1">
                {customerAnalytics.totalCustomers}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">New Customers in Range</p>
              <p className="font-display text-2xl font-black text-blue-700 mt-1">
                {customerAnalytics.newCustomers}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Repeat Customers (&ge;2 orders)</p>
              <p className="font-display text-2xl font-black text-emerald-700 mt-1">
                {customerAnalytics.repeatCustomers}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Customer Retention Rate</p>
              <p className="font-display text-2xl font-black text-[#EA580C] mt-1">
                {customerAnalytics.repeatCustomerRate}%
              </p>
            </div>
          </div>

          {/* Top Customers Leaderboard */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
            <div className="p-4 border-b border-zinc-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  Top Customers by Purchase Volume
                </h3>
                <p className="text-xs text-zinc-500">
                  Customer emails &amp; phones are masked for privacy compliance.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-50 text-zinc-500 uppercase tracking-wider font-semibold border-b border-zinc-200">
                  <tr>
                    <th className="px-4 py-3">Customer Name</th>
                    <th className="px-4 py-3">Email (Masked)</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Orders Placed</th>
                    <th className="px-4 py-3">Lifetime Spent (INR)</th>
                    <th className="px-4 py-3">Last Order</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 font-medium tabular-nums">
                  {customerAnalytics.topCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-zinc-400">
                        No customer purchase history found in this date range.
                      </td>
                    </tr>
                  ) : (
                    customerAnalytics.topCustomers.map((c) => (
                      <tr key={c.id} className="hover:bg-zinc-50/70">
                        <td className="px-4 py-3 font-bold text-zinc-900 flex items-center gap-2">
                          <span>{c.fullName}</span>
                          {c.isRepeat && (
                            <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-1.5 py-0.5 rounded">
                              Repeat
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-zinc-600">{c.emailMasked}</td>
                        <td className="px-4 py-3 font-mono text-zinc-500">{c.phoneMasked}</td>
                        <td className="px-4 py-3 font-bold text-[#EA580C]">{c.totalOrders}</td>
                        <td className="px-4 py-3 font-bold text-emerald-700">
                          ₹{c.totalSpent.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-zinc-500">
                          {new Date(c.lastOrderDate).toLocaleDateString('en-IN', {
                            dateStyle: 'medium',
                          })}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 6: PROFIT & COST REPORTS (COGS) */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'profit_cost' && profitAndCost && productAnalytics && (
        <div className="space-y-5">
          {/* Strict Compliance Banner */}
          <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-4 text-xs space-y-1">
            <div className="flex items-center gap-2 text-amber-950 font-bold">
              <ShieldCheck className="w-4 h-4 text-[#EA580C]" />
              <span>Profit &amp; Cost Calculation Standard</span>
            </div>
            <p className="text-amber-800">
              {profitAndCost.costMissingNote}
            </p>
            <p className="text-amber-700 text-[11px]">
              VexoKart strictly avoids fabricating profit numbers. Enter real vendor purchase costs below to unlock exact COGS and net margin calculations.
            </p>
          </div>

          {/* Profit & Cost KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 tabular-nums">
            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Selling Revenue</p>
              <p className="font-display text-2xl font-black text-zinc-900 mt-1">
                ₹{profitAndCost.totalSellingRevenue.toLocaleString('en-IN')}
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Recorded Cost of Goods (COGS)</p>
              <p className="font-display text-2xl font-black text-zinc-900 mt-1">
                {profitAndCost.recordedCostOfGoods !== null
                  ? `₹${profitAndCost.recordedCostOfGoods.toLocaleString('en-IN')}`
                  : '—'}
              </p>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                {profitAndCost.costDataCoveragePercent}% products have cost price
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Estimated Gross Profit</p>
              <p className="font-display text-2xl font-black text-emerald-700 mt-1">
                {profitAndCost.estimatedGrossProfit !== null
                  ? `₹${profitAndCost.estimatedGrossProfit.toLocaleString('en-IN')}`
                  : 'N/A (Cost missing)'}
              </p>
              {profitAndCost.estimatedGrossMarginPercent !== null && (
                <p className="text-[11px] text-emerald-700 font-bold mt-0.5">
                  {profitAndCost.estimatedGrossMarginPercent}% gross margin
                </p>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-zinc-200 p-4">
              <p className="text-xs text-zinc-500 font-medium">Estimated Net Profit</p>
              <p className="font-display text-2xl font-black text-zinc-900 mt-1">
                {profitAndCost.estimatedNetProfit !== null
                  ? `₹${profitAndCost.estimatedNetProfit.toLocaleString('en-IN')}`
                  : 'N/A (Cost missing)'}
              </p>
              <p className="text-[11px] text-zinc-400 mt-0.5">After shipping &amp; refunds</p>
            </div>
          </div>

          {/* Product Purchase Cost Editor Table */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
            <div className="p-4 border-b border-zinc-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  Product Purchase Cost (COGS) Manager
                </h3>
                <p className="text-xs text-zinc-500">
                  Click the edit icon on any product to update vendor purchase cost in real time.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-50 text-zinc-500 uppercase tracking-wider font-semibold border-b border-zinc-200">
                  <tr>
                    <th className="px-4 py-3">Product Name</th>
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Selling Price</th>
                    <th className="px-4 py-3">Purchase Cost (COGS)</th>
                    <th className="px-4 py-3">Est. Margin / Unit</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 font-medium tabular-nums">
                  {productAnalytics.allProductPerformances.map((p) => {
                    const isEditing = editingProductId === p.id;
                    const margin =
                      p.costPrice !== null && p.costPrice !== undefined
                        ? p.sellingPrice - p.costPrice
                        : null;
                    const marginPct =
                      margin !== null && p.sellingPrice > 0
                        ? Math.round((margin / p.sellingPrice) * 100)
                        : null;

                    return (
                      <tr key={p.id} className="hover:bg-zinc-50/70">
                        <td className="px-4 py-3 font-bold text-zinc-900">{p.name}</td>
                        <td className="px-4 py-3 font-mono text-zinc-600">{p.sku}</td>
                        <td className="px-4 py-3 font-bold text-zinc-900">
                          ₹{p.sellingPrice.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={editCostValue}
                                onChange={(e) => setEditCostValue(e.target.value)}
                                placeholder="Cost (₹)"
                                className="w-24 px-2 py-1 text-xs border border-zinc-300 rounded font-bold"
                              />
                              <button
                                type="button"
                                disabled={savingCost}
                                onClick={() => handleSaveProductCost(p.id)}
                                className="p-1 bg-emerald-600 text-white rounded hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingProductId(null)}
                                className="p-1 bg-zinc-200 text-zinc-700 rounded hover:bg-zinc-300"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span
                              className={
                                p.costPrice !== null && p.costPrice !== undefined
                                  ? 'font-bold text-zinc-800'
                                  : 'text-zinc-400 italic'
                              }
                            >
                              {p.costPrice !== null && p.costPrice !== undefined
                                ? `₹${p.costPrice.toLocaleString('en-IN')}`
                                : 'Not recorded'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {margin !== null ? (
                            <span
                              className={`font-bold ${
                                margin >= 0 ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              ₹{margin.toFixed(2)} ({marginPct}%)
                            </span>
                          ) : (
                            <span className="text-zinc-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!isEditing && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProductId(p.id);
                                setEditCostValue(
                                  p.costPrice !== null && p.costPrice !== undefined
                                    ? String(p.costPrice)
                                    : ''
                                );
                              }}
                              className="px-2.5 py-1 text-xs font-bold text-zinc-700 hover:bg-zinc-100 rounded border border-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit2 className="w-3 h-3 text-[#EA580C]" />
                              <span>Set Cost</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 7: PAYMENT REPORTS & RECONCILIATION */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'payments' && paymentReports && (
        <div className="space-y-5">
          {/* Reconciliation Status Card */}
          <div className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  Payment Reconciliation Rate: {paymentReports.reconciliationRate}%
                </h3>
                <p className="text-xs text-zinc-500">
                  Percentage of active orders with confirmed Razorpay gateway settlement or verified COD collection.
                </p>
              </div>
              <span
                className={`px-3 py-1 rounded-xl text-xs font-bold ${
                  paymentReports.reconciliationRate >= 95
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {paymentReports.reconciliationRate >= 95 ? 'Healthy Reconciliation' : 'Pending Verification'}
              </span>
            </div>

            <div className="w-full h-3 bg-zinc-100 rounded-lg overflow-hidden">
              <div
                className="bg-emerald-600 h-full rounded-lg transition-all duration-300"
                style={{ width: `${Math.min(100, paymentReports.reconciliationRate)}%` }}
              />
            </div>
          </div>

          {/* Razorpay vs COD Breakdowns */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs tabular-nums">
            {/* Razorpay Online */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-3 shadow-sm">
              <div className="flex items-center justify-between pb-2 border-b border-zinc-100 font-bold text-zinc-900">
                <span className="flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-blue-600" />
                  <span>Razorpay Online Gateway Settlement</span>
                </span>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between p-2.5 bg-emerald-50 rounded-xl">
                  <span className="font-semibold text-emerald-900">Captured / Successful Payments</span>
                  <span className="font-bold text-emerald-950">
                    ₹{paymentReports.razorpaySuccessAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-emerald-700 font-normal">({paymentReports.razorpaySuccessCount} txns)</span>
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-rose-50 rounded-xl">
                  <span className="font-semibold text-rose-900">Failed Transactions</span>
                  <span className="font-bold text-rose-950">
                    ₹{paymentReports.razorpayFailedAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-rose-700 font-normal">({paymentReports.razorpayFailedCount} txns)</span>
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-amber-50 rounded-xl">
                  <span className="font-semibold text-amber-900">Pending / In-Flight Retries</span>
                  <span className="font-bold text-amber-950">
                    ₹{paymentReports.razorpayPendingAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-amber-700 font-normal">({paymentReports.razorpayPendingCount} txns)</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Cash on Delivery (COD) */}
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-3 shadow-sm">
              <div className="flex items-center justify-between pb-2 border-b border-zinc-100 font-bold text-zinc-900">
                <span className="flex items-center gap-1.5">
                  <Truck className="w-4 h-4 text-[#EA580C]" />
                  <span>Cash on Delivery (COD) Ledger</span>
                </span>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between p-2.5 bg-emerald-50 rounded-xl">
                  <span className="font-semibold text-emerald-900">COD Collected upon Delivery</span>
                  <span className="font-bold text-emerald-950">
                    ₹{paymentReports.codCollectedAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-emerald-700 font-normal">({paymentReports.codCollectedCount} orders)</span>
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-amber-50 rounded-xl">
                  <span className="font-semibold text-amber-900">COD Pending Collection</span>
                  <span className="font-bold text-amber-950">
                    ₹{paymentReports.codPendingAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-amber-700 font-normal">({paymentReports.codPendingCount} orders)</span>
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-zinc-100 rounded-xl">
                  <span className="font-semibold text-zinc-800">Total Refunds Recorded</span>
                  <span className="font-bold text-zinc-900">
                    ₹{paymentReports.refundsAmount.toLocaleString('en-IN')}{' '}
                    <span className="text-zinc-500 font-normal">({paymentReports.refundsCount} records)</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 8: CSV EXPORT CENTER */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'export' && (
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 max-w-2xl shadow-sm space-y-5">
          <div>
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Download Business Reports (CSV)
            </h3>
            <p className="text-xs text-zinc-500">
              Export comprehensive transaction, order fulfillment, and product catalog performance records.
            </p>
          </div>

          <div className="space-y-4 text-xs sm:text-sm">
            <div>
              <label className="block font-bold text-zinc-700 mb-1.5">
                Select Report Type
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {[
                  { id: 'sales', label: 'Sales Report', desc: 'Financial orders & payments' },
                  { id: 'orders', label: 'Orders & Shipping', desc: 'Fulfillment & courier AWBs' },
                  { id: 'products', label: 'Product Performance', desc: 'Units, revenue & COGS' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setExportType(item.id as any)}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                      exportType === item.id
                        ? 'border-[#EA580C] bg-amber-50/70 text-zinc-900'
                        : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                    }`}
                  >
                    <p className="font-bold text-xs">{item.label}</p>
                    <p className="text-[11px] text-zinc-500 mt-0.5">{item.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            {exportType !== 'products' && (
              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Order Status Filter
                </label>
                <select
                  value={exportStatusFilter}
                  onChange={(e) => setExportStatusFilter(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-zinc-300 font-medium"
                >
                  <option value="all">All Order Statuses</option>
                  <option value="delivered">Delivered Only</option>
                  <option value="shipped">Shipped &amp; In-Transit</option>
                  <option value="ready_to_ship">Ready to Ship</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="cancelled">Cancelled Only</option>
                  <option value="returned">Returned / RTO</option>
                </select>
              </div>
            )}

            <div className="p-3 bg-zinc-50 rounded-xl border border-zinc-200 text-xs text-zinc-600">
              Report will cover the currently selected date range:{' '}
              <strong className="text-zinc-900 uppercase">{preset.replace(/_/g, ' ')}</strong>
            </div>

            <div>
              <button
                type="button"
                disabled={downloadingCsv}
                onClick={() => handleDownloadCsv()}
                className="px-5 py-2.5 bg-zinc-900 hover:bg-black text-[#F5C518] font-bold text-xs rounded-xl inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>{downloadingCsv ? 'Generating CSV...' : `Download ${exportType.toUpperCase()} CSV`}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
