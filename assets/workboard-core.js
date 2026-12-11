(function (global) {
  'use strict';
  const W = global.Workboard = {};
  W.TAGS = ['金融メディア', 'チケット買取', 'ジムセレ', '自社', '共通・インフラ', '物販', 'SNS・その他'];
  // 2026-11-26 タグ再編：古いタグ名はデータを書き換えず、読み込み時に新しい名前へ読み替える。
  W.TAG_ALIAS = {'金融メディアサイト群':'金融メディア', '買取サファリ':'チケット買取', '自社サイト':'自社', '共通/インフラ':'共通・インフラ', 'SNS':'SNS・その他', 'その他':'SNS・その他'};
  W.tagAliasesOf = name => Object.keys(W.TAG_ALIAS).filter(k => W.TAG_ALIAS[k] === name);
  W.esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  W.canonicalProject = tag => W.TAG_ALIAS[tag] || String(tag || 'SNS・その他');
  W.labelTag = tag => W.TAG_ALIAS[tag] || tag;
  W.isoDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';
  W.dateStr = (date = new Date()) => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  W.createdDay = timestamp => { const d = new Date(timestamp); return Number.isNaN(d.getTime()) ? '' : W.dateStr(d); };
  W.toMD = value => { const s = W.isoDay(value); return s ? Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) : ''; };
  W.isNewToday = value => !!value && W.createdDay(value) === W.dateStr();
  // Shared "added today" pin — used both on a memo itself and on the project-list
  // entry that contains it, so a fresh addition is visible without opening it.
  W.pinBadge = value => W.isNewToday(value) ? '<span class="pin-badge">【' + W.toMD(value) + '】</span>' : '';
  W.equal = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
  W.failure = (code, message) => Object.assign(new Error(message), {code});
  W.message = err => err && ['conflict', 'missing'].includes(err.code) ? err.message : '保存できませんでした。入力内容は残っています。接続を確認して再度お試しください。';
  W.normalizeMemo = doc => {
    const raw = doc.data() || {};
    return {...raw, _raw:raw, id:doc.id, projectTag:W.canonicalProject(raw.projectTag), title:String(raw.title || ''), text:String(raw.text || ''), date:W.isoDay(raw.date) || W.createdDay(raw.createdAt), author:String(raw.author || '未設定'), createdAt:String(raw.createdAt || '')};
  };
  W.normalizeComment = (doc, foreignKey) => {
    const raw = doc.data() || {};
    return {...raw, _raw:raw, id:doc.id, [foreignKey]:String(raw[foreignKey] || ''), text:String(raw.text || ''), author:String(raw.author || '匿名'), createdAt:String(raw.createdAt || '')};
  };
  W.normalizeStaff = doc => {
    const raw = doc.data() || {};
    return {...raw, _raw:raw, id:doc.id, name:String(raw.name || ''), profile:String(raw.profile || ''), currentWork:String(raw.currentWork || ''), nextRequestDate:W.isoDay(raw.nextRequestDate), updatedAt:String(raw.updatedAt || '')};
  };
  W.sortMemos = (list, order = 'newest') => {
    const sorted = list.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return order === 'oldest' ? sorted : sorted.reverse();
  };
  // Free-text memo search. The query is split on runs of ASCII or full-width
  // (　) spaces into terms that are ANDed together — every term must appear
  // (case-insensitive) somewhere in the memo's title, body, author, project
  // label or date. A blank query matches everything.
  W.searchTokens = query => String(query == null ? '' : query).trim().toLowerCase().split(/[\s　]+/).filter(Boolean);
  W.memoMatches = (memo, tokens) => {
    if (!tokens.length) return true;
    const hay = (String(memo.title || '') + '\n' + String(memo.text || '') + '\n' + String(memo.author || '') + '\n' + W.labelTag(String(memo.projectTag || '')) + '\n' + String(memo.date || '')).toLowerCase();
    return tokens.every(t => hay.includes(t));
  };
  W.searchMemos = (list, query) => { const tokens = W.searchTokens(query); return list.filter(m => W.memoMatches(m, tokens)); };
  // Latest activity per project tag, counting memos (added or edited), comments (a
  // comment counts via its parent memo's projectTag — a reply is an update too) and
  // edits to the project's サイト情報.
  W.projectActivity = (notes, comments, siteProjects = []) => {
    const tagOf = new Map(notes.map(n => [n.id, n.projectTag]));
    const latest = new Map();
    const bump = (tag, createdAt) => { if (!tag) return; const cur = latest.get(tag); if (!cur || createdAt > cur) latest.set(tag, createdAt); };
    for (const n of notes) { bump(n.projectTag, n.createdAt); if (n.updatedAt) bump(n.projectTag, String(n.updatedAt)); }
    for (const c of comments) bump(tagOf.get(c.memoId), c.createdAt);
    for (const p of siteProjects) if (!p.removed && p.infoUpdatedAt) bump(p.name, p.infoUpdatedAt);
    return latest;
  };
  // Projects with the most recent activity float to the top; a project with no
  // activity yet keeps its original (TAGS-then-first-seen) relative order at the
  // bottom, since it has no timestamp to sort by. `activity` is a Map from
  // W.projectActivity (tag -> latest createdAt).
  W.sortProjects = (tags, activity) => {
    return tags.slice().sort((a, b) => {
      const la = activity.get(a) || '', lb = activity.get(b) || '';
      if (la && lb) return lb.localeCompare(la);
      if (la) return -1;
      if (lb) return 1;
      return 0;
    });
  };
  W.sortThread = (list, order = 'newest') => {
    const sorted = list.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return order === 'oldest' ? sorted : sorted.reverse();
  };
  // Renaming a project/site only ever touches siteMemos.projectTag — task project
  // tags are a separate, intentionally untouched concept (see the rename UI). A
  // plain field update (not updateChecked) is fine here: it can only race with an
  // edit to a *different* field (text/title/date/author) on the same memo, never
  // with another rename of the same one, so there is nothing to conflict-check.
  W.renameProject = async (db, memos, from, to) => {
    const targets = memos.filter(m => m.projectTag === from);
    for (const m of targets) await db.doc('siteMemos/' + m.id).update({projectTag: to});
    // The old name must not linger as an empty entry (a built-in TAGS name or one
    // added via 「＋」 would otherwise stay listed), and the new one must stay
    // listed even while it has no memos.
    // The site's fixed info (W.SITE_INFO_FIELDS) moves with the name.
    const old = (await db.doc('siteProjects/' + W.projectKey(from)).get()).data() || {};
    const info = Object.fromEntries(W.SITE_INFO_FIELDS.filter(k => old[k]).map(k => [k, old[k]]));
    if (old.infoUpdatedAt) info.infoUpdatedAt = old.infoUpdatedAt;
    await W.setProjectRemoved(db, from, true, true);
    await db.doc('siteProjects/' + W.projectKey(to)).update({...info, name:to, removed:false, updatedAt:new Date().toISOString()});
    return targets.length;
  };

  // siteProjects: one document per project name that was explicitly added (＋) or
  // deleted, keyed by the encoded name — {name, removed, updatedAt}. The list shown
  // is TAGS + names found in memos/tasks + added names, minus removed names, so a
  // deleted built-in or task-tag name does not come back on the next render.
  W.projectKey = name => encodeURIComponent(name).replace(/\./g, '%2E');
  // The same document also holds the site's fixed info (URL, server, ...), edited
  // from the サイト情報 pane next to the memos.
  W.SITE_INFO_FIELDS = ['category', 'url', 'server', 'domain', 'theme', 'contact', 'maintContract', 'maintBy', 'maintFreq', 'maintWhen', 'maintWork', 'note'];
  W.normalizeSiteProject = doc => {
    const raw = doc.data() || {};
    return {...Object.fromEntries(W.SITE_INFO_FIELDS.map(k => [k, String(raw[k] || '')])), _raw:raw, id:doc.id, name:W.canonicalProject(raw.name), removed:raw.removed === true, infoUpdatedAt:String(raw.infoUpdatedAt || '')};
  };
  W.visibleProjects = (names, siteProjects) => {
    const removed = new Set(siteProjects.filter(p => p.removed && !W.TAG_ALIAS[p._raw.name]).map(p => p.name));
    const added = siteProjects.filter(p => !p.removed).map(p => p.name);
    return [...new Set(names.concat(added).map(W.canonicalProject))].filter(name => !removed.has(name));
  };
  W.setProjectRemoved = (db, name, removed, clearInfo = false) => {
    const patch = {name, removed, updatedAt:new Date().toISOString()};
    if (clearInfo) for (const k of W.SITE_INFO_FIELDS.concat('infoUpdatedAt')) patch[k] = null;
    return db.doc('siteProjects/' + W.projectKey(name)).update(patch);
  };
  // Deletes every memo of the project and every comment on those memos, then hides
  // the name. Hiding comes last so a failure midway leaves the project visible and
  // the delete can simply be retried.
  W.deleteProject = async (db, memos, comments, name) => {
    const targets = memos.filter(m => m.projectTag === name), ids = new Set(targets.map(m => m.id));
    for (const c of comments.filter(c => ids.has(c.memoId))) await db.doc('siteMemoComments/' + c.id).delete();
    for (const m of targets) await db.doc('siteMemos/' + m.id).delete();
    await W.setProjectRemoved(db, name, true, true);
    return targets.length;
  };

  // 分類: the project list is folded by category. The ordered list of names is
  // shared by everyone at layout/siteCategories = {names:[...]} (the layout node
  // already has the right rules); each project keeps its own siteProjects.category.
  // A project with no category, or one whose category was deleted, is 未分類.
  W.UNCATEGORIZED = '未分類';
  W.CATEGORY_DOC = 'layout/siteCategories';
  W.normalizeCategories = raw => {
    const names = raw && raw.names ? Object.values(raw.names) : [];
    return [...new Set(names.map(n => String(n || '').trim()).filter(n => n && n !== W.UNCATEGORIZED))];
  };
  W.projectCategory = (name, siteProjects, categories) => {
    const own = siteProjects.find(p => p.id === W.projectKey(name) && !p.removed);
    const doc = own && own.category ? own : siteProjects.find(p => !p.removed && p.name === name && p.category);
    const category = doc ? doc.category : '';
    return categories.includes(category) ? category : W.UNCATEGORIZED;
  };
  // [{name, projects}] in the saved order, keeping each group's project order.
  // 未分類 comes first so nothing waiting to be sorted gets overlooked; empty
  // groups are left out.
  W.groupProjects = (projects, siteProjects, categories) => {
    const groups = new Map([W.UNCATEGORIZED].concat(categories).map(n => [n, []]));
    for (const name of projects) groups.get(W.projectCategory(name, siteProjects, categories)).push(name);
    return [...groups].filter(([, list]) => list.length).map(([name, list]) => ({name, projects:list}));
  };
  W.setProjectCategory = (db, name, category) =>
    db.doc('siteProjects/' + W.projectKey(name)).update({name, category:category || ''});
  // rows: the edited list, [{from, to}] — from is the saved name (null for a new
  // one). Saved names missing from rows were deleted. Projects follow a rename and
  // drop to 未分類 when their category is deleted; the list itself is saved last.
  W.saveCategories = async (db, siteProjects, saved, rows) => {
    const renamed = new Map(rows.filter(r => r.from && r.from !== r.to).map(r => [r.from, r.to]));
    const kept = new Set(rows.map(r => r.from).filter(Boolean));
    for (const p of siteProjects) {
      if (p.removed || !p.category) continue;
      if (renamed.has(p.category)) await db.doc('siteProjects/' + p.id).update({category:renamed.get(p.category)});
      else if (saved.includes(p.category) && !kept.has(p.category)) await db.doc('siteProjects/' + p.id).update({category:''});
    }
    await db.doc(W.CATEGORY_DOC).update({names:rows.map(r => r.to), updatedAt:new Date().toISOString()});
  };
  // Problems that block saving the edited list, or '' when it is fine.
  W.categoryRowsError = rows => {
    const names = rows.map(r => r.to);
    if (names.some(n => !n)) return '分類名が空欄のものがあります。';
    if (names.includes(W.UNCATEGORIZED)) return '「' + W.UNCATEGORIZED + '」は分類名に使えません。';
    if (new Set(names).size !== names.length) return '同じ名前の分類があります。';
    return '';
  };
  // Which groups are open is remembered per browser. Until a group has been
  // toggled, it opens only when it holds the selected project or is 未分類.
  W.createFoldState = (storageKey = 'wb_category_open') => {
    let open = {};
    try { open = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; } catch (e) { open = {}; }
    return {
      isOpen:(group, current) => group.name in open ? open[group.name] : group.name === W.UNCATEGORIZED || group.projects.includes(current),
      set:(name, value) => { open[name] = value; try { localStorage.setItem(storageKey, JSON.stringify(open)); } catch (e) {} }
    };
  };
  // Draws the folded list into `list`. projectButton(tag) builds one project's
  // button, hasUnseen(tag) flags a closed group that hides an unread update.
  W.renderProjectGroups = (list, {groups, current, fold, projectButton, hasUnseen, onToggle}) => {
    list.replaceChildren();
    for (const group of groups) {
      const open = fold.isOpen(group, current), unseen = group.projects.some(hasUnseen);
      const section = document.createElement('section');
      section.className = 'project-group' + (group.name === W.UNCATEGORIZED ? ' uncategorized' : '');
      const head = document.createElement('button');
      head.type = 'button'; head.className = 'project-group-head' + (!open && unseen ? ' pinned' : '');
      head.setAttribute('aria-expanded', String(open));
      if (!open && unseen) head.title = '未確認の更新あり';
      head.innerHTML = '<span class="project-group-caret" aria-hidden="true"></span><span class="project-group-name">' + W.esc(group.name) + '</span><span class="project-group-count">' + group.projects.length + '</span>';
      head.addEventListener('click', () => { fold.set(group.name, !open); onToggle(); });
      const body = document.createElement('div');
      body.className = 'project-group-body'; body.hidden = !open;
      for (const tag of group.projects) body.append(projectButton(tag));
      section.append(head, body);
      list.append(section);
    }
  };
  // The mobile picker gets the same grouping as <optgroup>s.
  W.renderProjectOptions = (select, groups, label) => {
    select.replaceChildren();
    for (const group of groups) {
      const optgroup = document.createElement('optgroup'); optgroup.label = group.name;
      for (const tag of group.projects) { const o = document.createElement('option'); o.value = tag; o.textContent = label(tag); optgroup.append(o); }
      select.append(optgroup);
    }
  };

  // The only RTDB adapter. Both pages use the same collection/document interface.
  W.createDb = rtdb => {
    const snapshot = snap => ({docs:Object.entries(snap.val() || {}).map(([id, value]) => ({id, data:() => value}))});
    function doc(path) {
      const ref = rtdb.ref(path);
      async function mutate(change) {
        // Prime the cache: RTDB transactions may initially receive null locally.
        await ref.once('value');
        let aborted;
        const result = await ref.transaction(current => {
          aborted = undefined;
          try { return change(current); }
          catch (err) { aborted = err; return undefined; }
        }, undefined, false);
        if (!result.committed) throw aborted || W.failure('conflict', '別の操作で更新されました。開き直して内容を確認してください。');
        return result.snapshot.val();
      }
      return {
        get:() => ref.once('value').then(snap => ({id:ref.key, data:() => snap.val()})),
        update:patch => ref.update(patch),
        delete:() => ref.remove(),
        mutate,
        updateChecked:(patch, base) => mutate(current => {
          if (!current) throw W.failure('missing', 'この記録は削除されています。入力内容を控えてから閉じてください。');
          for (const key of Object.keys(base)) {
            if (!W.equal(current[key], base[key])) throw W.failure('conflict', '同じ項目が別の操作で更新されました。入力内容を控え、一度キャンセルして開き直してください。');
          }
          return {...current, ...patch};
        }),
        createIfAbsent:async data => {
          let created = false;
          await mutate(current => { created = !current; return current || data; });
          return created;
        }
      };
    }
    return {
      doc,
      collection:path => {
        const ref = rtdb.ref(path);
        return {
          add:async data => { const child = ref.push(); await child.set(data); return {id:child.key, key:child.key}; },
          get:() => ref.once('value').then(snapshot),
          onSnapshot:(next, error) => {
            let active = true;
            const handler = snap => { if (active) next(snapshot(snap)); };
            ref.on('value', handler, err => { if (active && error) error(err); });
            return () => { active = false; ref.off('value', handler); };
          }
        };
      }
    };
  };

  // Disposable confirmation state shared by task deletion, samples and staff logs.
  W.createDeleteArm = (changed = () => {}, timers = global) => {
    let key = null, timer = null, disposed = false;
    const reset = () => { if (timer != null) timers.clearTimeout(timer); timer = null; key = null; if (!disposed) changed(); };
    return {
      isArmed:target => key === target,
      press:target => {
        if (disposed) return false;
        if (key === target) { reset(); return true; }
        reset(); key = target; timer = timers.setTimeout(reset, 4000); changed(); return false;
      },
      reset,
      dispose:() => { disposed = true; reset(); }
    };
  };

  // Keep input nodes (including composition/caret state) in the DOM during live updates.
  // Use only for a live refresh; explicit save/cancel renders a fresh form.
  W.replaceContent = (root, html, preserve = true) => {
    const retained = preserve ? [...root.querySelectorAll('[data-draft-key]')] : [];
    const active = document.activeElement;
    const focusKey = active && root.contains(active) ? active.getAttribute('data-focus-key') : null;
    // Defer replacement while a live field is focused, so Japanese composition
    // is never interrupted. Blur applies the most recent queued snapshot.
    if (preserve && active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      root._pendingMarkup = html;
      if (!root._pendingBlur) {
        root._pendingBlur = true;
        root.addEventListener('focusout', () => {
          global.setTimeout(() => {
            if (root._pendingMarkup != null && !root.contains(document.activeElement)) {
              const pending = root._pendingMarkup; root._pendingMarkup = null; W.replaceContent(root, pending, true);
            }
          }, 0);
        });
      }
      return;
    }
    const template = document.createElement('template'); template.innerHTML = html;
    retained.forEach(old => {
      const replacement = [...template.content.querySelectorAll('[data-draft-key]')].find(n => n.dataset.draftKey === old.dataset.draftKey);
      if (replacement && replacement.dataset.draftVersion === old.dataset.draftVersion) replacement.replaceWith(old);
    });
    root._pendingMarkup = null;
    root.replaceChildren(template.content);
    if (focusKey) {
      const target = [...root.querySelectorAll('[data-focus-key]')].find(n => n.getAttribute('data-focus-key') === focusKey);
      if (target) target.focus({preventScroll:true});
    }
  };
})(typeof window === 'undefined' ? globalThis : window);
