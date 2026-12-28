(() => {
  const client = window.supabaseClient;
  const queue = document.getElementById('reviewQueue');
  const activity = document.getElementById('reviewActivity');
  const status = document.getElementById('reviewStatus');
  const pendingStat = document.querySelector('[data-review-stat="pending"]');
  let currentUserId = null;

  const showStatus = (message, bad = false) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.error = bad ? 'true' : 'false';
  };
  const makeText = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  async function showEvidence(button) {
    const card = button.closest('[data-review-card]');
    const path = card?.dataset.storagePath;
    const host = card?.querySelector('.admin-review-evidence');
    if (!path || !host) return;
    button.disabled = true;
    button.textContent = 'Loading evidence…';
    try {
      const { data, error } = await client.storage
        .from('buddy-challenge-submissions')
        .createSignedUrl(path, 600);
      if (error) throw error;
      host.replaceChildren();
      const extension = path.split('.').pop().toLowerCase();
      let media;
      if (['mp4', 'webm', 'ogv', 'mov', 'm4v'].includes(extension)) {
        media = document.createElement('video');
        media.controls = true;
        media.preload = 'metadata';
      } else if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(extension)) {
        media = document.createElement('img');
        media.alt = 'Private challenge submission evidence';
      } else {
        media = document.createElement('a');
        media.textContent = 'Open submission evidence';
        media.target = '_blank';
        media.rel = 'noopener noreferrer';
      }
      if (media.tagName === 'A') media.href = data.signedUrl;
      else media.src = data.signedUrl;
      host.append(media);
      button.textContent = 'Refresh evidence link';
    } catch (error) {
      showStatus(`Could not open private submission evidence: ${error.message}`, true);
      button.textContent = 'View evidence';
    } finally {
      button.disabled = false;
    }
  }

  function renderSubmission(row) {
    const card = document.createElement('article');
    card.className = 'card admin-queue-card';
    card.dataset.reviewCard = '';
    card.dataset.storagePath = row.storage_path || '';
    card.dataset.submissionId = row.submission_id;

    card.append(
      makeText('h3', row.challenge_title || 'Challenge submission'),
      makeText('h4', 'Challenge requirements'),
      makeText('p', row.challenge_requirements || 'No requirements were provided for this challenge.'),
      makeText('p', `Submitted by ${row.submitter_id}`, 'admin-queue-meta'),
      makeText('p', row.caption || 'No caption provided.')
    );
    if (row.created_at) {
      card.append(makeText('p', `Submitted ${new Date(row.created_at).toLocaleString()}.`, 'admin-queue-meta'));
    }
    const evidence = document.createElement('div');
    evidence.className = 'admin-review-evidence';
    card.append(evidence);

    if (row.storage_path) {
      const evidenceButton = document.createElement('button');
      evidenceButton.type = 'button';
      evidenceButton.className = 'btn-secondary';
      evidenceButton.textContent = 'View evidence';
      evidenceButton.addEventListener('click', () => showEvidence(evidenceButton));
      card.append(evidenceButton);
    } else {
      card.append(makeText('p', 'This submission has no attached evidence.', 'admin-queue-meta'));
    }
    if (row.flagged_suspicious) {
      card.append(makeText(
        'p',
        row.flagged_by_me ? 'Flagged as suspicious by you.' : 'Flagged as suspicious by a reviewer.',
        'role-pill'
      ));
    }

    const feedback = document.createElement('textarea');
    feedback.className = 'admin-review-feedback';
    feedback.maxLength = 2000;
    feedback.setAttribute('aria-label', 'Review feedback');
    feedback.placeholder = 'Feedback for the member (required for rejection or resubmission).';
    card.append(feedback);

    const actions = document.createElement('div');
    actions.className = 'admin-queue-actions';
    const isOwnSubmission = row.submitter_id === currentUserId;
    if (isOwnSubmission) {
      card.append(makeText('p', 'You cannot review your own submission.', 'admin-queue-meta'));
    }
    [
      ['approved', 'Approve'],
      ['rejected', 'Reject'],
      ['resubmission_requested', 'Request resubmission']
    ].forEach(([decision, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = decision === 'approved' ? 'btn' : 'btn-secondary';
      button.textContent = label;
      button.dataset.decision = decision;
      button.disabled = isOwnSubmission;
      button.addEventListener('click', () => submitDecision(button, feedback.value));
      actions.append(button);
    });
    const flag = document.createElement('button');
    flag.type = 'button';
    flag.className = 'btn-secondary';
    flag.textContent = row.flagged_by_me ? 'You flagged this submission' : 'Flag as suspicious';
    flag.disabled = isOwnSubmission || row.flagged_by_me;
    flag.addEventListener('click', () => flagSubmission(flag));
    actions.append(flag);
    card.append(actions);
    return card;
  }

  async function loadQueue() {
    if (!queue) return;
    queue.replaceChildren(makeText('p', 'Loading pending submissions…'));
    const { data, error } = await client.rpc('buddy_review_pending_submissions', {p_limit: 50});
    if (error) {
      queue.replaceChildren(makeText('p', 'The review queue could not be loaded.'));
      const missingRpc = /buddy_review_pending_submissions|schema cache|could not find the function/i.test(error.message || '');
      showStatus(missingRpc
        ? 'The challenge-review database migration has not been applied (or its schema cache has not refreshed). In Supabase SQL Editor, run database/challenge-review-system.sql after admin-permissions.sql and member-management.sql, then reload the page.'
        : `Could not load challenge submissions: ${error.message}`, true);
      if (pendingStat) pendingStat.textContent = 'Unavailable';
      return;
    }
    if (!Array.isArray(data)) {
      queue.replaceChildren(makeText('p', 'The review queue returned an invalid response.'));
      showStatus('Could not read the review queue response.', true);
      if (pendingStat) pendingStat.textContent = 'Unavailable';
      return;
    }
    const rows = data;
    if (pendingStat) pendingStat.textContent = String(rows.length);
    if (!rows.length) {
      queue.replaceChildren(makeText('p', 'There are no pending challenge submissions.'));
      return;
    }
    queue.replaceChildren(...rows.map(renderSubmission));
  }

  async function submitDecision(button, feedbackText) {
    const card = button.closest('[data-review-card]');
    const decision = button.dataset.decision;
    const feedback = feedbackText.trim();
    if (decision !== 'approved' && !feedback) {
      showStatus('Add feedback before rejecting or requesting a resubmission.', true);
      return;
    }
    card.querySelectorAll('button[data-decision]').forEach(item => { item.disabled = true; });
    showStatus('Saving review decision…');
    try {
      const { error } = await client.rpc('buddy_review_challenge_submission', {
        p_submission_id: card.dataset.submissionId,
        p_decision: decision,
        p_feedback: feedback || null
      });
      if (error) throw error;
      showStatus('Review decision saved.');
      await Promise.all([loadQueue(), loadActivity()]);
    } catch (error) {
      showStatus(`Could not save the review decision: ${error.message}`, true);
      card.querySelectorAll('button[data-decision]').forEach(item => { item.disabled = false; });
    }
  }

  async function flagSubmission(button) {
    const card = button.closest('[data-review-card]');
    const reason = window.prompt('Why do you suspect this submission may be fraudulent or otherwise suspicious?');
    if (reason === null) return;
    if (reason.trim().length < 2 || reason.trim().length > 1000) {
      showStatus('Provide a flag reason between 2 and 1000 characters.', true);
      return;
    }
    button.disabled = true;
    showStatus('Recording suspicious-submission flag…');
    try {
      const { error } = await client.rpc('buddy_flag_challenge_submission', {
        p_submission_id: card.dataset.submissionId,
        p_reason: reason.trim()
      });
      if (error) throw error;
      showStatus('Suspicious-submission flag recorded.');
      await Promise.all([loadQueue(), loadActivity()]);
    } catch (error) {
      showStatus(`Could not flag submission: ${error.message}`, true);
      button.disabled = false;
    }
  }

  async function loadActivity() {
    if (!activity) return;
    activity.replaceChildren(makeText('li', 'Loading recent decisions…'));
    const { data, error } = await client.rpc('buddy_review_submission_history', {p_limit: 20});
    if (error) {
      const missingRpc = /buddy_review_submission_history|schema cache|could not find the function/i.test(error.message || '');
      activity.replaceChildren(makeText('li', missingRpc
        ? 'Recent review activity is unavailable because the challenge-review database migration has not been applied. Run database/challenge-review-system.sql in Supabase after its prerequisite migrations.'
        : `Recent review activity unavailable: ${error.message}`));
      return;
    }
    if (!data?.length) {
      activity.replaceChildren(makeText('li', 'No review decisions have been recorded yet.'));
      return;
    }
    activity.replaceChildren(...data.map(row => makeText(
      'li',
      `${row.event_type === 'suspicious flag' ? 'Flagged suspicious' : row.decision} · ${row.challenge_title} · submission ${row.submission_id} · reviewer ${row.reviewer_id} · ${row.reason} · ${new Date(row.created_at).toLocaleString()}`
    )));
  }

  async function init() {
    if (!client) {
      showStatus('Buddy could not connect to Supabase.', true);
      return;
    }
    const { data, error } = await client.auth.getUser();
    if (error) {
      showStatus(`Could not verify the signed-in user: ${error.message}`, true);
      return;
    }
    currentUserId = data.user?.id || null;
    await Promise.all([loadQueue(), loadActivity()]);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
