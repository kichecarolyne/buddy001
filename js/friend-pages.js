(() => {
  const kind = document.body.dataset.friendPage;
  if (!kind) return;
  const db = () => window.supabaseClient;
  const list = document.querySelector('#friendPageList');
  const status = document.querySelector('#friendPageStatus');
  const setStatus = (message, bad = false) => { status.textContent = message; status.classList.toggle('error', bad); };
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const profileUrl = id => `/profile.html?id=${encodeURIComponent(id)}`;
  async function init() {
    try {
      const { data: auth, error: authError } = await db().auth.getUser();
      if (authError) throw authError;
      if (!auth.user) { location.href = '/login.html?next=' + encodeURIComponent(location.pathname); return; }
      const me = auth.user.id;
      setStatus('Loading…');
      if (kind === 'requests') {
        const [incoming, outgoing] = await Promise.all([
          db().from('follows').select('follower_id,created_at').eq('following_id', me).eq('status', 'pending').order('created_at', { ascending: false }),
          db().from('follows').select('following_id,created_at').eq('follower_id', me).eq('status', 'pending').order('created_at', { ascending: false })
        ]);
        if (incoming.error) throw incoming.error;
        if (outgoing.error) throw outgoing.error;
        const rows = [...(incoming.data || []).map(r => ({ id: r.follower_id, incoming: true })), ...(outgoing.data || []).map(r => ({ id: r.following_id, incoming: false }))];
        const ids = [...new Set(rows.map(r => r.id))];
        const { data: profiles, error } = ids.length ? await db().from('profiles').select('id,full_name,username,avatar_url').in('id', ids) : { data: [], error: null };
        if (error) throw error;
        const byId = new Map((profiles || []).map(p => [p.id, p]));
        list.replaceChildren();
        rows.forEach(row => {
          const p = byId.get(row.id); if (!p) return;
          const card = el('article', null, 'member-result');
          const link = el('a', `${p.full_name || 'Buddy member'}${p.username ? ` · @${p.username}` : ''}`); link.href = profileUrl(p.id);
          const actions = el('div', null, 'row');
          if (row.incoming) {
            const accept = el('button', 'Accept', 'btn'); accept.type = 'button';
            accept.addEventListener('click', () => updateRequest(accept, row.id, 'active'));
            const decline = el('button', 'Decline', 'btn secondary'); decline.type = 'button';
            decline.addEventListener('click', () => updateRequest(decline, row.id, null));
            actions.append(accept, decline);
          } else {
            const cancel = el('button', 'Cancel request', 'btn secondary'); cancel.type = 'button';
            cancel.addEventListener('click', () => updateRequest(cancel, row.id, null, true)); actions.append(cancel);
          }
          card.append(link, actions); list.append(card);
        });
        setStatus(rows.length ? `${rows.length} pending request${rows.length === 1 ? '' : 's'}.` : 'No pending follow requests.');
      } else if (kind === 'suggestions') {
        const [mine, incoming] = await Promise.all([
          db().from('follows').select('following_id').eq('follower_id', me),
          db().from('follows').select('follower_id').eq('following_id', me)
        ]);
        if (mine.error) throw mine.error; if (incoming.error) throw incoming.error;
        const excluded = new Set([me, ...(mine.data || []).map(r => r.following_id), ...(incoming.data || []).map(r => r.follower_id)]);
        let q = db().from('profiles').select('id,full_name,username,bio,is_private').neq('id', me).order('created_at', { ascending: false }).limit(40);
        const { data, error } = await q; if (error) throw error;
        const candidates = (data || []).filter(p => !excluded.has(p.id)).slice(0, 20);
        list.replaceChildren();
        candidates.forEach(p => {
          const card = el('article', null, 'member-result');
          const link = el('a', `${p.full_name || 'Buddy member'}${p.username ? ` · @${p.username}` : ''}`); link.href = profileUrl(p.id);
          const follow = el('button', p.is_private ? 'Request to follow' : 'Follow', 'btn'); follow.type = 'button';
          follow.addEventListener('click', async () => { follow.disabled = true; try { const { error: e } = await db().from('follows').insert({ follower_id: me, following_id: p.id, status: p.is_private ? 'pending' : 'active' }); if (e) throw e; card.remove(); setStatus('Follow updated.'); } catch (e) { setStatus(e.message || 'Could not follow this member.', true); follow.disabled = false; } });
          card.append(link, follow); list.append(card);
        });
        setStatus(candidates.length ? `${candidates.length} suggested members.` : 'No new suggestions right now. Explore members to find more people.');
      }
    } catch (e) { setStatus(e.message || 'Could not load this page.', true); }
  }
  async function updateRequest(button, targetId, newStatus, remove = false) {
    button.disabled = true;
    try {
      const me = (await db().auth.getUser()).data.user.id;
      let query = db().from('follows');
      const result = remove || newStatus === null
        ? await query.delete().eq('follower_id', kind === 'requests' && button.textContent === 'Cancel request' ? me : targetId).eq('following_id', kind === 'requests' && button.textContent === 'Cancel request' ? targetId : me)
        : await query.update({ status: newStatus }).eq('follower_id', targetId).eq('following_id', me).eq('status', 'pending');
      if (result.error) throw result.error;
      await init();
    } catch (e) { setStatus(e.message || 'Could not update request.', true); button.disabled = false; }
  }
  document.addEventListener('DOMContentLoaded', init);
})();
