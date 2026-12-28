/* Owner-only, read-only challenge prize escrow oversight. Settlement remains in guarded SQL RPCs. */
(() => {
  const db = window.supabaseClient;
  const $ = (selector) => document.querySelector(selector);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let rows = [];
  const status = (message, error = false) => {
    const node = $('#rewardStatus');
    if (node) { node.textContent = message; node.dataset.error = error ? 'true' : 'false'; }
  };
  async function load() {
    if (!db) return status('Supabase is unavailable.', true);
    status('Loading escrow records…');
    try {
      const { data: escrow, error } = await db.from('challenge_reward_escrows')
        .select('challenge_id,funded_by,amount,status,created_at,settled_at,settlement_reference,settlement_note')
        .order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      rows = escrow || [];
      const ids = [...new Set(rows.map(row => row.challenge_id))];
      let challengeMap = new Map();
      if (ids.length) {
        const { data: challenges, error: challengeError } = await db.from('challenges')
          .select('id,title').in('id', ids);
        if (challengeError) throw challengeError;
        challengeMap = new Map((challenges || []).map(row => [row.id, row.title]));
      }
      rows = rows.map(row => ({ ...row, title: challengeMap.get(row.challenge_id) || 'Challenge record unavailable' }));
      $('#rewardCount').textContent = String(rows.length);
      $('#rewardFunded').textContent = rows.filter(r => r.status === 'funded').reduce((sum, r) => sum + Number(r.amount || 0), 0).toLocaleString();
      $('#rewardReleased').textContent = rows.filter(r => r.status === 'released').reduce((sum, r) => sum + Number(r.amount || 0), 0).toLocaleString();
      $('#rewardRefunded').textContent = rows.filter(r => r.status === 'refunded').reduce((sum, r) => sum + Number(r.amount || 0), 0).toLocaleString();
      render();
      status(`Loaded ${rows.length} escrow record(s). Maximum 500 most recent records.`);
    } catch (error) {
      status(`Could not load reward escrow: ${error.message}. Confirm the escrow migration and owner read policy are applied.`, true);
      $('#rewardRows').innerHTML = '<tr><td colspan="6">Reward records are unavailable.</td></tr>';
    }
  }
  function render() {
    const query = ($('#rewardSearch')?.value || '').trim().toLowerCase();
    const visible = rows.filter(row => `${row.title} ${row.status} ${row.funded_by}`.toLowerCase().includes(query));
    $('#rewardRows').innerHTML = visible.map(row => `<tr>
      <td>${esc(row.title)}<br><small>${esc(row.challenge_id)}</small></td>
      <td><code>${esc(row.funded_by)}</code></td><td>${Number(row.amount || 0).toLocaleString()} BC</td>
      <td><span class="role-pill">${esc(row.status)}</span></td>
      <td>${row.created_at ? esc(new Date(row.created_at).toLocaleString()) : '—'}</td>
      <td>${row.settled_at ? esc(new Date(row.settled_at).toLocaleString()) : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="6">No matching escrow records.</td></tr>';
  }
  document.addEventListener('DOMContentLoaded', () => {
    $('#rewardRefresh')?.addEventListener('click', load);
    $('#rewardSearch')?.addEventListener('input', render);
    load();
  });
})();
