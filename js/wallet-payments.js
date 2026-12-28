/* Buddy wallet actions. All financial mutations are delegated to trusted Supabase Edge Functions/RPCs. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const status = (node, message, bad = false) => { if (!node) return; node.textContent = message; node.style.color = bad ? '#b42318' : ''; };
  const client = () => window.supabaseClient;
  const intField = (selector) => {
    const value = Number($(selector)?.value);
    if (!Number.isSafeInteger(value) || value < 1 || value > 1000000) throw new Error('Enter a whole number between 1 and 1,000,000.');
    return value;
  };
  async function invoke(name, body) {
    if (!client()) throw new Error('Wallet connection is not ready. Refresh and try again.');
    const { data, error } = await client().functions.invoke(name, { body });
    if (error) throw new Error(data?.error || error.message || 'Wallet request failed.');
    if (data?.error) throw new Error(data.error);
    return data;
  }
  function updateEstimates() {
    const buy = Math.max(0, Number($('#buyCoins')?.value) || 0);
    const transfer = Math.max(0, Number($('#transferCoins')?.value) || 0);
    const withdraw = Math.max(0, Number($('#withdrawCoins')?.value) || 0);
    if ($('#buyEstimate')) $('#buyEstimate').textContent = `${buy} BC = $${(buy / 100).toFixed(2)} base + $${(buy / 1000).toFixed(2)} fee = $${(buy * 0.011).toFixed(2)} total (PayPal). M-Pesa uses the configured KES equivalent.`;
    if ($('#transferEstimate')) { const fee = Math.ceil(transfer * 0.10); $('#transferEstimate').textContent = `10% transfer fee: ${fee} BC. You will be debited ${transfer + fee} BC; recipient receives ${transfer} BC.`; }
    if ($('#withdrawEstimate')) $('#withdrawEstimate').textContent = `${withdraw} BC = $${(withdraw / 100).toFixed(2)} gross value; 10% fee $${(withdraw / 1000).toFixed(2)}; estimated net payout $${(withdraw * 0.009).toFixed(2)} (or equivalent KES).`;
  }
  async function buyMpesa() {
    const target = $('#buyStatus');
    try {
      const coins = intField('#buyCoins'), phone = $('#mpesaPhone').value.trim();
      status(target, 'Requesting a secure M-Pesa prompt…'); $('#buyMpesa').disabled = true;
      const result = await invoke('wallet-mpesa-stk', { coins, phone });
      status(target, result.message || 'Check your phone and enter your M-Pesa PIN. Keep this page open; your balance updates after confirmation.');
    } catch (e) { status(target, e.message, true); }
    finally { $('#buyMpesa').disabled = false; }
  }
  async function buyPaypal() {
    const target = $('#buyStatus');
    try {
      const coins = intField('#buyCoins'); status(target, 'Creating a secure PayPal checkout…'); $('#buyPaypal').disabled = true;
      const result = await invoke('paypal-create-order', { coins });
      if (!result.approvalUrl) throw new Error('PayPal approval link was not returned.');
      window.location.assign(result.approvalUrl);
    } catch (e) { status(target, e.message, true); $('#buyPaypal').disabled = false; }
  }
  async function transfer() {
    const target = $('#transferStatus');
    try {
      const username = $('#transferRecipient').value.trim().replace(/^@/, '');
      if (!/^[a-z0-9_]{3,30}$/i.test(username)) throw new Error('Enter the recipient’s Buddy username (3–30 letters, numbers or underscores).');
      const coins = intField('#transferCoins');
      const key = crypto.randomUUID(); status(target, 'Processing secure transfer…'); $('#sendCoins').disabled = true;
      const { data, error } = await client().rpc('buddy_wallet_transfer_to_username', { p_username: username, p_coins: coins, p_note: $('#transferNote').value.trim(), p_idempotency_key: key });
      if (error) throw error;
      status(target, `Transfer completed. Reference: ${data}`); window.location.reload();
    } catch (e) { status(target, e.message || 'Transfer failed.', true); }
    finally { $('#sendCoins').disabled = false; }
  }
  async function withdraw() {
    const target = $('#withdrawStatus');
    try {
      const method = $('#withdrawMethod').value, coins = intField('#withdrawCoins');
      const body = method === 'mpesa' ? { method, coins, phone: $('#withdrawMpesaPhone').value.trim() } : { method, coins, paypalEmail: $('#withdrawPaypalEmail').value.trim() };
      status(target, 'Submitting withdrawal request…'); $('#requestWithdrawal').disabled = true;
      const result = await invoke('wallet-withdrawal-request', body);
      status(target, `${result.message} Request reference: ${result.withdrawalId}`); window.location.reload();
    } catch (e) { status(target, e.message, true); }
    finally { $('#requestWithdrawal').disabled = false; }
  }
  async function handlePaypalReturn() {
    const url = new URL(window.location.href);
    if (url.searchParams.get('paypal') === 'cancel') {
      status($('#buyStatus'), 'PayPal checkout was cancelled. No Buddy Coins were added.');
      url.searchParams.delete('paypal'); url.searchParams.delete('order_id'); url.searchParams.delete('token'); history.replaceState({}, '', url); return;
    }
    if (url.searchParams.get('paypal') !== 'return') return;
    const orderId = url.searchParams.get('order_id'), paypalOrderId = url.searchParams.get('token');
    if (!orderId || !paypalOrderId) { status($('#buyStatus'), 'PayPal returned without the required order details. Contact Buddy support before paying again.', true); return; }
    try {
      status($('#buyStatus'), 'Verifying PayPal payment securely…');
      const result = await invoke('paypal-capture-order', { orderId, paypalOrderId });
      status($('#buyStatus'), result.message || 'Payment verified. Your Buddy Coins have been credited.');
      url.searchParams.delete('paypal'); url.searchParams.delete('order_id'); url.searchParams.delete('token'); history.replaceState({}, '', url);
      window.setTimeout(() => window.location.reload(), 1600);
    } catch (e) { status($('#buyStatus'), `${e.message} Do not pay again until you check your wallet transaction history.`, true); }
  }
  document.addEventListener('DOMContentLoaded', () => {
    $('#buyCoins')?.addEventListener('input', updateEstimates);
    $('#transferCoins')?.addEventListener('input', updateEstimates);
    $('#withdrawCoins')?.addEventListener('input', updateEstimates);
    updateEstimates();
    $('#buyMpesa')?.addEventListener('click', buyMpesa);
    $('#buyPaypal')?.addEventListener('click', buyPaypal);
    $('#sendCoins')?.addEventListener('click', transfer);
    $('#requestWithdrawal')?.addEventListener('click', withdraw);
    $('#withdrawMethod')?.addEventListener('change', () => {
      const mpesa = $('#withdrawMethod').value === 'mpesa';
      $('#withdrawMpesaPhone').hidden = !mpesa; $('#withdrawMpesaLabel').hidden = !mpesa; $('#withdrawPaypalEmail').hidden = mpesa; $('#withdrawPaypalLabel').hidden = mpesa;
    });
    $('#withdrawMethod')?.dispatchEvent(new Event('change'));
    handlePaypalReturn();
  });
})();
