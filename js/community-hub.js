/* Community announcements, pinned discussions and discussion search. */
(() => {
  const db = () => { if (!window.supabaseClient) throw new Error('Supabase is not configured.'); return window.supabaseClient; };
  const $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const status = (el, msg, bad=false) => { if(el){el.textContent=msg;el.classList.toggle('error',bad);} };
  const communityNames = async ids => {
    if(!ids.length) return new Map();
    const {data,error}=await db().from('communities').select('id,name').in('id',ids); if(error) throw error;
    return new Map((data||[]).map(c=>[c.id,c.name]));
  };
  const profileNames = async ids => {
    if(!ids.length) return new Map();
    const {data,error}=await db().from('profiles').select('id,full_name,username').in('id',ids); if(error) throw error;
    return new Map((data||[]).map(p=>[p.id,p.full_name||('@'+(p.username||'member'))]));
  };
  async function loadAnnouncements(){
    const host=$('#announcementList'), msg=$('#announcementStatus'), form=$('#announcementForm'), select=$('#announcementCommunity'); if(!host)return;
    try {
      const {data:userData,error:userError}=await db().auth.getUser(); if(userError)throw userError;
      const user=userData.user; if(!user) throw new Error('Please sign in to view community announcements.');
      const {data:rows,error}=await db().from('community_announcements').select('id,community_id,author_id,title,body,created_at').order('created_at',{ascending:false}).limit(100); if(error)throw error;
      const [communities,authors]=await Promise.all([communityNames([...new Set((rows||[]).map(r=>r.community_id))]),profileNames([...new Set((rows||[]).map(r=>r.author_id))])]);
      host.innerHTML=(rows||[]).map(r=>`<article class="card"><h2>${esc(r.title)}</h2><p>${esc(r.body).replace(/\n/g,'<br>')}</p><p class="muted">${esc(communities.get(r.community_id)||'Community')} · ${esc(authors.get(r.author_id)||'Buddy member')} · ${new Date(r.created_at).toLocaleString()}</p></article>`).join('')||'<p class="muted">No announcements have been published yet.</p>';
      status(msg,`${(rows||[]).length} announcement${(rows||[]).length===1?'':'s'} loaded.`);
      const {data:members,error:memberError}=await db().from('community_members').select('community_id,role').eq('user_id',user.id).eq('status','active').in('role',['owner','admin','moderator']); if(memberError)throw memberError;
      const ids=[...new Set((members||[]).map(m=>m.community_id))];
      if(ids.length){const {data:owned,error:communityError}=await db().from('communities').select('id,name').in('id',ids);if(communityError)throw communityError;select.innerHTML='<option value="">Choose a community</option>'+(owned||[]).map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');form.hidden=false;}
    } catch(e){status(msg,e.message||'Could not load announcements.',true);}
  }
  async function publishAnnouncement(event){
    event.preventDefault(); const form=event.currentTarget, msg=$('#announcementFormStatus'), button=form.querySelector('button[type=submit]'); button.disabled=true;
    try {const {data,error}=await db().rpc('buddy_publish_community_announcement',{p_community_id:$('#announcementCommunity').value,p_title:$('#announcementTitle').value.trim(),p_body:$('#announcementBody').value.trim()});if(error)throw error;form.reset();status(msg,'Announcement published.');await loadAnnouncements();}
    catch(e){status(msg,e.message||'Could not publish announcement.',true);}finally{button.disabled=false;}
  }
  async function loadPinned(){
    const host=$('#pinnedDiscussionList'),msg=$('#pinnedDiscussionStatus');if(!host)return;
    try{const {data:rows,error}=await db().from('discussions').select('id,community_id,author_id,title,body,created_at,is_pinned').eq('is_pinned',true).order('updated_at',{ascending:false}).limit(100);if(error)throw error;
      const [communities,authors]=await Promise.all([communityNames([...new Set((rows||[]).map(r=>r.community_id))]),profileNames([...new Set((rows||[]).map(r=>r.author_id))])]);
      host.innerHTML=(rows||[]).map(r=>`<article class="card"><p class="muted">📌 ${esc(communities.get(r.community_id)||'Community')}</p><h2><a href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}">${esc(r.title)}</a></h2><p>${esc((r.body||'').slice(0,300))}</p><p class="muted">By ${esc(authors.get(r.author_id)||'Buddy member')} · ${new Date(r.created_at).toLocaleString()}</p><div class="community-post-actions"><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Like discussion" aria-label="Like discussion"><span class="action-icon" aria-hidden="true">♡</span></a><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}#comments" title="Comment" aria-label="Comment"><span class="action-icon" aria-hidden="true">▢</span></a><button class="post-icon-btn" type="button" data-community-share="${encodeURIComponent(r.id)}" title="Share discussion" aria-label="Share discussion"><span class="action-icon" aria-hidden="true">↗</span></button><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Repost discussion" aria-label="Repost discussion"><span class="action-icon" aria-hidden="true">⟳</span></a></div></article>`).join('')||'<p class="muted">There are no pinned discussions yet.</p>';status(msg,`${(rows||[]).length} pinned discussion${(rows||[]).length===1?'':'s'} loaded.`);
    }catch(e){status(msg,e.message||'Could not load pinned discussions.',true);}
  }
  async function searchDiscussions(event){
    event?.preventDefault();const q=$('#discussionSearchQuery')?.value.trim()||'',host=$('#discussionSearchResults'),msg=$('#discussionSearchStatus');if(!host)return;
    if(q.length<2){status(msg,'Enter at least two characters to search.',true);host.innerHTML='';return;}
    try{status(msg,'Searching…');const safeQuery=q.replace(/[^\p{L}\p{N} _-]/gu,' ').replace(/\s+/g,' ').trim();if(safeQuery.length<2){status(msg,'Use at least two letters or numbers.',true);return;}const pattern=`%${safeQuery}%`;const {data:rows,error}=await db().from('discussions').select('id,community_id,author_id,title,body,created_at').or(`title.ilike.${pattern},body.ilike.${pattern}`).order('created_at',{ascending:false}).limit(50);if(error)throw error;
      const [communities,authors]=await Promise.all([communityNames([...new Set((rows||[]).map(r=>r.community_id))]),profileNames([...new Set((rows||[]).map(r=>r.author_id))])]);
      host.innerHTML=(rows||[]).map(r=>`<article class="card"><h2><a href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}">${esc(r.title)}</a></h2><p>${esc((r.body||'').slice(0,260))}</p><p class="muted">${esc(communities.get(r.community_id)||'Community')} · ${esc(authors.get(r.author_id)||'Buddy member')}</p><div class="community-post-actions"><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Like discussion" aria-label="Like discussion"><span class="action-icon" aria-hidden="true">♡</span></a><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}#comments" title="Comment" aria-label="Comment"><span class="action-icon" aria-hidden="true">▢</span></a><button class="post-icon-btn" type="button" data-community-share="${encodeURIComponent(r.id)}" title="Share discussion" aria-label="Share discussion"><span class="action-icon" aria-hidden="true">↗</span></button><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Repost discussion" aria-label="Repost discussion"><span class="action-icon" aria-hidden="true">⟳</span></a></div></article>`).join('')||'<p class="muted">No matching discussions found.</p>';status(msg,`${(rows||[]).length} matching discussion${(rows||[]).length===1?'':'s'} found.`);
    }catch(e){status(msg,e.message||'Search failed.',true);}
  }
  document.addEventListener('DOMContentLoaded',()=>{loadAnnouncements();loadPinned();$('#announcementForm')?.addEventListener('submit',publishAnnouncement);$('#discussionSearchForm')?.addEventListener('submit',searchDiscussions);});
})();
