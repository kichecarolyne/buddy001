/* Buddy Feed: Supabase-backed CRUD + media + social actions.
   Requires public.posts, database/public-posts.sql, database/phase2.sql, and buddy-media. */
(() => {
  const $ = (s, r=document) => r.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  // Render challenge URLs as a clean, clickable call-to-action. This also
  // cleans up older feed posts that stored localhost/development URLs.
  function postContentHTML(content) {
    const challengeUrlPattern = /(?:https?:\/\/[^\s]+)?\/challenges\/challenge-details\.html\?id=[A-Za-z0-9-]+/g;
    const parts = String(content ?? "").split(challengeUrlPattern);
    const matches = String(content ?? "").match(challengeUrlPattern) || [];
    let html = "";
    parts.forEach((part, index) => {
      html += esc(part).replace(/\n/g, "<br>");
      if (matches[index]) {
        let challengeId = "";
        try { challengeId = new URL(matches[index], location.origin).searchParams.get("id") || ""; } catch (_) {}
        if (challengeId) html += `<a class="challenge-join-link" href="/challenges/challenge-details.html?id=${encodeURIComponent(challengeId)}">View challenge &amp; join →</a>`;
      }
    });
    return html;
  }
  const db = () => window.supabaseClient;
  let me = null;
  async function user() {
    if (!db()) { me = null; return null; }
    // The public feed is viewable by guests. getUser() throws
    // AuthSessionMissingError when nobody is signed in, so read the
    // persisted session first and treat an absent session as a guest.
    const { data, error } = await db().auth.getSession();
    if (error) throw error;
    me = data.session?.user || null;
    return me;
  }
  function status(msg, bad=false) {
    const el=$("#feedStatus"); if(el){el.textContent=msg;el.className=bad?"error":"muted";}
  }
  async function upload(file) {
    const allowed = file.type.startsWith("image/") || ["video/mp4","video/webm","video/ogg"].includes(file.type);
    if (!allowed) throw new Error("Choose an image or an MP4, WebM or OGG video.");
    if (file.size > 50*1024*1024) throw new Error("Media must be 50 MB or smaller.");
    const ext=(file.name.split(".").pop()||"bin").toLowerCase();
    const token=(window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const path=`${me.id}/${Date.now()}-${token}.${ext}`;
    const {error}=await db().storage.from("buddy-media").upload(path,file,{upsert:false,contentType:file.type});
    if(error) throw error;
    const {data}=db().storage.from("buddy-media").getPublicUrl(path);
    return {url:data.publicUrl,type:file.type.startsWith("video/")?"video":"image"};
  }
  function mediaHTML(p) {
    if(!p.media_url)return "";
    return p.media_type==="video"
      ? `<video class="post-media" controls playsinline preload="metadata" src="${esc(p.media_url)}"></video>`
      : `<img class="post-media" loading="lazy" src="${esc(p.media_url)}" alt="Post image">`;
  }
  // Fetch interaction data for the whole visible feed in three batched queries.
  // The previous per-post approach could issue 150+ requests for 50 posts.
  async function batchCounts(postIds) {
    const ids=[...new Set(postIds)];
    const map=new Map(ids.map(id=>[id,{likes:0,comments:0,reposts:0,liked:false,reposted:false}]));
    if(!ids.length)return map;
    const [likesResult,commentsResult,repostsResult]=await Promise.all([
      db().from("post_likes").select("post_id,user_id").in("post_id",ids).limit(10000),
      db().from("post_comments").select("post_id").in("post_id",ids).limit(10000),
      db().from("post_reposts").select("post_id,user_id").in("post_id",ids).limit(10000)
    ]);
    for(const result of [likesResult,commentsResult,repostsResult])if(result.error)throw result.error;
    (likesResult.data||[]).forEach(row=>{const c=map.get(row.post_id);if(c){c.likes++;if(me&&row.user_id===me.id)c.liked=true;}});
    (commentsResult.data||[]).forEach(row=>{const c=map.get(row.post_id);if(c)c.comments++;});
    (repostsResult.data||[]).forEach(row=>{const c=map.get(row.post_id);if(c){c.reposts++;if(me&&row.user_id===me.id)c.reposted=true;}});
    return map;
  }
  async function render() {
    const host=$("#feedPosts"); if(!host)return;
    if(!db()){host.innerHTML='<article class="card">Connect Supabase in <b>js/supabase.js</b> to load the live feed.</article>';return;}
    try {
      const {data,error}=await db().from("posts").select("id,user_id,content,media_url,media_type,created_at").order("created_at",{ascending:false}).limit(50);
      if(error)throw error;
      const posts=data||[];
      // Add reposts as feed entries, so reposting redistributes the original post
      // with clear attribution instead of only changing a counter.
      const {data:repostRows,error:repostError}=await db().from("post_reposts")
        .select("post_id,user_id,created_at").order("created_at",{ascending:false}).limit(50);
      if(repostError)throw repostError;
      const originalIds=[...new Set((repostRows||[]).map(r=>r.post_id).filter(id=>!posts.some(p=>p.id===id)))];
      let repostedPosts=[];
      if(originalIds.length){
        const {data:extraPosts,error:extraError}=await db().from("posts")
          .select("id,user_id,content,media_url,media_type,created_at").in("id",originalIds);
        if(extraError)throw extraError;
        repostedPosts=extraPosts||[];
      }
      const postMap=new Map([...posts,...repostedPosts].map(p=>[p.id,p]));
      const feedEntries=[
        ...posts.map(post=>({post,created_at:post.created_at,repostedBy:null})),
        ...(repostRows||[]).map(row=>({post:postMap.get(row.post_id),created_at:row.created_at,repostedBy:row.user_id}))
      ].filter(entry=>entry.post).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
      const targetPostId=new URLSearchParams(location.search).get("post");
      if(targetPostId&&!postMap.has(targetPostId)){
        const {data:targetPost,error:targetError}=await db().from("posts")
          .select("id,user_id,content,media_url,media_type,created_at")
          .eq("id",targetPostId)
          .maybeSingle();
        if(targetError)throw targetError;
        if(targetPost){posts.unshift(targetPost);postMap.set(targetPost.id,targetPost);feedEntries.unshift({post:targetPost,created_at:targetPost.created_at,repostedBy:null});}
      }
      if(!feedEntries.length){host.replaceChildren();host.setAttribute("aria-busy","false");status("No posts yet. Be the first to share something.");return;}
      // Resolve post authors from public profiles so the feed shows their real names.
      // Keep the feed usable if profile lookup is restricted or a profile is incomplete.
      const authorIds=[...new Set([...feedEntries.map(entry=>entry.post.user_id),...feedEntries.map(entry=>entry.repostedBy)].filter(Boolean))];
      const authorNames=new Map();
      if(authorIds.length){
        const {data:profiles,error:profileError}=await db().from("profiles").select("id,full_name,username").in("id",authorIds);
        if(profileError) console.warn("Could not load post author profiles:",profileError.message);
        (profiles||[]).forEach(profile=>{
          const name=(profile.full_name||"").trim();
          const username=(profile.username||"").trim();
          authorNames.set(profile.id,name|| (username?`@${username}`:""));
        });
      }
      // Resolve all counts once before rendering, instead of awaiting five
      // requests for every post sequentially.
      const countMap=await batchCounts(feedEntries.map(entry=>entry.post.id));
      host.innerHTML="";
      const fragment=document.createDocumentFragment();
      for(const entry of feedEntries){
        const p=entry.post;
        const c=countMap.get(p.id)||{likes:0,comments:0,reposts:0,liked:false,reposted:false};
        const mine=me && me.id===p.user_id;
        const authorName=mine
          ? ((authorNames.get(p.user_id)) || me.user_metadata?.full_name || me.user_metadata?.name || me.email?.split("@")[0] || "Your profile")
          : (authorNames.get(p.user_id) || "Name unavailable");
        const card=document.createElement("article");card.className="card post-card";card.dataset.postId=p.id;
        if(entry.repostedBy)card.dataset.repostedBy=entry.repostedBy;
        const repostName=entry.repostedBy?(authorNames.get(entry.repostedBy)||"A member"):"";
        const isOwnRepost=!!(me&&c.reposted);
        card.innerHTML=`${entry.repostedBy?`<div class="repost-attribution">↻ <b>${esc(repostName)}</b> reposted</div>`:""}<div class="post-head"><a href="/profile.html?id=${encodeURIComponent(p.user_id)}"><b>${esc(authorName)}</b></a><small>${new Date(entry.created_at).toLocaleString()}</small></div>
          <p class="post-content">${postContentHTML(p.content)}</p>${mediaHTML(p)}
          <div class="post-actions post-icon-actions" aria-label="Post actions">
            <button class="post-icon-btn ${c.liked?"is-active":""}" type="button" data-action="like" aria-label="${c.liked?"Unlike":"Like"}" title="${c.liked?"Unlike":"Like"}" aria-pressed="${c.liked}"><span class="action-icon" aria-hidden="true">${c.liked?"♥":"♡"}</span><span class="action-count" data-count="likes">${c.likes}</span></button>
            <button class="post-icon-btn" type="button" data-action="comment" aria-label="Comments" title="Comment"><span class="action-icon" aria-hidden="true">▢</span><span class="action-count" data-count="comments">${c.comments}</span></button>
            <button class="post-icon-btn" type="button" data-action="share" aria-label="Share post" title="Share"><span class="action-icon" aria-hidden="true">↗</span></button>
            <button class="post-icon-btn ${isOwnRepost?"is-reposted":""}" type="button" data-action="repost" aria-label="${isOwnRepost?"Undo repost":"Repost"}" title="${isOwnRepost?"Undo repost":"Repost"}" aria-pressed="${isOwnRepost}"><span class="action-icon" aria-hidden="true">⟳</span><span class="action-count" data-count="reposts">${c.reposts}</span></button>
            <button class="post-icon-btn" type="button" data-action="save" aria-label="Save post" title="Save"><span class="action-icon" aria-hidden="true">♧</span></button>
            ${!mine?`<button class="post-icon-btn post-report-btn" type="button" data-action="report-post" aria-label="Report post" title="Report post"><span class="action-icon" aria-hidden="true">⚑</span></button>`:""}
          </div>
          <div class="comment-area" hidden><textarea maxlength="1000" placeholder="Write a comment" aria-label="Write a comment"></textarea><button type="button" data-action="send-comment">Post comment</button><div class="comments-list" aria-live="polite"></div></div>`;
        fragment.append(card);
      }
      host.append(fragment);
      host.setAttribute("aria-busy","false");
      status("");
      if(targetPostId){
        const targetCard=[...host.children].find(card=>card.dataset.postId===targetPostId);
        if(targetCard){
          targetCard.classList.add("notification-target");
          targetCard.scrollIntoView({behavior:"smooth",block:"center"});
        }
      }
    } catch(e){host.setAttribute("aria-busy","false");status(e.message,true);}
  }
  async function needLogin(){const s=await window.BuddyAuth.session();if(!s){location.href="/login.html";return false;}me=s.user;return true;}
  async function comments(card) {
    const area=$(".comment-area",card), list=$(".comments-list",area);
    const {data,error}=await db().from("post_comments").select("id,user_id,body,created_at").eq("post_id",card.dataset.postId).order("created_at");
    if(error)throw error;
    const commenterIds=[...new Set((data||[]).map(x=>x.user_id).filter(Boolean))];
    const names=new Map();
    if(commenterIds.length){
      const {data:profiles,error:profileError}=await db().from("profiles").select("id,full_name,username").in("id",commenterIds);
      if(profileError)console.warn("Could not load commenter profiles:",profileError.message);
      (profiles||[]).forEach(p=>{
        const fullName=(p.full_name||"").trim(), username=(p.username||"").trim();
        names.set(p.id,fullName||(username?`@${username}`:"Name unavailable"));
      });
    }
    list.innerHTML=(data||[]).map(x=>{
      const name=names.get(x.user_id)||"Name unavailable";
      const owner=me && me.id===x.user_id;
      return `<article class="buddy-comment" data-comment-id="${esc(x.id)}"><p><b>${esc(name)}:</b> <span data-comment-body>${esc(x.body)}</span></p>${owner?`<div class="row comment-owner-actions"><button type="button" class="btn secondary" data-comment-edit>Edit</button><button type="button" class="btn danger" data-comment-delete>Delete</button></div>`:`<button type="button" class="btn secondary" data-action="report-post-comment">Report comment</button>`}</article>`;
    }).join("")||"<p>No comments yet.</p>";
  }
  document.addEventListener("DOMContentLoaded",async()=>{
    const feedPosts=$("#feedPosts");
    const form=$("#postForm");
    if(!feedPosts&&!form)return;
    try{
      await user();
      if(feedPosts) await render();
      // Show a one-time confirmation after a successful redirect from Create Post.
      const params = new URLSearchParams(location.search);
      if (feedPosts && params.get("posted") === "1") {
        status("Your post was published successfully.");
        params.delete("posted");
        const cleanUrl = `${location.pathname}${params.toString() ? `?${params}` : ""}${location.hash}`;
        history.replaceState({}, "", cleanUrl);
      }
    }catch(e){status(e.message,true);}
    const mediaInput=$("#postMedia"), preview=$("#mediaPreview");
    let uploadMode = new URLSearchParams(location.search).get("type")==="video" ? "video" : "image";
    const modeButtons=[...document.querySelectorAll("[data-upload-mode]")];
    const applyUploadMode=mode=>{
      uploadMode=mode;
      if(mediaInput){mediaInput.accept=mode==="video"?"video/mp4,video/webm,video/ogg,.mp4,.webm,.ogg":"image/*";mediaInput.value="";}
      modeButtons.forEach(button=>{const active=button.dataset.uploadMode===mode;button.setAttribute("aria-pressed",String(active));button.classList.toggle("active",active);});
      if(preview){preview.replaceChildren();}
      status(mode==="video"?"Choose a video to attach to your post.":"Choose a photo to attach to your post.");
    };
    modeButtons.forEach(button=>button.addEventListener("click",()=>applyUploadMode(button.dataset.uploadMode)));
    if(mediaInput && preview){
      applyUploadMode(uploadMode);
      mediaInput.addEventListener("change",()=>{
        preview.replaceChildren(); const file=mediaInput.files?.[0]; if(!file)return;
        const isVideo=file.type.startsWith("video/");
        if((uploadMode==="video"&&!isVideo)||(uploadMode==="image"&&!file.type.startsWith("image/"))){mediaInput.value="";status(uploadMode==="video"?"Please choose a video file.":"Please choose an image file.",true);return;}
        if(file.size>50*1024*1024){mediaInput.value="";status("Media must be 50 MB or smaller.",true);return;}
        const url=URL.createObjectURL(file); const el=document.createElement(isVideo?"video":"img");
        el.src=url; if(isVideo){el.controls=true;el.playsInline=true;el.preload="metadata";} else el.alt="Selected image preview";
        el.className="post-media"; preview.append(el);
      });
    }
    if(form)form.addEventListener("submit",async e=>{
      e.preventDefault();
      try{
        if(!await needLogin())return;
        const text=$("#postText").value.trim(), file=$("#postMedia")?.files?.[0];
        if(!text&&!file)throw new Error("Add text or choose a photo/video.");
        if(file && file.size>50*1024*1024)throw new Error("Media must be 50 MB or smaller.");
        if(file && ((uploadMode==="video"&&!file.type.startsWith("video/"))||(uploadMode==="image"&&!file.type.startsWith("image/"))))throw new Error(uploadMode==="video"?"Please choose a video file.":"Please choose an image file.");
        let m={url:null,type:null};if(file)m=await upload(file);
        const {error}=await db().from("posts").insert({user_id:me.id,content:text||null,media_url:m.url,media_type:m.type});
        if(error)throw error;
        // Only redirect after Supabase confirms the post was saved.
        location.assign("/index.html?posted=1");
      }catch(err){status(err.message,true);}
    });
    if(feedPosts)feedPosts.addEventListener("click",async e=>{
      const edit=e.target.closest("[data-comment-edit]"), remove=e.target.closest("[data-comment-delete]");
      if(!edit&&!remove)return;
      const item=e.target.closest("[data-comment-id]"), card=e.target.closest("[data-post-id]");
      if(!item||!card)return;
      try{
        if(!await needLogin())return;
        const commentId=item.dataset.commentId;
        if(remove){
          if(!window.confirm("Delete this comment? This cannot be undone."))return;
          remove.disabled=true;
          const {data,error}=await db().from("post_comments").delete().eq("id",commentId).eq("user_id",me.id).select("id").maybeSingle();
          if(error)throw error;if(!data)throw new Error("You can only delete your own comments.");
          const count=$("[data-count=comments]",card);count.textContent=Math.max(0,Number(count.textContent)-1);await comments(card);
        } else {
          const body=item.querySelector("[data-comment-body]");
          if(item.querySelector("textarea"))return;
          const editor=document.createElement("textarea");editor.maxLength=1000;editor.value=body.textContent;editor.setAttribute("aria-label","Edit your comment");
          const actions=document.createElement("div");actions.className="row";
          const save=document.createElement("button");save.type="button";save.className="btn";save.textContent="Save";
          const cancel=document.createElement("button");cancel.type="button";cancel.className="btn secondary";cancel.textContent="Cancel";
          actions.append(save,cancel);body.replaceWith(editor);item.querySelector(".comment-owner-actions")?.replaceWith(actions);
          cancel.addEventListener("click",()=>comments(card));
          save.addEventListener("click",async()=>{
            const updated=editor.value.trim();if(!updated){status("A comment cannot be empty.",true);return;}
            save.disabled=true;
            try{
              const {data,error}=await db().from("post_comments").update({body:updated}).eq("id",commentId).eq("user_id",me.id).select("id").maybeSingle();
              if(error)throw error;if(!data)throw new Error("You can only edit your own comments.");
              await comments(card);status("Comment updated.");
            }catch(err){status(err.message,true);save.disabled=false;}
          });
        }
      }catch(err){status(err.message,true);}
    });
    if(feedPosts)feedPosts.addEventListener("click",async e=>{
      const b=e.target.closest("button[data-action]");if(!b)return;
      const card=b.closest("[data-post-id]");if(!card)return;
      const id=card.dataset.postId, action=b.dataset.action;
      try{
        // Sharing is available to guests; interactions that change data require an account.
        if(action==="share"){
          const url=new URL(location.pathname,location.origin);url.searchParams.set("post",id);
          if(navigator.share){try{await navigator.share({title:"Buddy post",url:url.toString()});}catch(err){if(err.name!=="AbortError")throw err;}}
          else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(url.toString());status("Post link copied to clipboard.");}
          else {const field=document.createElement("textarea");field.value=url.toString();document.body.append(field);field.select();document.execCommand("copy");field.remove();status("Post link copied.");}
          return;
        }
        if(!await needLogin())return;
        if(action==="report-post" || action==="report-post-comment"){
          const contentType=action==="report-post-comment"?"post_comment":"post";
          const targetId=action==="report-post-comment"?b.closest("[data-comment-id]")?.dataset.commentId:id;
          if(!targetId||!window.BuddyContentReporting)throw new Error("Reporting is unavailable. Refresh and try again.");
          b.disabled=true;
          const submitted=await window.BuddyContentReporting.report(contentType,targetId);
          if(submitted)status("Thanks. Your report has been sent to Buddy moderators.");
        } else if(action==="like"){
          b.disabled=true;
          const {data:existing,error:q}=await db().from("post_likes").select("post_id").eq("post_id",id).eq("user_id",me.id).maybeSingle();if(q)throw q;
          const result=existing?await db().from("post_likes").delete().eq("post_id",id).eq("user_id",me.id):await db().from("post_likes").insert({post_id:id,user_id:me.id});
          if(result.error)throw result.error;
          const liked=!existing;b.setAttribute("aria-pressed",String(liked));b.classList.toggle("is-active",liked);b.setAttribute("aria-label",liked?"Unlike":"Like");b.title=liked?"Unlike":"Like";$(".action-icon",b).textContent=liked?"♥":"♡";$("[data-count=likes]",b).textContent=Math.max(0,Number($("[data-count=likes]",b).textContent)+(liked?1:-1));
        } else if(action==="comment"){
          const area=$(".comment-area",card);area.hidden=!area.hidden;if(!area.hidden)await comments(card);
        } else if(action==="send-comment"){
          const textarea=$(".comment-area textarea",card),body=textarea.value.trim();if(!body)throw new Error("Write a comment first.");
          b.disabled=true;
          const {error}=await db().from("post_comments").insert({post_id:id,user_id:me.id,body});if(error)throw error;
          textarea.value="";await comments(card);
          const count=$("[data-count=comments]",card);count.textContent=Number(count.textContent)+1;
        } else if(action==="repost"||action==="save"){
          const table=action==="repost"?"post_reposts":"post_saves";
          const {data:existing,error:q}=await db().from(table).select("post_id").eq("post_id",id).eq("user_id",me.id).maybeSingle();if(q)throw q;
          const result=existing?await db().from(table).delete().eq("post_id",id).eq("user_id",me.id):await db().from(table).insert({post_id:id,user_id:me.id});
          if(result.error)throw result.error;
          if(action==="repost"){
            const count=$("[data-count=reposts]",b);count.textContent=Math.max(0,Number(count.textContent)+(existing?-1:1));
            const reposted=!existing;
            b.setAttribute("aria-pressed",String(reposted));b.classList.toggle("is-active",reposted);
            b.setAttribute("aria-label",reposted?"Undo repost":"Repost");b.title=reposted?"Undo repost":"Repost";b.classList.toggle("is-reposted",reposted);$(".action-icon",b).textContent="⟳";count.textContent=count.textContent;
            status(existing?"Your repost was removed.":"Your repost is now shared in the Buddy feed.");
            if(!existing){
              const clone=card.cloneNode(true);clone.dataset.repostedBy=me.id;
              const attribution=document.createElement("div");attribution.className="repost-attribution";attribution.textContent="↻ You reposted";
              clone.insertBefore(attribution,clone.firstChild);clone.querySelector("[data-action=repost]")?.setAttribute("aria-pressed","true");
              clone.querySelector("[data-action=repost]")?.classList.add("is-active");
              (()=>{const rb=clone.querySelector("[data-action=repost]");if(rb){rb.setAttribute("aria-label","Undo repost");rb.title="Undo repost";rb.classList.add("is-reposted");const ic=rb.querySelector(".action-icon");if(ic)ic.textContent="⟳";}})();
              host.insertBefore(clone,host.firstChild);
            } else if(card.dataset.repostedBy===me.id){card.remove();}

          } else status(existing?"Post removed from saved items.":"Post saved.");
        }
      }catch(err){status(err.message,true);}
      finally{b.disabled=false;}
    });
  });
})();