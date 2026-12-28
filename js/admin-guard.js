/* Buddy admin page gate. Database authorization remains the source of truth. */
(async function () {
  const client = window.supabaseClient;
  const deny = (message) => {
    document.body.innerHTML = `<main class="container" style="padding:40px 16px"><section class="card"><h1>Administration access required</h1><p>${message}</p><a class="btn" href="/index.html">Return to Buddy</a></section></main>`;
  };
  if (!client) { deny('Buddy could not connect to Supabase. Refresh and try again.'); return; }
  try {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) {
      location.href = '/login.html?next=' + encodeURIComponent(location.pathname + location.search);
      return;
    }
    const { data: allowed, error } = await client.rpc('buddy_has_admin_access');
    if (error) throw error;
    if (allowed !== true) { deny('Your account does not have an assigned Buddy staff role. Contact the platform owner if you believe this is a mistake.'); return; }
    const { data: role, error: roleError } = await client.rpc('buddy_my_admin_role');
    if (roleError) throw roleError;
    const allowedRoles = (document.body.dataset.adminRoles || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    if (allowedRoles.length && !allowedRoles.includes(role)) {
      deny('Your Buddy staff role does not have access to this administration area.');
      return;
    }
    document.documentElement.dataset.buddyRole = role || 'staff';
    document.querySelectorAll('[data-admin-role]').forEach(el => { el.textContent = role || 'Staff'; });
    document.body.classList.add('buddy-admin-authorized');
  } catch (err) {
    console.error('Buddy admin authorization failed:', err);
    deny('Could not verify your staff role. Confirm that database/admin-roles.sql has been applied, then refresh.');
  }
})();
