(function () {
  'use strict';
  const W=Workboard, E=W.esc, $=id=>document.getElementById(id);
  firebase.initializeApp(WorkboardFirebase);
  const auth=firebase.auth(), db=W.createDb(firebase.database());
  const layout=W.createLayout({editButton:$('layoutEdit'),resetButton:$('layoutReset'),statusEl:$('layoutStatus')});
  const collections=['siteMemos','siteMemoComments','siteProjects','staffProfiles','staffNotes'];
  const records=Object.fromEntries(collections.map(key=>[key,[]]));
  const states=Object.fromEntries(collections.map(key=>[key,'loading']));
  const disposers=[], dateTimers=new Map(), dateState=new Map();
  let currentView='notes', currentProject='ジムセレ', currentStaffId=null, authReady=false, activeUid=null, generation=0, signingIn=false, adding=false, staffLogOrder='newest', currentProjectPicked=false;
  let noteBusy=false, noteComposeOpen=false, renameOpen=false, renameBusy=false, addProjectOpen=false, projectBusy=false;
  const projectDeleteArm=W.createDeleteArm(()=>syncDeleteProject());
  // 分類 (shared list at layout/siteCategories) and which groups are open (per browser).
  let siteCategories=[];const categoryFold=W.createFoldState();
  let ui, unbindHistory, unbindSiteInfo, unbindStaff, unbindStaffLog;
  // "Unseen" project tracking (per-browser, shared with index.html via the same
  // localStorage key/origin): a project stays flagged until you actually open it,
  // not just for a fixed number of days. The one-time "mark everything that
  // already existed as seen" bootstrap pass must be remembered across reloads
  // (not just for the current page load) — otherwise every reload re-treats any
  // not-yet-tracked tag as "already seen" before you ever get a chance to see it
  // flagged, which silently swallows every genuinely new tag forever.
  let seenActivity={},seenBootstrapped=false;
  try{seenActivity=JSON.parse(localStorage.getItem('wb_seen_projects_v2')||'{}');seenBootstrapped=localStorage.getItem('wb_seen_bootstrapped_v2')==='1';}catch(e){seenActivity={};seenBootstrapped=false;}
  function saveSeen(){try{localStorage.setItem('wb_seen_projects_v2',JSON.stringify(seenActivity));}catch(e){}}
  function markBootstrapped(){seenBootstrapped=true;try{localStorage.setItem('wb_seen_bootstrapped_v2','1');}catch(e){}}
  function markSeen(tag,activity){const latest=activity.get(tag);if(latest&&seenActivity[tag]!==latest){seenActivity[tag]=latest;saveSeen();}}
  function projectActivity(){return W.projectActivity(records.siteMemos,records.siteMemoComments,records.siteProjects);}
  function createUI(){
    if(unbindHistory)unbindHistory();if(unbindSiteInfo)unbindSiteInfo();if(unbindStaff)unbindStaff();if(unbindStaffLog)unbindStaffLog();if(ui)ui.dispose();
    ui=W.createRecordsUI({db:()=>db,records:key=>records[key],loaded:key=>states[key]==='ready',error:key=>states[key]==='error',canWrite:key=>authReady&&states[key]==='ready',categories:()=>siteCategories,render:force=>{if(currentView==='notes')renderHistory(force);else renderStaff(force);}});
    unbindHistory=ui.bind($('history'));unbindSiteInfo=ui.bind($('siteInfo'));unbindStaff=ui.bind($('staffDetail'));unbindStaffLog=ui.bind($('staffLogPane'));
  }
  function status(){
    const required=currentView==='notes'?['siteMemos','siteMemoComments']:['staffProfiles','staffNotes'];
    const error=required.some(key=>states[key]==='error');
    $('status').hidden=authReady&&!error&&required.every(key=>states[key]==='ready');
    $('status').className='status'+(error?' error':'');
    $('status').textContent=error?'読み込めませんでした。時間をおいて再度開いてください。':'読み込み中…';
    $('notesView').hidden=currentView!=='notes'||!authReady;
    $('staffView').hidden=currentView!=='staff'||!authReady;
    $('staffAdd').disabled=!authReady||states.staffProfiles!=='ready'||adding;
    $('staffAddMobile').disabled=$('staffAdd').disabled;
    $('noteAddToggle').disabled=!authReady||states.siteMemos!=='ready';
    $('noteSubmit').disabled=!authReady||noteBusy||states.siteMemos!=='ready';
    $('renameProjectBtn').disabled=!authReady||states.siteMemos!=='ready';
    $('renameProjectSave').disabled=!authReady||renameBusy||states.siteMemos!=='ready';
    const projectsReady=authReady&&states.siteMemos==='ready'&&states.siteMemoComments==='ready'&&states.siteProjects==='ready';
    $('projectAdd').disabled=!projectsReady||projectBusy;$('projectAddMobile').disabled=$('projectAdd').disabled;$('categoryEdit').disabled=!projectsReady;$('addProjectSave').disabled=!projectsReady||projectBusy;
    $('deleteProjectBtn').disabled=!projectsReady||projectBusy;
  }
  function syncDeleteProject(){
    const armed=projectDeleteArm.isArmed(currentProject),count=records.siteMemos.filter(n=>n.projectTag===currentProject).length;
    $('deleteProjectBtn').classList.toggle('armed',armed);
    $('deleteProjectBtn').textContent=projectBusy?'削除中…':armed?'本当に削除？'+(count?'（メモ'+count+'件も消えます）':'')+'もう一度クリック':'案件を削除';
  }
  // Project list = built-in TAGS + tags found in memos + names added via 「＋」,
  // minus deleted ones (see W.visibleProjects).
  function visibleProjects(){return W.visibleProjects(W.TAGS.concat(records.siteMemos.map(n=>n.projectTag)),records.siteProjects);}
  function showView(view){currentView=view;ui.resetConfirmation();$('navNotes').setAttribute('aria-pressed',String(view==='notes'));$('navStaff').setAttribute('aria-pressed',String(view==='staff'));status();if(view==='staff')renderStaff();else render();}
  $('navNotes').addEventListener('click',()=>showView('notes'));
  $('navStaff').addEventListener('click',()=>showView('staff'));
  function closeNoteCompose(){noteComposeOpen=false;$('noteForm').hidden=true;$('noteAddToggle').textContent='＋ 新しい記録を追加';}
  function closeRename(){renameOpen=false;$('renameProjectForm').hidden=true;$('renameProjectError').hidden=true;}
  // Search bypasses the project selection and shows matches from every project,
  // so picking a project from the sidebar drops back out of search.
  function clearMemoSearch(){$('memoSearch').value='';$('memoSearchClear').hidden=true;}
  function chooseProject(tag){currentProject=tag;ui.resetConfirmation();projectDeleteArm.reset();$('projectError').hidden=true;closeNoteCompose();closeRename();clearMemoSearch();render(true);}
  $('memoSearch').addEventListener('input',()=>{$('memoSearchClear').hidden=!$('memoSearch').value.trim();renderHistory();});
  $('memoSearchClear').addEventListener('click',()=>{clearMemoSearch();renderHistory();});
  // Renaming only ever touches siteMemos.projectTag (see W.renameProject) — a
  // task's own 案件タグ is a separate concept and is intentionally left alone.
  $('renameProjectBtn').addEventListener('click',()=>{
    renameOpen=!renameOpen;$('renameProjectForm').hidden=!renameOpen;$('renameProjectError').hidden=true;
    if(renameOpen){$('renameProjectInput').value=W.labelTag(currentProject);$('renameProjectInput').focus();}
  });
  $('renameProjectCancel').addEventListener('click',closeRename);
  $('renameProjectSave').addEventListener('click',async()=>{
    if(renameBusy||states.siteMemos!=='ready'||!authReady)return;
    const raw=$('renameProjectInput').value.trim();
    if(!raw){$('renameProjectError').textContent='新しい案件名を入力してください。';$('renameProjectError').hidden=false;return;}
    const newTag=W.canonicalProject(raw);
    if(newTag===currentProject){closeRename();return;}
    if(visibleProjects().includes(newTag)){$('renameProjectError').textContent='その名前の案件はすでにあります。';$('renameProjectError').hidden=false;return;}
    const oldTag=currentProject;renameBusy=true;status();$('renameProjectError').hidden=true;
    try{
      await W.renameProject(db,records.siteMemos,oldTag,newTag);
      if(oldTag in seenActivity){seenActivity[newTag]=seenActivity[oldTag];delete seenActivity[oldTag];saveSeen();}
      currentProject=newTag;closeRename();render(true);
    }catch(err){$('renameProjectError').textContent='変更できませんでした。もう一度お試しください。';$('renameProjectError').hidden=false;}
    finally{renameBusy=false;status();}
  });
  function closeAddProject(){addProjectOpen=false;$('addProjectForm').hidden=true;$('addProjectError').hidden=true;}
  function toggleAddProject(){
    addProjectOpen=!addProjectOpen;$('addProjectForm').hidden=!addProjectOpen;$('addProjectError').hidden=true;
    if(addProjectOpen){closeRename();$('addProjectInput').value='';fillCategorySelect($('addProjectCategory'));$('addProjectInput').focus();}
  }
  $('projectAdd').addEventListener('click',toggleAddProject);$('projectAddMobile').addEventListener('click',toggleAddProject);
  $('addProjectCancel').addEventListener('click',closeAddProject);
  async function saveAddProject(){
    if(projectBusy||!authReady||states.siteProjects!=='ready')return;
    const raw=$('addProjectInput').value.trim();
    if(!raw){$('addProjectError').textContent='案件名を入力してください。';$('addProjectError').hidden=false;return;}
    const tag=W.canonicalProject(raw);
    if(visibleProjects().includes(tag)){$('addProjectError').textContent='その名前の案件はすでにあります。';$('addProjectError').hidden=false;return;}
    projectBusy=true;status();$('addProjectError').hidden=true;
    const category=$('addProjectCategory').value;
    try{await W.setProjectRemoved(db,tag,false);if(category)await W.setProjectCategory(db,tag,category);closeAddProject();chooseProject(tag);}
    catch(err){$('addProjectError').textContent='追加できませんでした。もう一度お試しください。';$('addProjectError').hidden=false;}
    finally{projectBusy=false;status();}
  }
  $('addProjectSave').addEventListener('click',saveAddProject);
  $('addProjectInput').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void saveAddProject();}});
  // Deleting a project removes all of its memos and their comments (two-click confirm).
  $('deleteProjectBtn').addEventListener('click',async()=>{
    if(projectBusy||!authReady||states.siteProjects!=='ready')return;
    if(!projectDeleteArm.press(currentProject))return;
    const tag=currentProject;projectBusy=true;status();syncDeleteProject();$('projectError').hidden=true;
    try{
      await W.deleteProject(db,records.siteMemos,records.siteMemoComments,tag);
      delete seenActivity[tag];saveSeen();
      currentProject=W.sortProjects(visibleProjects().filter(t=>t!==tag),projectActivity())[0]||'SNS・その他';closeRename();closeNoteCompose();render(true);
    }catch(err){$('projectError').textContent='案件を削除できませんでした。もう一度お試しください。';$('projectError').hidden=false;}
    finally{projectBusy=false;status();syncDeleteProject();}
  });
  $('noteAddToggle').addEventListener('click',()=>{
    noteComposeOpen=!noteComposeOpen;$('noteForm').hidden=!noteComposeOpen;$('noteAddToggle').textContent=noteComposeOpen?'－ 閉じる':'＋ 新しい記録を追加';
    if(noteComposeOpen)$('noteText').focus();
  });
  try{$('noteAuthorInput').value=(localStorage.getItem('wb_me')||'').trim();}catch(e){}
  $('noteDate').value=W.dateStr();
  $('noteForm').addEventListener('submit',async e=>{
    e.preventDefault();
    if(noteBusy||states.siteMemos!=='ready'||!authReady)return;
    const title=$('noteTitle').value.trim(), text=$('noteText').value.trim(), date=$('noteDate').value, author=$('noteAuthorInput').value.trim()||'匿名';
    if(!text||!date){$('noteError').textContent='メモと記録日を入力してください。';$('noteError').hidden=false;return;}
    noteBusy=true;status();$('noteError').hidden=true;
    try{
      await db.collection('siteMemos').add({projectTag:currentProject,title,text,date,author,createdAt:new Date().toISOString()});
      try{localStorage.setItem('wb_me',author);}catch(err){}
      $('noteTitle').value='';$('noteText').value='';$('noteDate').value=W.dateStr();closeNoteCompose();
    }catch(err){$('noteError').textContent='追記できませんでした。入力内容は残っています。接続を確認してもう一度追記してください。';$('noteError').hidden=false;}
    finally{noteBusy=false;status();}
  });
  function renderProjects(){
    const activity=projectActivity();
    // First time this browser sees the feature, treat all existing activity as
    // already seen so the whole history doesn't light up at once.
    if(!seenBootstrapped&&states.siteMemos==='ready'&&states.siteMemoComments==='ready'){for(const [tag,ts] of activity)if(!(tag in seenActivity))seenActivity[tag]=ts;saveSeen();markBootstrapped();}
    const visible=visibleProjects();
    // A project deleted elsewhere (or by this tab) must not stay selected.
    if(states.siteProjects==='ready'&&!projectBusy&&!visible.includes(currentProject)&&visible.length)currentProject=W.sortProjects(visible,activity)[0];
    const projects=W.sortProjects([...new Set(visible.concat([currentProject]))],activity);
    // Before the user has ever picked a project themselves, default to whichever
    // one is actually most relevant (top of the recency sort) instead of always
    // ジムセレ — otherwise the sort order and the default selection disagree.
    if(!currentProjectPicked&&states.siteMemos==='ready'&&projects.length){currentProject=projects[0];currentProjectPicked=true;}
    // Stays flagged until you open the project (markSeen in renderHistory), not
    // for a fixed number of days — a triangle at the row's left edge since the
    // list is too narrow for badge text without wrapping.
    const isNew=tag=>{const latest=activity.get(tag);return !!latest&&latest!==seenActivity[tag];};
    const countLabel=tag=>states.siteMemos==='ready'?records.siteMemos.filter(n=>n.projectTag===tag).length+'件':'—';
    const projectButton=tag=>{const b=document.createElement('button');b.type='button';b.className='project-button'+(isNew(tag)?' pinned':'');if(isNew(tag))b.title='未確認の更新あり';b.setAttribute('aria-pressed',String(tag===currentProject));b.innerHTML='<span class="project-name">'+E(W.labelTag(tag))+'</span><span class="project-count">'+countLabel(tag)+'</span>';b.addEventListener('click',()=>chooseProject(tag));return b;};
    const groups=W.groupProjects(projects,records.siteProjects,siteCategories);
    W.renderProjectGroups($('projectList'),{groups,current:currentProject,fold:categoryFold,projectButton,hasUnseen:isNew,onToggle:renderProjects});
    W.renderProjectOptions($('projectSelect'),groups,tag=>W.labelTag(tag)+(states.siteMemos==='ready'?'（'+countLabel(tag)+'）':''));$('projectSelect').value=currentProject;
  }
  function fillCategorySelect(select){select.replaceChildren(...[['',W.UNCATEGORIZED+'（分類は後からでも可）']].concat(siteCategories.map(n=>[n,n])).map(([v,t])=>{const o=document.createElement('option');o.value=v;o.textContent=t;return o;}));}
  const categoryEditor=W.createCategoryEditor({panel:$('categoryPanel'),toggle:$('categoryEdit'),db:()=>db,siteProjects:()=>records.siteProjects,categories:()=>siteCategories,projects:()=>W.sortProjects([...new Set(visibleProjects().concat([currentProject]))],projectActivity()),canWrite:()=>authReady&&states.siteProjects==='ready',saved:()=>{}});
  $('projectSelect').addEventListener('change',e=>chooseProject(e.target.value));
  $('noteSort').addEventListener('change',()=>renderHistory());
  function renderHistory(force=false){
    const order=$('noteSort').value;
    const query=$('memoSearch').value;
    const searching=W.searchTokens(query).length>0;
    $('siteColumns').classList.toggle('searching',searching);
    if(!searching)W.replaceContent($('siteInfo'),ui.siteInfo(currentProject),!force);
    if(searching){
      const hits=W.sortMemos(W.searchMemos(records.siteMemos,query),order);
      const content=hits.map(n=>'<p class="memo-hit-project">'+E(W.labelTag(n.projectTag))+'</p>'+ui.memo(n,order)).join('');
      $('projectHeading').textContent='検索結果：'+hits.length+'件';
      W.replaceContent($('history'),content?'<div class="note-history">'+content+'</div>':'<div class="note-empty"><strong>「'+E(query.trim())+'」に一致する記録はありません</strong></div>',!force);
      return;
    }
    const full=W.sortMemos(records.siteMemos.filter(n=>n.projectTag===currentProject),order);
    const collapsed=full.length>10&&!ui.isThreadExpanded('memolist',currentProject),list=collapsed?full.slice(0,10):full;
    const content=(collapsed?ui.moreButton('memolist',currentProject,full.length-list.length):'')+list.map(n=>ui.memo(n,order)).join('')+ui.orphanMemos(currentProject);
    W.replaceContent($('history'), content?'<div class="note-history">'+content+'</div>':'<div class="note-empty">'+(states.siteMemos==='ready'?'<strong>まだ記録はありません</strong>':'読み込み中です…')+'</div>',!force);
    // Only counts as "confirmed" while the notes tab is actually on screen. Re-render
    // the project list immediately if this cleared a flag, instead of waiting for
    // the next unrelated render to catch up.
    if(currentView==='notes'){const before=seenActivity[currentProject];markSeen(currentProject,projectActivity());if(seenActivity[currentProject]!==before)renderProjects();}
  }
  function render(force=false){renderProjects();$('projectHeading').textContent=W.labelTag(currentProject);syncDeleteProject();renderHistory(force);}
  function chooseStaff(id){currentStaffId=id;ui.resetConfirmation();renderStaff(true);}
  function renderStaffList(){
    const list=records.staffProfiles.slice().sort((a,b)=>a.name.localeCompare(b.name,'ja'));
    $('staffList').replaceChildren();$('staffSelect').replaceChildren();
    list.forEach(p=>{const b=document.createElement('button');b.type='button';b.className='project-button';b.setAttribute('aria-pressed',String(p.id===currentStaffId));b.innerHTML='<span class="project-name">'+E(p.name||'（名前未設定）')+'</span>';b.addEventListener('click',()=>chooseStaff(p.id));$('staffList').append(b);const opt=document.createElement('option');opt.value=p.id;opt.textContent=p.name||'（名前未設定）';$('staffSelect').append(opt);});
    if(currentStaffId)$('staffSelect').value=currentStaffId;
  }
  $('staffSelect').addEventListener('change',e=>chooseStaff(e.target.value));
  $('staffLogSort').addEventListener('change',()=>{staffLogOrder=$('staffLogSort').value;renderStaff(true);});
  async function addStaff(){
    if(adding||!authReady||states.staffProfiles!=='ready')return;
    const session=generation;adding=true;status();
    try{const data={name:'新しい外注さん',profile:'',currentWork:'',updatedAt:new Date().toISOString()};const ref=await db.collection('staffProfiles').add(data);if(session!==generation)return;currentStaffId=ref.id;
      if(!records.staffProfiles.some(p=>p.id===ref.id))records.staffProfiles.push(W.normalizeStaff({id:ref.id,data:()=>data}));
      ui.startEdit('staff',ref.id);renderStaff(true);
    }catch(err){if(session===generation){$('status').hidden=false;$('status').className='status error';$('status').textContent=W.message(err);}}
    finally{if(session===generation){adding=false;$('staffAdd').disabled=false;$('staffAddMobile').disabled=false;}}
  }
  $('staffAdd').addEventListener('click',addStaff);$('staffAddMobile').addEventListener('click',addStaff);
  function renderStaff(force=false){
    let p=records.staffProfiles.find(p=>p.id===currentStaffId);
    if(!p&&currentStaffId)p=ui.editingRecord('staff',currentStaffId);
    if(!p){p=records.staffProfiles.slice().sort((a,b)=>a.name.localeCompare(b.name,'ja'))[0];currentStaffId=p?p.id:null;}
    renderStaffList();
    if(!p){W.replaceContent($('staffDetail'),'<div class="note-empty">'+(states.staffProfiles==='ready'?'<strong>まだ外注さんが登録されていません</strong><p>「＋」から追加してください。</p>':'読み込み中です…')+'</div>',!force);W.replaceContent($('staffLog'),'',!force);W.replaceContent($('staffLogActions'),'',!force);return;}
    const present=records.staffProfiles.some(r=>r.id===p.id), next=dateState.get(p.id)||{}, disabled=!authReady||states.staffProfiles!=='ready'||next.busy||!present;
    const nextRow='<div class="staff-next"><label for="staffNextDate">次回依頼日</label><input type="date" id="staffNextDate" value="'+E(next.busy?next.value:p.nextRequestDate||'')+'" data-id="'+E(p.id)+'"'+(disabled?' disabled':'')+'>'+ '<button type="button" class="next-clear" data-next-clear="'+E(p.id)+'"'+(disabled?' disabled':'')+'>クリア</button><span class="saved-flag"'+(next.saved?'':' hidden')+'>保存しました</span>'+(next.error?'<span class="form-msg" role="alert">'+E(next.error)+'</span>':'')+'</div>';
    const updated=p.updatedAt?W.createdDay(p.updatedAt):'';
    // Edit/delete sit next to the name itself instead of a separate row far below the content.
    const headActions='<span class="row-actions"><button type="button" data-wb-action="edit" data-kind="staff" data-id="'+E(p.id)+'"'+(!present||!authReady||states.staffProfiles!=='ready'?' disabled':'')+'>編集</button><button type="button" data-wb-action="delete" data-kind="staff" data-id="'+E(p.id)+'"'+(!present||!authReady||states.staffProfiles!=='ready'||ui.isDeleting(p.id)?' disabled':'')+'>'+(ui.isArmed(p.id)?'本当に削除？もう一度クリック':'削除')+'</button></span>';
    const errorMsg=ui.errorFor(p.id)?'<div class="form-msg" role="alert">'+E(ui.errorFor(p.id))+'</div>':'';
    const body=ui.hasEditor('staff',p.id)?'<div class="staff-profile">'+ui.form('staff',p.id)+'</div>':'<div class="staff-profile"><div class="staff-name-row"><div class="staff-name">'+E(p.name||'（名前未設定）')+'</div>'+headActions+'</div>'+errorMsg+'<div class="staff-section"><div class="staff-section-label">プロフィール</div><p class="project-note-text">'+E(p.profile||'（未入力）')+'</p></div><div class="staff-section"><div class="staff-section-label">依頼している内容</div><p class="project-note-text">'+E(p.currentWork||'（未入力）')+'</p></div>'+(updated?'<p class="staff-updated">最終更新：'+E(updated)+'</p>':'')+'</div>';
    W.replaceContent($('staffDetail'),nextRow+body,!force);
    W.replaceContent($('staffLogActions'),ui.composeTrigger('staffnote',p.id),!force);
    W.replaceContent($('staffLog'),ui.thread('staffnote',p.id,staffLogOrder),!force);
  }
  async function saveStaffNextDate(id,value){
    const p=records.staffProfiles.find(p=>p.id===id);if(!p||!authReady||states.staffProfiles!=='ready'||dateState.get(id)?.busy)return;
    const session=generation, item={busy:true,value,error:'',saved:false};dateState.set(id,item);clearTimeout(dateTimers.get(id));renderStaff(true);
    try{await db.doc('staffProfiles/'+id).updateChecked({nextRequestDate:value||null},{nextRequestDate:p._raw.nextRequestDate});if(session!==generation)return;item.saved=true;dateTimers.set(id,setTimeout(()=>{item.saved=false;dateTimers.delete(id);if(currentStaffId===id)renderStaff();},2000));}
    catch(err){if(session===generation)item.error=W.message(err);}
    finally{if(session===generation){item.busy=false;renderStaff(true);}}
  }
  $('staffDetail').addEventListener('change',e=>{if(e.target.id==='staffNextDate')void saveStaffNextDate(e.target.dataset.id,e.target.value);});
  $('staffDetail').addEventListener('click',e=>{const b=e.target.closest('[data-next-clear]');if(b&&!b.disabled)void saveStaffNextDate(b.dataset.nextClear,'');});
  function stopData(){layout.disconnect();categoryEditor.close();siteCategories=[];generation++;disposers.splice(0).forEach(stop=>stop());dateTimers.forEach(clearTimeout);dateTimers.clear();dateState.clear();adding=false;}
  function connectData(){
    stopData();const session=generation;layout.connect(db);
    const normalizers={siteMemos:W.normalizeMemo,siteMemoComments:doc=>W.normalizeComment(doc,'memoId'),siteProjects:W.normalizeSiteProject,staffProfiles:W.normalizeStaff,staffNotes:doc=>W.normalizeComment(doc,'staffId')};
    collections.forEach(key=>{
      states[key]='loading';let timer=setTimeout(()=>{if(session===generation){states[key]='error';status();}},12000);disposers.push(()=>clearTimeout(timer));
      disposers.push(db.collection(key).onSnapshot(snap=>{if(session!==generation)return;clearTimeout(timer);records[key]=snap.docs.map(normalizers[key]);states[key]='ready';status();if(currentView==='notes')render();else renderStaff();},()=>{if(session!==generation)return;clearTimeout(timer);states[key]='error';status();if(currentView==='notes')renderHistory();else renderStaff();}));
    });
    disposers.push(db.collection('layout').onSnapshot(snap=>{if(session!==generation)return;const d=snap.docs.find(x=>x.id==='siteCategories');siteCategories=W.normalizeCategories(d&&d.data());if(currentView==='notes')render();},()=>{}));
    status();
  }
  createUI();
  const stopAuth=auth.onAuthStateChanged(user=>{
    if(user){if(activeUid===user.uid&&authReady)return;activeUid=user.uid;authReady=true;createUI();connectData();return;}
    activeUid=null;authReady=false;stopData();collections.forEach(key=>{records[key]=[];states[key]='loading';});createUI();status();
    // Reuse an existing Google/anonymous session; never replace another tab's login.
    if(!signingIn){signingIn=true;auth.signInAnonymously().catch(err=>{$('status').hidden=false;$('status').className='status error';$('status').textContent='接続できませんでした。時間をおいて再度開いてください。';}).finally(()=>{signingIn=false;});}
  });
  window.addEventListener('pagehide',()=>{authReady=false;stopAuth();stopData();unbindHistory();unbindSiteInfo();unbindStaff();unbindStaffLog();ui.dispose();projectDeleteArm.dispose();});
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
})();
