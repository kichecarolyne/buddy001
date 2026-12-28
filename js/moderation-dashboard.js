(() => {
  const client = window.supabaseClient;
  const queue = document.getElementById('moderationQueue');
  const status = document.getElementById('moderationStatus');
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const sources = [
    {key: 'posts', label: 'Post', table: 'posts', author: 'user_id', text: 'content', select: 'id,user_id,content,created_at'},
    {key: 'discussions', label: 'Discussion', table: 'discussions', author: 'author_id', text: 'title', select: 'id,author_id,title,body,created_at'},
    {key: 'post_comments', label: 'Post comment', table: 'post_comments', author: 'user_id', text: 'body', select: 'id,user_id,body,created_at'},
    {key: 'discussion_comments', label: 'Discussion comment', table: 'discussion_comments', author: 'author_id', text: 'body', select: 'id,author_id,body,created_at'},
    {key: 'challenge_comments', label: 'Challenge comment', table: 'challenge_comments', author: 'user_id', text: 'body', select: 'id,user_id,body,created_at'}
  ];
  const sourceByKey = new Map(sources.map(source => [source.key, source]));

  const showStatus = (message, bad = false) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.error = bad ? 'true' : 'false';
  };
  const text = (tag, value, className) => {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  };

  async function countRecent(source) {
    const {count, error} = await client.from(source.table)
      .select('id', {count: 'exact', head: true})
      .gte('created_at', since);
    if (error) throw error;
    return count || 0;
  }

  async function loadStats() {
    const postStat = document.querySelector('[data-mod-stat="posts"]');
    const discussionStat = document.querySelector('[data-mod-stat="discussions"]');
    const commentStat = document.querySelector('[data-mod-stat="comments"]');
    const tasks = [
      ['Posts', postStat, countRecent(sourceByKey.get('posts'))],
      ['Discussions', discussionStat, countRecent(sourceByKey.get('discussions'))],
      ['Comments', commentStat, Promise.all([
        countRecent(sourceByKey.get('post_comments')),
        countRecent(sourceByKey.get('discussion_comments')),
        countRecent(sourceByKey.get('challenge_comments'))
      ]).then(counts => counts.reduce((sum, count) => sum + count, 0))]
    ];
    const failures = [];
    await Promise.all(tasks.map(async ([label, element, promise]) => {
      if (!element) return;
      try {
        element.textContent = String(await promise);
      } catch (error) {
        element.textContent = 'Unavailable';
        failures.push(`${label}: ${error.message}`);
      }
    }));
    if (failures.length) showStatus(`Some moderation statistics could not be loaded. ${failures.join(' ')}`, true);
  }

  function renderItem(row) {
    const source = sourceByKey.get(row.source);
    const card = document.createElement('article');
    card.className = 'card admin-queue-card';
    card.dataset.moderationCard = '';
    card.dataset.source = row.source;
    card.dataset.recordId = row.id;
    const title = source.label;
    const content = row.title || row.content || row.body || 'No text content';
    card.append(
      text('h3', title),
      text('p', content.length > 600 ? `${content.slice(0, 600)}…` : content),
      text('p', `Author ${row.author_id} · ${new Date(row.created_at).toLocaleString()}`, 'admin-queue-meta')
    );
    const actions = document.createElement('div');
    actions.className = 'admin-queue-actions';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary';
    remove.textContent = 'Remove content';
    remove.dataset.removeModerationItem = '';
    actions.append(remove);
    card.append(actions);
    return card;
  }

  async function loadQueue() {
    if (!queue) return;
    queue.replaceChildren(text('p', 'Loading recent content…'));
    const results = await Promise.all(sources.map(async source => ({
      source,
      ...await client.from(source.table).select(source.select)
        .order('created_at', {ascending: false}).limit(6)
    })));
    const errors = results.filter(result => result.error);
    const rows = results.flatMap(result => {
      if (result.error) return [];
      return (result.data || []).map(row => ({...row, source: result.source.key}));
    }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 20);

    if (errors.length) {
      showStatus(`Some recent content could not be loaded: ${errors.map(result => `${result.source.label}: ${result.error.message}`).join(' ')}`, true);
    }
    if (!rows.length) {
      queue.replaceChildren(text('p', errors.length ? 'Recent content could not be loaded.' : 'No recent content was found.'));
      return;
    }
    queue.replaceChildren(...rows.map(renderItem));
  }

  async function removeItem(button) {
    const card = button.closest('[data-moderation-card]');
    const source = sourceByKey.get(card?.dataset.source);
    if (!source || !confirm(`Remove this ${source.label.toLowerCase()}? This cannot be undone.`)) return;
    button.disabled = true;
    showStatus('Removing content…');
    const {data, error} = await client.from(source.table)
      .delete()
      .eq('id', card.dataset.recordId)
      .select('id')
      .maybeSingle();
    if (error) {
      button.disabled = false;
      showStatus(`Could not remove this content: ${error.message}`, true);
      return;
    }
    if (!data) {
      button.disabled = false;
      showStatus('No content was removed. It may have already been deleted or your role may not permit the action.', true);
      return;
    }
    showStatus(`${source.label} removed.`);
    await Promise.all([loadStats(), loadQueue()]);
  }

  async function init() {
    if (!client) {
      showStatus('Buddy could not connect to Supabase.', true);
      return;
    }
    queue?.addEventListener('click', event => {
      const button = event.target.closest('[data-remove-moderation-item]');
      if (button) removeItem(button);
    });
    await Promise.all([loadStats(), loadQueue()]);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
