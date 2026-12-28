(() => {
  const client = () => window.supabaseClient;
  const host = document.querySelector('#blockedMembersList');
  const status = document.querySelector('#blockedMembersStatus');
  const setStatus = (message, bad = false) => {
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('error', bad);
  };
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  async function load() {
    try {
      if (!client()) throw new Error('Supabase is not configured.');
      const { data: auth, error: authError } = await client().auth.getUser();
      if (authError) throw authError;
      if (!auth.user) { location.href = '/login.html?next=' + encodeURIComponent(location.pathname); return; }
      setStatus('Loading blocked members…');
      const { data: blocks, error } = await client().from('user_blocks')
        .select('blocked_id,created_at').eq('blocker_id', auth.user.id).order('created_at', { ascending: false });
      if (error) throw error;
      const ids = (blocks || []).map(row => row.blocked_id);
      host.replaceChildren();
      if (!ids.length) { setStatus('You have not blocked any members.'); return; }
      const { data: profiles, error: profileError } = await client().from('profiles')
        .select('id,full_name,username,avatar_url').in('id', ids);
      if (profileError) throw profileError;
      const byId = new Map((profiles || []).map(p => [p.id, p]));
      ids.forEach(id => {
        const p = byId.get(id);
        const card = node('article', null, 'member-result');
        const name = node('div');
        name.append(node('strong', p?.full_name || 'Buddy member'), node('small', p?.username ? '@' + p.username : ''));
        const button = node('button', 'Unblock', 'btn secondary');
        button.type = 'button';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            const { error: deleteError } = await client().from('user_blocks').delete()
              .eq('blocker_id', auth.user.id).eq('blocked_id', id);
            if (deleteError) throw deleteError;
            card.remove();
            setStatus(host.children.length ? 'Blocked-member list updated.' : 'You have not blocked any members.');
          } catch (err) { setStatus(err.message || 'Could not unblock this member.', true); button.disabled = false; }
        });
        card.append(name, button); host.append(card);
      });
      setStatus(`${ids.length} blocked member${ids.length === 1 ? '' : 's'}.`);
    } catch (err) { setStatus(err.message || 'Could not load blocked members.', true); }
  }
  document.addEventListener('DOMContentLoaded', load);
})();
