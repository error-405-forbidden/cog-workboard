const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const {load,fakeRTDB,fakeDocument,root}=require('./helpers.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){const runtime=load(),rtdb=fakeRTDB({siteMemos:{a:{text:'original',date:'2026-09-08',author:'A',projectTag:'ジムセレ',createdAt:'2026-09-08T01:00:00Z'}},staffProfiles:{s:{name:'Staff',profile:'profile',currentWork:'work',nextRequestDate:'2026-10-01'}},staffNotes:{l:{staffId:'s',text:'log',author:'A',createdAt:'2026-09-08T01:00:00Z'}}}),db=runtime.W.createDb(rtdb);const records=key=>Object.entries(rtdb.read(key)||{}).map(([id,value])=>{const doc={id,data:()=>value};return key==='siteMemos'?runtime.W.normalizeMemo(doc):key==='staffProfiles'?runtime.W.normalizeStaff(doc):runtime.W.normalizeComment(doc,key==='staffNotes'?'staffId':'memoId');});const ui=runtime.W.createRecordsUI({db:()=>db,records,loaded:()=>true,canWrite:()=>true,render(){}});return {...runtime,rtdb,db,ui,records};}
test('adapter awaits persisted additions and returns the generated id',async()=>{const {db,rtdb}=fixture();const ref=await db.collection('siteMemoComments').add({memoId:'a',text:'test',author:'A',createdAt:'date'});assert.equal(ref.id,'new1');assert.equal(rtdb.read('siteMemoComments/new1').text,'test');assert.equal((await db.collection('siteMemos').get()).docs[0].id,'a');});
test('unsubscribe detaches callbacks including an already queued initial snapshot',async()=>{const {db,rtdb}=fixture();let calls=0;const stop=db.collection('siteMemos').onSnapshot(()=>calls++);stop();await tick();rtdb.external('siteMemos/a/text','changed');assert.equal(calls,0);assert.equal(rtdb.listeners.get('siteMemos').size,0);});
test('non-overlapping edits preserve other fields, overlapping edits conflict atomically',async()=>{const {db,rtdb}=fixture();await db.doc('staffProfiles/s').updateChecked({profile:'new'},{profile:'profile'});assert.equal(rtdb.read('staffProfiles/s').nextRequestDate,'2026-10-01');await assert.rejects(db.doc('staffProfiles/s').updateChecked({profile:'stale'},{profile:'profile'}),err=>err.code==='conflict');assert.equal(rtdb.read('staffProfiles/s').profile,'new');});
test('two simultaneous saves cannot silently overwrite the same field',async()=>{const {db,rtdb}=fixture();const out=await Promise.allSettled(['one','two'].map(text=>db.doc('siteMemos/a').updateChecked({text},{text:'original'})));assert.equal(out.filter(x=>x.status==='fulfilled').length,1);assert.equal(out.filter(x=>x.status==='rejected').length,1);assert.equal(rtdb.read('siteMemos/a').text,'one');});
test('editing a remotely deleted record never recreates it and preserves its draft',async()=>{const {ui,rtdb}=fixture();ui.startEdit('memo','a');ui.input('memo','a','text','my unsaved work');rtdb.external('siteMemos/a',null);await ui.saveEdit('memo','a');assert.equal(rtdb.read('siteMemos/a'),null);assert.equal(ui.drafts.get('memo:a').draft.text,'my unsaved work');assert.match(ui.drafts.get('memo:a').msg,/削除/);});
test('editing only a memo body does not overwrite a remotely updated author',async()=>{const {ui,rtdb}=fixture();ui.startEdit('memo','a');ui.input('memo','a','text','new body');rtdb.external('siteMemos/a/author','Other');await ui.saveEdit('memo','a');assert.equal(rtdb.read('siteMemos/a').author,'Other');assert.equal(rtdb.read('siteMemos/a').text,'new body');});
test('saving one editor never clears a different record draft',async()=>{const {ui}=fixture();ui.startEdit('memo','a');ui.input('memo','a','text','new');const saving=ui.saveEdit('memo','a');ui.startEdit('staff','s');ui.input('staff','s','name','draft staff');await saving;assert.equal(ui.drafts.get('staff:s').draft.name,'draft staff');});
test('comment input event names match the rendered form and a double submit adds once',async()=>{const {ui,rtdb}=fixture();const doc=fakeDocument('<div id="root"></div>'),rootEl=doc.getElementById('root');ui.bind(rootEl);ui.openComposer('comment','a');const html=ui.thread('comment','a');assert.match(html,/data-wb-compose="text"/);await rootEl.dispatch('input',{target:{dataset:{wbCompose:'text',kind:'comment',id:'a'},value:'actual typed comment'}});await rootEl.dispatch('input',{target:{dataset:{wbCompose:'author',kind:'comment',id:'a'},value:'Writer'}});await Promise.all([ui.submit('comment','a'),ui.submit('comment','a')]);const saved=Object.values(rtdb.read('siteMemoComments'));assert.equal(saved.length,1);assert.equal(saved[0].text,'actual typed comment');assert.equal(saved[0].author,'Writer');assert.equal(saved[0].memoId,'a');});
test('failed comment and profile saves retain input and release busy state',async()=>{const {ui,rtdb}=fixture();ui.openComposer('staffnote','s');ui.input('staffnote','s','text','request draft',true);ui.startEdit('staff','s');ui.input('staff','s','profile','unsaved profile');rtdb.fail(true);await ui.submit('staffnote','s');await ui.saveEdit('staff','s');assert.equal(ui.composers.get('staffnote:s').draft.text,'request draft');assert.equal(ui.composers.get('staffnote:s').busy,false);assert.equal(ui.drafts.get('staff:s').draft.profile,'unsaved profile');assert.equal(ui.drafts.get('staff:s').busy,false);});
test('two-click deletion is scoped to the target and cleans up its timer on reset/dispose',()=>{const {W,clock}=load();let updates=0;const arm=W.createDeleteArm(()=>updates++);assert.equal(arm.press('a'),false);assert.equal(clock.jobs.size,1);assert.equal(arm.press('b'),false);assert.equal(clock.jobs.size,1);assert.equal(arm.isArmed('a'),false);assert.equal(arm.press('b'),true);assert.equal(clock.jobs.size,0);arm.press('c');arm.reset();assert.equal(clock.jobs.size,0);arm.press('d');arm.dispose();assert.equal(clock.jobs.size,0);assert.equal(arm.press('d'),false);assert(updates>0);});
test('staff log deletion failure is caught; leaving the section resets confirmation',async()=>{const {ui,rtdb,clock}=fixture();await ui.removeLog('l');assert.equal(clock.jobs.size,1);ui.resetConfirmation();assert.equal(clock.jobs.size,0);await ui.removeLog('l');rtdb.fail(true);await ui.removeLog('l');assert.equal(rtdb.read('staffNotes/l').text,'log');assert.match(ui.thread('staffnote','s'),/保存できませんでした/);});
test('threads collapse past 10 entries and expand in full on demand',()=>{const {ui,rtdb}=fixture();for(let i=0;i<14;i++)rtdb.external('staffNotes/gen'+i,{staffId:'s',text:'entry'+i,author:'A',createdAt:'2026-09-08T02:'+String(i).padStart(2,'0')+':00Z'});const collapsed=ui.thread('staffnote','s');assert.equal((collapsed.match(/class="comment-text"/g)||[]).length,10);assert.match(collapsed,/さらに表示（残り5件）/);assert.match(ui.composeTrigger('comment','a'),/data-wb-action="compose"/);ui.expandThread('staffnote','s');const expanded=ui.thread('staffnote','s');assert.equal((expanded.match(/class="comment-text"/g)||[]).length,15);assert.doesNotMatch(expanded,/さらに表示/);});
test('edit/compose/delete triggers render next to the name, not in a row below the body',()=>{const {ui}=fixture();const memoHtml=ui.memo({id:'a',text:'body text',date:'2026-09-08',author:'A',createdAt:'2026-09-08T01:00:00Z'});const headIdx=memoHtml.indexOf('project-note-head'),actionIdx=memoHtml.indexOf('data-wb-action="edit"'),textIdx=memoHtml.indexOf('project-note-text');assert.ok(headIdx>=0&&headIdx<actionIdx&&actionIdx<textIdx);assert.match(memoHtml,/row-actions/);const logHtml=ui.thread('staffnote','s');const logHeadIdx=logHtml.indexOf('comment-head'),logActionIdx=logHtml.indexOf('data-wb-action="edit"'),logTextIdx=logHtml.indexOf('comment-text');assert.ok(logHeadIdx>=0&&logHeadIdx<logActionIdx&&logActionIdx<logTextIdx);});
test('thread order can be flipped between newest-first (default) and oldest-first',()=>{const {ui,rtdb}=fixture();rtdb.external('staffNotes/l2',{staffId:'s',text:'second',author:'A',createdAt:'2026-09-09T00:00:00Z'});const newest=ui.thread('staffnote','s');const oldest=ui.thread('staffnote','s','oldest');assert.ok(newest.indexOf('second')<newest.indexOf('>log<'));assert.ok(oldest.indexOf('>log<')<oldest.indexOf('second'));});
test('a site memo added today gets a small pin badge (no emoji); older ones do not',()=>{const {W,ui}=fixture();const today=W.dateStr();const fresh={id:'m1',text:'today entry',date:today,author:'A',createdAt:today+'T03:00:00Z'};const old={id:'m2',text:'old entry',date:'2020-01-01',author:'A',createdAt:'2020-01-01T03:00:00Z'};assert.match(ui.memo(fresh),/pin-badge/);assert.doesNotMatch(ui.memo(fresh),/📌/);assert.doesNotMatch(ui.memo(old),/pin-badge/);});
test('a site memo has a delete button next to 編集/コメントする, and deletion is a two-click confirm',async()=>{const {ui,rtdb,clock}=fixture();const record={id:'a',text:'original',date:'2026-09-08',author:'A',createdAt:'2026-09-08T01:00:00Z'};const html=ui.memo(record);assert.match(html,/data-wb-action="delete"[^>]*data-kind="memo"[^>]*data-id="a"/);await ui.removeMemo('a');assert.equal(clock.jobs.size,1);assert.equal(ui.isArmed('a'),true);assert.notEqual(rtdb.read('siteMemos/a'),null);await ui.removeMemo('a');assert.equal(rtdb.read('siteMemos/a'),null);});
test('a memo comment has edit/delete like a staff log entry, and both work',async()=>{const {ui,rtdb,clock}=fixture();rtdb.external('siteMemoComments/c1',{memoId:'a',text:'a comment',author:'A',createdAt:'2026-09-08T02:00:00Z'});const html=ui.thread('comment','a');assert.match(html,/data-wb-action="edit"[^>]*data-kind="comment"[^>]*data-id="c1"/);assert.match(html,/data-wb-action="delete"[^>]*data-kind="comment"[^>]*data-id="c1"/);ui.startEdit('comment','c1');ui.input('comment','c1','text','edited comment');await ui.saveEdit('comment','c1');assert.equal(rtdb.read('siteMemoComments/c1').text,'edited comment');await ui.removeComment('c1');assert.equal(clock.jobs.size,1);assert.notEqual(rtdb.read('siteMemoComments/c1'),null);await ui.removeComment('c1');assert.equal(rtdb.read('siteMemoComments/c1'),null);});
test('W.pinBadge/isNewToday flag only today\'s timestamps, so the project list can show the same pin',()=>{const {W}=fixture();assert.equal(W.isNewToday(''),false);assert.equal(W.isNewToday(null),false);assert.equal(W.isNewToday('2020-01-01T00:00:00Z'),false);assert.equal(W.isNewToday(W.dateStr()+'T00:00:00Z'),true);assert.equal(W.pinBadge('2020-01-01T00:00:00Z'),'');assert.match(W.pinBadge(W.dateStr()+'T00:00:00Z'),/class="pin-badge"/);});
test('W.sortProjects floats the most recently active project to the top; untouched ones keep their original order at the bottom',()=>{const {W}=fixture();const tags=['A','B','C','D'];const notes=[{id:'n1',projectTag:'A',createdAt:'2026-09-01T00:00:00Z'},{id:'n2',projectTag:'B',createdAt:'2026-09-08T00:00:00Z'},{id:'n3',projectTag:'A',createdAt:'2026-09-05T00:00:00Z'}];assert.equal(W.sortProjects(tags,W.projectActivity(notes,[])).join(','),'B,A,C,D');});
test('W.projectActivity counts a comment as activity on its parent memo\'s project, bumping it above a memo-only project',()=>{const {W}=fixture();const tags=['A','B'];const notes=[{id:'n1',projectTag:'A',createdAt:'2026-09-05T00:00:00Z'},{id:'n2',projectTag:'B',createdAt:'2026-09-06T00:00:00Z'}];const comments=[{memoId:'n1',createdAt:'2026-09-09T00:00:00Z'}];const activity=W.projectActivity(notes,comments);assert.equal(activity.get('A'),'2026-09-09T00:00:00Z');assert.equal(W.sortProjects(tags,activity).join(','),'A,B');});
test('long memo/log bodies keep full text in the DOM behind a 2-line CSS clamp',()=>{const {ui}=fixture();const longText='0123456789'.repeat(8);const memoRecord={id:'m1',text:longText,date:'2026-09-08',author:'A',createdAt:'2026-09-08T01:00:00Z'};const collapsed=ui.memo(memoRecord);assert.match(collapsed,/続きを見る/);assert.match(collapsed,/class="text-clamp"/);assert.equal(collapsed.includes(longText),true);ui.expandText('memo','m1');const expanded=ui.memo(memoRecord);assert.doesNotMatch(expanded,/text-clamp/);assert.equal(expanded.includes(longText),true);assert.match(expanded,/閉じる/);ui.collapseText('memo','m1');assert.match(ui.memo(memoRecord),/続きを見る/);const shortMemo=ui.memo({id:'a',text:'short',date:'2026-09-08',author:'A',createdAt:'2026-09-08T01:00:00Z'});assert.doesNotMatch(shortMemo,/続きを見る/);});
test('staff profile deletion is a two-click confirm and a failure leaves the record intact',async()=>{const {ui,rtdb,clock}=fixture();await ui.removeStaff('s');assert.equal(clock.jobs.size,1);assert.equal(ui.isArmed('s'),true);ui.resetConfirmation();assert.equal(clock.jobs.size,0);assert.notEqual(rtdb.read('staffProfiles/s'),null);await ui.removeStaff('s');rtdb.fail(true);await ui.removeStaff('s');assert.notEqual(rtdb.read('staffProfiles/s'),null);assert.match(ui.errorFor('s'),/保存できませんでした/);assert.equal(ui.isDeleting('s'),false);rtdb.fail(false);await ui.removeStaff('s');await ui.removeStaff('s');assert.equal(rtdb.read('staffProfiles/s'),null);});
test('task log transactions append to the latest array instead of losing concurrent logs',async()=>{const {db,rtdb}=fixture();rtdb.external('tasks/t',{title:'Task',logs:[]});await Promise.all(['A','B'].map(text=>db.doc('tasks/t').mutate(current=>({...current,logs:current.logs.concat({text,date:'2026-09-08'})}))));assert.equal(rtdb.read('tasks/t').logs.map(x=>x.text).join(','),'A,B');});
test('manual legacy migration is idempotent and cannot overwrite an edited memo',async()=>{const {db,rtdb}=fixture();assert.equal(await db.doc('siteMemos/a').createIfAbsent({text:'legacy'}),false);assert.equal(rtdb.read('siteMemos/a').text,'original');assert.equal(await db.doc('siteMemos/new').createIfAbsent({text:'legacy'}),true);assert.equal(await db.doc('siteMemos/new').createIfAbsent({text:'legacy'}),false);});
test('focused Japanese input is not detached or replaced during a live render',()=>{const active={tagName:'TEXTAREA',getAttribute:()=>null};let replacements=0,creates=0;const rootEl={contains:n=>n===active,querySelectorAll:()=>[],addEventListener(){},replaceChildren(){replacements++;}};const {W}=load({document:{activeElement:active,createElement(){creates++;throw Error('Must not detach composing input');}}});W.replaceContent(rootEl,'latest server markup');assert.equal(replacements,0);assert.equal(creates,0);assert.equal(rootEl._pendingMarkup,'latest server markup');});
test('W.renameProject moves every memo under the old project tag to the new one, and leaves other projects alone',async()=>{
 const {W,db,rtdb}=fixture();
 rtdb.external('siteMemos/b',{text:'other project',date:'2026-09-09',author:'A',projectTag:'買取サファリ',createdAt:'2026-09-09T00:00:00Z'});
 rtdb.external('siteMemos/c',{text:'same project, second entry',date:'2026-09-09',author:'A',projectTag:'ジムセレ',createdAt:'2026-09-09T00:00:00Z'});
 const memos=Object.entries(rtdb.read('siteMemos')).map(([id,v])=>({...v,id}));
 const moved=await W.renameProject(db,memos,'ジムセレ','ジムセレ2');
 assert.equal(moved,2);
 assert.equal(rtdb.read('siteMemos/a').projectTag,'ジムセレ2');
 assert.equal(rtdb.read('siteMemos/c').projectTag,'ジムセレ2');
 assert.equal(rtdb.read('siteMemos/b').projectTag,'買取サファリ');
});
test('a site memo can have an editable title, shown as a heading and included in search',async()=>{
 const {W,ui,rtdb}=fixture();
 // no title set yet — no heading rendered
 assert.doesNotMatch(ui.memo({id:'a',text:'original',date:'2026-09-08',author:'A',createdAt:'2026-09-08T01:00:00Z'}),/project-note-title/);
 ui.startEdit('memo','a');ui.input('memo','a','title','サーバー移転のご案内');
 await ui.saveEdit('memo','a');
 assert.equal(rtdb.read('siteMemos/a').title,'サーバー移転のご案内');
 const record=W.normalizeMemo({id:'a',data:()=>rtdb.read('siteMemos/a')});
 const html=ui.memo(record);
 assert.match(html,/<h4 class="project-note-title">サーバー移転のご案内<\/h4>/);
 // findable by title, ANDed with another term from the body
 assert.deepEqual(W.searchMemos([record],'サーバー移転').map(m=>m.id),['a']);
 assert.deepEqual(W.searchMemos([record],'サーバー移転 original').map(m=>m.id),['a']);
 assert.deepEqual(W.searchMemos([record],'サーバー移転 存在しない').map(m=>m.id),[]);
});
test('W.searchMemos ANDs space-separated terms (ASCII or full-width) across body/author/project/date, case-insensitively',()=>{
 const {W}=load();
 const memos=[
  {id:'a',text:'DBの移管をエンジニアに依頼',author:'竹川',projectTag:'買取サファリ',date:'2026-09-10'},
  {id:'b',text:'アイキャッチ作成',author:'村上',projectTag:'ジムセレ',date:'2026-09-08'},
  {id:'c',text:'サーバー移管の連絡待ち',author:'竹川',projectTag:'金融メディアサイト群',date:'2026-09-05'}
 ];
 // single term
 assert.deepEqual(W.searchMemos(memos,'移管').map(m=>m.id),['a','c']);
 // two terms ANDed — both must be present somewhere in the memo
 assert.deepEqual(W.searchMemos(memos,'移管 竹川').map(m=>m.id),['a','c']);
 assert.deepEqual(W.searchMemos(memos,'移管 DB').map(m=>m.id),['a']);
 // full-width space also splits terms
 assert.deepEqual(W.searchMemos(memos,'移管　竹川').map(m=>m.id),['a','c']);
 // matches the project label (alias-resolved) and the date too
 assert.deepEqual(W.searchMemos(memos,'ジムセレ 村上').map(m=>m.id),['b']);
 assert.deepEqual(W.searchMemos(memos,'2026-09-10').map(m=>m.id),['a']);
 // case-insensitive
 assert.deepEqual(W.searchMemos(memos,'db').map(m=>m.id),['a']);
 // no match
 assert.deepEqual(W.searchMemos(memos,'移管 存在しない語').map(m=>m.id),[]);
 // blank query returns everything
 assert.equal(W.searchMemos(memos,'   ').length,3);
 assert.equal(W.searchTokens('  a　 b c ').join(','),'a,b,c');
});
test('memo dates use local days and project aliases stay compatible',()=>{const {W}=load();assert.equal(W.canonicalProject('共通・インフラ'),'共通/インフラ');assert.equal(W.createdDay('invalid'),'');assert.equal(W.esc('<img onerror="x">'),'&lt;img onerror=&quot;x&quot;&gt;');const list=[{id:'a',date:'2026-09-01',createdAt:''},{id:'b',date:'2026-09-02',createdAt:''}];assert.equal(W.sortMemos(list).map(n=>n.id).join(','),'b,a');assert.equal(W.sortMemos(list,'oldest').map(n=>n.id).join(','),'a,b');});
for(const page of ['index','notes'])test(page+' script starts with all real HTML ids and cleans up subscriptions on pagehide',async()=>{
 const doc=fakeDocument(fs.readFileSync(path.join(root,page+'.html'),'utf8')),rtdb=fakeRTDB(),events=new Map();let authHandler,anonymousCalls=0,signOutCalls=0;
 const user={uid:'google-user',email:'cogweb39@gmail.com',displayName:'User',isAnonymous:false};
 const auth={currentUser:user,onAuthStateChanged:fn=>{authHandler=fn;return()=>{};},signInAnonymously:async()=>{anonymousCalls++;},signOut:async()=>{signOutCalls++;},signInWithPopup:async()=>{}};
 const firebase={initializeApp(){},database:()=>rtdb,auth:()=>auth};firebase.auth.GoogleAuthProvider=function(){};
 const {context,clock}=load({document:doc,firebase,WorkboardFirebase:{},localStorage:{getItem:()=>'',setItem(){}},navigator:{},location:{reload(){}},addEventListener:(key,fn)=>events.set(key,fn)});
 vm.runInContext(fs.readFileSync(path.join(root,'assets',page+'-app.js'),'utf8'),context,{filename:page+'-app.js'});
 authHandler(user);await tick();await tick();
 assert.equal(anonymousCalls,0);assert.equal(signOutCalls,0);
 if(page==='index'){const date=doc.getElementById('boardDate');assert.match(date.value,/^\d{4}-\d{2}-\d{2}$/);auth.currentUser={uid:'anon',isAnonymous:true};authHandler(auth.currentUser);assert.equal(signOutCalls,0);assert.equal(doc.getElementById('appRoot').hidden,true);}
 events.get('pagehide')();assert([...rtdb.listeners.values()].every(set=>set.size===0));assert.equal(clock.jobs.size,0);
});
test('W.visibleProjects lists built-in, memo and added names, and hides deleted ones',()=>{
 const {W}=fixture();
 const list=W.visibleProjects(['ジムセレ','買取サファリ','その他','旧案件'],[{name:'新案件',removed:false},{name:'その他',removed:true},{name:'旧案件',removed:true}]);
 assert.equal(list.join(','),'ジムセレ,買取サファリ,新案件');
 assert.equal(W.projectKey('共通/インフラ.x').includes('/'),false);assert.equal(W.projectKey('共通/インフラ.x').includes('.'),false);
});
test('W.deleteProject removes the project\'s memos and their comments, leaves other projects, and hides the name',async()=>{
 const {W,db,rtdb}=fixture();
 rtdb.external('siteMemos/b',{text:'other',date:'2026-09-09',author:'A',projectTag:'買取サファリ',createdAt:'2026-09-09T00:00:00Z'});
 rtdb.external('siteMemoComments/c1',{memoId:'a',text:'on gym',author:'A',createdAt:'2026-09-09T00:00:00Z'});
 rtdb.external('siteMemoComments/c2',{memoId:'b',text:'on other',author:'A',createdAt:'2026-09-09T00:00:00Z'});
 const memos=Object.entries(rtdb.read('siteMemos')).map(([id,v])=>({...v,id})),comments=Object.entries(rtdb.read('siteMemoComments')).map(([id,v])=>({...v,id}));
 assert.equal(await W.deleteProject(db,memos,comments,'ジムセレ'),1);
 assert.equal(rtdb.read('siteMemos/a'),null);assert.equal(rtdb.read('siteMemoComments/c1'),null);
 assert.notEqual(rtdb.read('siteMemos/b'),null);assert.notEqual(rtdb.read('siteMemoComments/c2'),null);
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ')).removed,true);
 await W.setProjectRemoved(db,'ジムセレ',false);assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ')).removed,false);
});
test('W.renameProject hides the old name and keeps the new one listed even without memos',async()=>{
 const {W,db,rtdb}=fixture();
 await W.renameProject(db,[],'新案件','新案件2');
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('新案件')).removed,true);
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('新案件2')).removed,false);
});
test('サイト情報: 編集 creates the project document when missing, saves the fields, and links the URL',async()=>{
 const {W,db,rtdb}=fixture();
 const records=key=>Object.entries(rtdb.read(key)||{}).map(([id,value])=>key==='siteProjects'?W.normalizeSiteProject({id,data:()=>value}):({...value,id}));
 const ui=W.createRecordsUI({db:()=>db,records,loaded:()=>true,canWrite:()=>true,render(){}});
 const id=W.projectKey('ジムセレ');
 assert.match(ui.siteInfo('ジムセレ'),/（未入力）/);
 await ui.editSiteInfo(id,'ジムセレ');
 assert.equal(rtdb.read('siteProjects/'+id).name,'ジムセレ');assert.equal(ui.hasEditor('siteinfo',id),true);
 ui.input('siteinfo',id,'url','https://personalgym.co.jp/');ui.input('siteinfo',id,'server','Xserver');
 await ui.saveEdit('siteinfo',id);
 assert.equal(rtdb.read('siteProjects/'+id).server,'Xserver');assert.ok(rtdb.read('siteProjects/'+id).infoUpdatedAt);
 assert.match(ui.siteInfo('ジムセレ'),/<a href="https:\/\/personalgym\.co\.jp\/"/);
});
test('サイト情報 moves with a rename and is cleared when the project is deleted',async()=>{
 const {W,db,rtdb}=fixture();
 rtdb.external('siteProjects/'+W.projectKey('ジムセレ'),{name:'ジムセレ',removed:false,server:'Xserver',infoUpdatedAt:'2026-10-01T00:00:00Z'});
 const memos=Object.entries(rtdb.read('siteMemos')).map(([id,v])=>({...v,id}));
 await W.renameProject(db,memos,'ジムセレ','ジムセレ本番');
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ本番')).server,'Xserver');
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ')).server??null,null);
 await W.deleteProject(db,[],[],'ジムセレ本番');
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ本番')).server??null,null);
 assert.equal(rtdb.read('siteProjects/'+W.projectKey('ジムセレ本番')).removed,true);
});
test('W.parseLayout restores a saved order, keeps empty columns, drops unknown boxes and appends new ones to their default column',()=>{
 const {W}=fixture();const defaults=[['list'],['siteinfo'],['compose','history']];
 assert.equal(W.serializeLayout(W.parseLayout('list,history|siteinfo,compose|',defaults)),'list,history|siteinfo,compose|');
 assert.equal(W.serializeLayout(W.parseLayout('history,ghost|list|',defaults)),'history|list,siteinfo|compose');
 assert.equal(W.serializeLayout(W.parseLayout(undefined,defaults)),'list|siteinfo|compose,history');
});
test('editing a memo or a project\'s サイト情報 moves that project up the list',async()=>{
 const {W,ui,rtdb}=fixture();
 ui.startEdit('memo','a');ui.input('memo','a','text','edited');await ui.saveEdit('memo','a');
 const updated=rtdb.read('siteMemos/a').updatedAt;assert.ok(updated>'2026-09-08T01:00:00Z');
 const notes=[{id:'a',projectTag:'ジムセレ',createdAt:'2026-09-08T01:00:00Z',updatedAt:updated},{id:'b',projectTag:'買取サファリ',createdAt:'2026-09-09T00:00:00Z'}];
 assert.equal(W.sortProjects(['買取サファリ','ジムセレ','その他'],W.projectActivity(notes,[])).join(','),'ジムセレ,買取サファリ,その他');
 const info=[{name:'その他',removed:false,infoUpdatedAt:'2099-01-01T00:00:00Z'}];
 assert.equal(W.sortProjects(['買取サファリ','ジムセレ','その他'],W.projectActivity(notes,[],info))[0],'その他');
});
test('分類: groups put 未分類 first, and saving renames, deletes and reorders categories with their projects',async()=>{
 const {W,db,rtdb}=fixture();
 rtdb.external('siteProjects',{a:{name:'COG公式',category:'制作'},b:{name:'リセチケット',category:'金融'},c:{name:'ルアナ',category:'制作'},d:{name:'物販'}});
 rtdb.external('layout/siteCategories',{names:['制作','金融']});
 const projects=()=>Object.entries(rtdb.read('siteProjects')).map(([id,value])=>W.normalizeSiteProject({id,data:()=>value}));
 const fix=list=>list.map(p=>({...p,id:W.projectKey(p.name)}));
 const categories=W.normalizeCategories(rtdb.read('layout/siteCategories'));
 const groups=W.groupProjects(['リセチケット','COG公式','物販','ルアナ'],fix(projects()),categories);
 assert.equal(JSON.stringify(groups.map(g=>[g.name,g.projects.join()])),JSON.stringify([['未分類','物販'],['制作','COG公式,ルアナ'],['金融','リセチケット']]));
 assert.equal(W.categoryRowsError([{from:'制作',to:'制作'},{from:null,to:'制作'}]),'同じ名前の分類があります。');
 assert.equal(W.categoryRowsError([{from:null,to:'未分類'}]),'「未分類」は分類名に使えません。');
 await W.saveCategories(db,projects(),categories,[{from:null,to:'和田さん対応'},{from:'制作',to:'制作サイト'}]);
 assert.equal(W.normalizeCategories(rtdb.read('layout/siteCategories')).join(),'和田さん対応,制作サイト');
 assert.equal(rtdb.read('siteProjects/a/category'),'制作サイト');assert.equal(rtdb.read('siteProjects/c/category'),'制作サイト');
 assert.equal(rtdb.read('siteProjects/b/category'),'');
});

test('一覧のバッジ: same text gets the same color, fixed colors stay, and renaming to an old alias name is refused with a message',()=>{
 const {W}=fixture();
 const p=(name,maintBadge,removed=false)=>({id:W.projectKey(name),name,maintBadge,removed,_raw:{name}});
 const sites=[p('A','第3金/月'),p('B','第3金/月'),p('C','2・8月/半年'),p('D','保守なし'),p('E','不定期'),p('F','毎月末',true)];
 const colors=W.badgeColors(sites);
 assert.equal(colors.get('第3金/月'),colors.get('第3金/月'));
 assert.notEqual(colors.get('第3金/月'),colors.get('2・8月/半年'));
 assert.equal(colors.get('保守なし'),W.BADGE_FIXED['保守なし']);
 assert.equal(colors.get('不定期'),W.BADGE_FIXED['不定期']);
 assert.equal(colors.has('毎月末'),false);
 assert.equal(W.projectBadge('A',sites),'第3金/月');
 assert.equal(W.projectBadge('F',sites),'');
 assert.match(W.renameError('買取サファリ','チケット買取',['チケット買取']),/旧名/);
 assert.equal(W.renameError('チケット買取','チケット買取',['チケット買取']),null);
 assert.equal(W.renameError('ジムセレ','新案件',['ジムセレ','新案件']),'その名前の案件はすでにあります。');
 assert.equal(W.renameError('ジムセレ2','ジムセレ',['ジムセレ']),'');
});
