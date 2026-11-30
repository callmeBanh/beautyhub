import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createPayOSWebhookSignature,
  timingSafeHexEqual,
} from "../_shared/payos.ts";

const maxBodyBytes = 64 * 1024;

type WebhookBody = {
  code?: unknown;
  desc?: unknown;
  success?: unknown;
  data?: Record<string, unknown>;
  signature?: unknown;
};

async function readLimitedBody(
  request: Request,
  onLength: (length: number) => void,
): Promise<WebhookBody> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    onLength(size);
    if (size > maxBodyBytes) {
      await reader.cancel();
      throw new Error("Body too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as WebhookBody;
}

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function logRejection(
  step: string,
  bodyLength: number,
  body?: WebhookBody,
) {
  const bodyFields =
    body && typeof body === "object" && !Array.isArray(body)
      ? Object.keys(body)
      : [];
  const dataFields =
    body?.data &&
    typeof body.data === "object" &&
    !Array.isArray(body.data)
      ? Object.keys(body.data)
      : [];
  console.warn(
    JSON.stringify({
      event: "payos_webhook_rejected",
      step,
      bodyLength,
      fieldNames: { body: bodyFields, data: dataFields },
    }),
  );
}

function errorDetails(error: unknown) {
  if (error && typeof error === "object") {
    const value = error as { message?: unknown; code?: unknown };
    return {
      message: typeof value.message === "string" ? value.message : String(error),
      code: typeof value.code === "string" || typeof value.code === "number"
        ? value.code
        : null,
    };
  }
  return { message: String(error), code: null };
}

Deno.serve(async (request) => {
  let step = "request_validation";
  let bodyLength = Number(request.headers.get("content-length") || 0);
  let body: WebhookBody | undefined;
  try {
    if (request.method !== "POST") {
      logRejection("unsupported_method", bodyLength);
      return reply(405, { error: "Method not allowed." });
    }
    if (bodyLength > maxBodyBytes) {
      logRejection("body_too_large", bodyLength);
      return reply(413, { error: "Request too large." });
    }

    step = "body_parse";
    body = await readLimitedBody(request, (length) => {
      bodyLength = length;
    });

    step = "configuration";
    const checksumKey = Deno.env.get("PAYOS_CHECKSUM_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!checksumKey || !supabaseUrl || !serviceKey) {
      logRejection("missing_secret", bodyLength, body);
      return reply(503, { error: "Webhook is not configured." });
    }

    if (
      !body.data ||
      typeof body.data !== "object" ||
      Array.isArray(body.data) ||
      typeof body.signature !== "string"
    ) {
      logRejection("bad_fields", bodyLength, body);
      return reply(400, { error: "Invalid webhook fields." });
    }

    step = "signature_verification";
    const expected = await createPayOSWebhookSignature(body.data, checksumKey);
    if (!timingSafeHexEqual(body.signature, expected)) {
      logRejection("signature_mismatch", bodyLength, body);
      return reply(401, { error: "Invalid signature." });
    }
    if (
      typeof body.data.orderCode !== "number" ||
      !Number.isSafeInteger(body.data.orderCode) ||
      typeof body.data.amount !== "number" ||
      !Number.isSafeInteger(body.data.amount) ||
      body.data.amount < 0 ||
      typeof body.data.reference !== "string" ||
      body.data.reference.length < 1 ||
      body.data.reference.length > 160
    ) {
      logRejection("bad_fields", bodyLength, body);
      return reply(400, { error: "Invalid webhook fields." });
    }

    step = "supabase_client";
    const service = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const success = body.success === true && body.data.code === "00";

    step = "activate_subscription_rpc";
    const { data: subscription, error: subscriptionError } = await service.rpc(
      "activate_subscription",
      {
        p_order_code: body.data.orderCode,
        p_amount: body.data.amount,
        p_success: success,
      },
    );
    if (subscriptionError) {
      console.error(JSON.stringify({
        event: "payos_webhook_error",
        step,
        message: subscriptionError.message,
        code: subscriptionError.code ?? null,
      }));
      return reply(500, { error: "Could not record subscription payment." });
    }
    if (subscription?.result !== "UNKNOWN_ORDER") {
      return reply(200, { code: "00", desc: "success" });
    }

    step = "process_payos_payment_rpc";
    const { error } = await service.rpc("process_payos_payment", {
      p_event_id: `${body.data.orderCode}:${body.data.reference}`,
      p_order_code: body.data.orderCode,
      p_amount: body.data.amount,
      p_payload: {
        code: body.data.code ?? null,
        reference: body.data.reference,
        paymentLinkId: body.data.paymentLinkId ?? null,
        transactionDateTime: body.data.transactionDateTime ?? null,
      },
      p_success: success,
    });
    if (error) {
      console.error(JSON.stringify({
        event: "payos_webhook_error",
        step,
        message: error.message,
        code: error.code ?? null,
      }));
      return reply(500, { error: "Could not record payment event." });
    }
    return reply(200, { code: "00", desc: "success" });
  } catch (error) {
    const details = errorDetails(error);
    console.error(JSON.stringify({
      event: "payos_webhook_error",
      step,
      message: details.message,
      code: details.code,
    }));
    if (step === "body_parse") {
      logRejection("invalid_body", bodyLength);
      return reply(400, { error: "Invalid webhook body." });
    }
    return reply(500, { error: "Could not verify or record webhook." });
  }
});