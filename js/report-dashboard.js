(() => {
  const client = window.supabaseClient;
  const queue = document.getElementById('reportQueue');
  const status = document.getElementById('moderationStatus');
  const activity = document.getElementById('moderationActivity');
  const filter = document.getElementById('reportStatusFilter');
  const typeFilter = document.getElementById('reportContentTypeFilter');
  let role = null;
  const showStatus = (message, isError = false) => {
    status.textContent = message;
    status.dataset.error = String(isError);
  };
  const text = (tag, value, className) => {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  };
  const labels = {
    post: 'Post',
    post_comment: 'Post comment',
    discussion: 'Community contribution',
    discussion_comment: 'Community comment',
    challenge_comment: 'Challenge comment'
  };

  function appendMedia(card, report) {
    if (!report.media_url) return;
    try {
      const mediaUrl = new URL(report.media_url, location.origin);
      if (!['http:', 'https:'].includes(mediaUrl.protocol)) return;
      if (report.media_type === 'video') {
        const video = document.createElement('video');
        video.controls = true;
        video.preload = 'metadata';
        video.src = mediaUrl.href;
        card.append(video);
      } else if (report.media_type === 'image') {
        const image = document.createElement('img');
        image.alt = 'Reported Buddy photo';
        image.loading = 'lazy';
        image.src = mediaUrl.href;
        card.append(image);
      }
    } catch {
      card.append(text('p', 'The reported media URL is invalid.'));
    }
  }

  function renderReport(report) {
    const card = document.createElement('article');
    card.className = 'card admin-queue-card';
    card.dataset.reportId = report.report_id;
    card.dataset.contentType = report.content_type;
    card.dataset.targetId = report.target_id;
    const reasonNode = text('p', `Reason: ${report.report_reason}`);
    reasonNode.dataset.reportReason = '';
    card.append(...[
      text('h3', `${labels[report.content_type] || report.content_type} · ${report.report_status.toUpperCase()}`),
      text('p', `Report #${report.report_id} · Received ${new Date(report.created_at).toLocaleString()}`, 'admin-queue-meta'),
      text('p', `Reported by ${report.reporter_id}`, 'admin-queue-meta'),
      text('p', `Content author ${report.target_author_id || 'unavailable'} · ID ${report.target_id}`, 'admin-queue-meta'),
      reasonNode,
      report.report_details ? text('p', `Details: ${report.report_details}`) : null,
      text('blockquote', report.target_text || 'The reported content is no longer available.')
    ].filter(Boolean));
    appendMedia(card, report);
    if (report.moderation_reason) {
      card.append(text('p', `Current moderation reason: ${report.moderation_reason}`, 'admin-queue-meta'));
    }
    const actions = document.createElement('div');
    actions.className = 'admin-queue-actions';
    if (report.target_is_hidden) {
      addModerationButton(actions, 'Restore content', 'restore');
    } else if (report.target_author_id) {
      addModerationButton(actions, 'Hide content', 'hide');
    }
    if (report.report_status !== 'resolved' && report.report_status !== 'dismissed') {
      const resolution = document.createElement('textarea');
      resolution.className = 'admin-review-feedback';
      resolution.maxLength = 2000;
      resolution.dataset.reportResolution = '';
      resolution.placeholder = 'Resolution or escalation reason (required to resolve, dismiss, or escalate).';
      card.append(resolution);
      const select = document.createElement('select');
      select.dataset.reportStatus = '';
      [
        ['reviewing', 'Mark reviewing'],
        ['escalated', 'Escalate'],
        ['resolved', 'Resolve']
      ].forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        option.selected = report.report_status === value;
        select.append(option);
      });
      if (role !== 'moderator') {
        const option = document.createElement('option');
        option.value = 'dismissed';
        option.textContent = 'Dismiss';
        select.append(option);
      }
      const update = document.createElement('button');
      update.type = 'button';
      update.className = 'btn';
      update.textContent = 'Save report update';
      update.dataset.updateReport = '';
      actions.append(select, update);
      card.append(resolution);
    } else if (report.resolution) {
      card.append(text('p', `Resolution: ${report.resolution}`));
    }
    card.append(actions);
    return card;
  }

  function addModerationButton(host, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = action === 'hide' ? 'btn danger' : 'btn-secondary';
    button.textContent = label;
    button.dataset.moderateContent = action;
    host.append(button);
  }

  async function loadReports() {
    queue.replaceChildren(text('p', 'Loading reported content…'));
    try {
      const { data, error } = await client.rpc('buddy_admin_report_queue', {
        p_status: filter.value,
        p_limit: 100,
        p_content_type: typeFilter.value
      });
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('The report queue returned an invalid response.');
      queue.replaceChildren(...data.map(renderReport));
      if (!data.length) queue.append(text('p', 'No reports match this status.'));
      showStatus(`${data.length} report${data.length === 1 ? '' : 's'} loaded.`);
    } catch (error) {
      queue.replaceChildren(text('p', 'The report queue could not be loaded.'));
      showStatus(`Could not load reported content: ${error.message}`, true);
    }
  }

  async function loadActivity() {
    activity.replaceChildren(text('li', 'Loading recent moderation activity…'));
    const { data, error } = await client.from('content_moderation_history')
      .select('action,content_type,target_id,reason,created_at')
      .order('created_at', {ascending: false})
      .limit(10);
    if (error) {
      activity.replaceChildren(text('li', `Moderation activity unavailable: ${error.message}`));
      return;
    }
    if (!data?.length) {
      activity.replaceChildren(text('li', 'No moderation actions recorded yet.'));
      return;
    }
    activity.replaceChildren(...data.map(item => text(
      'li',
      `${item.action.replace('_', ' ')} · ${labels[item.content_type] || item.content_type} ${item.target_id} · ${item.reason} · ${new Date(item.created_at).toLocaleString()}`
    )));
  }

  async function updateReport(button) {
    const card = button.closest('[data-report-id]');
    const resolution = card.querySelector('[data-report-resolution]').value.trim();
    const newStatus = card.querySelector('[data-report-status]').value;
    button.disabled = true;
    showStatus('Saving report update…');
    try {
      const { error } = await client.rpc('buddy_admin_review_content_report', {
        p_report_id: Number(card.dataset.reportId),
        p_status: newStatus,
        p_resolution: resolution || null
      });
      if (error) throw error;
      showStatus(`Report ${newStatus}.`);
      await Promise.all([loadReports(), loadActivity()]);
    } catch (error) {
      showStatus(`Could not update report: ${error.message}`, true);
      button.disabled = false;
    }
  }

  async function moderateContent(button) {
    const card = button.closest('[data-report-id]');
    const action = button.dataset.moderateContent;
    let reason = card.querySelector('[data-report-resolution]')?.value.trim();
    if (action === 'restore') {
      reason = window.prompt('Why is this content being restored?');
      if (reason === null) return;
    }
    if (!reason) reason = card.querySelector('[data-report-reason]')?.textContent.replace(/^Reason: /, '') || 'Content policy violation';
    button.disabled = true;
    showStatus(`${action === 'hide' ? 'Hiding' : 'Restoring'} content…`);
    try {
      const { error } = await client.rpc('buddy_admin_moderate_content', {
        p_content_type: card.dataset.contentType,
        p_target_id: card.dataset.targetId,
        p_action: action,
        p_reason: reason,
        p_report_id: Number(card.dataset.reportId)
      });
      if (error) throw error;
      showStatus(`Content ${action === 'hide' ? 'hidden' : 'restored'}; its report history was retained.`);
      await Promise.all([loadReports(), loadActivity()]);
    } catch (error) {
      showStatus(`Could not ${action} content: ${error.message}`, true);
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
      if (!['owner', 'admin', 'moderator'].includes(data)) {
        showStatus('Your Buddy staff role cannot access content moderation.', true);
        return;
      }
      role = data;
      filter.addEventListener('change', loadReports);
      typeFilter.addEventListener('change', loadReports);
      document.getElementById('refreshReports').addEventListener('click', loadReports);
      queue.addEventListener('click', event => {
        const update = event.target.closest('[data-update-report]');
        if (update) {
          updateReport(update);
          return;
        }
        const action = event.target.closest('[data-moderate-content]');
        if (action) moderateContent(action);
      });
      await Promise.all([loadReports(), loadActivity()]);
    } catch (error) {
      showStatus(`Could not verify moderation access: ${error.message}`, true);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
