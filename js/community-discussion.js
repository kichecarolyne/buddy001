(() => {
  const db=()=>window.supabaseClient;
  document.addEventListener('DOMContentLoaded',async()=>{
    const id=new URLSearchParams(location.search).get('id');
    const title=document.getElementById('discussionTitle');
    const body=document.getElementById('discussionBody');
    const meta=document.getElementById('discussionMeta');
    try{
      if(!id)throw new Error('This link is missing the contribution ID.');
      if(!db())throw new Error('Supabase is not configured.');
      const {data,error}=await db().from('discussions').select('id,community_id,author_id,title,body,created_at').eq('id',id).maybeSingle();
      if(error)throw error;if(!data)throw new Error('This community contribution is unavailable.');
      title.textContent=data.title;body.textContent=data.body;meta.textContent=`Posted ${new Date(data.created_at).toLocaleString()}`;
      const {data:sessionData,error:sessionError}=await db().auth.getSession();
      if(sessionError)throw sessionError;
      const report=document.getElementById('reportDiscussion');
      const reportStatus=document.getElementById('discussionReportStatus');
      if(report&&sessionData.session?.user?.id!==data.author_id){
        report.hidden=false;
        report.addEventListener('click',async()=>{
          report.disabled=true;
          try{
            if(!window.BuddyContentReporting)throw new Error('Reporting is unavailable. Refresh and try again.');
            const submitted=await window.BuddyContentReporting.report('discussion',data.id);
            if(submitted)reportStatus.textContent='Thanks. Your report has been sent to Buddy moderators.';
          }catch(reportError){reportStatus.textContent=reportError.message||'Could not send your report.';}
          finally{report.disabled=false;}
        });
      }
    }catch(error){title.textContent=error.message||'Could not load contribution.';body.textContent='';}
  });
})();
