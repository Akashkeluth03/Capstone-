import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  MapPin,
  MessageSquare,
  Package,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Terminal,
  Truck,
} from 'lucide-react';

interface OrderItem {
  product: string;
  label: string;
  quantity: number;
  unit: string;
  eggless: string;
}

interface ParsedRecord {
  message_id: string;
  timestamp: string;
  customer: string;
  message_type: string;
  payment_amount: number;
  items: OrderItem[];
  quantity: string | null;
  eggless: string;
  date: string | null;
  time_of_day: string | null;
  pickup_delivery: string | null;
  area: string | null;
  status: string;
  notes: string;
}

interface OrdersPayload {
  reference_date: string;
  reference_datetime?: string;
  source_file?: string;
  records: ParsedRecord[];
}

interface OrderPricing {
  item_subtotal: number;
  discount: number;
  delivery_fee: number;
  total: number;
  paid: number;
  payment_inferred?: boolean;
  due: number;
  line_items: string[];
}

interface OrderRow {
  customer: string;
  is_repeat_customer: boolean;
  items: string;
  raw_items: OrderItem[];
  date: string;
  raw_date: string | null;
  time_of_day: string | null;
  pickup_delivery: string;
  area: string | null;
  status: string;
  status_code: string;
  confirm_24h_flag: boolean;
  payment_inferred?: boolean;
  notes: string;
  original_message: string;
  pricing: OrderPricing;
  draft_reply: string;
}

interface BillRow {
  customer: string;
  is_repeat_customer: boolean;
  status: string;
  item_subtotal: number;
  discount: number;
  delivery_fee: number;
  total: number;
  paid: number;
  payment_inferred?: boolean;
  due: number;
  line_items: string[];
}

interface BakingDay {
  date: string;
  chocolate_truffle_kg: number;
  red_velvet_kg: number;
  total_cake_kg: number;
  potential_cake_kg?: number;
  held_orders?: string[];
  brownies: number;
  cupcakes: number;
  cookie_jars: number;
  capacity_limit_kg: number;
  remaining_kg: number;
  capacity_flag: 'OK' | 'OVER';
  orders: string[];
}

interface ReplyDraft {
  customer: string;
  category: string;
  original_message: string;
  draft_reply: string;
}

interface SalesByDate {
  date: string;
  revenue: number;
  item_sales: number;
  delivery_fees: number;
  orders_count: number;
}

interface SalesByProduct {
  product: string;
  gross_sales: number;
  qty: number;
  unit: string;
}

interface PlannerResult {
  reference_date: string;
  order_table: OrderRow[];
  bills_and_dues: BillRow[];
  bill_totals: {
    total_revenue: number;
    total_paid: number;
    total_due: number;
  };
  baking_plan: BakingDay[];
  replies: ReplyDraft[];
  sales_analytics: {
    sales_by_date: SalesByDate[];
    sales_by_product: SalesByProduct[];
    status_counts: {
      confirmed: number;
      verify_24h: number;
      on_hold?: number;
      needs_info: number;
      cancelled: number;
      rejected: number;
    };
  };
  audit_log: string[];
}

type ActiveTab = 'overview' | 'bills' | 'baking' | 'replies' | 'workspace';

function formatInr(amount: number): string {
  return `Rs ${amount.toLocaleString('en-IN')}`;
}

function formatShortDay(isoDate: string | null): string {
  if (!isoDate) return 'No date';
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function StatusLabel({ status, isOver }: { status: string; isOver?: boolean }) {
  if (isOver || status === 'OVER' || status === 'Rejected') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
        <span>{status}</span>
      </span>
    );
  }
  if (status.includes('Verify 24h') || status === 'Needs info' || status.includes('On hold') || status.includes('Inferred')) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
        <span>{status}</span>
      </span>
    );
  }
  if (status === 'Cancelled') {
    return <span className="text-xs font-medium text-slate-500">{status}</span>;
  }
  return <span className="text-xs font-semibold text-emerald-700">{status}</span>;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [messagesText, setMessagesText] = useState('');
  const [ordersPayload, setOrdersPayload] = useState<OrdersPayload | null>(null);
  const [ordersJsonDraft, setOrdersJsonDraft] = useState('');
  const [result, setResult] = useState<PlannerResult | null>(null);

  const [loading, setLoading] = useState(true);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'attention' | 'closed'>('all');
  const [selectedOrderKey, setSelectedOrderKey] = useState<string | null>(null);
  const [hoveredBarDate, setHoveredBarDate] = useState<string | null>(null);

  const [expandedBills, setExpandedBills] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<string | null>(null);

  const [newMsgTime, setNewMsgTime] = useState('2026-12-16 18:25');
  const [newMsgSender, setNewMsgSender] = useState('');
  const [newMsgText, setNewMsgText] = useState('');

  async function fetchInitialState() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/state');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load planner');
      setMessagesText(data.messagesText);
      setOrdersPayload(data.ordersPayload);
      setOrdersJsonDraft(JSON.stringify(data.ordersPayload, null, 2));
      setResult(data.result);
      if (data.result?.order_table?.length) {
        const first = data.result.order_table[0];
        setSelectedOrderKey(`${first.customer}::0`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load bakery planner');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchInitialState();
  }, []);

  async function handleRunFromMessages(textOverride?: string) {
    const payloadText = textOverride ?? messagesText;
    setRunningAction('run-messages');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch('/api/run-from-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messagesText: payloadText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to run planner');
      setMessagesText(data.messagesText);
      setOrdersPayload(data.ordersPayload);
      setOrdersJsonDraft(JSON.stringify(data.ordersPayload, null, 2));
      setResult(data.result);
      setNoticeMsg('Parsed messages.txt into orders.json and regenerated all 4 outputs.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run planner');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleParseWithAi() {
    setRunningAction('parse-ai');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch('/api/parse-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messagesText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI parsing failed');

      if (data.result) {
        setOrdersPayload(data.ordersPayload);
        setOrdersJsonDraft(JSON.stringify(data.ordersPayload, null, 2));
        setResult(data.result);
      } else {
        const calcRes = await fetch('/api/run-from-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ordersPayload: data.ordersPayload }),
        });
        const calcData = await calcRes.json();
        if (!calcRes.ok) throw new Error(calcData.error || 'Calculation failed after AI parsing');
        setOrdersPayload(calcData.ordersPayload);
        setOrdersJsonDraft(JSON.stringify(calcData.ordersPayload, null, 2));
        setResult(calcData.result);
      }
      setNoticeMsg('AI extracted messages into orders.json, and deterministic Python computed all totals.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI parsing failed');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleRecalculateFromOrdersJson() {
    setRunningAction('run-orders');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const parsed = JSON.parse(ordersJsonDraft) as OrdersPayload;
      const res = await fetch('/api/run-from-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ordersPayload: parsed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Recalculation failed');
      setOrdersPayload(data.ordersPayload);
      setOrdersJsonDraft(JSON.stringify(data.ordersPayload, null, 2));
      setResult(data.result);
      setNoticeMsg('Recalculated Order Table, Bills & Dues, Baking Plan, and Replies from orders.json.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid orders.json or calculation error');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleRunVerificationTests() {
    setRunningAction('run-tests');
    setErrorMsg(null);
    try {
      const res = await fetch('/api/run-tests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ordersPayload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Verification failed');
      setTestOutput(data.output);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run verification tests');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleAppendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!newMsgSender.trim() || !newMsgText.trim()) return;
    const line = `${newMsgTime.trim() || '2026-12-16 18:25'} | ${newMsgSender.trim()} | ${newMsgText.trim()}`;
    const updated = messagesText.trimEnd() + '\n' + line;
    setMessagesText(updated);
    setNewMsgSender('');
    setNewMsgText('');
    await handleRunFromMessages(updated);
  }

  function handleCopyText(key: string, text: string) {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
  }

  const filteredOrders = useMemo(() => {
    if (!result) return [];
    return result.order_table
      .map((row, index) => ({ row, key: `${row.customer}::${index}` }))
      .filter(({ row }) => {
        const q = searchQuery.trim().toLowerCase();
        const matchesQuery =
          !q ||
          row.customer.toLowerCase().includes(q) ||
          row.items.toLowerCase().includes(q) ||
          row.pickup_delivery.toLowerCase().includes(q) ||
          row.notes.toLowerCase().includes(q);
        if (!matchesQuery) return false;

        if (statusFilter === 'confirmed') return row.status_code === 'CONFIRMED' && !row.confirm_24h_flag;
        if (statusFilter === 'attention')
          return row.confirm_24h_flag || row.status_code === 'NEEDS_INFO' || row.status_code === 'ON_HOLD';
        if (statusFilter === 'closed') return row.status_code === 'CANCELLED' || row.status_code === 'REJECTED';
        return true;
      });
  }, [result, searchQuery, statusFilter]);

  const selectedOrder = useMemo(() => {
    if (!filteredOrders.length) return null;
    const matched = filteredOrders.find((item) => item.key === selectedOrderKey);
    return matched ?? filteredOrders[0];
  }, [filteredOrders, selectedOrderKey]);

  const overCapacityDays = useMemo(() => {
    return result?.baking_plan.filter((d) => d.capacity_flag === 'OVER') ?? [];
  }, [result]);

  const maxDateRevenue = useMemo(() => {
    const list = result?.sales_analytics?.sales_by_date ?? [];
    return Math.max(1, ...list.map((d) => d.revenue));
  }, [result]);

  const totalProductGross = useMemo(() => {
    const list = result?.sales_analytics?.sales_by_product ?? [];
    return Math.max(1, list.reduce((sum, item) => sum + item.gross_sales, 0));
  }, [result]);

  const collectionPct = useMemo(() => {
    if (!result || result.bill_totals.total_revenue <= 0) return 0;
    return Math.round((result.bill_totals.total_paid / result.bill_totals.total_revenue) * 100);
  }, [result]);

  return (
    <div className="min-h-screen bg-zinc-50 text-slate-900">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-20 bg-white border-b border-zinc-200">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('overview');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Meera&apos;s Bakery Planner
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            {[
              { id: 'overview', label: 'Overview & Sales' },
              { id: 'bills', label: 'Bills & Dues' },
              { id: 'baking', label: 'Baking Plan' },
              { id: 'replies', label: 'Replies' },
              { id: 'workspace', label: 'Messages & JSON' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id as ActiveTab)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  activeTab === item.id
                    ? 'text-slate-900 border-slate-900 font-semibold'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => handleRunFromMessages()}
              disabled={runningAction !== null || loading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{runningAction === 'run-messages' ? 'Running...' : 'Run Planner'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-7 space-y-6">
        {/* Mobile Tab Strip */}
        <div className="flex md:hidden items-center gap-2 overflow-x-auto pb-1">
          {[
            { id: 'overview', label: 'Overview & Sales' },
            { id: 'bills', label: 'Bills & Dues' },
            { id: 'baking', label: 'Baking Plan' },
            { id: 'replies', label: 'Replies' },
            { id: 'workspace', label: 'Messages & JSON' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id as ActiveTab)}
              className={`px-3 py-2 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-zinc-200 text-slate-700'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Contextual Header & Export Toolbar */}
        <section className="bg-white border border-zinc-200 rounded-xl p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-zinc-200">
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                Evening Order Summary &amp; Sales Dashboard
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Bengaluru Home Kitchen · Wed 16 Dec 2026 · 24h Notice Rule · 4.0 kg Daily Cake Limit
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/download/meera_bakery_plan.xlsx"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap shrink-0 transition-colors"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Download Excel</span>
              </a>
              <a
                href="/api/download/order_table.csv"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Orders CSV</span>
              </a>
              <a
                href="/api/download/bills_and_dues.csv"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Bills CSV</span>
              </a>
              <a
                href="/api/download/baking_plan.csv"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baking CSV</span>
              </a>
              <a
                href="/api/download/replies.csv"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Replies CSV</span>
              </a>
            </div>
          </div>

          {result && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 pt-5">
              <div>
                <div className="text-xs font-medium text-slate-500">Total Confirmed Sales</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {formatInr(result.bill_totals.total_revenue)}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {result.sales_analytics.status_counts.confirmed + result.sales_analytics.status_counts.verify_24h}{' '}
                  active orders across {result.sales_analytics.sales_by_date.length} days
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500">Advance Collected</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                  {formatInr(result.bill_totals.total_paid)}
                </div>
                <div className="mt-2 h-1.5 w-full bg-zinc-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full"
                    style={{ width: `${collectionPct}%` }}
                  />
                </div>
                <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                  {collectionPct}% collected
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500">Balance Due</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
                  {formatInr(result.bill_totals.total_due)}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Collect on pickup or delivery
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500">Kitchen Capacity (4.0 kg/day)</div>
                <div
                  className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
                    overCapacityDays.length > 0 ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  {overCapacityDays.length > 0 ? `${overCapacityDays.length} Day OVER` : 'All Days OK'}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {overCapacityDays.length > 0
                    ? overCapacityDays
                        .map((d) => `${formatShortDay(d.date)}: ${d.total_cake_kg} kg`)
                        .join(' · ')
                    : 'Every day within 4.0 kg cake limit'}
                </div>
              </div>
            </div>
          )}
        </section>

        {errorMsg && (
          <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-3 text-sm">
            {errorMsg}
          </div>
        )}

        {noticeMsg && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg px-4 py-3 text-sm">
            {noticeMsg}
          </div>
        )}

        {loading ? (
          <div className="bg-white border border-zinc-200 rounded-xl p-6 space-y-3">
            <div className="h-5 w-48 bg-zinc-200 rounded animate-pulse" />
            <div className="h-12 w-full bg-zinc-100 rounded animate-pulse" />
            <div className="h-12 w-full bg-zinc-100 rounded animate-pulse" />
            <div className="h-12 w-full bg-zinc-100 rounded animate-pulse" />
          </div>
        ) : !result ? null : (
          <>
            {/* OVERVIEW & SALES TAB */}
            {activeTab === 'overview' && (
              <div className="space-y-6">
                {/* TOTAL SALES BY GRAPH SECTION */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Chart 1: Total Sales by Delivery Date */}
                  <section className="lg:col-span-7 bg-white border border-zinc-200 rounded-xl p-6">
                    <div className="flex items-start justify-between gap-4 mb-6">
                      <div>
                        <h2 className="text-base font-semibold text-slate-900">
                          Total Sales by Delivery Date
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Confirmed order revenue split between item sales and delivery fees
                        </p>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-slate-600 shrink-0">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-xs bg-slate-900" />
                          Items
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-xs bg-amber-500" />
                          Delivery
                        </span>
                      </div>
                    </div>

                    {result.sales_analytics.sales_by_date.length === 0 ? (
                      <div className="h-56 flex items-center justify-center text-sm text-slate-500">
                        No confirmed sales yet. Add orders in Messages &amp; JSON.
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="relative h-56 pt-8 pb-2 px-2 border-b border-zinc-200 flex items-end justify-around gap-6">
                          {/* Subtle Y-axis reference lines */}
                          <div className="absolute inset-x-0 top-8 bottom-0 pointer-events-none flex flex-col justify-between">
                            {[1, 0.5, 0].map((ratio) => (
                              <div
                                key={ratio}
                                className="w-full border-t border-dashed border-zinc-100 relative"
                              >
                                <span className="absolute -top-2.5 left-0 text-[11px] font-mono tabular-nums text-slate-400 bg-white pr-1">
                                  {formatInr(Math.round(maxDateRevenue * ratio))}
                                </span>
                              </div>
                            ))}
                          </div>

                          {result.sales_analytics.sales_by_date.map((day) => {
                            const totalHeightPct = Math.max(8, Math.round((day.revenue / maxDateRevenue) * 100));
                            const itemPct = day.revenue > 0 ? (day.item_sales / day.revenue) * 100 : 100;
                            const delPct = day.revenue > 0 ? (day.delivery_fees / day.revenue) * 100 : 0;
                            const isHovered = hoveredBarDate === day.date;

                            return (
                              <div
                                key={day.date}
                                onMouseEnter={() => setHoveredBarDate(day.date)}
                                onMouseLeave={() => setHoveredBarDate(null)}
                                className="relative z-10 flex flex-col items-center flex-1 max-w-28 h-full justify-end group cursor-pointer"
                              >
                                {/* Value label */}
                                <div className="mb-1.5 text-xs font-bold font-mono tabular-nums text-slate-900">
                                  {formatInr(day.revenue)}
                                </div>

                                {/* Hover Breakdown Tooltip */}
                                {isHovered && (
                                  <div className="absolute -top-4 left-1/2 -translate-x-1/2 z-20 bg-slate-900 text-white text-[11px] rounded-md px-2.5 py-1.5 whitespace-nowrap shadow-md pointer-events-none">
                                    <div className="font-semibold">{formatShortDay(day.date)}</div>
                                    <div className="font-mono tabular-nums">
                                      Items: {formatInr(day.item_sales)} · Del: {formatInr(day.delivery_fees)}
                                    </div>
                                  </div>
                                )}

                                {/* Stacked Bar */}
                                <div
                                  className="w-full max-w-16 rounded-t-md overflow-hidden flex flex-col justify-end transition-transform duration-150 group-hover:-translate-y-0.5"
                                  style={{ height: `${totalHeightPct}%` }}
                                >
                                  {delPct > 0 && (
                                    <div
                                      className="w-full bg-amber-500"
                                      style={{ height: `${delPct}%` }}
                                    />
                                  )}
                                  <div
                                    className="w-full bg-slate-900 group-hover:bg-slate-800"
                                    style={{ height: `${itemPct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* X-Axis Labels */}
                        <div className="flex items-center justify-around gap-6 px-2">
                          {result.sales_analytics.sales_by_date.map((day) => (
                            <div key={day.date} className="flex-1 max-w-28 text-center">
                              <div className="text-xs font-semibold text-slate-800">
                                {formatShortDay(day.date)}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {day.orders_count} {day.orders_count === 1 ? 'order' : 'orders'}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Chart 2: Total Sales by Product */}
                  <section className="lg:col-span-5 bg-white border border-zinc-200 rounded-xl p-6 flex flex-col justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Sales Breakdown by Item
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Gross item sales before repeat-customer discounts
                      </p>

                      <div className="mt-5 space-y-4">
                        {result.sales_analytics.sales_by_product.map((prod) => {
                          const sharePct = Math.round((prod.gross_sales / totalProductGross) * 100);
                          return (
                            <div key={prod.product} className="space-y-1.5">
                              <div className="flex items-baseline justify-between text-xs gap-2">
                                <span className="font-semibold text-slate-800 truncate">
                                  {prod.product}
                                  <span className="ml-1.5 font-normal text-slate-500 font-mono tabular-nums">
                                    ({prod.qty} {prod.unit})
                                  </span>
                                </span>
                                <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                                  {formatInr(prod.gross_sales)} · {sharePct}%
                                </span>
                              </div>
                              <div className="h-2.5 w-full bg-zinc-100 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-amber-600 rounded-full transition-all"
                                  style={{ width: `${sharePct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Order Outcome Summary Bar */}
                    <div className="mt-6 pt-4 border-t border-zinc-200">
                      <div className="text-xs font-medium text-slate-500 mb-2">
                        Order Batch Breakdown ({result.order_table.length} customer requests)
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div className="bg-emerald-50 text-emerald-900 rounded-md px-2.5 py-2">
                          <div className="font-mono font-bold text-sm tabular-nums">
                            {result.sales_analytics.status_counts.confirmed}
                          </div>
                          <div>Confirmed</div>
                        </div>
                        <div className="bg-amber-50 text-amber-900 rounded-md px-2.5 py-2">
                          <div className="font-mono font-bold text-sm tabular-nums">
                            {result.sales_analytics.status_counts.verify_24h +
                              (result.sales_analytics.status_counts.on_hold ?? 0) +
                              result.sales_analytics.status_counts.needs_info}
                          </div>
                          <div>Needs Check / Hold</div>
                        </div>
                        <div className="bg-red-50 text-red-900 rounded-md px-2.5 py-2">
                          <div className="font-mono font-bold text-sm tabular-nums">
                            {result.sales_analytics.status_counts.rejected}
                          </div>
                          <div>Rejected</div>
                        </div>
                        <div className="bg-zinc-100 text-slate-700 rounded-md px-2.5 py-2">
                          <div className="font-mono font-bold text-sm tabular-nums">
                            {result.sales_analytics.status_counts.cancelled}
                          </div>
                          <div>Cancelled</div>
                        </div>
                      </div>
                    </div>
                  </section>
                </div>

                {/* MASTER-DETAIL ORDER DETAILS EXPLORER */}
                <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                  <div className="p-5 border-b border-zinc-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Order Details Explorer
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Click any customer order on the left to inspect exact pricing math, 24h checks, and WhatsApp reply
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search customer or item..."
                          className="pl-9 pr-3 py-1.5 text-sm border border-zinc-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
                        />
                      </div>
                      <div className="flex items-center gap-1 p-1 bg-zinc-100 rounded-md">
                        {[
                          { id: 'all', label: 'All' },
                          { id: 'confirmed', label: 'Confirmed' },
                          { id: 'attention', label: 'Needs Check' },
                          { id: 'closed', label: 'Cancelled / Rejected' },
                        ].map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setStatusFilter(tab.id as typeof statusFilter)}
                            className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                              statusFilter === tab.id
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {filteredOrders.length === 0 ? (
                    <div className="p-10 text-center text-sm text-slate-500">
                      No matching orders. Try clearing your filter or add messages in Messages &amp; JSON.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12">
                      {/* Left Column: Clean Scannable Order List */}
                      <div className="lg:col-span-7 divide-y divide-zinc-200 border-b lg:border-b-0 lg:border-r border-zinc-200">
                        {filteredOrders.map(({ row, key }) => {
                          const isSelected = selectedOrder?.key === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setSelectedOrderKey(key)}
                              className={`w-full text-left p-4 transition-colors flex items-start justify-between gap-4 ${
                                isSelected ? 'bg-zinc-100/90' : 'hover:bg-zinc-50'
                              }`}
                            >
                              <div className="space-y-1.5 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-slate-900">
                                    {row.customer}
                                  </span>
                                  {row.is_repeat_customer && (
                                    <span className="text-xs text-slate-500">
                                      · Repeat (10% off)
                                    </span>
                                  )}
                                  <span className="text-xs text-slate-300">·</span>
                                  <StatusLabel status={row.status} />
                                </div>

                                <div className="text-sm text-slate-800 font-medium truncate">
                                  {row.items}
                                </div>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                                  <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                    {formatShortDay(row.raw_date)}
                                    {row.time_of_day ? ` · ${row.time_of_day}` : ' · Time missing'}
                                  </span>
                                  <span className="inline-flex items-center gap-1">
                                    {row.pickup_delivery.startsWith('Delivery') ? (
                                      <Truck className="w-3.5 h-3.5 text-slate-400" />
                                    ) : (
                                      <Store className="w-3.5 h-3.5 text-slate-400" />
                                    )}
                                    {row.pickup_delivery}
                                  </span>
                                </div>
                              </div>

                              <div className="text-right shrink-0">
                                <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                                  {formatInr(row.pricing.total)}
                                </div>
                                {row.pricing.due > 0 && row.pricing.paid > 0 && (
                                  <div className="text-[11px] font-mono tabular-nums text-amber-700 mt-0.5">
                                    Due {formatInr(row.pricing.due)}
                                  </div>
                                )}
                                {row.pricing.total === 0 && (
                                  <div className="text-[11px] text-slate-400 mt-0.5">No charge</div>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Right Column: Rich Order Detail Inspector */}
                      <div className="lg:col-span-5 p-6 bg-white">
                        {selectedOrder && (
                          <div className="space-y-5">
                            <div className="flex items-start justify-between gap-4 pb-4 border-b border-zinc-200">
                              <div>
                                <div className="flex items-center gap-2">
                                  <h3 className="text-lg font-bold text-slate-900">
                                    {selectedOrder.row.customer}
                                  </h3>
                                  {selectedOrder.row.is_repeat_customer && (
                                    <span className="text-xs font-medium text-emerald-700">
                                      · Repeat Customer
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1">
                                  <StatusLabel status={selectedOrder.row.status} />
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-xs text-slate-500">Order Total</div>
                                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                                  {formatInr(selectedOrder.row.pricing.total)}
                                </div>
                              </div>
                            </div>

                            {/* Schedule & Fulfillment Details */}
                            <div className="grid grid-cols-2 gap-4 text-xs">
                              <div className="space-y-1">
                                <div className="text-slate-500 flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5" />
                                  <span>Date &amp; Slot</span>
                                </div>
                                <div className="font-semibold text-slate-900 font-mono tabular-nums">
                                  {formatShortDay(selectedOrder.row.raw_date)}
                                  {selectedOrder.row.time_of_day
                                    ? ` at ${selectedOrder.row.time_of_day}`
                                    : ' (No time given)'}
                                </div>
                              </div>
                              <div className="space-y-1">
                                <div className="text-slate-500 flex items-center gap-1">
                                  <MapPin className="w-3.5 h-3.5" />
                                  <span>Fulfillment</span>
                                </div>
                                <div className="font-semibold text-slate-900">
                                  {selectedOrder.row.pickup_delivery}
                                </div>
                              </div>
                            </div>

                            {/* Alert if 24h verification, capacity conflict, inferred payment, or missing info */}
                            {(selectedOrder.row.confirm_24h_flag ||
                              selectedOrder.row.payment_inferred ||
                              selectedOrder.row.status_code === 'ON_HOLD' ||
                              selectedOrder.row.status_code === 'REJECTED' ||
                              selectedOrder.row.status_code === 'NEEDS_INFO') && (
                              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                                <span>{selectedOrder.row.notes}</span>
                              </div>
                            )}

                            {/* Itemized Bill Breakdown */}
                            <div className="space-y-2.5 pt-2 border-t border-zinc-200">
                              <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                                <Package className="w-3.5 h-3.5 text-slate-500" />
                                <span>Items &amp; Price Breakdown</span>
                              </div>

                              {selectedOrder.row.pricing.line_items.length === 0 ? (
                                <p className="text-xs text-slate-500">
                                  No billable items ({selectedOrder.row.status}).
                                </p>
                              ) : (
                                <div className="space-y-1.5 text-xs">
                                  {selectedOrder.row.pricing.line_items.map((line, i) => (
                                    <div key={i} className="font-mono text-slate-700">
                                      {line}
                                    </div>
                                  ))}
                                  <div className="pt-2 mt-2 border-t border-dashed border-zinc-200 space-y-1 font-mono tabular-nums">
                                    <div className="flex justify-between text-slate-600">
                                      <span>Item Subtotal</span>
                                      <span>{formatInr(selectedOrder.row.pricing.item_subtotal)}</span>
                                    </div>
                                    <div className="flex justify-between text-emerald-700">
                                      <span>Repeat Discount (10%)</span>
                                      <span>-{formatInr(selectedOrder.row.pricing.discount)}</span>
                                    </div>
                                    <div className="flex justify-between text-slate-600">
                                      <span>Delivery Fee</span>
                                      <span>{formatInr(selectedOrder.row.pricing.delivery_fee)}</span>
                                    </div>
                                    <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-zinc-200">
                                      <span>Total</span>
                                      <span>{formatInr(selectedOrder.row.pricing.total)}</span>
                                    </div>
                                    <div className="flex justify-between text-emerald-700">
                                      <span>Advance Paid</span>
                                      <span>-{formatInr(selectedOrder.row.pricing.paid)}</span>
                                    </div>
                                    <div className="flex justify-between font-bold text-amber-800">
                                      <span>Balance Due</span>
                                      <span>{formatInr(selectedOrder.row.pricing.due)}</span>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* Original Message & Ready Reply */}
                            <div className="space-y-2.5 pt-3 border-t border-zinc-200">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                                  <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                                  <span>Suggested WhatsApp Reply</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyText(`detail-${selectedOrder.key}`, selectedOrder.row.draft_reply)
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md"
                                >
                                  {copiedKey === `detail-${selectedOrder.key}` ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-700" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                              </div>
                              <p className="text-xs text-slate-800 bg-zinc-50 border border-zinc-200 rounded-lg p-3 leading-relaxed">
                                {selectedOrder.row.draft_reply}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Original WhatsApp: &ldquo;{selectedOrder.row.original_message}&rdquo;
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* BILLS & DUES TAB */}
            {activeTab === 'bills' && (
              <div className="space-y-6">
                <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                  <div className="p-5 border-b border-zinc-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">Bills &amp; Dues Ledger</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Click any customer row to inspect exact line-by-line math · Repeat discount applies to items only
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRunVerificationTests}
                      disabled={runningAction !== null}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-zinc-100 hover:bg-zinc-200 rounded-md whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      <span>
                        {runningAction === 'run-tests' ? 'Running Tests...' : 'Run Line-by-Line Bill Check'}
                      </span>
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-semibold text-slate-600">
                          <th className="py-2.5 px-4 w-8" aria-label="Expand" />
                          <th className="py-2.5 px-4">Customer</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Item Subtotal</th>
                          <th className="py-2.5 px-4 text-right">Discount</th>
                          <th className="py-2.5 px-4 text-right">Delivery Fee</th>
                          <th className="py-2.5 px-4 text-right">Total</th>
                          <th className="py-2.5 px-4 text-right">Paid</th>
                          <th className="py-2.5 px-4 text-right">Due</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 text-sm">
                        {result.bills_and_dues.map((b) => {
                          const isOpen = !!expandedBills[b.customer];
                          return (
                            <React.Fragment key={b.customer}>
                              <tr
                                onClick={() =>
                                  setExpandedBills((prev) => ({ ...prev, [b.customer]: !prev[b.customer] }))
                                }
                                className="hover:bg-zinc-50/80 cursor-pointer"
                              >
                                <td className="py-3 px-4 text-slate-400">
                                  {isOpen ? (
                                    <ChevronDown className="w-4 h-4" />
                                  ) : (
                                    <ChevronRight className="w-4 h-4" />
                                  )}
                                </td>
                                <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">
                                  {b.customer}
                                  {b.is_repeat_customer && (
                                    <span className="ml-2 text-xs font-normal text-slate-500">
                                      · Repeat (10% off)
                                    </span>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-xs whitespace-nowrap">
                                  <StatusLabel status={b.status} />
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums">
                                  {formatInr(b.item_subtotal)}
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                                  {b.discount > 0 ? `-${formatInr(b.discount)}` : 'Rs 0'}
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums">
                                  {formatInr(b.delivery_fee)}
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                                  {formatInr(b.total)}
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                                  {formatInr(b.paid)}
                                  {b.payment_inferred && (
                                    <div className="text-[11px] font-sans text-amber-700">Inferred — confirm</div>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-800">
                                  {formatInr(b.due)}
                                </td>
                              </tr>
                              {isOpen && (
                                <tr className="bg-zinc-50">
                                  <td colSpan={9} className="px-10 py-3 text-xs text-slate-700 space-y-1">
                                    {b.line_items.length === 0 ? (
                                      <div className="text-slate-500">No billable line items (Rs 0).</div>
                                    ) : (
                                      b.line_items.map((line, i) => (
                                        <div key={i} className="font-mono">
                                          + {line}
                                        </div>
                                      ))
                                    )}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-zinc-200 bg-zinc-50 font-semibold text-sm">
                          <td colSpan={6} className="py-3 px-4 text-right text-slate-700">
                            Summary Totals
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                            {formatInr(result.bill_totals.total_revenue)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                            {formatInr(result.bill_totals.total_paid)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-800">
                            {formatInr(result.bill_totals.total_due)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </section>

                {testOutput && (
                  <section className="bg-white border border-zinc-200 rounded-xl p-5">
                    <h3 className="text-sm font-semibold text-slate-900 mb-3">
                      Python Verification Output (baker_planner.py --test)
                    </h3>
                    <pre className="p-4 bg-slate-950 text-slate-100 rounded-md text-xs font-mono overflow-x-auto leading-relaxed">
                      {testOutput}
                    </pre>
                  </section>
                )}
              </div>
            )}

            {/* BAKING PLAN TAB */}
            {activeTab === 'baking' && (
              <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-zinc-200">
                  <h2 className="text-base font-semibold text-slate-900">Daily Baking Plan &amp; Capacity</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Computed from confirmed orders only (cancelled, rejected &amp; needs-info excluded) · Limit: 4.0 kg cake/day
                  </p>
                </div>

                <div className="divide-y divide-zinc-200">
                  {result.baking_plan.map((day) => {
                    const pct = Math.min(100, Math.round((day.total_cake_kg / day.capacity_limit_kg) * 100));
                    const isOver = day.capacity_flag === 'OVER';
                    return (
                      <div
                        key={day.date}
                        className="p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6"
                      >
                        <div className="space-y-1.5 min-w-56">
                          <div className="flex items-center gap-3">
                            <span className="text-base font-bold font-mono tabular-nums text-slate-900">
                              {formatShortDay(day.date)}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <StatusLabel status={day.capacity_flag} isOver={isOver} />
                          </div>
                          <div className="text-xs text-slate-600">
                            Confirmed: {day.orders.join(', ')}
                          </div>
                          {day.held_orders && day.held_orders.length > 0 && (
                            <div className="text-xs text-amber-700 font-medium">
                              On hold (capacity): {day.held_orders.join(', ')} · {day.potential_cake_kg} kg if accepted
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 flex-1 text-sm">
                          <div>
                            <div className="text-xs text-slate-500">Choc Truffle</div>
                            <div className="font-mono tabular-nums font-semibold">
                              {day.chocolate_truffle_kg} kg
                            </div>
                          </div>
                          <div>
                            <div className="text-xs text-slate-500">Red Velvet</div>
                            <div className="font-mono tabular-nums font-semibold">
                              {day.red_velvet_kg} kg
                            </div>
                          </div>
                          <div>
                            <div className="text-xs text-slate-500">Brownies</div>
                            <div className="font-mono tabular-nums font-semibold">{day.brownies} pcs</div>
                          </div>
                          <div>
                            <div className="text-xs text-slate-500">Cupcakes</div>
                            <div className="font-mono tabular-nums font-semibold">{day.cupcakes} pcs</div>
                          </div>
                          <div>
                            <div className="text-xs text-slate-500">Cookie Jars</div>
                            <div className="font-mono tabular-nums font-semibold">{day.cookie_jars} jars</div>
                          </div>
                        </div>

                        <div className="w-full lg:w-64 space-y-1.5">
                          <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                            <span className="font-semibold text-slate-800">
                              {day.total_cake_kg} / {day.capacity_limit_kg} kg
                            </span>
                            <span className={isOver ? 'text-red-700 font-semibold' : 'text-slate-500'}>
                              {day.remaining_kg >= 0
                                ? `${day.remaining_kg} kg left`
                                : `${Math.abs(day.remaining_kg)} kg over`}
                            </span>
                          </div>
                          <div className="h-2 bg-zinc-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all ${isOver ? 'bg-red-600' : 'bg-emerald-600'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* REPLIES TAB */}
            {activeTab === 'replies' && (
              <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-zinc-200">
                  <h2 className="text-base font-semibold text-slate-900">WhatsApp Reply Drafts</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Warm 1–2 line replies in Meera&apos;s voice covering confirmations, 24h checks, rejections, and questions
                  </p>
                </div>

                <div className="divide-y divide-zinc-200">
                  {result.replies.map((rep, idx) => (
                    <div
                      key={`${rep.customer}-${idx}`}
                      className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                    >
                      <div className="space-y-1.5 flex-1">
                        <div className="flex items-center gap-2 text-xs text-slate-500">
                          <span className="text-sm font-semibold text-slate-900">{rep.customer}</span>
                          <span aria-hidden="true">·</span>
                          <span>{rep.category}</span>
                        </div>
                        <p className="text-sm text-slate-800 leading-relaxed">{rep.draft_reply}</p>
                        {rep.original_message && (
                          <p className="text-xs text-slate-500">
                            Incoming: &ldquo;{rep.original_message}&rdquo;
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyText(`reply-${idx}`, rep.draft_reply)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-zinc-200 hover:bg-zinc-50 rounded-md whitespace-nowrap shrink-0 self-start"
                      >
                        {copiedKey === `reply-${idx}` ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy Reply</span>
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* MESSAGES.TXT & REVIEWABLE ORDERS.JSON TAB */}
            {activeTab === 'workspace' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">Step 1 Input: messages.txt</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Format: <span className="font-mono">YYYY-MM-DD HH:MM | Sender | Message</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleParseWithAi}
                        disabled={runningAction !== null}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-zinc-100 hover:bg-zinc-200 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{runningAction === 'parse-ai' ? 'AI Parsing...' : 'Parse with AI'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRunFromMessages()}
                        disabled={runningAction !== null}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Parse &amp; Rerun</span>
                      </button>
                    </div>
                  </div>

                  <textarea
                    value={messagesText}
                    onChange={(e) => setMessagesText(e.target.value)}
                    rows={14}
                    spellCheck={false}
                    className="w-full p-3 text-xs font-mono leading-relaxed bg-zinc-50 border border-zinc-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
                  />

                  <form onSubmit={handleAppendMessage} className="pt-3 border-t border-zinc-200 space-y-3">
                    <div className="text-xs font-semibold text-slate-700">Add New Incoming WhatsApp Message</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={newMsgTime}
                        onChange={(e) => setNewMsgTime(e.target.value)}
                        placeholder="2026-12-16 18:25"
                        className="px-3 py-1.5 text-xs font-mono border border-zinc-200 rounded-md"
                      />
                      <input
                        type="text"
                        value={newMsgSender}
                        onChange={(e) => setNewMsgSender(e.target.value)}
                        placeholder="Customer name"
                        className="px-3 py-1.5 text-xs border border-zinc-200 rounded-md sm:col-span-2"
                      />
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newMsgText}
                        onChange={(e) => setNewMsgText(e.target.value)}
                        placeholder="e.g. Paid 500 advance via UPI or 1 kg chocolate truffle cake for Sat 6pm pickup"
                        className="flex-1 px-3 py-1.5 text-xs border border-zinc-200 rounded-md"
                      />
                      <button
                        type="submit"
                        disabled={runningAction !== null || !newMsgSender.trim() || !newMsgText.trim()}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-md disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add &amp; Rerun</span>
                      </button>
                    </div>
                  </form>
                </section>

                <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Reviewable Intermediate: orders.json
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Edit parsed fields directly, then recalculate deterministically with Python
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRecalculateFromOrdersJson}
                      disabled={runningAction !== null}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Recalculate Python</span>
                    </button>
                  </div>

                  <textarea
                    value={ordersJsonDraft}
                    onChange={(e) => setOrdersJsonDraft(e.target.value)}
                    rows={18}
                    spellCheck={false}
                    className="w-full p-3 text-xs font-mono leading-relaxed bg-zinc-50 border border-zinc-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
                  />

                  {ordersPayload && (
                    <div className="text-xs text-slate-500 flex items-center justify-between">
                      <span>{ordersPayload.records.length} parsed message records</span>
                      <a
                        href="/api/download/orders.json"
                        className="text-slate-800 font-medium hover:underline"
                      >
                        Download orders.json
                      </a>
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
