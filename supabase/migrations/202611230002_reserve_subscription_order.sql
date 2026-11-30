CREATE OR REPLACE FUNCTION public.reserve_subscription_order(
  p_provider_id uuid,
  p_expires_at timestamptz
) RETURNS SETOF public.subscription_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  provider public.providers;
  order_row public.subscription_orders;
  next_order_code bigint;
BEGIN
  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'Subscription order expiration must be in the future.';
  END IF;

  SELECT * INTO provider
  FROM public.providers
  WHERE id = p_provider_id
  FOR UPDATE;

  IF provider.id IS NULL OR provider.status = 'SUSPENDED' THEN
    RAISE EXCEPTION 'Provider is not eligible for a subscription.';
  END IF;

  LOCK TABLE public.subscription_orders IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO order_row
  FROM public.subscription_orders
  WHERE provider_id = p_provider_id
    AND status = 'PENDING'
    AND expires_at > now()
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF order_row.id IS NOT NULL THEN
    RETURN NEXT order_row;
    RETURN;
  END IF;

  UPDATE public.subscription_orders
  SET status = 'EXPIRED'
  WHERE provider_id = p_provider_id
    AND status = 'PENDING'
    AND expires_at <= now();

  SELECT coalesce(max(payos_order_code), 0) + 1
  INTO next_order_code
  FROM public.subscription_orders;

  IF next_order_code <= 0 OR next_order_code >= 9007199254740991 THEN
    RAISE EXCEPTION 'Could not allocate a safe payOS order code.';
  END IF;

  INSERT INTO public.subscription_orders(
    provider_id, payos_order_code, amount, status, expires_at
  )
  VALUES (
    p_provider_id, next_order_code, 99000, 'PENDING', p_expires_at
  )
  RETURNING * INTO order_row;

  RETURN NEXT order_row;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_subscription_order(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_subscription_order(uuid, timestamptz)
  TO service_role;

NOTIFY pgrst, 'reload schema';
