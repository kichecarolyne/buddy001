(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const status = (msg, bad = false) => { const el = $('#walletAdminStatus'); if (el) { el.textContent = msg; el.style.color = bad ? '#b42318' : ''; } };
  async function load() {
    try {
      const { data, error } = await window.supabaseClient.from('wallet_withdrawal_requests')
        .select('id,user_id,coins,payout_method,payout_destination,payout_currency,payout_amount,gross_cash_amount,fee_cash_amount,status,created_at,provider_reference,admin_note')
        .order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      const rows = data || [];
      $('#withdrawalRows').innerHTML = rows.map(r => `<article class="card" data-withdrawal="${esc(r.id)}" style="margin-bottom:12px">
        <strong>${esc(r.coins)} Buddy Coins → net payout ${esc(r.payout_currency)} ${Number(r.payout_amount).toFixed(2)}</strong>
        <p>Gross value: ${esc(r.payout_currency)} ${Number(r.gross_cash_amount || r.payout_amount).toFixed(2)} · 10% fee: ${esc(r.payout_currency)} ${Number(r.fee_cash_amount || 0).toFixed(2)}</p><p>Member UUID: <code>${esc(r.user_id)}</code></p><p>Method: ${esc(r.payout_method.toUpperCase())} · Destination: <strong>${esc(r.payout_destination)}</strong></p>
        <p>Status: <b>${esc(r.status)}</b> · Requested: ${new Date(r.created_at).toLocaleString()}</p>
        <label>Provider transaction/reference <input data-ref type="text" maxlength="180" value="${esc(r.provider_reference || '')}" placeholder="Safaricom receipt / PayPal payout ID"></label>
        <label>Admin note <input data-note type="text" maxlength="500" value="${esc(r.admin_note || '')}" placeholder="Optional internal note"></label>
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          ${r.status === 'requested' ? '<button class="btn secondary" data-action="approved">Approve</button>' : ''}
          ${['requested','approved'].includes(r.status) ? '<button class="btn secondary" data-action="processing">Mark processing</button>' : ''}
          ${!['paid','rejected'].includes(r.status) ? '<button class="btn" data-action="paid">Mark paid</button><button class="btn secondary" data-action="rejected">Reject & refund coins</button>' : ''}
        </div></article>`).join('') || '<p class="muted">No withdrawal requests found.</p>';
      status(`${rows.length} withdrawal request(s) loaded.`);
    } catch (e) { status(e.message || 'Could not load withdrawal requests.', true); }
  }
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]'); if (!button) return;
    const card = button.closest('[data-withdrawal]'); if (!card) return;
    const action = button.dataset.action;
    if (action === 'paid' && !confirm('Confirm that the payout has actually been sent and the provider confirmed it?')) return;
    if (action === 'rejected' && !confirm('Reject this request and return the reserved Buddy Coins to the member?')) return;
    button.disabled = true;
    try {
      const { error } = await window.supabaseClient.rpc('buddy_wallet_resolve_withdrawal', {
        p_withdrawal_id: card.dataset.withdrawal, p_status: action,
        p_provider_reference: card.querySelector('[data-ref]').value.trim() || null,
        p_admin_note: card.querySelector('[data-note]').value.trim() || null,
      });
      if (error) throw error;
      status(`Withdrawal updated: ${action}.`); await load();
    } catch (e) { status(e.message || 'Could not update withdrawal.', true); button.disabled = false; }
  });
  document.addEventListener('DOMContentLoaded', load);
})();
