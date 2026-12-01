import { useEffect, useState, type JSX } from "react";
import { client } from "./api";
import { Alert, Loading } from "./ui";
import { errorText } from "./domain";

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

const statusLabels: Record<SubscriptionOrder["status"], string> = {
  PENDING: "Chờ thanh toán",
  PAID: "Đã thanh toán",
  EXPIRED: "Hết hạn",
  CANCELLED: "Đã hủy",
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

export function AdminSubscriptionOrders(props: {
  providers: { id: string; name: string }[];
}): JSX.Element {
  const [orders, setOrders] = useState<SubscriptionOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function loadOrders() {
      try {
        const { data, error: queryError } = await client()
          .from("subscription_orders")
          .select("id,provider_id,payos_order_code,amount,status,expires_at,paid_at,created_at")
          .order("created_at", { ascending: false })
          .limit(500);
        if (!active) return;
        if (queryError) setError(errorText(queryError));
        else setOrders((data || []) as SubscriptionOrder[]);
      } catch (err: unknown) {
        if (active) setError(errorText(err));
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadOrders();
    return () => {
      active = false;
    };
  }, []);

  const providerNames = new Map(props.providers.map((provider) => [provider.id, provider.name]));
  const money = new Intl.NumberFormat("vi-VN");

  return (
    <section className="panel table-wrap" tabIndex={0} role="region" aria-label="Lịch sử thanh toán subscription">
      <h2>Lịch sử thanh toán Subscription</h2>
      <p className="muted">Đơn chờ thanh toán và tối đa 500 đơn gần nhất.</p>
      {error && <Alert>{error}</Alert>}
      {loading ? <Loading /> : orders.length === 0 ? <p className="muted">Chưa có đơn subscription.</p> : (
        <table>
          <thead>
            <tr><th scope="col">Creator thanh toán</th><th scope="col">Mã đơn</th><th scope="col">Số tiền</th><th scope="col">Trạng thái</th><th scope="col">Tạo lúc</th><th scope="col">Hạn thanh toán</th><th scope="col">Đã thanh toán</th></tr>
          </thead>
          <tbody>
            {orders.map((order) => {
              const badge = order.status === "PAID" ? "approved" : order.status === "PENDING" ? "draft" : "rejected";
              const creator = providerNames.get(order.provider_id);
              return (
                <tr key={order.id}>
                  <th scope="row">{creator || "Creator không xác định"}<div className="muted"><code>{order.provider_id}</code></div></th>
                  <td><code>{order.payos_order_code}</code></td>
                  <td>{money.format(order.amount)}đ</td>
                  <td><span className={`badge status-${badge}`}>{statusLabels[order.status]}</span></td>
                  <td>{formatDate(order.created_at)}</td>
                  <td>{formatDate(order.expires_at)}</td>
                  <td>{order.paid_at ? formatDate(order.paid_at) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
