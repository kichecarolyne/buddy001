/* Live data views for retained Buddy pages: discussions, polls, wallet, transactions and saved posts. */
(() => {
  const db = () => {
    if (!window.supabaseClient) throw new Error('Supabase is not configured.');
    return window.supabaseClient;
  };
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = value => new Intl.NumberFormat(undefined, {maximumFractionDigits:0}).format(Number(value || 0));
  const setStatus = (el, message, error=false) => { if (el) { el.textContent=message; el.classList.toggle('error',error); } };
  const requireUser = async () => {
    const {data,error}=await db().auth.getUser(); if(error) throw error;
    if(!data.user){location.href=`/login.html?next=${encodeURIComponent(location.pathname+location.search)}`;throw new Error('Please sign in to continue.');}
    return data.user;
  };
  const profileNames = async ids => {
    if(!ids.length) return new Map();
    const {data,error}=await db().from('profiles').select('id,full_name,username').in('id',ids);
    if(error) throw error;
    return new Map((data||[]).map(p=>[p.id,p.full_name||`@${p.username||'member'}`]));
  };
  async function discussionsPage(){
    const host=$('#discussionList'), status=$('#discussionListStatus'); if(!host)return;
    try{
      const communityId=new URLSearchParams(location.search).get('community');
      let q=db().from('discussions').select('id,community_id,author_id,title,body,created_at').order('created_at',{ascending:false}).limit(50);
      if(communityId) q=q.eq('community_id',communityId);
      const {data,error}=await q; if(error)throw error;
      const rows=data||[], names=await profileNames([...new Set(rows.map(r=>r.author_id))]);
      host.innerHTML=rows.map(r=>`<article class="card community-post-card"><h2><a href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}">${esc(r.title)}</a></h2><p>${esc((r.body||'').slice(0,260))}${(r.body||'').length>260?'…':''}</p><p class="muted">By ${esc(names.get(r.author_id)||'Buddy member')} · ${new Date(r.created_at).toLocaleString()}</p><div class="community-post-actions"><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Like discussion" aria-label="Like discussion"><span class="action-icon" aria-hidden="true">♡</span></a><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}#comments" title="Comment" aria-label="Comment"><span class="action-icon" aria-hidden="true">▢</span></a><button class="post-icon-btn" type="button" data-community-share="${encodeURIComponent(r.id)}" title="Share discussion" aria-label="Share discussion"><span class="action-icon" aria-hidden="true">↗</span></button><a class="post-icon-btn" href="/communities/discussion-details.html?id=${encodeURIComponent(r.id)}" title="Repost discussion" aria-label="Repost discussion"><span class="action-icon" aria-hidden="true">⟳</span></a></div></article>`).join('')||'<p class="muted">No discussions yet. Start the first conversation.</p>';
      setStatus(status,`${rows.length} discussion${rows.length===1?'':'s'} loaded.`);
    }catch(e){setStatus(status,e.message||'Could not load discussions.',true);}
  }
  async function pollsPage(){
    const host=$('#pollList'), status=$('#pollListStatus'); if(!host)return;
    try{
      const user=await requireUser();
      const {data:polls,error}=await db().from('community_polls').select('id,community_id,author_id,question,closes_at,created_at').order('created_at',{ascending:false}).limit(50);
      if(error)throw error;
      const ids=(polls||[]).map(p=>p.id);
      const [optionsResult,votesResult,profiles]=await Promise.all([
        ids.length?db().from('poll_options').select('id,poll_id,option_text').in('poll_id',ids):Promise.resolve({data:[],error:null}),
        ids.length?db().from('poll_votes').select('poll_id,option_id,user_id').in('poll_id',ids):Promise.resolve({data:[],error:null}),
        profileNames([...new Set((polls||[]).map(p=>p.author_id))])
      ]);
      if(optionsResult.error)throw optionsResult.error; if(votesResult.error)throw votesResult.error;
      const options=optionsResult.data||[], votes=votesResult.data||[];
      host.innerHTML=(polls||[]).map(p=>{
        const opts=options.filter(o=>o.poll_id===p.id), pollVotes=votes.filter(v=>v.poll_id===p.id), mine=pollVotes.find(v=>v.user_id===user.id);
        const closed=p.closes_at && new Date(p.closes_at)<=new Date();
        const total=pollVotes.length;
        return `<article class="card poll-card" data-poll-id="${esc(p.id)}"><h2>${esc(p.question)}</h2><p class="muted">By ${esc(profiles.get(p.author_id)||'Buddy member')} · ${total} vote${total===1?'':'s'}${closed?' · Closed':''}</p><div class="poll-choice-list">${opts.map(o=>{const count=pollVotes.filter(v=>v.option_id===o.id).length;const pct=total?Math.round(count/total*100):0;return `<label class="poll-choice"><input type="radio" name="poll-${esc(p.id)}" value="${esc(o.id)}" ${mine?.option_id===o.id?'checked':''} ${mine||closed?'disabled':''}><span>${esc(o.option_text)}</span><strong>${mine||closed?`${count} (${pct}%)`:''}</strong></label>`;}).join('')}</div>${mine?'<p class="muted">You have voted in this poll.</p>':closed?'<p class="muted">Voting is closed.</p>':`<button class="btn" type="button" data-poll-vote>Submit vote</button>`}<p class="muted" data-poll-status role="status"></p></article>`;
      }).join('')||'<p class="muted">There are no polls yet.</p>';
      setStatus(status,`${(polls||[]).length} poll${(polls||[]).length===1?'':'s'} loaded.`);
    }catch(e){setStatus(status,e.message||'Could not load polls.',true);}
  }
  async function walletPage(){
    const balance=$('#walletBalance'), host=$('#walletRecent'), status=$('#walletStatus'); if(!balance&&!host)return;
    try{const user=await requireUser();const {data,error}=await db().from('buddy_coin_ledger').select('id,amount,entry_type,reference_id,created_at').eq('user_id',user.id).order('created_at',{ascending:false}).limit(100);if(error)throw error;
      const rows=data||[], total=rows.reduce((sum,r)=>sum+Number(r.amount||0),0); if(balance)balance.textContent=money(total);
      if(host)host.innerHTML=rows.slice(0,10).map(r=>`<li class="wallet-entry"><span>${esc(String(r.entry_type||'Transaction').replace(/_/g,' '))}<small>${new Date(r.created_at).toLocaleString()}</small></span><strong class="${Number(r.amount)>=0?'positive':'negative'}">${Number(r.amount)>0?'+':''}${money(r.amount)} coins</strong></li>`).join('')||'<li class="muted">No wallet transactions yet.</li>';
      setStatus(status,'Your balance is calculated from the verified Buddy coin ledger.');
    }catch(e){setStatus(status,e.message||'Could not load wallet.',true);}
  }
  async function transactionsPage(){
    const host=$('#transactionList'), status=$('#transactionStatus');if(!host)return;
    try{const user=await requireUser();const {data,error}=await db().from('buddy_coin_ledger').select('id,amount,entry_type,reference_id,created_at').eq('user_id',user.id).order('created_at',{ascending:false}).limit(100);if(error)throw error;
      host.innerHTML=(data||[]).map(r=>`<article class="card wallet-entry"><span><strong>${esc(String(r.entry_type||'Transaction').replace(/_/g,' '))}</strong><small>${new Date(r.created_at).toLocaleString()}</small></span><strong>${Number(r.amount)>0?'+':''}${money(r.amount)} coins</strong></article>`).join('')||'<p class="muted">No transactions recorded.</p>';
      setStatus(status,`${(data||[]).length} transaction${(data||[]).length===1?'':'s'} shown.`);
    }catch(e){setStatus(status,e.message||'Could not load transactions.',true);}
  }
  async function savedPostsPage(){
    const host=$('#savedPostsList'),status=$('#savedPostsStatus');if(!host)return;
    try{const user=await requireUser();const {data:saves,error}=await db().from('post_saves').select('post_id,created_at').eq('user_id',user.id).order('created_at',{ascending:false}).limit(100);if(error)throw error;
      const ids=(saves||[]).map(s=>s.post_id);if(!ids.length){host.innerHTML='<p class="muted">You have not saved any posts yet.</p>';setStatus(status,'');return;}
      const {data:posts,error:postError}=await db().from('posts').select('id,user_id,content,media_url,media_type,created_at').in('id',ids);if(postError)throw postError;
      const byId=new Map((posts||[]).map(p=>[p.id,p]));const names=await profileNames([...new Set((posts||[]).map(p=>p.user_id))]);
      host.innerHTML=ids.map(id=>byId.get(id)).filter(Boolean).map(p=>`<article class="card"><p>${esc(p.content||'')}</p>${p.media_url?(p.media_type==='video'?`<video controls playsinline preload="none" src="${esc(p.media_url)}"></video>`:`<img loading="lazy" src="${esc(p.media_url)}" alt="Saved post media">`):''}<p class="muted">By ${esc(names.get(p.user_id)||'Buddy member')} · ${new Date(p.created_at).toLocaleString()}</p><button class="btn secondary" type="button" data-unsave-post="${esc(p.id)}">Remove saved post</button></article>`).join('')||'<p class="muted">Saved posts are no longer available.</p>';
      setStatus(status,`${ids.length} saved post${ids.length===1?'':'s'} loaded.`);
    }catch(e){setStatus(status,e.message||'Could not load saved posts.',true);}
  }
  document.addEventListener('click',async event=>{
    const vote=event.target.closest('[data-poll-vote]');
    if(vote){const card=vote.closest('[data-poll-id]'),choice=card?.querySelector('input[type=radio]:checked'),msg=card?.querySelector('[data-poll-status]');if(!choice){setStatus(msg,'Choose an option first.',true);return;}vote.disabled=true;try{const user=await requireUser();const {error}=await db().from('poll_votes').insert({poll_id:card.dataset.pollId,option_id:choice.value,user_id:user.id});if(error)throw error;await pollsPage();}catch(e){setStatus(msg,e.message||'Could not submit your vote.',true);vote.disabled=false;} }
    const unsave=event.target.closest('[data-unsave-post]');if(unsave){unsave.disabled=true;try{const user=await requireUser();const {error}=await db().from('post_saves').delete().eq('post_id',unsave.dataset.unsavePost).eq('user_id',user.id);if(error)throw error;await savedPostsPage();}catch(e){alert(e.message||'Could not remove saved post.');unsave.disabled=false;}}
  });
  document.addEventListener('DOMContentLoaded',()=>{discussionsPage();pollsPage();walletPage();transactionsPage();savedPostsPage();});
})();
