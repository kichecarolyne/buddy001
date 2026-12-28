import { adminDb, authenticatedUser, cors, fail, json, paypalToken } from '../_shared/wallet.ts';
Deno.serve(async (req) => {
  const pre = cors(req); if (pre) return pre;
  if (req.method !== 'POST') return fail('POST required', 405);
  try {
    const user = await authenticatedUser(req);
    const { orderId, paypalOrderId } = await req.json();
    if (typeof orderId !== 'string' || typeof paypalOrderId !== 'string') throw new Error('Missing PayPal order details.');
    const db = adminDb();
    const { data: order, error } = await db.from('wallet_payment_orders').select('*').eq('id', orderId)
      .eq('user_id', user.id).eq('provider', 'paypal').maybeSingle();
    if (error) throw error;
    if (!order) throw new Error('PayPal order not found.');
    if (order.status === 'paid') return json({ ok: true, alreadyPaid: true });
    if (order.status !== 'pending' || order.provider_order_id !== paypalOrderId) throw new Error('This PayPal order is not valid or is no longer pending.');
    const { token, host } = await paypalToken();
    const response = await fetch(`${host}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': `capture-${order.id}` },
    });
    const data = await response.json();
    if (!response.ok || data.status !== 'COMPLETED') throw new Error(data.message || 'PayPal has not completed this payment.');
    const units = Array.isArray(data.purchase_units) ? data.purchase_units : [];
    const unit = units.length === 1 ? units[0] : null;
    const capture = unit?.payments?.captures?.[0];
    const paid = Number(capture?.amount?.value);
    // Bind the provider response to the exact Buddy order created server-side.
    // Never credit coins from a completed but unrelated PayPal order/capture.
    if (!unit || unit.custom_id !== order.id || unit.reference_id !== order.id ||
        capture?.amount?.currency_code !== 'USD' || !Number.isFinite(paid) ||
        Math.abs(paid - Number(order.cash_amount)) > 0.009 ||
        capture?.status !== 'COMPLETED' || !capture?.id) {
      throw new Error('PayPal capture order reference, amount, currency or status does not match this Buddy order.');
    }
    const { error: creditError } = await db.rpc('buddy_wallet_credit_payment', {
      p_order_id: order.id, p_provider_reference: String(capture.id), p_payload: data,
    });
    if (creditError) throw creditError;
    return json({ ok: true, message: 'PayPal payment verified and Buddy Coins credited.' });
  } catch (e) { return fail(e instanceof Error ? e.message : 'Unable to capture PayPal payment.'); }
});
