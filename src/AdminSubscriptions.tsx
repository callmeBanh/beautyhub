import { useEffect, useState, type JSX } from "react";
import { client, rpc } from "./api";
import { Alert, Loading } from "./ui";
import { useApp } from "./context";
import { errorText, labels } from "./domain";

type SubscriptionRecord = { provider_id: string; current_period_end: string | null };
type SubscriptionOrder = {
  id: string;
  provider_id: string;
  payos_order_code: number;
  amount: number;
  status: "PENDING" | "PAID" | "EXPIRED" | "CANCELLED";
  expires_at: string;
  paid_at: string | null;
  created_at: string;
};

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const statusLabels: Record<SubscriptionOrder["status"], string> = {
  PENDING: "Chờ thanh toán",
  PAID: "Đã thanh toán",
  EXPIRED: "Hết hạn",
  CANCELLED: "Đã hủy",
};

export function AdminSubscriptions(props: {
  providers: { id: string; name: string; status: string }[];
}): JSX.Element {
  const { toast } = useApp();
  const [subs, setSubs] = useState<Record<string, string | null>>({});
  const [orders, setOrders] = useState<SubscriptionOrder[]>([]);
  const [daysMap, setDaysMap] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadSubscriptions() {
    const [subscriptionResult, orderResult] = await Promise.all([
      client().from("creator_subscriptions").select("provider_id,current_period_end"),
      client()
        .from("subscription_orders")
        .select("id,provider_id,payos_order_code,amount,status,expires_at,paid_at,created_at")
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
    if (subscriptionResult.error) throw subscriptionResult.error;
    if (orderResult.error) throw orderResult.error;
    const map: Record<string, string | null> = {};
    for (const row of (subscriptionResult.data || []) as SubscriptionRecord[]) {
      map[row.provider_id] = row.current_period_end;
    }
    setSubs(map);
    setOrders((orderResult.data || []) as SubscriptionOrder[]);
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadSubscriptions()
      .catch((err: unknown) => {
        if (active) setError(errorText(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleExtend(providerId: string, name: string) {
    const raw = Number(daysMap[providerId] ?? "30");
    const days = Math.max(1, Math.min(365, Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 30));
    if (!window.confirm(`Gia hạn ${days} ngày cho ${name}?`)) return;
    setBusyId(providerId);
    setError("");
    try {
      await rpc("admin_extend_subscription", { p_provider_id: providerId, p_days: days });
      await loadSubscriptions();
      toast(`Đã gia hạn ${days} ngày.`);
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  }

  const now = Date.now();
  const sorted = [...props.providers].sort((a, b) => {
    const msA = subs[a.id] ? Date.parse(subs[a.id]!) : NaN;
    const msB = subs[b.id] ? Date.parse(subs[b.id]!) : NaN;
    const activeA = Number.isFinite(msA) && msA > now;
    const activeB = Number.isFinite(msB) && msB > now;
    if (activeA !== activeB) return activeA ? -1 : 1;
    return a.name.localeCompare(b.name, "vi");
  });
  const providerNames = new Map(props.providers.map((provider) => [provider.id, provider.name]));
  const money = new Intl.NumberFormat("vi-VN");

  return (
    <>
      <section className="panel table-wrap" tabIndex={0} role="region" aria-label="Danh sách gói Creator">
        {error && <Alert>{error}</Alert>}
        {loading && Object.keys(subs).length === 0 ? (
          <Loading />
        ) : props.providers.length === 0 ? (
          <p className="muted">Chưa có creator nào.</p>
        ) : (
          <table>
            <thead><tr><th scope="col">Creator</th><th scope="col">Trạng thái</th><th scope="col">Hạn dùng</th><th scope="col">Gia hạn thủ công</th></tr></thead>
            <tbody>
              {sorted.map((p) => {
                const end = subs[p.id];
                const ms = end ? Date.parse(end) : NaN;
                const hasPeriod = Number.isFinite(ms);
                const isActive = hasPeriod && ms > now;
                const statusText = hasPeriod ? (isActive ? "Đang hoạt động" : "Hết hạn") : "Free";
                const statusClass = isActive ? "approved" : hasPeriod ? "rejected" : "draft";
                return (
                  <tr key={p.id}>
                    <th scope="row"><strong>{p.name}</strong><div className="muted">{labels[p.status] || p.status}</div></th>
                    <td><span className={`badge status-${statusClass}`}>{statusText}</span></td>
                    <td>{hasPeriod ? formatDate(end) : "—"}</td>
                    <td><div className="inline-actions"><input type="number" min={1} max={365} value={daysMap[p.id] ?? "30"} onChange={(e) => setDaysMap((prev) => ({ ...prev, [p.id]: e.target.value }))} aria-label={`Số ngày gia hạn cho ${p.name}`} disabled={busyId === p.id} /><button type="button" className="btn small" disabled={busyId === p.id} onClick={() => void handleExtend(p.id, p.name)}>Gia hạn</button></div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <section className="panel table-wrap" tabIndex={0} role="region" aria-label="Lịch sử đơn Subscription">
        <h2>Lịch sử đơn Subscription</h2>
        <p className="muted">Đơn chờ thanh toán và lịch sử tối đa 500 đơn gần nhất.</p>
        {loading && orders.length === 0 ? <Loading /> : orders.length === 0 ? <p className="muted">Chưa có đơn subscription.</p> : (
          <table>
            <thead><tr><th scope="col">Creator</th><th scope="col">Mã đơn</th><th scope="col">Số tiền</th><th scope="col">Trạng thái</th><th scope="col">Tạo lúc</th><th scope="col">Hạn thanh toán</th><th scope="col">Đã thanh toán</th></tr></thead>
            <tbody>{orders.map((order) => {
              const badge = order.status === "PAID" ? "approved" : order.status === "PENDING" ? "draft" : "rejected";
              return <tr key={order.id}><th scope="row">{providerNames.get(order.provider_id) || order.provider_id}</th><td><code>{order.payos_order_code}</code></td><td>{money.format(order.amount)}đ</td><td><span className={`badge status-${badge}`}>{statusLabels[order.status]}</span></td><td>{formatDate(order.created_at)}</td><td>{formatDate(order.expires_at)}</td><td>{order.paid_at ? formatDate(order.paid_at) : "—"}</td></tr>;
            })}</tbody>
          </table>
        )}
      </section>
    </>
  );
}