(() => {
  const client = window.supabaseClient;
  const form = document.getElementById('managedMemberSearch');
  const queryInput = document.getElementById('managedMemberQuery');
  const results = document.getElementById('managedMemberResults');
  const status = document.getElementById('managedMemberStatus');
  let role = null;
  const $ = (selector, root = document) => root.querySelector(selector);
  const showStatus = (message, isError = false) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.error = String(isError);
  };
  const makeText = (tag, value, className) => {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  };

  function renderMember(member) {
    const card = document.createElement('article');
    card.className = 'card admin-queue-card';
    card.dataset.memberId = member.user_id;
    const heading = document.createElement('div');
    heading.className = 'row between';
    heading.append(makeText('h2', member.full_name || 'Buddy member'));
    const profile = document.createElement('a');
    profile.className = 'btn-secondary';
    profile.href = `/profile.html?id=${encodeURIComponent(member.user_id)}`;
    profile.target = '_blank';
    profile.rel = 'noopener noreferrer';
    profile.textContent = 'View profile';
    heading.append(profile);
    card.append(
      heading,
      makeText('p', `${member.email || 'No email'}${member.username ? ` · @${member.username}` : ''}`, 'admin-queue-meta'),
      makeText('p', `Supabase Auth ID: ${member.user_id}`, 'admin-queue-meta'),
      makeText('p', `Account status: ${member.account_status}`, 'role-pill')
    );
    if (member.enforcement_reason) {
      card.append(makeText('p', `Most recent reason: ${member.enforcement_reason}`));
    }
    const actions = document.createElement('div');
    actions.className = 'admin-queue-actions';
    if (member.account_status === 'active') {
      addAction(actions, 'Suspend account', 'suspend', member.user_id);
      if (role === 'owner') addAction(actions, 'Ban account', 'ban', member.user_id);
    } else if (member.account_status === 'suspended') {
      addAction(actions, 'Restore account', 'restore', member.user_id);
      if (role === 'owner') addAction(actions, 'Ban account', 'ban', member.user_id);
    } else if (member.account_status === 'banned' && role === 'owner') {
      addAction(actions, 'Unban account', 'unban', member.user_id);
    }
    const history = document.createElement('button');
    history.type = 'button';
    history.className = 'btn-secondary';
    history.dataset.enforcementHistory = member.user_id;
    history.textContent = 'View enforcement history';
    actions.append(history);
    card.append(actions);
    const historyHost = document.createElement('ol');
    historyHost.className = 'admin-activity-list';
    historyHost.dataset.historyFor = member.user_id;
    historyHost.hidden = true;
    card.append(historyHost);
    return card;
  }

  function addAction(host, label, action, userId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = action === 'ban' ? 'btn danger' : 'btn-secondary';
    button.textContent = label;
    button.dataset.enforceAction = action;
    button.dataset.memberId = userId;
    host.append(button);
  }

  async function searchMembers(query) {
    if (query.length < 2 || query.length > 100) {
      showStatus('Enter between 2 and 100 characters to search.', true);
      return;
    }
    results.replaceChildren(makeText('p', 'Searching registered members…'));
    showStatus('');
    try {
      const { data, error } = await client.rpc('buddy_admin_search_managed_members', {
        p_query: query,
        p_limit: 25
      });
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Member search returned an invalid response.');
      results.replaceChildren(...data.map(renderMember));
      showStatus(data.length
        ? `${data.length} member${data.length === 1 ? '' : 's'} found.`
        : 'No registered members matched that search.');
    } catch (error) {
      results.replaceChildren();
      showStatus(`Could not search members: ${error.message}`, true);
    }
  }

  async function loadHistory(button) {
    const memberId = button.dataset.enforcementHistory;
    const historyHost = button.closest('[data-member-id]')?.querySelector('[data-history-for]');
    if (!historyHost) return;
    if (!historyHost.hidden) {
      historyHost.hidden = true;
      button.textContent = 'View enforcement history';
      return;
    }
    button.disabled = true;
    try {
      const { data, error } = await client.rpc('buddy_admin_member_enforcement_history', {
        p_user_id: memberId
      });
      if (error) throw error;
      historyHost.replaceChildren();
      if (!Array.isArray(data) || !data.length) {
        historyHost.append(makeText('li', 'No enforcement history recorded.'));
      } else {
        data.forEach(item => {
          const actor = item.actor_name || item.created_by || 'Unknown staff member';
          historyHost.append(makeText(
            'li',
            `${item.action.toUpperCase()} · ${item.reason} · by ${actor}${item.actor_email ? ` (${item.actor_email})` : ''} · ${new Date(item.created_at).toLocaleString()}`
          ));
        });
      }
      historyHost.hidden = false;
      button.textContent = 'Hide enforcement history';
    } catch (error) {
      showStatus(`Could not load enforcement history: ${error.message}`, true);
    } finally {
      button.disabled = false;
    }
  }

  async function enforce(button) {
    const action = button.dataset.enforceAction;
    const userId = button.dataset.memberId;
    const reason = window.prompt(`Reason for ${action}ing this member?`);
    if (reason === null) return;
    if (reason.trim().length < 2) {
      showStatus('Enter a reason of at least two characters.', true);
      return;
    }
    if ((action === 'ban' || action === 'unban')
      && !window.confirm(`${action === 'ban' ? 'Permanently ban' : 'Unban'} this account?`)) return;
    button.disabled = true;
    showStatus('Applying account action…');
    try {
      const { error } = await client.rpc('buddy_admin_enforce_member', {
        p_user_id: userId,
        p_action: action,
        p_reason: reason.trim()
      });
      if (error) throw error;
      showStatus(`Account ${action} action recorded.`);
      await searchMembers(queryInput.value.trim());
    } catch (error) {
      showStatus(`Could not ${action} account: ${error.message}`, true);
      button.disabled = false;
    }
  }

  async function init() {
    if (!client) {
      showStatus('Buddy could not connect to Supabase.', true);
      return;
    }
    try {
      const { data, error } = await client.rpc('buddy_my_admin_role');
      if (error) throw error;
      if (data !== 'owner' && data !== 'admin') {
        showStatus('Only Buddy Admins and the Owner can manage member accounts.', true);
        form.hidden = true;
        return;
      }
      role = data;
      form.addEventListener('submit', event => {
        event.preventDefault();
        searchMembers(queryInput.value.trim());
      });
      results.addEventListener('click', event => {
        const historyButton = event.target.closest('[data-enforcement-history]');
        if (historyButton) {
          loadHistory(historyButton);
          return;
        }
        const actionButton = event.target.closest('[data-enforce-action]');
        if (actionButton) enforce(actionButton);
      });
    } catch (error) {
      showStatus(`Could not verify member-management access: ${error.message}`, true);
      form.hidden = true;
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
