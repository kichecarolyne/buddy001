/* Buddy admin dashboard. All privileged operations are checked again in SQL RPCs. */
(() => {
  const client = window.supabaseClient;
  const $ = (id) => document.getElementById(id);
  const status = (message, bad = false) => {
    const el = $('adminStatus');
    if (el) { el.textContent = message; el.dataset.error = bad ? 'true' : 'false'; }
  };
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const editableRoles = ['admin', 'moderator', 'reviewer'];
  const makeCell = (row, value) => {
    const cell = document.createElement('td');
    cell.textContent = value;
    row.append(cell);
    return cell;
  };
  async function loadRoster() {
    const body = $('roleRows');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="6">Loading staff…</td></tr>';
    let data;
    try {
      const result = await client.rpc('buddy_admin_staff_roster');
      if (result.error) throw result.error;
      data = result.data;
    } catch (error) {
      body.innerHTML = '<tr><td colspan="6">Staff roster could not be loaded.</td></tr>';
      status(`Could not load the staff roster: ${error.message}`, true);
      return;
    }
    if (!Array.isArray(data)) {
      body.innerHTML = '<tr><td colspan="6">Staff roster returned an invalid response.</td></tr>';
      status('Could not read the staff roster response.', true);
      return;
    }
    body.innerHTML = data.length ? data.map(row => {
      const userId = escapeHtml(row.user_id);
      const assignedBy = row.created_by
        ? `${escapeHtml(row.assigned_by_name || 'Unknown staff member')}${row.assigned_by_email ? ` · ${escapeHtml(row.assigned_by_email)}` : ''} · ${escapeHtml(row.created_by)}`
        : escapeHtml(row.assigned_by_name || 'Assignment metadata unavailable');
      const actions = row.role === 'owner'
        ? 'Protected owner'
        : `<select data-role-select aria-label="Change role for ${userId}">${editableRoles.map(role => `<option value="${role}"${row.role === role ? ' selected' : ''}>${role}</option>`).join('')}</select> <button class="btn-secondary" data-update-role="${userId}" type="button">Update</button> <button class="btn-secondary" data-remove-role="${userId}" type="button">Remove role</button>`;
      return `<tr><td>${escapeHtml(row.member_name || 'Buddy member')}<br><small>${escapeHtml(row.member_email || '')}</small></td><td><code>${userId}</code></td><td><span class="role-pill">${escapeHtml(row.role)}</span></td><td>${escapeHtml(row.created_at ? new Date(row.created_at).toLocaleString() : 'Unknown')}</td><td>${assignedBy}</td><td>${actions}</td></tr>`;
    }).join('') : '<tr><td colspan="6">No staff roles found.</td></tr>';
  }
  async function searchMembers(query) {
    const results = $('memberSearchResults');
    if (!results) return;
    results.replaceChildren();
    const statusMessage = document.createElement('p');
    statusMessage.textContent = 'Searching registered members…';
    results.append(statusMessage);
    try {
      const { data, error } = await client.rpc('buddy_admin_search_members', {
        p_query: query,
        p_limit: 25
      });
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Member search returned an invalid response.');
      if (!data.length) {
        statusMessage.textContent = 'No registered members matched that search.';
        return;
      }
      const table = document.createElement('table');
      table.className = 'role-table';
      const head = document.createElement('thead');
      const headerRow = document.createElement('tr');
      ['Member', 'Supabase Auth UUID', 'Current role', 'Assign or change role'].forEach(label => {
        const cell = document.createElement('th');
        cell.textContent = label;
        headerRow.append(cell);
      });
      head.append(headerRow);
      const body = document.createElement('tbody');
      data.forEach(member => {
        const row = document.createElement('tr');
        const identity = document.createElement('td');
        identity.textContent = `${member.full_name || 'Buddy member'}${member.email ? ` · ${member.email}` : ''}${member.username ? ` · @${member.username}` : ''}`;
        row.append(identity);
        const idCell = document.createElement('td');
        const id = document.createElement('code');
        id.textContent = member.user_id;
        idCell.append(id);
        row.append(idCell);
        makeCell(row, member.staff_role || 'Member');

        const actionCell = document.createElement('td');
        if (member.staff_role === 'owner') {
          actionCell.textContent = 'Protected owner';
        } else {
          const select = document.createElement('select');
          select.setAttribute('aria-label', `Staff role for ${member.full_name || member.user_id}`);
          editableRoles.forEach(role => {
            const option = document.createElement('option');
            option.value = role;
            option.textContent = role.charAt(0).toUpperCase() + role.slice(1);
            option.selected = member.staff_role === role || (!member.staff_role && role === 'admin');
            select.append(option);
          });
          const assign = document.createElement('button');
          assign.type = 'button';
          assign.className = 'btn-secondary';
          assign.textContent = member.staff_role ? 'Change role' : 'Assign role';
          assign.addEventListener('click', async () => {
            assign.disabled = true;
            if (await saveRole(member.user_id, select.value)) await searchMembers(query);
            assign.disabled = false;
          });
          actionCell.append(select, document.createTextNode(' '), assign);
        }
        row.append(actionCell);
        body.append(row);
      });
      table.append(head, body);
      results.replaceChildren(table);
      status(`${data.length} matching registered member${data.length === 1 ? '' : 's'}.`);
    } catch (error) {
      status(`Could not search registered members: ${error.message}`, true);
      results.replaceChildren();
    }
  }
  async function saveRole(userId, newRole) {
    status('Saving role…');
    try {
      const { error } = await client.rpc('buddy_admin_set_role', { target_user_id: userId, new_role: newRole });
      if (error) throw error;
      status('Staff role assigned or updated.');
      await loadRoster();
      return true;
    } catch (error) {
      status(`Could not save the staff role: ${error.message}`, true);
      return false;
    }
  }
  async function loadDashboardStats(role) {
    const stat = name => document.querySelector(`[data-admin-stat="${name}"]`);
    const dashboardStatus = $('adminDashboardStatus');
    const loadCount = async (name, query) => {
      const el = stat(name);
      if (!el) return;
      try {
        const { count, error } = await query;
        if (error) throw error;
        el.textContent = String(count ?? 0);
      } catch (error) {
        el.textContent = 'Unavailable';
        el.dataset.error = 'true';
        if (dashboardStatus) {
          dashboardStatus.textContent = `Could not load ${name}: ${error.message}`;
          dashboardStatus.dataset.error = 'true';
        }
      }
    };
    const counts = [
      loadCount('members', client.from('profiles').select('id', {count: 'exact', head: true})),
      loadCount('challenges', client.from('challenges').select('id', {count: 'exact', head: true}).eq('status', 'active')),
      loadCount('communities', client.from('communities').select('id', {count: 'exact', head: true})),
      loadCount('drafts', client.from('challenges').select('id', {count: 'exact', head: true}).eq('status', 'draft'))
    ];
    if (role === 'owner') {
      counts.push(loadCount('submissions', client.from('challenge_submissions')
        .select('id', {count: 'exact', head: true}).eq('review_status', 'pending')));
    }
    if (role === 'owner') {
      counts.push(loadCount('paidPayments', client.from('wallet_payment_orders').select('id', {count:'exact', head:true}).eq('status','paid')));
      counts.push(loadCount('pendingWithdrawals', client.from('wallet_withdrawal_requests').select('id', {count:'exact', head:true}).in('status',['requested','approved','processing'])));
      counts.push(loadCount('openReports', client.from('content_reports').select('id', {count:'exact', head:true}).in('status',['open','reviewing','escalated'])));
    }
    await Promise.all(counts);
    await loadRecentActivity(role, dashboardStatus);
  }
  async function loadRecentActivity(role, dashboardStatus) {
    const list = $('adminRecentActivity');
    if (!list) return;
    list.replaceChildren();
    const isOwner = role === 'owner';
    const { data, error } = isOwner
      ? await client.from('admin_audit_log')
        .select('action,target_table,target_id,metadata,created_at')
        .order('created_at', {ascending: false})
        .limit(8)
      : await client.from('posts')
        .select('content,created_at')
        .order('created_at', {ascending: false})
        .limit(8);
    if (error) {
      list.textContent = 'Recent activity could not be loaded.';
      if (dashboardStatus) {
        dashboardStatus.textContent = `Could not load recent activity: ${error.message}`;
        dashboardStatus.dataset.error = 'true';
      }
      return;
    }
    if (!data?.length) {
      const item = document.createElement('li');
      item.textContent = 'No recent activity yet.';
      list.append(item);
      return;
    }
    data.forEach(row => {
      const item = document.createElement('li');
      const date = row.created_at ? new Date(row.created_at).toLocaleString() : '';
      const roleChange = row.target_table === 'user_roles' && row.metadata
        ? ` · role ${row.metadata.role_before || 'none'} → ${row.metadata.role_after || 'none'}`
        : '';
      item.textContent = isOwner
        ? `${row.action} ${row.target_table}${row.target_id ? ` · ${row.target_id}` : ''}${roleChange} · ${date}`
        : `${row.content || 'New media post'} · ${date}`;
      list.append(item);
    });
  }
  async function init() {
    if (!client) return;
    const { data: role, error } = await client.rpc('buddy_my_admin_role');
    if (error) { status('Could not verify your role. Apply the admin SQL scripts and refresh.', true); return; }
    if (role !== 'owner') {
      const section = $('staffManagement');
      if (section) section.hidden = true;
    } else {
      const section = $('staffManagement');
      if (section) section.hidden = false;
      await loadRoster();
      $('memberSearchForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const query = $('memberSearchQuery').value.trim();
        if (query.length < 2) { status('Enter at least two characters to search registered members.', true); return; }
        await searchMembers(query);
      });
      $('roleRows')?.addEventListener('click', async event => {
        const updateButton = event.target.closest('[data-update-role]');
        if (updateButton) {
          const select = updateButton.closest('td').querySelector('[data-role-select]');
          if (select) await saveRole(updateButton.dataset.updateRole, select.value);
          return;
        }
        const removeButton = event.target.closest('[data-remove-role]');
        if (!removeButton || !confirm('Remove this member’s Buddy staff role?')) return;
        status('Removing role…');
        try {
          const { error: removeError } = await client.rpc('buddy_admin_remove_role', { target_user_id: removeButton.dataset.removeRole });
          if (removeError) throw removeError;
          status('Staff role removed.');
          await loadRoster();
        } catch (error) {
          status(`Could not remove the staff role: ${error.message}`, true);
        }
      });
    }
    document.querySelectorAll('[data-role-panel]').forEach(el => { el.hidden = !(el.dataset.rolePanel || '').split(',').includes(role); });
    const roleLabel = $('currentRole'); if (roleLabel) roleLabel.textContent = role;
    await loadDashboardStats(role);
  }
  document.addEventListener('DOMContentLoaded', init);
})();
