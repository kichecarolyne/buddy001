(() => {
  const form = document.querySelector('#accountSettingsForm');
  if (!form) return;
  const status = document.querySelector('#settingsStatus');
  const setStatus = (message, bad = false) => { status.textContent = message; status.classList.toggle('error', bad); };
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const { data, error } = await window.supabaseClient.auth.getUser();
      if (error) throw error;
      if (!data.user) { location.href = '/login.html?next=' + encodeURIComponent('/settings.html'); return; }
      document.querySelector('#settingsEmail').value = data.user.email || '';
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]'); button.disabled = true;
        try {
          const email = document.querySelector('#settingsEmail').value.trim();
          const password = document.querySelector('#settingsPassword').value;
          const confirm = document.querySelector('#settingsPasswordConfirm').value;
          const updates = {};
          if (email && email !== data.user.email) updates.email = email;
          if (password) {
            if (password.length < 8) throw new Error('Password must contain at least 8 characters.');
            if (password !== confirm) throw new Error('The new passwords do not match.');
            updates.password = password;
          }
          if (!Object.keys(updates).length) throw new Error('Make a change before saving.');
          const { error: updateError } = await window.supabaseClient.auth.updateUser(updates);
          if (updateError) throw updateError;
          document.querySelector('#settingsPassword').value = '';
          document.querySelector('#settingsPasswordConfirm').value = '';
          setStatus(updates.email ? 'Account updated. Check your inbox if Supabase requires email confirmation.' : 'Password updated successfully.');
        } catch (e) { setStatus(e.message || 'Could not update account.', true); }
        finally { button.disabled = false; }
      });
    } catch (e) { setStatus(e.message || 'Could not load account settings.', true); }
  });
})();
