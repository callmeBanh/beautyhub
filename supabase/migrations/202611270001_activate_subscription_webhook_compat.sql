CREATE OR REPLACE FUNCTION public.activate_subscription(
  p_order_code bigint,
  p_amount integer,
  p_success boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  ord public.subscription_orders;
BEGIN
  SELECT * INTO ord
  FROM public.subscription_orders
  WHERE payos_order_code = p_order_code
  FOR UPDATE;

  IF ord.id IS NULL THEN
    RETURN jsonb_build_object('result', 'UNKNOWN_ORDER');
  END IF;

  IF ord.status = 'PAID' THEN
    RETURN jsonb_build_object('result', 'ALREADY_PAID');
  END IF;

  IF NOT coalesce(p_success, false) THEN
    RETURN jsonb_build_object('result', 'PAYMENT_FAILED');
  END IF;

  IF p_amount IS NULL OR p_amount <> ord.amount THEN
    RETURN jsonb_build_object('result', 'INVALID_AMOUNT');
  END IF;

  UPDATE public.subscription_orders
  SET status = 'PAID',
      paid_at = now()
  WHERE id = ord.id;

  UPDATE public.providers
  SET plan = 'creator',
      expires_at = greatest(now(), coalesce(expires_at, now())) + interval '30 days'
  WHERE id = ord.provider_id;

  INSERT INTO public.audit_log(actor_id, action, target_id, detail)
  VALUES (NULL, 'SUBSCRIPTION_ACTIVATED', ord.provider_id, 'payOS subscription credited.');

  RETURN jsonb_build_object(
    'result', 'ACTIVATED',
    'expires_at', (
      SELECT expires_at
      FROM public.providers
      WHERE id = ord.provider_id
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.activate_subscription(bigint, integer, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_subscription(bigint, integer, boolean)
  TO service_role;

NOTIFY pgrst, 'reload schema';