(() => {
  window.BuddyContentReporting = {
    async report(contentType, targetId) {
      const client = window.supabaseClient;
      if (!client) throw new Error('Buddy could not connect to Supabase.');
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (!data.session) {
        location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search)}`;
        return false;
      }
      const reason = window.prompt('Briefly describe why this Buddy content should be reviewed.');
      if (reason === null) return false;
      if (reason.trim().length < 2) throw new Error('Enter a reason of at least two characters.');
      if (reason.trim().length > 1000) throw new Error('Report reasons cannot exceed 1000 characters.');
      const { error } = await client.rpc('buddy_report_content', {
        p_content_type: contentType,
        p_target_id: targetId,
        p_reason: reason.trim(),
        p_details: null
      });
      if (error) throw error;
      return true;
    }
  };
})();
