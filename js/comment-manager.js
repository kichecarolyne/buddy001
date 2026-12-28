/* Shared owner-only edit/delete comment manager for challenges and community discussions. */
(() => {
  const root = document.querySelector('[data-comment-manager]');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const kind = root.dataset.commentManager;
  const config = kind === 'challenge'
    ? {table:'challenge_comments', foreignKey:'challenge_id', authorKey:'user_id', contentType:'challenge_comment'}
    : {table:'discussion_comments', foreignKey:'discussion_id', authorKey:'author_id', contentType:'discussion_comment'};
  const id = new URLSearchParams(location.search).get('id');
  const db = () => window.supabaseClient;
  let user = null;
  const status = message => { const el=$('[data-comment-status]'); if(el) el.textContent=message; };
  const list = $('[data-comment-list]');
  let replyTo = null;
  const form = $('[data-comment-form]');
  const replyNotice = document.createElement('p');
  replyNotice.className = 'comment-reply-notice';
  replyNotice.hidden = true;
  replyNotice.innerHTML = '<span data-reply-label></span> <button type="button" class="btn secondary" data-cancel-reply>Cancel reply</button>';
  form?.prepend(replyNotice);

  async function load() {
    if (!db()) throw new Error('Supabase is not configured.');
    if (!id) throw new Error('The page link is missing its ID.');
    const {data:sessionData,error:sessionError}=await db().auth.getSession();
    if(sessionError) throw sessionError;
    user=sessionData.session?.user||null;
    const {data,error}=await db().from(config.table).select('*').eq(config.foreignKey,id).order('created_at',{ascending:true});
    if(error) throw error;
    const rows=data||[];
    const authorIds=[...new Set(rows.map(row=>row[config.authorKey]).filter(Boolean))];
    const names=new Map();
    if(authorIds.length){
      const {data:profiles,error:profileError}=await db().from('profiles').select('id,full_name,username').in('id',authorIds);
      if(profileError) console.warn('Comment profile lookup failed:',profileError.message);
      (profiles||[]).forEach(p=>names.set(p.id,(p.full_name||'').trim()||((p.username||'').trim()?`@${p.username}`:'Buddy member')));
    }
    const childrenByParent = new Map();
    const roots = [];
    rows.forEach(row => {
      const parentId = kind === 'discussion' ? row.parent_comment_id : null;
      if (parentId && rows.some(candidate => candidate.id === parentId)) {
        if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
        childrenByParent.get(parentId).push(row);
      } else roots.push(row);
    });
    const renderComment = (row, depth = 0) => {
      const owner=user&&row[config.authorKey]===user.id;
      const children = (childrenByParent.get(row.id) || []).map(child => renderComment(child, depth + 1)).join('');
      const replyButton = kind === 'discussion'
        ? `<button type="button" class="btn secondary" data-reply="${esc(row.id)}" data-reply-author="${esc(names.get(row[config.authorKey])||'Buddy member')}">↳ Reply</button>` : '';
      return `<article class="buddy-comment card buddy-thread-comment" data-comment-id="${esc(row.id)}" style="--thread-depth:${Math.min(depth,5)}"><div class="buddy-thread-content"><p><strong>${esc(names.get(row[config.authorKey])||'Buddy member')}</strong> <small>${new Date(row.created_at).toLocaleString()}</small></p><p data-comment-body>${esc(row.body)}</p><div class="row">${replyButton}${owner?'<button type="button" class="btn secondary" data-edit>Edit</button><button type="button" class="btn danger" data-delete>Delete</button>':`<button type="button" class="btn secondary" data-report-content="${config.contentType}" data-report-id="${esc(row.id)}">Report comment</button>`}</div></div>${children ? `<div class="buddy-thread-children">${children}</div>` : ''}</article>`;
    };
    list.innerHTML=roots.map(row=>renderComment(row)).join('')||'<p class="muted">No comments yet. Start the conversation.</p>';
    status(`${rows.length} comment${rows.length===1?'':'s'}.`);
  }

  root.addEventListener('submit',async event=>{
    if(!event.target.matches('[data-comment-form]')) return;
    event.preventDefault();
    const field=$('[data-comment-input]');
    const body=field.value.trim();
    if(!body){status('Write a comment first.');return;}
    if(!user){location.href=`/login.html?next=${encodeURIComponent(location.pathname+location.search)}`;return;}
    const button=event.target.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const payload={[config.foreignKey]:id,[config.authorKey]:user.id,body};
      if(kind==='discussion' && replyTo) payload.parent_comment_id=replyTo;
      const {error}=await db().from(config.table).insert(payload);if(error)throw error;
      field.value='';replyTo=null;replyNotice.hidden=true;await load();
    }catch(error){status(error.message);}
    finally{button.disabled=false;}
  });

  root.addEventListener('click',async event=>{
    const reply = event.target.closest('[data-reply]');
    if(reply){
      replyTo=reply.dataset.reply;
      replyNotice.querySelector('[data-reply-label]').textContent=`Replying to ${reply.dataset.replyAuthor||'comment'}`;
      replyNotice.hidden=false;
      $('[data-comment-input]')?.focus();
      return;
    }
    if(event.target.closest('[data-cancel-reply]')){replyTo=null;replyNotice.hidden=true;return;}
    const report=event.target.closest('[data-report-content]');
    if(report){
      try{
        if(!window.BuddyContentReporting)throw new Error('Reporting is unavailable. Refresh and try again.');
        const submitted=await window.BuddyContentReporting.report(report.dataset.reportContent,report.dataset.reportId);
        if(submitted)status('Thanks. Your report has been sent to Buddy moderators.');
      }catch(error){status(error.message);}
      return;
    }
    const remove=event.target.closest('[data-delete]');
    const edit=event.target.closest('[data-edit]');
    if(!remove&&!edit)return;
    const item=event.target.closest('[data-comment-id]');
    if(!item||!user)return;
    const commentId=item.dataset.commentId;
    try{
      if(remove){
        if(!confirm('Delete this comment? This cannot be undone.'))return;
        remove.disabled=true;
        const {data,error}=await db().from(config.table).delete().eq('id',commentId).eq(config.authorKey,user.id).select('id').maybeSingle();
        if(error)throw error;if(!data)throw new Error('You can only delete your own comments.');
        await load();return;
      }
      if(item.querySelector('textarea'))return;
      const body=item.querySelector('[data-comment-body]');
      const input=document.createElement('textarea');input.maxLength=1000;input.value=body.textContent;input.setAttribute('aria-label','Edit comment');
      const actions=document.createElement('div');actions.className='row';
      const save=document.createElement('button');save.type='button';save.className='btn';save.textContent='Save';
      const cancel=document.createElement('button');cancel.type='button';cancel.className='btn secondary';cancel.textContent='Cancel';
      actions.append(save,cancel);body.replaceWith(input);item.querySelector('.row')?.replaceWith(actions);
      cancel.addEventListener('click',load);
      save.addEventListener('click',async()=>{
        const updated=input.value.trim();if(!updated){status('A comment cannot be empty.');return;}
        save.disabled=true;
        try{
          const {data,error}=await db().from(config.table).update({body:updated}).eq('id',commentId).eq(config.authorKey,user.id).select('id').maybeSingle();
          if(error)throw error;if(!data)throw new Error('You can only edit your own comments.');
          await load();status('Comment updated.');
        }catch(error){status(error.message);save.disabled=false;}
      });
    }catch(error){status(error.message);}
  });

  load().catch(error=>status(error.message||'Could not load comments.'));
})();
