import { adminDb, authenticatedUser, cors, env, fail, json, asInt, phone254, roundMoney } from '../_shared/wallet.ts';
Deno.serve(async (req) => {
  const pre = cors(req); if (pre) return pre;
  if (req.method !== 'POST') return fail('POST required', 405);
  try {
    const user = await authenticatedUser(req);
    const body = await req.json();
    const coins = asInt(body.coins);
    const method = String(body.method);
    let destination = '', currency = '', grossCashAmount = 0;
    if (method === 'mpesa') {
      destination = phone254(body.phone); currency = 'KES';
      const rate = Number(env('BUDDY_KES_PER_COIN'));
      if (!Number.isFinite(rate) || rate <= 0) throw new Error('BUDDY_KES_PER_COIN is not configured.');
      grossCashAmount = Math.round(coins * rate); // KES payouts are whole shillings
    } else if (method === 'paypal') {
      destination = String(body.paypalEmail ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination) || destination.length > 180) throw new Error('Enter a valid PayPal email address.');
      currency = 'USD';
      const rate = Number(env('BUDDY_USD_PER_COIN'));
      if (!Number.isFinite(rate) || rate <= 0) throw new Error('BUDDY_USD_PER_COIN is not configured.');
      grossCashAmount = roundMoney(coins * rate); // Preserve USD cents for PayPal payouts
    } else throw new Error('Choose M-Pesa or PayPal.');
    const feeCashAmount = roundMoney(grossCashAmount * 0.10);
    const netCashAmount = roundMoney(grossCashAmount - feeCashAmount);
    if (netCashAmount <= 0) throw new Error('Withdrawal amount is too small after the 10% fee.');
    const minimum = Number(Deno.env.get('BUDDY_MIN_WITHDRAWAL_COINS') ?? '100');
    if (coins < minimum) throw new Error(`Minimum withdrawal is ${minimum} Buddy Coins.`);
    const db = adminDb();
    const { data, error } = await db.rpc('buddy_wallet_request_withdrawal', {
      p_user_id: user.id, p_coins: coins, p_method: method, p_destination: destination,
      p_currency: currency, p_cash_amount: grossCashAmount, p_fee_cash_amount: feeCashAmount,
    });
    if (error) throw error;
    return json({ ok: true, withdrawalId: data, message: `Withdrawal request received. Gross value: ${currency} ${grossCashAmount.toFixed(2)}; 10% fee: ${currency} ${feeCashAmount.toFixed(2)}; net payout: ${currency} ${netCashAmount.toFixed(2)}. Coins are reserved while Buddy reviews your request.` });
  } catch (e) { return fail(e instanceof Error ? e.message : 'Unable to submit withdrawal request.'); }
});
