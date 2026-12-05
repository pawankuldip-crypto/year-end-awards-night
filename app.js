// Year-End Awards Night: browser app backed by Supabase.
// Data lives in Supabase (see supabase/schema.sql); AI runs in the "ai" Edge Function.
(() => {
'use strict';

/* ---------- small helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => Math.random().toString(36).slice(2, 9);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return s || ''; return new Date(+m[1], m[2] - 1, +m[3]).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }); };
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pick = a => a[Math.floor(Math.random() * a.length)];
function weighted(list) { const tot = list.reduce((a, b) => a + b[1], 0); let r = Math.random() * tot; for (const [v, w] of list) { if ((r -= w) <= 0) return v; } return list[0] && list[0][0]; }
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* private mode */ } },
};

/* ---------- content ---------- */
const STARTERS = [
  ['Most likely to reply-all', 'For bravery in the face of the CC line'],
  ['Chai break champion', 'Keeper of the kettle and the best gossip'],
  ['Best excuse for a late meeting', 'Creative writing, workplace edition'],
  ['Meeting MVP', 'Turns an hour into twenty useful minutes'],
  ['Calm in chaos', 'Unbothered while the deadline burns'],
  ['Best desk snacks', 'The drawer everyone visits']];
const SAMPLE_TEAM = ['Karthik', 'Divya', 'Arjun', 'Meera', 'Rohan', 'Ananya', 'Vikram', 'Priya', 'Sameer', 'Neha', 'Farhan', 'Kavya', 'Ishaan', 'Tara'];
const REASONS = {
  'Most likely to reply-all': ['Sent the lunch order to the whole floor. Twice.', 'Never met a distribution list they did not love', 'Thanked all 200 people individually, in one thread'],
  'Chai break champion': ['Somehow always knows when someone needs a chai', 'Quietly makes every break better', 'Remembers how everyone takes their tea'],
  'Best excuse for a late meeting': ['"The lift was emotionally unavailable"', 'Blamed the Wi-Fi from inside the office', 'Claimed a pigeon stole their charger'],
  'Meeting MVP': ['Always comes with an agenda and leaves with decisions', 'Keeps us on track without making it awkward', 'Ends meetings early, a true hero'],
  'Calm in chaos': ['Fixed the client deck at 11pm without a sigh', 'The calmest voice on every escalation call', 'Never panics, even when the server does'],
  'Best desk snacks': ['The bottomless murukku jar', 'Shares the good chocolate, not the leftovers', 'Their drawer has saved many afternoons']};
const GENERIC = ['Makes the team better every single week', 'Everyone has a story about them', 'Always shows up for the rest of us', 'Brings the energy when we need it most'];
const STAGES = [['setup', 'Set up'], ['nominate', 'Nominate'], ['vote', 'Vote'], ['reveal', 'Reveal']];

/* ---------- state ---------- */
const CFG = window.AWARDS_CONFIG || {};
let sb = null, channel = null;
const params = new URLSearchParams(location.search);
let eventId = params.get('e') || '';
let hostKey = params.get('k') || (eventId ? store.get('awards-host-' + eventId) : '') || '';
let token = store.get('awards-token');
if (!token || token.length < 16) {
  token = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : rid() + rid() + rid() + rid();
  store.set('awards-token', token);
}
let isHost = false, ev = null, loaded = false, loadNote = '';
let hostData = { noms: [], votes: [], nom_voters: [], vote_voters: [] };
let me = eventId ? (store.get('awards-me-' + eventId) || '') : '';
let savedNom = false, savedVote = false;
let mode = 'host', draftNom = {}, draftVote = {}, suggestions = [], busy = '', teamDesc = '', releaseName = '';
let wq = Promise.resolve(), wPending = false;
let stageOpen = false, shownI = null, lastSeenI = null, drumTimer = 0, ac = null, soundOn = true;

/* ---------- UI helpers ---------- */
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 4200); }
function confirmBox(title, body, okLabel) {
  return new Promise(res => {
    const r = $('#modalRoot');
    r.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><div><h3>${esc(title)}</h3><p class="muted">${esc(body)}</p><div class="row" style="justify-content:flex-end"><button class="ghost" data-m="0">Cancel</button><button class="red" data-m="1">${esc(okLabel)}</button></div></div></div>`;
    r.onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; r.innerHTML = ''; r.onclick = null; res(b.dataset.m === '1'); };
  });
}
function errMsg(e) { return (e && (e.message || e.error_description || e.details)) || 'Something went wrong. Try again.'; }
function saveBlob(blob, filename) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
const shareUrl = () => `${location.origin}${location.pathname}?e=${encodeURIComponent(eventId)}`;
const hostUrl = () => `${shareUrl()}&k=${encodeURIComponent(hostKey)}`;

/* ---------- Supabase calls ---------- */
async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data;
}
async function ai(body) {
  const { data, error } = await sb.functions.invoke('ai', { body: { ...body, eventId, hostKey } });
  if (error) {
    let msg = 'The AI is not available. Check that the "ai" function is deployed (see README).';
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* no JSON body */ }
    throw new Error(msg);
  }
  return data || {};
}
function writeEv() {
  if (wPending) return;
  wPending = true;
  wq = wq.then(async () => {
    wPending = false;
    const snapshot = JSON.parse(JSON.stringify(ev));
    await rpc('host_update_event', { p_id: eventId, p_key: hostKey, p_data: snapshot });
    if (channel) channel.send({ type: 'broadcast', event: 'update', payload: { v: snapshot.v } }).catch(() => {});
  }).catch(e => toast("Couldn't save: " + errMsg(e)));
}
function saveEv(patch) { ev = { ...ev, ...patch, v: (ev.v || 0) + 1 }; writeEv(); render(); }
async function refreshEvent() {
  try {
    const data = await rpc('get_event', { p_id: eventId });
    loaded = true;
    if (!data) { ev = null; loadNote = 'This awards night was not found. Check the link.'; render(); return; }
    loadNote = '';
    const changed = !ev || (data.v || 0) !== (ev.v || 0);
    if (isHost && ev && (data.v || 0) <= (ev.v || 0)) return; // the host's own copy is newer
    if (!changed) return;
    const stageChanged = !ev || ev.stage !== data.stage;
    ev = data;
    if (stageChanged && !isHost) loadMine();
    onEv();
    if (stageChanged && isHost) pollBallots();
  } catch (e) {
    if (!loaded) { loaded = true; loadNote = "The awards data can't be reached right now. It will appear when the connection returns."; render(); }
  }
}
async function pollBallots() {
  if (!isHost || !ev || !['nominate', 'vote', 'reveal'].includes(ev.stage)) return;
  try {
    const d = await rpc('host_ballots', { p_id: eventId, p_key: hostKey });
    const next = { noms: d.noms || [], votes: d.votes || [], nom_voters: d.nom_voters || [], vote_voters: d.vote_voters || [] };
    if (JSON.stringify(next) !== JSON.stringify(hostData)) { hostData = next; if (mode === 'host' && ev.stage !== 'reveal') render(); }
  } catch (e) { /* try again on the next poll */ }
}
async function loadMine() {
  if (!eventId || !ev) return;
  try {
    const b = await rpc('my_ballot', { p_id: eventId, p_token: token, p_voter: me || null });
    draftNom = {}; draftVote = {}; savedNom = false; savedVote = false;
    if (b) {
      if (!me && b.voter) { me = b.voter; store.set('awards-me-' + eventId, me); }
      for (const [k, v] of Object.entries(b.noms || {})) draftNom[k] = { ...v };
      Object.assign(draftVote, b.votes || {});
      savedNom = Object.keys(b.noms || {}).length > 0;
      savedVote = Object.keys(b.votes || {}).length > 0;
    }
  } catch (e) { /* nothing saved yet */ }
  render();
}

/* ---------- tallying ---------- */
const people = () => (ev && ev.people) || [];
const catById = id => ev.categories.find(c => c.id === id);
const sim = () => ev.sim || { noms: [], votes: [] };
function allNoms() {
  const out = hostData.noms.map(n => ({ key: 'n' + n.id, cat: n.cat, nominee: n.nominee, reason: n.reason || '' }));
  (sim().noms || []).forEach((n, i) => out.push({ key: 's' + i, ...n, sim: true }));
  return out.filter(n => !(n.sim && n.nominee === n.me) && catById(n.cat));
}
const liveNoms = () => allNoms().filter(n => !(ev.removed || []).includes(n.key));
function allVotes() {
  const out = hostData.votes.map(v => ({ cat: v.cat, choice: v.choice }));
  (sim().votes || []).forEach(v => { if (v.choice !== v.me) out.push(v); });
  return out;
}
function computeNominees() {
  const res = {};
  for (const c of ev.categories) {
    const cnt = {};
    liveNoms().filter(n => n.cat === c.id).forEach(n => { cnt[n.nominee] = (cnt[n.nominee] || 0) + 1; });
    res[c.id] = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a.localeCompare(b));
  }
  return res;
}
function buildResults() {
  const ln = liveNoms(), vs = allVotes(), out = [];
  for (const c of ev.categories) {
    const nominees = (ev.nominees || {})[c.id] || [];
    if (!nominees.length) continue;
    const vc = {}, nc = {};
    nominees.forEach(n => { vc[n] = 0; nc[n] = 0; });
    vs.filter(v => v.cat === c.id && v.choice in vc).forEach(v => { vc[v.choice]++; });
    ln.filter(n => n.cat === c.id && n.nominee in nc).forEach(n => { nc[n.nominee]++; });
    const totalV = Object.values(vc).reduce((a, b) => a + b, 0);
    const basis = totalV ? vc : nc, max = Math.max(...Object.values(basis));
    const winners = nominees.filter(n => basis[n] === max);
    const rs = ln.filter(n => n.cat === c.id && winners.includes(n.nominee)).map(n => n.reason.trim()).filter(Boolean);
    const freq = {}; rs.forEach(r => { freq[r] = (freq[r] || 0) + 1; });
    const reason = [...rs].sort((a, b) => freq[b] - freq[a] || b.length - a.length)[0] || '';
    out.push({ cat: c.id, award: c.name, winners, votes: totalV ? max : 0, noms: winners.reduce((a, w) => a + nc[w], 0), byNoms: !totalV, reason, reasons: rs.slice(0, 8), citation: '' });
  }
  return out;
}
function fallbackCitation(r) {
  const w = r.winners.join(' and ');
  return `${w}, our ${r.award}: proof that the little things are the big things.\nThe team noticed, the team voted, and the team is not taking it back.`;
}
async function writeCitations(results) {
  results.forEach(r => { r.citation = fallbackCitation(r); });
  if (!results.length) return results;
  try {
    const data = await ai({ task: 'citations', eventName: ev.name, awards: results.map(r => ({ cat: r.cat, award: r.award, winners: r.winners, reasons: r.reasons })) });
    for (const c of data.citations || []) { const r = results.find(x => x.cat === c.cat); if (r && typeof c.text === 'string' && c.text.trim()) r.citation = c.text.trim(); }
  } catch (e) { toast(errMsg(e) + ' Simple citations were used instead. You can edit them.'); }
  return results;
}

/* ---------- rendering ---------- */
function renderHeader() {
  const st = ev ? ev.stage : 'setup', idx = STAGES.findIndex(s => s[0] === st);
  const canJump = !!(ev && isHost && !busy);
  $('#steps').innerHTML = STAGES.map((s, i) => {
    const cls = 'st ' + (i === idx && ev ? 'on' : i < idx ? 'done' : '');
    const label = `${i + 1}. ${s[1]}`;
    return canJump
      ? `<li><button class="${cls}" data-act="step" data-v="${s[0]}" ${i === idx ? 'aria-current="step"' : ''} title="Go to ${s[1]}">${label}</button></li>`
      : `<li><span class="${cls}" ${i === idx && ev ? 'aria-current="step"' : ''}>${label}</span></li>`;
  }).join('');
  if (ev) {
    $('#hTitle').textContent = ev.name || 'Year-End Awards Night';
    $('#hKick').textContent = (fmtDate(ev.date) || '') + (ev.categories ? ` · ${ev.categories.length} awards` : '');
    $('#hSub').textContent = {
      setup: 'The host is setting the stage. Categories and the team list come first.',
      nominate: 'Nominations are open. Nominate a colleague for each award and say why in one line.',
      vote: 'Voting is open. One vote per award, in private. You cannot vote for yourself.',
      reveal: 'The envelopes are sealed. Eyes on the big screen.' }[st] || '';
  }
}
function render() {
  const a = document.activeElement, fid = a && a.id;
  let ss = null, se = null; try { ss = a.selectionStart; se = a.selectionEnd; } catch (e) { /* not a text field */ }
  renderHeader();
  let h = '';
  if (loadNote) h += `<div class="note">${esc(loadNote)}</div>`;
  if (!sb) h += setupMissingView();
  else if (!eventId) h += landingView();
  else if (!loaded) h += `<p class="muted">Setting the stage…</p>`;
  else if (!ev) h += '';
  else {
    if (isHost) h += `<div class="row" style="margin-bottom:18px" role="tablist"><button class="${mode === 'host' ? 'pri' : ''}" data-act="mode" data-v="host">Host control room</button><button class="${mode === 'ballot' ? 'pri' : ''}" data-act="mode" data-v="ballot">My ballot</button></div>`;
    h += isHost && mode === 'host' ? hostView() : ballotView();
  }
  $('#app').innerHTML = h;
  if (fid) { const el = document.getElementById(fid); if (el) { el.focus(); try { if (ss != null) el.setSelectionRange(ss, se); } catch (e) { /* not a text field */ } } }
}
function setupMissingView() {
  return `<div class="card narrow"><h2>Not connected yet</h2><p class="muted">This copy of the app has no database settings. Add your Supabase project URL and publishable key to <b>config.js</b>, as the README explains.</p></div>`;
}
function landingView() {
  return `<div class="card gold narrow"><h2>Host your awards night</h2><p class="muted">Create the event, pick 5 to 8 categories, paste in your team and share one link. Your team nominates and votes from their phones, and you reveal the winners on the big screen.</p><button class="pri" data-act="create" ${busy ? 'disabled' : ''}>${busy === 'create' ? 'Creating…' : 'Create an awards night'}</button></div>`;
}
function shareCard(open) {
  return `<div class="card"><details ${open ? 'open' : ''}><summary>Links</summary>
  <label for="l-share" style="margin-top:12px">Team link: share this with everyone</label><div class="row"><input id="l-share" readonly value="${esc(shareUrl())}" style="flex:1 1 280px"><button class="sm" data-act="copy" data-v="share">Copy</button></div>
  <label for="l-host" style="margin-top:14px">Host link: keep this private</label><div class="row"><input id="l-host" readonly value="${esc(hostUrl())}" style="flex:1 1 280px"><button class="sm ghost" data-act="copy" data-v="host">Copy</button></div>
  <p class="muted small">Anyone with the host link can run the show. Open it on another device, such as the laptop for the big screen, to host from there too.</p></details></div>`;
}
function releaseCard() {
  return `<div class="card"><h3>Someone switched phones?</h3><p class="muted small">Each name can only vote from the device that first used it. Free up a name to let that person vote again from a new device.</p><div class="row"><select id="rel" data-f="rel" style="flex:1 1 200px"><option value="">Choose a name</option>${people().map(p => `<option ${releaseName === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><button class="sm" data-act="release" ${releaseName ? '' : 'disabled'}>Free up name</button></div></div>`;
}
function hostView() {
  const st = ev.stage; let h = '';
  if (st === 'setup') {
    h += shareCard(true);
    h += `<div class="card"><h2>The event</h2><div class="grid2" style="margin-top:14px"><div><label for="f-name">Event name</label><input id="f-name" data-f="name" value="${esc(ev.name)}" maxlength="80"></div><div><label for="f-date">Date</label><input id="f-date" type="date" data-f="date" value="${esc(ev.date)}"></div></div></div>`;
    h += `<div class="card"><div class="row between"><h2>Award categories</h2><span class="muted small">${ev.categories.length} of 5–8</span></div><p class="muted small">Funny and kind. Edit the starters, remove any, or ask the AI for ideas made for your team.</p>`;
    h += ev.categories.map((c, i) => `<div class="cat"><input id="cn-${c.id}" data-f="catname" data-id="${c.id}" value="${esc(c.name)}" aria-label="Category ${i + 1} name" maxlength="60"><input class="cb" id="cb-${c.id}" data-f="catblurb" data-id="${c.id}" value="${esc(c.blurb || '')}" aria-label="Category ${i + 1} description" placeholder="One-line description" maxlength="90"><button class="ghost sm" data-act="rmCat" data-id="${c.id}" aria-label="Remove ${esc(c.name)}">Remove</button></div>`).join('');
    h += `<div class="row" style="margin-top:8px"><button class="sm" data-act="addCat" ${ev.categories.length >= 8 ? 'disabled' : ''}>Add a category</button></div>`;
    h += `<div style="margin-top:18px"><label for="teamdesc">Describe your team in one line</label><div class="row"><input id="teamdesc" data-f="teamdesc" value="${esc(teamDesc)}" style="flex:1 1 260px" placeholder="e.g. a payroll team that lives on spreadsheets and samosas" maxlength="160"><button data-act="suggest" ${busy ? 'disabled' : ''}>${busy === 'suggest' ? 'Thinking…' : 'Suggest categories'}</button></div>${suggestions.length ? `<div class="chips">${suggestions.map((s, i) => `<button class="chip" data-act="addSug" data-i="${i}" title="${esc(s.blurb)}">+ ${esc(s.name)}</button>`).join('')}</div>` : ''}</div>`;
    h += `</div>`;
    h += `<div class="card"><div class="row between"><h2>Your team</h2><span class="muted small">${people().length} people</span></div><p class="muted small">One name per line. Each person opens the team link and picks their own name.</p><textarea id="f-people" data-f="people" rows="7" placeholder="Divya&#10;Arjun&#10;Meera">${esc(people().join('\n'))}</textarea><div class="row" style="margin-top:10px"><button class="sm ghost" data-act="sampleTeam">Use a sample team of 14</button></div></div>`;
    const ok = setupReady();
    h += `<div class="card gold"><h3>Ready?</h3>${ok ? '<p class="muted small">Opening nominations lets your team start. You can come back to set-up if you need to.</p>' : `<p class="small" style="color:var(--crim2)">You need 5 to 8 named categories and at least 3 people.</p>`}<button class="pri" data-act="openNoms" ${ok ? '' : 'disabled'}>Open nominations</button></div>`;
  }
  if (st === 'nominate') {
    const all = allNoms(), rm = ev.removed || [], simN = (sim().noms || []).length;
    h += `<div class="card gold"><div class="row between"><div><div class="stat">${hostData.nom_voters.length}<span class="muted" style="font-size:20px"> / ${people().length}</span></div><div class="muted small">people have nominated${simN ? ` · plus ${simN} sample nominations` : ''}</div></div><div class="row"><button class="ghost sm" data-act="toSetup">Back to set-up</button><button class="pri" data-act="openVote" ${liveNoms().length ? '' : 'disabled'}>Open voting</button></div></div></div>`;
    h += `<div class="card"><h2>Review nominations</h2><p class="muted small">Remove anything that feels unkind. Removed nominations don't count and their reasons never reach the stage. Nominators are never shown, not even to you.</p>`;
    for (const c of ev.categories) {
      const list = all.filter(x => x.cat === c.id);
      h += `<details ${list.length ? 'open' : ''}><summary>${esc(c.name)} <span class="muted small">(${list.length})</span></summary>${list.length ? list.map(x => `<div class="nom ${rm.includes(x.key) ? 'off' : ''}"><div><b>${esc(x.nominee)}</b> <span class="muted">“${esc(x.reason)}”</span>${x.sim ? ' <span class="muted small">(sample)</span>' : ''}</div><button class="sm ghost" data-act="toggleRm" data-k="${esc(x.key)}">${rm.includes(x.key) ? 'Restore' : 'Remove'}</button></div>`).join('') : '<p class="muted small">No nominations yet.</p>'}</details>`;
    }
    h += `</div>` + demoCard('noms') + releaseCard() + shareCard(false);
  }
  if (st === 'vote') {
    const simV = new Set((sim().votes || []).map(v => v.me)).size;
    h += `<div class="card gold"><div class="row between"><div><div class="stat">${hostData.vote_voters.length}<span class="muted" style="font-size:20px"> / ${people().length}</span></div><div class="muted small">people have voted${simV ? ` · plus sample votes from ${simV} people` : ''}</div></div><div class="row"><button class="ghost sm" data-act="toNoms">Back to nominations</button><button class="pri" data-act="closeVote" ${busy ? 'disabled' : ''}>${busy === 'close' ? 'Counting & writing citations…' : 'Close voting & build the reveal'}</button></div></div></div>`;
    h += `<div class="card"><h2>On the ballot</h2><p class="muted small">Counts stay hidden until the reveal, even from you.</p>${ev.categories.map(c => { const ns = (ev.nominees || {})[c.id] || []; return `<div class="nom"><div><b>${esc(c.name)}</b><div class="muted small">${ns.length ? ns.map(esc).join(', ') : 'No nominees, so this award is skipped'}</div></div></div>`; }).join('')}</div>` + demoCard('votes') + releaseCard() + shareCard(false);
  }
  if (st === 'reveal') {
    const R = ev.results || [];
    h += `<div class="card gold"><h2>The show</h2><p class="muted">Put this on the big screen and press Start. Use Next, or the right arrow or space bar, to reveal one award at a time. Everyone with the team link follows along on their phone.</p><div class="row"><button class="pri" data-act="show">${ev.reveal && ev.reveal.i >= 0 ? 'Resume the show' : 'Start the show'}</button><button class="ghost sm" data-act="toVote">Reopen voting</button><button class="ghost sm" data-act="startOver">Start a new awards night</button></div></div>`;
    h += `<div class="card"><details><summary>Results and citations <span class="muted small">(spoilers)</span></summary><p class="muted small">Edit any citation before the show. Keep it kind.</p>${R.map(r => `<div class="res"><div><b style="color:var(--gold2)">${esc(r.award)}</b><div>${esc(r.winners.join(' & '))}${r.winners.length > 1 ? ' <span class="muted small">(tie)</span>' : ''}</div><div class="muted small">${r.byNoms ? `${r.noms} nominations, no votes cast` : `${r.votes} vote${r.votes === 1 ? '' : 's'}`}</div></div><div><textarea id="cit-${r.cat}" data-f="cit" data-cat="${r.cat}" rows="3" aria-label="Citation for ${esc(r.award)}">${esc(r.citation)}</textarea><button class="sm ghost" data-act="regen" data-cat="${r.cat}" ${busy ? 'disabled' : ''}>${busy === 'regen' + r.cat ? 'Writing…' : 'Rewrite with AI'}</button></div></div>`).join('')}</details></div>`;
    h += certsView(true) + shareCard(false);
  }
  return h;
}
function demoCard(kind) {
  const has = kind === 'noms' ? (sim().noms || []).length : (sim().votes || []).length;
  return `<div class="card"><h3>Demo helper</h3><p class="muted small">Running this live with only a few people in the room? Add sample ${kind === 'noms' ? 'nominations' : 'votes'} from the rest of the team so the count and reveal have something to show. They are marked as samples.</p><div class="row"><button class="sm" data-act="${kind === 'noms' ? 'simNoms' : 'simVotes'}">Add sample ${kind === 'noms' ? 'nominations' : 'votes'}</button>${has ? `<button class="sm ghost" data-act="clearSim" data-k="${kind}">Clear samples</button>` : ''}</div></div>`;
}
function ballotView() {
  const st = ev.stage; let h = '<div class="narrow">';
  if (!me || !people().includes(me)) {
    if (!people().length) return h + `<div class="card"><h2>Almost ready</h2><p class="muted">The host is still adding the team. Check back soon.</p></div></div>`;
    return h + `<div class="card gold"><h2>Who are you?</h2><p class="muted">Pick your own name. It is used only to keep you off your own ballot.</p><label for="pickname">Your name</label><select id="pickname" data-f="me"><option value="">Choose your name</option>${people().map(p => `<option>${esc(p)}</option>`).join('')}</select></div></div>`;
  }
  h += `<p class="muted small">Voting as <b style="color:var(--gold2)">${esc(me)}</b> · <button class="sm ghost" data-act="changeName">Not you?</button></p>`;
  if (st === 'setup') h += `<div class="card"><h2>Hang tight</h2><p class="muted">Nominations open soon. The host is still choosing the awards.</p></div>`;
  if (st === 'nominate') {
    const others = people().filter(p => p !== me);
    h += `<div class="card"><h2>Your nominations</h2><p class="muted small">For each award, pick a colleague and say why in one short line. Skip any you like. You can edit until voting opens.</p>`;
    h += ev.categories.map(c => { const d = draftNom[c.id] || {}; return `<div class="ballot"><h3>${esc(c.name)}</h3><div class="blurb">${esc(c.blurb || '')}</div><label for="nn-${c.id}">Nominee</label><select id="nn-${c.id}" data-f="nn" data-cat="${c.id}"><option value="">Skip this award</option>${others.map(p => `<option ${d.nominee === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>${d.nominee ? `<label for="nr-${c.id}" style="margin-top:10px">Why? (one short line)</label><textarea id="nr-${c.id}" data-f="nr" data-cat="${c.id}" rows="2" maxlength="140" placeholder="Keep it kind and specific">${esc(d.reason || '')}</textarea>` : ''}</div>`; }).join('');
    h += `<div class="row between" style="margin-top:12px"><span>${savedNom ? '<span class="saved">Nominations saved</span>' : ''}</span><button class="pri" data-act="submitNom" ${busy ? 'disabled' : ''}>${savedNom ? 'Update nominations' : 'Submit nominations'}</button></div></div>`;
  }
  if (st === 'vote') {
    const cats = ev.categories.filter(c => ((ev.nominees || {})[c.id] || []).some(n => n !== me));
    h += `<div class="card"><h2>Your votes</h2><p class="muted small">One vote per award. Votes are anonymous. Your own name is left off.</p>`;
    h += cats.map(c => `<div class="ballot"><h3>${esc(c.name)}</h3><div class="blurb">${esc(c.blurb || '')}</div><div class="opts" role="radiogroup" aria-label="${esc(c.name)}">${ev.nominees[c.id].filter(n => n !== me).map((n, i) => `<label class="opt"><input type="radio" id="v-${c.id}-${i}" name="v-${c.id}" data-f="vv" data-cat="${c.id}" value="${esc(n)}" ${draftVote[c.id] === n ? 'checked' : ''}><span>${esc(n)}</span></label>`).join('')}</div></div>`).join('') || '<p class="muted">Nothing to vote on.</p>';
    h += `<div class="row between" style="margin-top:12px"><span>${savedVote ? '<span class="saved">Votes saved</span>' : ''}</span><button class="pri" data-act="submitVote" ${busy ? 'disabled' : ''}>${savedVote ? 'Update votes' : 'Cast my votes'}</button></div></div>`;
  }
  if (st === 'reveal') h += `<div class="card gold"><h2>The show is on</h2><p class="muted">Winners appear here as the host reveals them.</p><button class="pri" data-act="watch">Watch the reveal</button></div>`;
  h += '</div>';
  if (st === 'reveal') h += certsView(false);
  return h;
}
function visibleResults(all) { const R = ev.results || []; if (all) return R; const i = ev.reveal ? ev.reveal.i : -1; return R.slice(0, Math.max(0, Math.min(i + 1, R.length))); }
function certsView(all) {
  const R = visibleResults(all); if (!R.length) return '';
  const items = []; R.forEach(r => r.winners.forEach(w => items.push({ r, w })));
  return `<section class="card" style="margin-top:8px"><h2>Certificates</h2><p class="muted small">Worth framing. Save each one as a PDF or picture.</p><div class="certs">${items.map(({ r, w }) => `<div><div class="cert"><div class="t">Certificate of Recognition</div><div class="e">${esc(ev.name)}</div><div class="n">${esc(w)}</div><div class="a">${esc(r.award)}</div><div class="c">${esc(r.citation)}</div><div class="d">${esc(fmtDate(ev.date))}</div></div><div class="row" style="margin-top:8px"><button class="sm" data-act="pdf" data-cat="${r.cat}" data-w="${esc(w)}">Save PDF</button><button class="sm ghost" data-act="png" data-cat="${r.cat}" data-w="${esc(w)}">Save picture</button><button class="sm ghost" data-act="copyCit" data-cat="${r.cat}">Copy citation</button></div></div>`).join('')}</div></section>`;
}

/* ---------- reveal stage ---------- */
function stageBar() {
  const host = isHost && mode === 'host', R = ev.results || [], i = ev.reveal ? ev.reveal.i : -1;
  $('#stageBar').innerHTML = host
    ? `<button data-act="prev" ${i < 0 ? 'disabled' : ''}>Back</button><button class="pri" data-act="next" ${i >= R.length ? 'disabled' : ''}>${i < 0 ? 'Reveal the first award' : i >= R.length - 1 ? (i >= R.length ? 'The end' : 'Finale') : 'Next award'}</button><button class="ghost" data-act="sound">${soundOn ? 'Sound on' : 'Sound off'}</button><button class="ghost" data-act="fs">Full screen</button><button class="ghost" data-act="exitStage">Exit</button>`
    : `<button class="ghost" data-act="sound">${soundOn ? 'Sound on' : 'Sound off'}</button><button class="ghost" data-act="exitStage">Close</button>`;
}
function openStage() { stageOpen = true; $('#stage').hidden = false; document.body.style.overflow = 'hidden'; shownI = null; syncStage(false); }
function closeStage() { stageOpen = false; $('#stage').hidden = true; document.body.style.overflow = ''; clearTimeout(drumTimer); try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) { /* ignore */ } }
function syncStage(fromUpdate) {
  if (!stageOpen || !ev) return; stageBar();
  const i = ev.reveal ? ev.reveal.i : -1; if (i === shownI) return;
  const fresh = fromUpdate && ev.reveal && Date.now() - ev.reveal.t < 15000; shownI = i; playSlide(i, fresh);
}
function playSlide(i, animate) {
  clearTimeout(drumTimer);
  const st = $('#stage'), box = $('#stageInner'), R = ev.results || [];
  st.classList.remove('win', 'drum');
  if (i < 0) { box.innerHTML = `<svg class="sl-trophy" viewBox="0 0 200 240" aria-hidden="true"><use href="#trophy"/></svg><div class="sl-small">${esc(fmtDate(ev.date))}</div><div class="sl-cat">${esc(ev.name)}</div><div class="sl-meta">${R.length} awards tonight. Nominated and voted by all of you.</div>`; return; }
  if (i >= R.length) { st.classList.add('win'); box.innerHTML = `<div class="sl-small">That's a wrap</div><div class="sl-cat">Congratulations, everyone</div><div class="fin">${R.map(r => `<div><span class="muted">${esc(r.award)}</span><b>${esc(r.winners.join(' & '))}</b></div>`).join('')}</div>`; if (animate) confetti(); return; }
  const r = R[i], c = catById(r.cat) || { blurb: '' };
  const win = () => {
    st.classList.remove('drum'); st.classList.add('win');
    box.innerHTML = `<svg class="sl-trophy" viewBox="0 0 200 240" aria-hidden="true"><use href="#trophy"/></svg><div class="sl-small">${esc(r.award)}${r.winners.length > 1 ? ' · co-winners' : ''}</div><div class="sl-win">${esc(r.winners.join(' & '))}</div><div class="sl-meta">${r.byNoms ? `${r.noms} nominations` : `${r.votes} vote${r.votes === 1 ? '' : 's'}`}</div>${r.reason ? `<div class="sl-quote">“${esc(r.reason)}”</div>` : ''}<div class="sl-cit">${esc(r.citation)}</div>`;
    if (animate) { confetti(); cymbal(); }
  };
  if (!animate || RM) { win(); return; }
  st.classList.add('drum');
  box.innerHTML = `<div class="sl-small">Award ${i + 1} of ${R.length}</div><div class="sl-cat">${esc(r.award)}</div><div class="sl-meta">${esc(c.blurb || '')}</div><div class="sl-goes" style="margin-top:28px">…and the award goes to</div>`;
  drumroll(); drumTimer = setTimeout(win, 3400);
}
function audio() { if (!soundOn) return null; try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume().catch(() => {}); return ac; } catch (e) { return null; } }
function noiseBuf(a, len) { const b = a.createBuffer(1, Math.floor(a.sampleRate * len), a.sampleRate), d = b.getChannelData(0); for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1; return b; }
function drumroll() {
  const a = audio(); if (!a) return;
  const t0 = a.currentTime, buf = noiseBuf(a, 0.08); let t = 0, gap = 0.09;
  while (t < 3.2) {
    const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    s.buffer = buf; f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.8;
    const v = 0.15 + 0.5 * (t / 3.2);
    g.gain.setValueAtTime(v, t0 + t); g.gain.exponentialRampToValueAtTime(0.001, t0 + t + 0.07);
    s.connect(f).connect(g).connect(a.destination); s.start(t0 + t);
    t += gap; gap = Math.max(0.035, gap * 0.97);
  }
}
function cymbal() {
  const a = audio(); if (!a) return;
  const t0 = a.currentTime, s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = noiseBuf(a, 2); f.type = 'highpass'; f.frequency.value = 5000;
  g.gain.setValueAtTime(0.5, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 1.8);
  s.connect(f).connect(g).connect(a.destination); s.start(t0);
}
function confetti() {
  if (RM) return;
  const cv = $('#confetti'), ctx = cv.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1);
  const W = cv.clientWidth, H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cols = ['#f4dc92', '#d9b45a', '#e8506a', '#b4152f', '#ffffff'];
  const ps = Array.from({ length: 220 }, () => ({ x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.35, vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 16 - 4, s: Math.random() * 8 + 4, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: pick(cols) }));
  const start = performance.now();
  const step = now => {
    const el = now - start; ctx.clearRect(0, 0, W, H);
    for (const p of ps) { p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.globalAlpha = Math.max(0, 1 - el / 4500); ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore(); }
    if (el < 4500) requestAnimationFrame(step); else ctx.clearRect(0, 0, W, H);
  };
  requestAnimationFrame(step);
}

/* ---------- certificates ---------- */
function wrapLines(ctx, text, maxW) { const out = []; for (const para of String(text).split('\n')) { let line = ''; for (const w of para.split(/\s+/)) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t; } if (line) out.push(line); } return out; }
async function drawCert(w, r) {
  try { await Promise.all(['900 80px "Playfair Display"', 'italic 600 40px "Playfair Display"', '700 60px "Playfair Display"', '120px "Pinyon Script"', '30px "DM Sans"'].map(f => document.fonts.load(f))); } catch (e) { /* fall back to system fonts */ }
  const W = 2000, H = 1414, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d');
  const g = x.createRadialGradient(W / 2, 0, 50, W / 2, 0, H); g.addColorStop(0, '#2e2310'); g.addColorStop(0.7, '#0d0b09'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  const gold = x.createLinearGradient(0, 0, W, H); gold.addColorStop(0, '#8a6420'); gold.addColorStop(0.3, '#f7e3a0'); gold.addColorStop(0.6, '#d9b45a'); gold.addColorStop(1, '#8a6420');
  x.strokeStyle = gold; x.lineWidth = 10; x.strokeRect(50, 50, W - 100, H - 100); x.lineWidth = 3; x.strokeRect(84, 84, W - 168, H - 168);
  x.fillStyle = gold; for (const [cx, cy] of [[84, 84], [W - 84, 84], [84, H - 84], [W - 84, H - 84]]) { x.save(); x.translate(cx, cy); x.rotate(Math.PI / 4); x.fillRect(-16, -16, 32, 32); x.restore(); }
  x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  x.fillStyle = gold; x.font = '900 88px "Playfair Display", Georgia, serif'; x.fillText('Certificate of Recognition', W / 2, 250);
  x.fillStyle = '#e9dcc4'; x.font = 'italic 600 48px "Playfair Display", Georgia, serif'; x.fillText(ev.name, W / 2, 335);
  x.fillStyle = '#b9ac96'; x.font = '34px "DM Sans", sans-serif'; x.fillText('is proudly presented to', W / 2, 450);
  x.fillStyle = gold; let fs = 200; x.font = `${fs}px "Pinyon Script", cursive`; while (x.measureText(w).width > 1500 && fs > 90) { fs -= 10; x.font = `${fs}px "Pinyon Script", cursive`; } x.fillText(w, W / 2, 640);
  x.strokeStyle = '#9c7a2c'; x.lineWidth = 2; x.beginPath(); x.moveTo(500, 690); x.lineTo(1500, 690); x.stroke();
  x.fillStyle = '#b9ac96'; x.font = '34px "DM Sans", sans-serif'; x.fillText('winner of', W / 2, 775);
  x.fillStyle = '#e8506a'; x.font = '700 76px "Playfair Display", Georgia, serif'; x.fillText(r.award, W / 2, 865);
  x.fillStyle = '#e9dcc4'; x.font = 'italic 600 40px "Playfair Display", Georgia, serif'; wrapLines(x, r.citation, 1400).slice(0, 3).forEach((l, k) => x.fillText(l, W / 2, 960 + k * 56));
  x.strokeStyle = '#9c7a2c'; x.lineWidth = 2; x.beginPath(); x.moveTo(250, 1210); x.lineTo(650, 1210); x.moveTo(1350, 1210); x.lineTo(1750, 1210); x.stroke();
  x.fillStyle = '#f6efe2'; x.font = '36px "DM Sans", sans-serif'; x.fillText(fmtDate(ev.date), 450, 1190); x.fillText('Your team', 1550, 1190);
  x.fillStyle = '#b9ac96'; x.font = '28px "DM Sans", sans-serif'; x.fillText('Date', 450, 1255); x.fillText('Nominated and voted by', 1550, 1255);
  x.beginPath(); x.arc(W / 2, 1205, 96, 0, Math.PI * 2); x.fillStyle = '#8d0f25'; x.fill(); x.lineWidth = 8; x.strokeStyle = gold; x.stroke(); x.beginPath(); x.arc(W / 2, 1205, 78, 0, Math.PI * 2); x.lineWidth = 2; x.stroke();
  x.fillStyle = gold; x.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? 24 : 56; x.lineTo(W / 2 + Math.cos(a) * rr, 1205 + Math.sin(a) * rr); } x.closePath(); x.fill();
  return cv;
}
async function saveCert(kind, cat, w) {
  const r = (ev.results || []).find(x => x.cat === cat); if (!r) return;
  const base = `${w} - ${r.award}`.replace(/[\\/:*?"<>|]/g, '');
  try {
    const cv = await drawCert(w, r);
    if (kind === 'pdf') {
      if (!window.jspdf) { toast('The PDF maker is still loading. Try again in a moment.'); return; }
      const pdf = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      pdf.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 297, 210);
      saveBlob(pdf.output('blob'), base + '.pdf');
    } else {
      const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
      saveBlob(blob, base + '.png');
    }
  } catch (e) { toast("Couldn't make the certificate: " + errMsg(e)); }
}

/* ---------- actions ---------- */
function newEvent(v) {
  return { v: v || 1, name: 'Year-End Awards Night ' + new Date().getFullYear(), date: today(), stage: 'setup', categories: STARTERS.map(([n, b]) => ({ id: 'c' + rid(), name: n, blurb: b })), people: [], nominees: {}, removed: [], results: [], reveal: { i: -1, t: 0 }, sim: { noms: [], votes: [] } };
}
function simNoms() {
  const ps = people(); if (ps.length < 3) return;
  const out = [], realMe = new Set(hostData.nom_voters);
  for (const c of ev.categories) {
    const favs = [...ps].sort(() => Math.random() - 0.5).slice(0, 3);
    if (/chai/i.test(c.name) && ps.includes('Divya')) favs[0] = 'Divya';
    const pool = ps.map(p => [p, p === favs[0] ? 9 : favs.includes(p) ? 4 : 1]);
    for (const p of ps) {
      if (realMe.has(p) || Math.random() < 0.25) continue;
      const opts = pool.filter(x => x[0] !== p);
      out.push({ cat: c.id, me: p, nominee: weighted(opts), reason: pick(REASONS[c.name] || GENERIC) });
    }
  }
  saveEv({ sim: { ...sim(), noms: out } }); toast(`Added ${out.length} sample nominations`);
}
function simVotes() {
  const ps = people(), out = [], realMe = new Set(hostData.vote_voters), ln = liveNoms();
  for (const c of ev.categories) {
    const ns = (ev.nominees || {})[c.id] || []; if (!ns.length) continue;
    const w = ns.map(n => [n, 1 + ln.filter(x => x.cat === c.id && x.nominee === n).length ** 1.5]);
    for (const p of ps) { if (realMe.has(p)) continue; const opts = w.filter(x => x[0] !== p); if (!opts.length) continue; out.push({ cat: c.id, me: p, choice: weighted(opts), sim: true }); }
  }
  saveEv({ sim: { ...sim(), votes: out } }); toast(`Added sample votes from ${new Set(out.map(v => v.me)).size} people`);
}
async function createEvent() {
  busy = 'create'; render();
  try {
    const d = await rpc('create_event', { p_data: newEvent(1) });
    eventId = d.id; hostKey = d.host_key;
    store.set('awards-host-' + eventId, hostKey);
    history.replaceState(null, '', `${location.pathname}?e=${encodeURIComponent(eventId)}`);
    busy = '';
    await start();
    toast('Your awards night is ready. Copy the team link to share it.');
  } catch (e) { busy = ''; render(); toast("Couldn't create the awards night: " + errMsg(e)); }
}
async function suggest() {
  busy = 'suggest'; render();
  try {
    const data = await ai({ task: 'categories', team: teamDesc.trim(), existing: ev.categories.map(c => c.name) });
    suggestions = (data.categories || []).filter(s => s && typeof s.name === 'string').slice(0, 6);
    if (!suggestions.length) toast('No suggestions came back. Try describing the team differently.');
  } catch (e) { toast(errMsg(e)); }
  busy = ''; render();
}
function setupReady() {
  return ev.categories.length >= 5 && ev.categories.length <= 8 && people().length >= 3 && ev.categories.every(c => c.name.trim());
}
// Host jumps straight to a stage from the stepper, with the same checks as the buttons on each page.
async function goStage(target) {
  const order = STAGES.map(s => s[0]), from = order.indexOf(ev.stage), to = order.indexOf(target);
  if (to < 0) return;
  mode = 'host';
  if (to === from) { render(); return; }
  if (from === 3 && !confirm('Leave the reveal? The winners will be worked out again when you close voting.')) return;
  if (to > 0 && !setupReady()) { render(); toast('Finish set-up first: 5 to 8 named categories and at least 3 people.'); return; }
  if (to === 0) { saveEv({ stage: 'setup' }); return; }
  if (to === 1) {
    saveEv({ stage: 'nominate' }); pollBallots();
    if (from === 0) toast('Nominations are open. Share the team link!');
    return;
  }
  // Vote and Reveal need at least one nomination.
  if (from < 2) {
    await pollBallots();
    if (!liveNoms().length) { render(); toast('There are no nominations yet. Collect some, or add sample nominations, first.'); return; }
  }
  if (to === 2) {
    if (from < 2) { saveEv({ stage: 'vote', nominees: computeNominees() }); toast('Voting is open'); }
    else saveEv({ stage: 'vote' });
    return;
  }
  if (from < 2) saveEv({ nominees: computeNominees() });
  await closeVote();
}
async function closeVote() {
  busy = 'close'; render();
  await pollBallots();
  const results = await writeCitations(buildResults());
  busy = ''; saveEv({ stage: 'reveal', results, reveal: { i: -1, t: Date.now() } });
}
async function regen(cat) {
  const r = (ev.results || []).find(x => x.cat === cat); if (!r) return;
  busy = 'regen' + cat; render();
  const [nr] = await writeCitations([{ ...r }]);
  busy = ''; saveEv({ results: ev.results.map(x => x.cat === cat ? { ...x, citation: nr.citation } : x) });
}
async function submitNom() {
  const items = {};
  for (const c of ev.categories) {
    const d = draftNom[c.id];
    if (d && d.nominee && d.nominee !== me) {
      if (!(d.reason || '').trim()) { toast(`Add a short reason for ${c.name}`); const el = document.getElementById('nr-' + c.id); if (el) el.focus(); return; }
      items[c.id] = { nominee: d.nominee, reason: d.reason.trim().slice(0, 140) };
    }
  }
  if (!Object.keys(items).length) { toast('Nominate at least one colleague'); return; }
  busy = 'nom'; render();
  try { await rpc('submit_nominations', { p_id: eventId, p_token: token, p_voter: me, p_items: items }); savedNom = true; toast('Nominations saved. Thank you!'); }
  catch (e) { toast(errMsg(e)); }
  busy = ''; render();
}
async function submitVote() {
  const items = {};
  for (const c of ev.categories) { const v = draftVote[c.id]; if (v && v !== me && ((ev.nominees || {})[c.id] || []).includes(v)) items[c.id] = v; }
  if (!Object.keys(items).length) { toast('Pick at least one winner'); return; }
  busy = 'vote'; render();
  try { await rpc('submit_votes', { p_id: eventId, p_token: token, p_voter: me, p_items: items }); savedVote = true; toast('Votes cast. See you at the reveal!'); }
  catch (e) { toast(errMsg(e)); }
  busy = ''; render();
}
async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); toast(label + ' copied'); }
  catch (e) { toast('Copy was blocked. Select the text and copy it by hand.'); }
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  switch (b.dataset.act) {
    case 'mode': mode = b.dataset.v; if (mode === 'ballot') loadMine(); else render(); break;
    case 'create': createEvent(); break;
    case 'copy': copyText(b.dataset.v === 'host' ? hostUrl() : shareUrl(), b.dataset.v === 'host' ? 'Host link' : 'Team link'); break;
    case 'addCat': if (ev.categories.length < 8) saveEv({ categories: [...ev.categories, { id: 'c' + rid(), name: 'New award', blurb: '' }] }); break;
    case 'rmCat': saveEv({ categories: ev.categories.filter(c => c.id !== b.dataset.id) }); break;
    case 'suggest': suggest(); break;
    case 'addSug': {
      const s = suggestions[+b.dataset.i]; if (!s) break;
      if (ev.categories.length >= 8) { toast('Eight awards is the limit. Remove one first.'); break; }
      suggestions.splice(+b.dataset.i, 1);
      saveEv({ categories: [...ev.categories, { id: 'c' + rid(), name: s.name, blurb: s.blurb || '' }] }); break;
    }
    case 'sampleTeam': saveEv({ people: [...SAMPLE_TEAM] }); break;
    case 'openNoms': saveEv({ stage: 'nominate' }); pollBallots(); toast('Nominations are open. Share the team link!'); break;
    case 'toSetup': saveEv({ stage: 'setup' }); break;
    case 'step': goStage(b.dataset.v); break;
    case 'toggleRm': { const k = b.dataset.k, rm = ev.removed || []; saveEv({ removed: rm.includes(k) ? rm.filter(x => x !== k) : [...rm, k] }); break; }
    case 'simNoms': simNoms(); break;
    case 'simVotes': simVotes(); break;
    case 'clearSim': saveEv({ sim: { ...sim(), [b.dataset.k]: [] } }); break;
    case 'openVote': await pollBallots(); saveEv({ stage: 'vote', nominees: computeNominees() }); toast('Voting is open'); break;
    case 'toNoms': saveEv({ stage: 'nominate' }); break;
    case 'toVote': saveEv({ stage: 'vote' }); break;
    case 'closeVote': closeVote(); break;
    case 'regen': regen(b.dataset.cat); break;
    case 'release':
      if (!releaseName) break;
      try { await rpc('host_release_name', { p_id: eventId, p_key: hostKey, p_name: releaseName }); toast(`${releaseName} can now vote from a new device`); releaseName = ''; render(); }
      catch (err) { toast(errMsg(err)); }
      break;
    case 'startOver':
      if (await confirmBox('Start a new awards night?', 'This clears the categories, team, nominations, votes and results. The links stay the same. Certificates you already saved are kept.', 'Start over')) {
        const fresh = newEvent((ev.v || 0) + 1);
        try { await rpc('host_reset', { p_id: eventId, p_key: hostKey, p_data: fresh }); ev = fresh; hostData = { noms: [], votes: [], nom_voters: [], vote_voters: [] }; if (channel) channel.send({ type: 'broadcast', event: 'update', payload: { v: fresh.v } }).catch(() => {}); render(); }
        catch (err) { toast(errMsg(err)); }
      }
      break;
    case 'show': case 'watch': audio(); openStage(); break;
    case 'next': { const R = ev.results || [], i = ev.reveal.i; if (i < R.length) { audio(); saveEv({ reveal: { i: i + 1, t: Date.now() } }); syncStage(true); } break; }
    case 'prev': { const i = ev.reveal.i; if (i >= 0) { saveEv({ reveal: { i: i - 1, t: 0 } }); syncStage(false); } break; }
    case 'exitStage': closeStage(); break;
    case 'sound': soundOn = !soundOn; stageBar(); break;
    case 'fs': try { await $('#stage').requestFullscreen(); } catch (err) { toast('Full screen is not available here. Use your browser’s full-screen key instead.'); } break;
    case 'changeName': me = ''; store.del('awards-me-' + eventId); draftNom = {}; draftVote = {}; savedNom = false; savedVote = false; render(); break;
    case 'submitNom': submitNom(); break;
    case 'submitVote': submitVote(); break;
    case 'pdf': saveCert('pdf', b.dataset.cat, b.dataset.w); break;
    case 'png': saveCert('png', b.dataset.cat, b.dataset.w); break;
    case 'copyCit': { const r = (ev.results || []).find(x => x.cat === b.dataset.cat); if (r) copyText(r.citation, 'Citation'); break; }
  }
});
document.addEventListener('change', e => {
  const t = e.target, f = t.dataset && t.dataset.f; if (!f) return;
  if (f === 'name') saveEv({ name: t.value.trim() || 'Year-End Awards Night' });
  if (f === 'date') saveEv({ date: t.value || today() });
  if (f === 'catname') saveEv({ categories: ev.categories.map(c => c.id === t.dataset.id ? { ...c, name: t.value.trim() } : c) });
  if (f === 'catblurb') saveEv({ categories: ev.categories.map(c => c.id === t.dataset.id ? { ...c, blurb: t.value.trim() } : c) });
  if (f === 'people') { const list = [...new Set(t.value.split(/[\n,]/).map(s => s.trim()).filter(Boolean))].slice(0, 200); saveEv({ people: list }); }
  if (f === 'cit') saveEv({ results: ev.results.map(r => r.cat === t.dataset.cat ? { ...r, citation: t.value.trim() } : r) });
  if (f === 'rel') { releaseName = t.value; render(); }
  if (f === 'me') { me = t.value; store.set('awards-me-' + eventId, me); loadMine(); }
  if (f === 'nn') { draftNom[t.dataset.cat] = { ...(draftNom[t.dataset.cat] || {}), nominee: t.value }; render(); if (t.value) { const el = document.getElementById('nr-' + t.dataset.cat); if (el) el.focus(); } }
  if (f === 'vv') draftVote[t.dataset.cat] = t.value;
});
document.addEventListener('input', e => {
  const t = e.target; if (!t.dataset) return;
  if (t.dataset.f === 'teamdesc') teamDesc = t.value;
  if (t.dataset.f === 'nr') draftNom[t.dataset.cat] = { ...(draftNom[t.dataset.cat] || {}), reason: t.value };
});
document.addEventListener('keydown', e => {
  if (!stageOpen) return;
  if (e.key === 'Escape') { closeStage(); return; }
  if (!(isHost && mode === 'host')) return;
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); const n = $('#stageBar [data-act=next]'); if (n) n.click(); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); const p = $('#stageBar [data-act=prev]'); if (p) p.click(); }
});

/* ---------- start ---------- */
function onEv() {
  if (ev && !Array.isArray(ev.categories)) ev.categories = [];
  render();
  if (!ev || ev.stage !== 'reveal') { if (stageOpen) closeStage(); return; }
  const i = ev.reveal ? ev.reveal.i : -1;
  if (!(isHost && mode === 'host') && i >= 0 && i !== lastSeenI && !stageOpen && lastSeenI !== null) openStage();
  lastSeenI = i; syncStage(true);
}
let pollTimer = 0;
async function start() {
  if (!eventId) { render(); return; }
  if (hostKey) {
    try { isHost = await rpc('is_host', { p_id: eventId, p_key: hostKey }) === true; } catch (e) { isHost = false; }
    if (isHost) {
      store.set('awards-host-' + eventId, hostKey);
      if (params.get('k')) history.replaceState(null, '', `${location.pathname}?e=${encodeURIComponent(eventId)}`);
    } else { store.del('awards-host-' + eventId); hostKey = ''; }
  }
  mode = isHost ? 'host' : 'ballot';
  await refreshEvent();
  if (!isHost) loadMine();
  if (isHost) pollBallots();
  if (channel) sb.removeChannel(channel);
  channel = sb.channel('awards-' + eventId, { config: { broadcast: { self: false } } });
  channel.on('broadcast', { event: 'update' }, () => refreshEvent()).subscribe();
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.hidden) return;
    refreshEvent();
    if (isHost) pollBallots();
  }, 5000);
}
if (window.supabase && CFG.supabaseUrl && CFG.supabaseAnonKey) {
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: false } });
}
if (!sb) render(); else start();
})();
