import { adminDb, authenticatedUser, cors, env, fail, json, asInt, paypalToken, roundMoney } from '../_shared/wallet.ts';
Deno.serve(async (req) => {
  const pre = cors(req); if (pre) return pre;
  if (req.method !== 'POST') return fail('POST required', 405);
  try {
    const user = await authenticatedUser(req);
    const { coins } = await req.json();
    const count = asInt(coins);
    const rate = Number(env('BUDDY_USD_PER_COIN'));
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('BUDDY_USD_PER_COIN must be a positive configured value.');
    const baseAmount = roundMoney(count * rate);
    const feeAmount = roundMoney(baseAmount * 0.10);
    const amount = roundMoney(baseAmount + feeAmount);
    if (amount < 0.01 || amount > 10000) throw new Error('PayPal payment must be between USD 0.01 and USD 10,000.');
    const db = adminDb();
    const { data: order, error } = await db.from('wallet_payment_orders').insert({
      user_id: user.id, provider: 'paypal', currency: 'USD', cash_amount: amount, base_cash_amount: baseAmount, fee_cash_amount: feeAmount, coins: count,
      idempotency_key: crypto.randomUUID(), status: 'pending',
    }).select('id').single();
    if (error) throw error;
    const { token, host } = await paypalToken();
    const base = env('BUDDY_PUBLIC_SITE_URL').replace(/\/$/, '');
    const response = await fetch(`${host}/v2/checkout/orders`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': order.id },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{ reference_id: order.id, custom_id: order.id, description: `${count} Buddy Coins (includes 10% transaction fee)`, amount: { currency_code: 'USD', value: amount.toFixed(2) } }],
        application_context: {
          brand_name: 'Buddy', user_action: 'PAY_NOW',
          return_url: `${base}/wallet/wallet.html?paypal=return&order_id=${order.id}`,
          cancel_url: `${base}/wallet/wallet.html?paypal=cancel&order_id=${order.id}`,
        },
      }),
    });
    const data = await response.json();
    if (!response.ok || !data.id) {
      await db.from('wallet_payment_orders').update({ status: 'failed', provider_payload: data }).eq('id', order.id);
      throw new Error(data.message || 'PayPal could not create the order.');
    }
    await db.from('wallet_payment_orders').update({ provider_order_id: data.id, provider_payload: data, updated_at: new Date().toISOString() }).eq('id', order.id);
    const approve = (data.links ?? []).find((x: { rel: string; href: string }) => x.rel === 'approve')?.href;
    if (!approve) throw new Error('PayPal did not return an approval link.');
    return json({ ok: true, orderId: order.id, approvalUrl: approve });
  } catch (e) { return fail(e instanceof Error ? e.message : 'Unable to start PayPal checkout.'); }
});
