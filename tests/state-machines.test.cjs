// The solar checks use New York coordinates at local noon, so the clock has to agree.
process.env.TZ = 'America/New_York';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const dir = path.join(__dirname, '..');
const m = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(dir, 'LocationState.js'), 'utf8'), m);
const events = ['enable', 'disable', 'request', 'start', 'success', 'failure'];
let visited = new Set();
function explore(s, depth) {
  assert(['disabled','waiting','lookup','idle','exhausted'].includes(s.phase));
  assert(s.failures >= 0 && s.failures <= 4);
  if (!s.enabled) assert(['disabled','lookup'].includes(s.phase));
  if (s.phase === 'waiting') assert(s.delay > 0);
  const key = JSON.stringify(s) + depth;
  if (!depth || visited.has(key)) return;
  visited.add(key);
  for (const e of events) explore(m.transition(s, e), depth - 1);
}
explore(m.initial(), 10);
let s=m.transition(m.initial(),'enable');
s=m.transition(s,'start');
s=m.transition(s,'request');
assert(s.dirty); // change during lookup must survive until completion
s=m.transition(s,'success');
assert.equal(s.phase,'waiting');
assert(!s.settled); // a discarded answer settles nothing
for(let i=0;i<4;i++) { s=m.transition(s,'start'); s=m.transition(s,'failure'); }
assert.equal(s.phase,'exhausted');
assert(s.settled); // a failure does, so fixed hours can take over
s=m.transition(s,'request'); assert.equal(s.phase,'waiting');
s=m.transition(s,'start'); s=m.transition(s,'disable'); s=m.transition(s,'enable');
assert(s.dirty); // re-enable must not accept the pre-disable response
s=m.transition(s,'success'); assert.equal(s.phase,'waiting');
for(const pair of [[null,0],['40',0],[NaN,0],[91,0],[0,181],[Infinity,0]]) assert(!m.coordinates(...pair));
assert(m.coordinates(0,0)); assert(m.coordinates(-90,180));
console.log(`State transitions explored: ${visited.size}; location regressions passed.`);
const solar=vm.createContext({Date,Math,isNaN,Number,String});
vm.runInContext(fs.readFileSync(path.join(dir,'Sun.js'),'utf8'),solar);
for(const date of ['2026-03-08T12:00:00','2026-11-01T12:00:00','2026-06-21T12:00:00','2026-12-21T12:00:00']) {
  const noon=new Date(date), up=solar.sunrise(noon,40.7,-74), down=solar.sunset(noon,40.7,-74);
  assert(up && down && up < down);
  assert.equal(solar.sunSchedule(new Date(+up-1),40.7,-74,{}).mode,'night');
  assert.equal(solar.sunSchedule(up,40.7,-74,{}).mode,'day');
  assert.equal(solar.sunSchedule(down,40.7,-74,{}).mode,'night');
  const schedule=solar.sunSchedule(noon,40.7,-74,{});
  assert(schedule.since <= +noon && schedule.next > +noon);
}
console.log('Solar boundary checks passed, including both 2026 daylight-saving transition dates.');

const bar = vm.createContext({ Object });
vm.runInContext(fs.readFileSync(path.join(dir, 'BarBackgroundState.js'), 'utf8'), bar);

function clonePlain(v) {
  return JSON.parse(JSON.stringify(v));
}

function stepBar(state, event, payload) {
  const snapshotBefore = JSON.stringify(state);
  const res = bar.transition(state, event, payload);
  // Pure functional core must never mutate prior state or memory.
  assert.equal(JSON.stringify(state), snapshotBefore);
  if (res.writeEffect !== null && res.state.capability === 'legacy') {
    assert.notEqual(res.writeEffect.target, 'glassy');
  }
  return res;
}

function bootReady(opts) {
  const o = opts || {};
  let r = stepBar(bar.initial(), 'capability', o.capability || 'modern');
  r = stepBar(r.state, 'memory', o.memory || { status: 'ready', data: {} });
  r = stepBar(r.state, 'theme', o.theme || 'catppuccin-latte');
  r = stepBar(r.state, 'wallpaper', {
    gen: r.state.themeGen,
    renderable: o.renderable !== false,
    fileId: o.fileId || `${o.theme || 'catppuccin-latte'}-bg`,
    switching: false
  });
  r = stepBar(r.state, 'live', { barConfig: o.barConfig !== undefined ? o.barConfig : { background: 'glassy' } });
  return r;
}

// 1. Startup on glassy with no stored preference preserves glassy and writes nothing on duplicate startup events.
{
  let r = bootReady({ memory: { status: 'ready', data: {} }, barConfig: { background: 'glassy' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, false);
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, false);
  assert.deepEqual(clonePlain(r.state.memory), {});
}

// 2. Legacy boolean migration fixture + invalid entries via memory transition, plus theme switching preserving glassy.
{
  let r = bootReady({
    memory: {
      status: 'ready',
      data: { 'catppuccin-latte': true, 'tokyo-night': false, nord: 'glassy', bogus: 42, empty: null }
    },
    barConfig: { background: 'opaque' }
  });
  assert.equal(r.writeEffect.target, 'none');
  assert.deepEqual(clonePlain(r.state.memory), {
    'catppuccin-latte': 'none',
    'tokyo-night': 'opaque',
    nord: 'glassy'
  });
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);

  r = stepBar(r.state, 'theme', 'nord');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'nord-bg', switching: false });
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  r = stepBar(r.state, 'theme', 'nord');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'nord-bg-2', switching: false });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 3. Inactive-slot selection is retained across unrelated edits and applied upon switching to that slot.
{
  let r = bootReady({ theme: 'catppuccin-latte', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'tokyo-night', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'tokyo-bg', switching: false });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 4. Stale snapshots, stale completion IDs, distinct write IDs, delayed echo after confirmation, and no-echo completion.
{
  let r = bootReady({ theme: 'catppuccin-latte', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'glassy' });
  const w1 = r.writeEffect;
  assert.equal(w1.target, 'glassy');

  // User switches back to Clear before w1 exits; no second concurrent write starts.
  r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'none' });
  assert.equal(r.writeEffect, null);

  // Stale completion ID must not retire w1 or trigger queued write early.
  r = stepBar(r.state, 'writeFinished', { id: w1.id + 999, ok: true, barConfig: { background: 'glassy' } });
  assert.equal(r.writeEffect, null);

  // w1 finishes while cached QML snapshot STILL reports stale Clear ('none'): must emit corrective w2 for Clear.
  r = stepBar(r.state, 'writeFinished', { id: w1.id, ok: true, barConfig: { background: 'none' } });
  const w2 = r.writeEffect;
  assert(w2 !== null);
  assert.notEqual(w2.id, w1.id);
  assert.equal(w2.target, 'none');

  // Delayed Glassy notification arrives while w2 is running: must be ignored, not saved.
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);

  // w2 finishes with stale Glassy snapshot still visible -> requests authoritative confirmation.
  r = stepBar(r.state, 'writeFinished', { id: w2.id, ok: true, barConfig: { background: 'glassy' } });
  const c2 = r.confirmId;
  assert(c2 > 0);
  assert.equal(r.writeEffect, null);

  // Stale confirmation ID must be ignored.
  r = stepBar(r.state, 'writeConfirmed', { confirmId: c2 + 99, barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect, null);

  // Authoritative read confirms Clear on disk; a delayed Glassy QML notification STILL arriving afterwards
  // must be drained without erasing Clear in memory!
  r = stepBar(r.state, 'writeConfirmed', { confirmId: c2, barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory['catppuccin-latte'], 'none');

  // Once QML catches up to Clear (no-echo completion), manual Opaque is kept and not undone.
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory['catppuccin-latte'], 'opaque');
}

// 5. Undecodable wallpaper holds glassy off to opaque, rejects stale generation (even with a distinct fileId)
// and in-progress theme-switch lock, accepts shared wallpapers once unlocked, and restores glassy on Day.
{
  let r = bootReady({ theme: 'day', fileId: 'day-heic', barConfig: { background: 'glassy' } });
  const dayGen = r.state.themeGen;
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false, fileId: 'day-heic', switching: false });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  // Switch to night (no stored pref, renderable wallpaper).
  r = stepBar(r.state, 'theme', 'night');
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect, null);
  assert.equal(r.state.memory.night, undefined);

  // Stale-generation probe with a brand-new fileId must still be rejected by generation check alone.
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false, fileId: 'stale-day-other', switching: false });
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.state.memory.night, undefined);

  // Probe while omarchy-theme-set still holds its lock (switching: true) defers and does not pollute Night.
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: false, fileId: 'day-heic', switching: true });
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.retryWallpaperProbe, true);
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);

  // Probe whose observed theme on disk disagrees with currentTheme must be rejected and retried.
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: false, fileId: 'day-heic', theme: 'day', switching: false });
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.retryWallpaperProbe, true);
  assert.equal(r.state.memory.night, undefined);

  // Night's actual renderable wallpaper arrives after switch lock releases: accepted with no opaque record.
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'night-png', switching: false });
  assert.equal(r.wallpaperAccepted, true);
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);

  // Another theme that genuinely shares 'night-png' is accepted once switching is false.
  r = stepBar(r.state, 'theme', 'dusk');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'night-png', switching: false });
  assert.equal(r.wallpaperAccepted, true);
  assert.equal(r.retryWallpaperProbe, false);

  // Returning to day with a renderable wallpaper restores glassy.
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-png', switching: false });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 6. Failed Glassy rollback confirmed authoritatively still drains delayed QML Glassy/Clear notifications
// without erasing Glassy or retrying on sync/duplicate reloads, and queued targets still run on failure.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  // Case A: Failed write exits while QML still reports Clear; duplicate Clear -> Glassy -> Clear
  // notifications after confirmation must be drained without erasing Glassy.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failEarlyId = r.writeEffect.id;
  r = stepBar(r.state, 'writeFinished', { id: failEarlyId, ok: false, barConfig: { background: 'none' } });
  const earlyConfirmId = r.confirmId;
  assert(earlyConfirmId > 0);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: earlyConfirmId, barConfig: { background: 'none' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');

  // Case B: Command commits glassy briefly, fails, and exits while FileView still shows Glassy;
  // duplicate Glassy -> Glassy -> Clear notifications after confirmation must preserve Glassy.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeFinished', { id: failId, ok: false, barConfig: { background: 'glassy' } });
  const failConfirmId = r.confirmId;
  assert(failConfirmId > 0);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: failConfirmId, barConfig: { background: 'none' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');

  // Case C: Authoritative read finds Opaque on disk (different from prevLive Clear): rollback branch
  // retargets drain expectation to Opaque so Clear is no longer swallowed as the rollback echo.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failRetargetId = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeFinished', { id: failRetargetId, ok: false, barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'sync');
  assert.equal(r.writeEffect, null);
  // A subsequent manual Clear arrives before Opaque: because drain was retargeted to Opaque,
  // Clear is NOT swallowed as a rollback echo and is recorded as a deliberate change.
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'none');

  // Case D: Authoritative read finds Glassy stayed on disk (did not roll back) while QML already
  // shows Glassy: rollback branch clears drain so a manual Clear immediately records.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failStayId = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeFinished', { id: failStayId, ok: false, barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'none');

  // Case E: Write fails before touching disk (no transient ever arrives), user picks Clear in plugin,
  // then manually changes shell background to Glassy: authoritative confirmation sees Glassy on disk,
  // clears drain, and records Glassy!
  let rE = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rE = stepBar(rE.state, 'writeFinished', { id: rE.writeEffect.id, ok: false, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'none' });
  assert.equal(rE.state.memory.day, 'none');
  rE = stepBar(rE.state, 'live', { barConfig: { background: 'glassy' } });
  assert(rE.confirmId > 0);
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'glassy' } });
  assert.equal(rE.persistMemory, true);
  assert.equal(rE.state.live, 'glassy');
  assert.equal(rE.state.memory.day, 'glassy');

  // Conversely, when user selects Clear in plugin and delayed Glassy echo arrives while disk is still Clear,
  // echoOrManual keeps Clear in memory as well as live.
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'none' });
  rE = stepBar(rE.state, 'writeFinished', { id: rE.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rE = stepBar(rE.state, 'writeFinished', { id: rE.writeEffect.id, ok: false, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'none' });
  assert.equal(rE.state.memory.day, 'none');
  rE = stepBar(rE.state, 'live', { barConfig: { background: 'glassy' } });
  assert(rE.confirmId > 0);
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'none' } });
  assert.equal(rE.persistMemory, false);
  assert.equal(rE.state.live, 'none');
  assert.equal(rE.state.memory.day, 'none');
  rE = stepBar(rE.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(rE.state.memory.day, 'none');

  // Case F: Failed confirmation read (ok: false) releases pendingConfirmId so subsequent manual
  // notifications retry confirmation and are not permanently suppressed.
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rE = stepBar(rE.state, 'writeFinished', { id: rE.writeEffect.id, ok: false, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'none' } });
  rE = stepBar(rE.state, 'userSlot', { slug: 'day', value: 'none' });
  rE = stepBar(rE.state, 'live', { barConfig: { background: 'glassy' } });
  assert(rE.confirmId > 0);
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, ok: false });
  assert.equal(rE.persistMemory, false);
  rE = stepBar(rE.state, 'live', { barConfig: { background: 'glassy' } });
  assert(rE.confirmId > 0);
  rE = stepBar(rE.state, 'writeConfirmed', { confirmId: rE.confirmId, barConfig: { background: 'glassy' } });
  assert.equal(rE.persistMemory, true);
  assert.equal(rE.state.live, 'glassy');
  assert.equal(rE.state.memory.day, 'glassy');

  // Case G: Stale echoOrManual confirmation from Day arriving after switching to Night must NOT
  // overwrite Night's preference.
  let rG = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rG = stepBar(rG.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rG = stepBar(rG.state, 'writeFinished', { id: rG.writeEffect.id, ok: false, barConfig: { background: 'none' } });
  rG = stepBar(rG.state, 'writeConfirmed', { confirmId: rG.confirmId, barConfig: { background: 'none' } });
  rG = stepBar(rG.state, 'live', { barConfig: { background: 'glassy' } });
  const dayEchoConfirmId = rG.confirmId;
  assert(dayEchoConfirmId > 0);
  rG = stepBar(rG.state, 'theme', 'night');
  rG = stepBar(rG.state, 'wallpaper', { gen: rG.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rG = stepBar(rG.state, 'writeConfirmed', { confirmId: dayEchoConfirmId, barConfig: { background: 'glassy' } });
  assert.equal(rG.state.memory.night, undefined);

  // Case H: Successful apply followed by disk confirmation, then immediate manual reversion to Clear
  // before QML ever reports Glassy: disambiguates via echoOrManual and records Clear.
  let rH = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rH = stepBar(rH.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rH = stepBar(rH.state, 'writeFinished', { id: rH.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  rH = stepBar(rH.state, 'writeConfirmed', { confirmId: rH.confirmId, barConfig: { background: 'glassy' } });
  rH = stepBar(rH.state, 'live', { barConfig: { background: 'none' } });
  assert(rH.confirmId > 0);
  rH = stepBar(rH.state, 'writeConfirmed', { confirmId: rH.confirmId, barConfig: { background: 'none' } });
  assert.equal(rH.persistMemory, true);
  assert.equal(rH.state.live, 'none');
  assert.equal(rH.state.memory.day, 'none');

  // Case I: A second ambiguous live notification arriving while a confirmation read is already in flight
  // marks confirmDirty so the reducer queues a follow-up echoOrManual read instead of dropping the update.
  let rI = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rI = stepBar(rI.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rI = stepBar(rI.state, 'writeFinished', { id: rI.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  const cI1 = rI.confirmId;
  assert(cI1 > 0);
  rI = stepBar(rI.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(rI.confirmId, 0);
  rI = stepBar(rI.state, 'writeConfirmed', { confirmId: cI1, barConfig: { background: 'glassy' } });
  const cI2 = rI.confirmId;
  assert(cI2 > cI1);
  rI = stepBar(rI.state, 'writeConfirmed', { confirmId: cI2, barConfig: { background: 'none' } });
  assert.equal(rI.persistMemory, true);
  assert.equal(rI.state.live, 'none');
  assert.equal(rI.state.memory.day, 'none');

  // Case J: Rollback confirmation dirtied by the transient notification triggers follow-up echoOrManual
  // so a subsequent manual change on disk is not missed.
  let rJ = bootReady({ theme: 'day', barConfig: { background: 'opaque' } });
  rJ = stepBar(rJ.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rJ = stepBar(rJ.state, 'writeFinished', { id: rJ.writeEffect.id, ok: false, barConfig: { background: 'opaque' } });
  const cJ1 = rJ.confirmId;
  assert(cJ1 > 0);
  rJ = stepBar(rJ.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(rJ.confirmId, 0);
  rJ = stepBar(rJ.state, 'writeConfirmed', { confirmId: cJ1, barConfig: { background: 'opaque' } });
  const cJ2 = rJ.confirmId;
  assert(cJ2 > cJ1);
  rJ = stepBar(rJ.state, 'writeConfirmed', { confirmId: cJ2, barConfig: { background: 'none' } });
  assert.equal(rJ.persistMemory, true);
  assert.equal(rJ.state.memory.day, 'none');

  // Case K: Echo/manual confirmation dirtied by a second ambiguous notification schedules a follow-up read
  // when the first read still saw the prior disk value.
  let rK = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rK = stepBar(rK.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rK = stepBar(rK.state, 'writeFinished', { id: rK.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  rK = stepBar(rK.state, 'writeConfirmed', { confirmId: rK.confirmId, barConfig: { background: 'glassy' } });
  rK = stepBar(rK.state, 'live', { barConfig: { background: 'none' } });
  const cK1 = rK.confirmId;
  assert(cK1 > 0);
  rK = stepBar(rK.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(rK.confirmId, 0);
  rK = stepBar(rK.state, 'writeConfirmed', { confirmId: cK1, barConfig: { background: 'glassy' } });
  const cK2 = rK.confirmId;
  assert(cK2 > cK1);
  rK = stepBar(rK.state, 'writeConfirmed', { confirmId: cK2, barConfig: { background: 'none' } });
  assert.equal(rK.persistMemory, true);
  assert.equal(rK.state.memory.day, 'none');

  // Case L: Switching day -> night while an apply confirmation is dirty preserves the originating
  // theme generation so the follow-up echoOrManual read cannot overwrite night's saved preference.
  let rL = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'glassy' } },
    barConfig: { background: 'none' }
  });
  rL = stepBar(rL.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rL = stepBar(rL.state, 'writeFinished', { id: rL.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  const cL1 = rL.confirmId;
  rL = stepBar(rL.state, 'live', { barConfig: { background: 'none' } });
  rL = stepBar(rL.state, 'theme', 'night');
  rL = stepBar(rL.state, 'wallpaper', { gen: rL.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rL = stepBar(rL.state, 'writeConfirmed', { confirmId: cL1, barConfig: { background: 'glassy' } });
  const cL2 = rL.confirmId;
  assert(cL2 > cL1);
  rL = stepBar(rL.state, 'writeConfirmed', { confirmId: cL2, barConfig: { background: 'none' } });
  assert.equal(rL.state.memory.night, 'glassy');
  assert.equal(rL.writeEffect && rL.writeEffect.target, 'glassy');

  // Case M: A failed confirmation read (ok: false) while confirmDirty is set schedules one fresh retry
  // instead of dropping the second ambiguous notification; a subsequent ok: false without dirty stops cleanly.
  let rM = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  rM = stepBar(rM.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rM = stepBar(rM.state, 'writeFinished', { id: rM.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  rM = stepBar(rM.state, 'writeConfirmed', { confirmId: rM.confirmId, barConfig: { background: 'glassy' } });
  rM = stepBar(rM.state, 'live', { barConfig: { background: 'none' } });
  const cM1 = rM.confirmId;
  rM = stepBar(rM.state, 'live', { barConfig: { background: 'none' } });
  rM = stepBar(rM.state, 'writeConfirmed', { confirmId: cM1, ok: false });
  const cM2 = rM.confirmId;
  assert(cM2 > cM1);
  assert.equal(rM.state.memory.day, 'glassy');
  rM = stepBar(rM.state, 'writeConfirmed', { confirmId: cM2, barConfig: { background: 'none' } });
  assert.equal(rM.persistMemory, true);
  assert.equal(rM.state.memory.day, 'none');

  // Case N: Switching day -> night while a rollback confirmation is dirty preserves originating themeGen
  // on the follow-up echoOrManual confirmation so delayed Clear cannot overwrite night's Opaque.
  let rN = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'opaque' } },
    barConfig: { background: 'opaque' }
  });
  rN = stepBar(rN.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rN = stepBar(rN.state, 'writeFinished', { id: rN.writeEffect.id, ok: false, barConfig: { background: 'opaque' } });
  const cN1 = rN.confirmId;
  rN = stepBar(rN.state, 'live', { barConfig: { background: 'glassy' } });
  rN = stepBar(rN.state, 'theme', 'night');
  rN = stepBar(rN.state, 'wallpaper', { gen: rN.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rN = stepBar(rN.state, 'writeConfirmed', { confirmId: cN1, barConfig: { background: 'opaque' } });
  const cN2 = rN.confirmId;
  assert(cN2 > cN1);
  rN = stepBar(rN.state, 'writeConfirmed', { confirmId: cN2, barConfig: { background: 'none' } });
  assert.equal(rN.state.memory.night, 'opaque');
  assert.equal(rN.writeEffect && rN.writeEffect.target, 'opaque');

  // Case O: Switching day -> night while a failed-read confirmation is dirty preserves originating themeGen
  // on the ok: false retry so it cannot overwrite night's Glassy.
  let rO = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'glassy' } },
    barConfig: { background: 'none' }
  });
  rO = stepBar(rO.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rO = stepBar(rO.state, 'writeFinished', { id: rO.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  rO = stepBar(rO.state, 'writeConfirmed', { confirmId: rO.confirmId, barConfig: { background: 'glassy' } });
  rO = stepBar(rO.state, 'live', { barConfig: { background: 'none' } });
  const cO1 = rO.confirmId;
  rO = stepBar(rO.state, 'live', { barConfig: { background: 'none' } });
  rO = stepBar(rO.state, 'theme', 'night');
  rO = stepBar(rO.state, 'wallpaper', { gen: rO.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rO = stepBar(rO.state, 'writeConfirmed', { confirmId: cO1, ok: false });
  const cO2 = rO.confirmId;
  assert(cO2 > cO1);
  rO = stepBar(rO.state, 'writeConfirmed', { confirmId: cO2, barConfig: { background: 'none' } });
  assert.equal(rO.state.memory.night, 'glassy');
  assert.equal(rO.writeEffect && rO.writeEffect.target, 'glassy');

  // Case P: Malformed live barConfig (invalid background or transparent type) decodes unknown and
  // preserves saved preferences instead of persisting Clear.
  let rP = bootReady({ theme: 'day', barConfig: { background: 'glassy' } });
  rP = stepBar(rP.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rP = stepBar(rP.state, 'live', { barConfig: { background: [] } });
  assert.equal(rP.persistMemory, false);
  assert.equal(rP.writeEffect, null);
  assert.equal(rP.state.live, 'glassy');
  assert.equal(rP.state.memory.day, 'glassy');
  rP = stepBar(rP.state, 'live', { barConfig: { transparent: 'false' } });
  assert.equal(rP.persistMemory, false);
  assert.equal(rP.state.memory.day, 'glassy');

  // Case Q: Stale Day apply mismatch (confirmed none on disk after theme switched to Night) does not
  // mark failedTarget under Night and immediately reconciles Night's saved Glassy.
  let rQ = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'glassy' } },
    barConfig: { background: 'none' }
  });
  rQ = stepBar(rQ.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rQ = stepBar(rQ.state, 'writeFinished', { id: rQ.writeEffect.id, ok: true, barConfig: { background: 'none' } });
  const cQ1 = rQ.confirmId;
  rQ = stepBar(rQ.state, 'theme', 'night');
  rQ = stepBar(rQ.state, 'wallpaper', { gen: rQ.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rQ = stepBar(rQ.state, 'writeConfirmed', { confirmId: cQ1, barConfig: { background: 'none' } });
  assert.equal(rQ.state.memory.night, 'glassy');
  assert.equal(rQ.writeEffect && rQ.writeEffect.target, 'glassy');

  // Case R: Switching to Night while Day's Glassy write is STILL in flight captures Day's originating
  // themeGen so a mismatching writeFinished -> apply confirmation cannot set failedTarget under Night.
  let rR = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'glassy' } },
    barConfig: { background: 'none' }
  });
  rR = stepBar(rR.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const wR1 = rR.writeEffect.id;
  rR = stepBar(rR.state, 'theme', 'night');
  rR = stepBar(rR.state, 'writeFinished', { id: wR1, ok: true, barConfig: { background: 'none' } });
  const cR1 = rR.confirmId;
  assert(cR1 > 0);
  rR = stepBar(rR.state, 'wallpaper', { gen: rR.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rR = stepBar(rR.state, 'writeConfirmed', { confirmId: cR1, barConfig: { background: 'none' } });
  assert.equal(rR.writeEffect && rR.writeEffect.target, 'glassy');
  rR = stepBar(rR.state, 'sync');
  assert.equal(rR.state.memory.night, 'glassy');

  // Case S: Day's failed Glassy write starts rollback confirmation; Night becomes ready with saved
  // Opaque; clean rollback confirmation reporting Clear immediately reconciles Night back to Opaque.
  let rS = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'opaque' } },
    barConfig: { background: 'opaque' }
  });
  rS = stepBar(rS.state, 'userSlot', { slug: 'day', value: 'glassy' });
  rS = stepBar(rS.state, 'writeFinished', { id: rS.writeEffect.id, ok: false, barConfig: { background: 'opaque' } });
  const cS1 = rS.confirmId;
  assert(cS1 > 0);
  rS = stepBar(rS.state, 'theme', 'night');
  rS = stepBar(rS.state, 'wallpaper', { gen: rS.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rS = stepBar(rS.state, 'writeConfirmed', { confirmId: cS1, barConfig: { background: 'none' } });
  assert.equal(rS.state.memory.night, 'opaque');
  assert.equal(rS.writeEffect && rS.writeEffect.target, 'opaque');

  // Case T: Night becomes ready with saved Opaque while Day's Glassy write (from Opaque) is in flight,
  // queuing 'opaque'. When Day's Glassy write fails with stale Opaque, rollback confirmation is preserved
  // (draining delayed Glassy) and propagates Day's originating themeGen so Clear rollback reconciles Night.
  let rT = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'opaque' } },
    barConfig: { background: 'opaque' }
  });
  rT = stepBar(rT.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const wT1 = rT.writeEffect.id;
  rT = stepBar(rT.state, 'theme', 'night');
  rT = stepBar(rT.state, 'wallpaper', { gen: rT.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rT = stepBar(rT.state, 'writeFinished', { id: wT1, ok: false, barConfig: { background: 'opaque' } });
  const cT1 = rT.confirmId;
  assert(cT1 > 0);
  rT = stepBar(rT.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(rT.state.memory.night, 'opaque');
  assert.equal(rT.persistMemory, false);
  rT = stepBar(rT.state, 'writeConfirmed', { confirmId: cT1, barConfig: { background: 'none' } });
  const cT2 = rT.confirmId;
  assert(cT2 > cT1);
  rT = stepBar(rT.state, 'writeConfirmed', { confirmId: cT2, barConfig: { background: 'none' } });
  assert.equal(rT.state.memory.night, 'opaque');
  assert.equal(rT.writeEffect && rT.writeEffect.target, 'opaque');

  // Opposite ordering under the same queued rollback: live(Clear) arrives right after live(Glassy)
  // before cT1 returns; originating generation must be preserved without overwriting Night's Opaque.
  let rT2 = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'opaque' } },
    barConfig: { background: 'opaque' }
  });
  rT2 = stepBar(rT2.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const wT2 = rT2.writeEffect.id;
  rT2 = stepBar(rT2.state, 'theme', 'night');
  rT2 = stepBar(rT2.state, 'wallpaper', { gen: rT2.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rT2 = stepBar(rT2.state, 'writeFinished', { id: wT2, ok: false, barConfig: { background: 'opaque' } });
  const cT2a = rT2.confirmId;
  assert(cT2a > 0);
  rT2 = stepBar(rT2.state, 'live', { barConfig: { background: 'glassy' } });
  rT2 = stepBar(rT2.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(rT2.persistMemory, false);
  assert.equal(rT2.state.memory.night, 'opaque');
  rT2 = stepBar(rT2.state, 'writeConfirmed', { confirmId: cT2a, barConfig: { background: 'none' } });
  assert.equal(rT2.confirmId, 0);
  assert.equal(rT2.state.memory.night, 'opaque');
  assert.equal(rT2.writeEffect && rT2.writeEffect.target, 'opaque');

  // Once the first rollback confirmation authoritatively establishes Opaque on disk, a subsequent
  // manual live(Clear) under Night is genuine and must persist Clear (even if follow-up arrives later).
  let rT3 = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'opaque' } },
    barConfig: { background: 'opaque' }
  });
  rT3 = stepBar(rT3.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const wT3 = rT3.writeEffect.id;
  rT3 = stepBar(rT3.state, 'theme', 'night');
  rT3 = stepBar(rT3.state, 'wallpaper', { gen: rT3.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rT3 = stepBar(rT3.state, 'writeFinished', { id: wT3, ok: false, barConfig: { background: 'opaque' } });
  const cT3a = rT3.confirmId;
  rT3 = stepBar(rT3.state, 'live', { barConfig: { background: 'glassy' } });
  rT3 = stepBar(rT3.state, 'writeConfirmed', { confirmId: cT3a, barConfig: { background: 'opaque' } });
  const cT3b = rT3.confirmId;
  assert(cT3b > cT3a);
  rT3 = stepBar(rT3.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(rT3.persistMemory, true);
  assert.equal(rT3.state.memory.night, 'none');
  assert.equal(rT3.writeEffect, null);
  rT3 = stepBar(rT3.state, 'writeConfirmed', { confirmId: cT3b, barConfig: { background: 'opaque' } });
  assert.equal(rT3.state.memory.night, 'none');
  assert.equal(rT3.writeEffect, null);

  // Case U: Night wants Glassy (matching in-flight Day Glassy, so queued === null) after transient
  // Glassy -> Clear notifications were already seen. Day's write failure must neither set failedTarget
  // nor skip early failure reconciliation for Night.
  let rU = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { night: 'glassy' } },
    barConfig: { background: 'none' }
  });
  rU = stepBar(rU.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const wU1 = rU.writeEffect.id;
  rU = stepBar(rU.state, 'live', { barConfig: { background: 'glassy' } });
  rU = stepBar(rU.state, 'live', { barConfig: { background: 'none' } });
  rU = stepBar(rU.state, 'theme', 'night');
  rU = stepBar(rU.state, 'wallpaper', { gen: rU.state.themeGen, renderable: true, fileId: 'night-bg', switching: false });
  rU = stepBar(rU.state, 'writeFinished', { id: wU1, ok: false, barConfig: { background: 'none' } });
  assert.equal(rU.confirmId, 0);
  assert.equal(rU.state.memory.night, 'glassy');
  assert.equal(rU.writeEffect && rU.writeEffect.target, 'glassy');

  // parseShellBarConfig rejects empty strings, invalid JSON, arrays, non-object bar blocks, and malformed nested fields.
  for (const badText of [
    '',
    '   \n',
    '{not json',
    '[]',
    'null',
    '{"bar":[]}',
    '{"bar":"glassy"}',
    '{"bar":null}',
    '{"bar":{"background":[]}}',
    '{"bar":{"background":"bogus"}}',
    '{"bar":{"background":true}}',
    '{"bar":{"background":null}}',
    '{"bar":{"transparent":"false"}}',
    '{"bar":{"transparent":[]}}',
    '{"bar":{"transparent":null}}'
  ]) {
    assert.equal(bar.parseShellBarConfig(badText), null);
  }
  assert.deepEqual(clonePlain(bar.parseShellBarConfig('{}')), {});
  assert.deepEqual(clonePlain(bar.parseShellBarConfig('{"bar":{"position":"top","background":"glassy"}}')), { background: 'glassy' });
  assert.deepEqual(clonePlain(bar.parseShellBarConfig('{"bar":{"transparent":false}}')), { transparent: false });

  // Restore Glassy for remaining checks, then verify unchanged memory/wallpaper do not retry failed Glassy.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: false, barConfig: { background: 'none' } });
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: { background: 'none' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'glassy' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  assert.equal(r.writeEffect, null);

  // Once drained, a subsequent manual choice of Opaque is recorded normally.
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'opaque');

  // Rollback to prevLive ('opaque') observed BEFORE exit preserves Glassy with no confirmation needed.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId2 = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  r = stepBar(r.state, 'writeFinished', { id: failId2, ok: false, barConfig: { background: 'opaque' } });
  assert.equal(r.confirmId, 0);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect, null);

  // Queuing a different target while a write fails still runs the queued target.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId3 = r.writeEffect.id;
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  r = stepBar(r.state, 'writeFinished', { id: failId3, ok: false, barConfig: { background: 'glassy' } });
  assert.equal(r.writeEffect.target, 'none');
}

// 7. Empty shell config flicker does not pollute preferences and re-applies saved glassy on recovery.
{
  let r = bootReady({
    theme: 'day',
    memory: { status: 'ready', data: { day: 'glassy' } },
    barConfig: { background: 'glassy' }
  });
  r = stepBar(r.state, 'live', { barConfig: null });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, false);
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect.target, 'glassy');
  assert.equal(r.state.memory.day, 'glassy');
}

// 8. Pure config decoding/encoding/CLI helpers, conflicting keys, immutability, and explicit capability precedence.
{
  assert.deepEqual(clonePlain(bar.decodeBarConfig({ transparent: false }, 'modern')), {
    known: true, live: 'opaque', hasBackgroundKey: false
  });
  assert.deepEqual(clonePlain(bar.decodeBarConfig({ background: 'none', transparent: false }, 'legacy')), {
    known: true, live: 'opaque', hasBackgroundKey: true
  });
  assert.deepEqual(clonePlain(bar.decodeBarConfig({ background: 'glassy' }, 'legacy')), {
    known: true, live: 'opaque', hasBackgroundKey: true
  });

  const inputModern = { transparent: true, position: 'top' };
  const inputModernBefore = JSON.stringify(inputModern);
  assert.deepEqual(clonePlain(bar.encodeBarConfig(inputModern, 'glassy', true)), { position: 'top', background: 'glassy' });
  assert.equal(JSON.stringify(inputModern), inputModernBefore);

  const inputLegacy = { background: 'glassy', position: 'top' };
  const inputLegacyBefore = JSON.stringify(inputLegacy);
  assert.deepEqual(clonePlain(bar.encodeBarConfig(inputLegacy, 'opaque', false)), { position: 'top', transparent: false });
  assert.equal(JSON.stringify(inputLegacy), inputLegacyBefore);

  assert.deepEqual(clonePlain(bar.cliArgsForTarget('glassy', true)), ['glassy']);
  assert.deepEqual(clonePlain(bar.cliArgsForTarget('none', true)), ['none']);
  assert.deepEqual(clonePlain(bar.cliArgsForTarget('none', false)), ['true']);
  assert.deepEqual(clonePlain(bar.cliArgsForTarget('opaque', false)), ['false']);

  // Confirmed legacy probe stays legacy even if config retains a leftover background key.
  let r = bootReady({
    capability: 'legacy',
    theme: 'day',
    memory: { status: 'ready', data: { day: 'glassy' } },
    barConfig: { background: 'none', transparent: true }
  });
  assert.equal(r.state.capability, 'legacy');
  assert.equal(r.writeEffect.target, 'opaque');
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { transparent: false } });
  r = stepBar(r.state, 'capability', 'modern');
  assert.equal(r.writeEffect.target, 'glassy');

  // Late legacy capability probe re-decodes conflicting raw config so transparent: true wins over
  // leftover background: 'glassy' (Clear, not Opaque).
  let rConf = stepBar(bar.initial(), 'memory', { status: 'ready', data: {} });
  rConf = stepBar(rConf.state, 'theme', 'day');
  rConf = stepBar(rConf.state, 'wallpaper', { gen: rConf.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  rConf = stepBar(rConf.state, 'live', { barConfig: { background: 'glassy', transparent: true } });
  assert.equal(rConf.state.live, 'glassy');
  rConf = stepBar(rConf.state, 'capability', { value: 'legacy', probed: true });
  assert.equal(rConf.state.live, 'none');
  rConf = stepBar(rConf.state, 'userSlot', { slug: 'day', value: 'none' });
  assert.equal(rConf.writeEffect, null);
}

// 9. Duplicate suppression, no retry on stale apply snapshot + unchanged wallpaper, and writeConfirmed
// retry suppression when disk disagrees vs delayed-echo protection when disk confirms.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const w1 = r.writeEffect;
  assert.equal(w1.target, 'glassy');
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'glassy' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'sync');
  assert.equal(r.writeEffect, null);

  // Command exits 0 with stale Clear snapshot, stale Clear notification arrives, unchanged wallpaper arrives:
  // must NOT trigger a second Glassy write.
  r = stepBar(r.state, 'writeFinished', { id: w1.id, ok: true, barConfig: { background: 'none' } });
  const c1 = r.confirmId;
  assert(c1 > 0);
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  assert.equal(r.writeEffect, null);

  // Authoritative read shows disk actually still disagrees (Clear): subsequent sync must NOT retry-loop!
  r = stepBar(r.state, 'writeConfirmed', { confirmId: c1, barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'sync');
  assert.equal(r.writeEffect, null);

  // Retry succeeds when user explicitly asks again; authoritative read confirms Glassy, delayed Clear is drained,
  // and once QML catches up to Glassy a subsequent manual Clear is recorded!
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const w2 = r.writeEffect;
  assert(w2 !== null);
  assert.equal(w2.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: w2.id, ok: true, barConfig: { background: 'none' } });
  const c2 = r.confirmId;
  r = stepBar(r.state, 'writeConfirmed', { confirmId: c2, barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'none');
  // Failed/fallback capability probe before shell config arrives must not block inferring modern
  // capability once bar.background is seen, and must re-decode glassy rather than clamping to opaque.
  let rFall = stepBar(bar.initial(), 'capability', { value: 'legacy', probed: false });
  assert.equal(rFall.state.capability, 'legacy');
  rFall = stepBar(rFall.state, 'memory', { status: 'ready', data: {} });
  rFall = stepBar(rFall.state, 'theme', 'day');
  rFall = stepBar(rFall.state, 'wallpaper', { gen: rFall.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  rFall = stepBar(rFall.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(rFall.state.capability, 'modern');
  assert.equal(rFall.state.live, 'glassy');
  assert.equal(rFall.writeEffect, null);
}

// 10. Dirty preference edits during loading and failed memory reads survive recovery and persist cleanly.
{
  let r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.persistMemory, false);
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'none', night: 'opaque' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.state.memory.night, 'opaque');
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  r = stepBar(r.state, 'memory', { status: 'failed' });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'opaque' });
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'none', night: 'opaque' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'opaque');

  r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg', switching: false });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'memory', { status: 'missing' });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect.target, 'glassy');
}

// 11. A failed memory read says nothing about the saved preference: a fallback captured meanwhile yields to
// the recovered file, a choice made meanwhile does not.
{
  const failedBoot = () => bootReady({
    theme: 'day', memory: { status: 'failed' }, renderable: false, barConfig: { background: 'opaque' }
  });
  const saved = { status: 'ready', data: { day: 'glassy', night: true } };

  let r = stepBar(failedBoot().state, 'memory', saved);
  assert.equal(r.persistMemory, false);
  assert.deepEqual(clonePlain(r.state.memory), { day: 'glassy', night: 'none' });
  r = stepBar(r.state, 'wallpaper', { renderable: true });
  assert.equal(r.writeEffect && r.writeEffect.target, 'glassy');

  // Choosing Opaque while Opaque is only the provisional capture is still a choice.
  r = stepBar(failedBoot().state, 'userSlot', { slug: 'day', value: 'opaque' });
  assert.equal(r.persistMemory, false);
  r = stepBar(r.state, 'memory', saved);
  assert.equal(r.persistMemory, true);
  assert.deepEqual(clonePlain(r.state.memory), { day: 'opaque', night: 'none' });

  // With nothing saved for the theme, the capture is kept and written.
  for (const empty of [{ status: 'ready', data: { night: true } }, { status: 'missing' }]) {
    r = stepBar(failedBoot().state, 'memory', empty);
    assert.equal(r.persistMemory, true);
    assert.equal(r.state.memory.day, 'opaque');
  }
}

// 12. A notification from a replaced write is checked against disk, however late it arrives.
{
  const clear = { background: 'none' };
  const glassy = { background: 'glassy' };
  // Clear -> Glassy -> Clear, with QML still on the original Clear when both writes finish.
  const quickSwitch = () => {
    let r = bootReady({ theme: 'day', barConfig: clear });
    r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
    const first = r.writeEffect.id;
    r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
    r = stepBar(r.state, 'writeFinished', { id: first, ok: true, barConfig: clear });
    return stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: clear });
  };

  let r = stepBar(quickSwitch().state, 'live', { barConfig: glassy });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'none');
  assert(r.confirmId > 0);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: clear });
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'live', { barConfig: clear });
  assert.equal(r.state.memory.day, 'none');

  // A genuine later Glassy looks the same until disk agrees.
  r = stepBar(quickSwitch().state, 'live', { barConfig: glassy });
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: glassy });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');

  // Seeing a value that was already on screen when its write began does not settle older writes.
  r = bootReady({ theme: 'day', barConfig: glassy });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  const w1 = r.writeEffect.id;
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  r = stepBar(r.state, 'writeFinished', { id: w1, ok: true, barConfig: glassy });
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: glassy });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  const w3 = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: clear });
  r = stepBar(r.state, 'writeFinished', { id: w3, ok: true, barConfig: clear });
  r = stepBar(r.state, 'live', { barConfig: glassy });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'none');
  assert(r.confirmId > 0);
}

// 13. Seeded walks against a model of disk and QML: writes land on disk, notifications arrive late but in
// order, confirmations read disk. Once everything settles, the last choice is saved and on disk.
{
  const values = ['none', 'glassy', 'opaque'];
  for (let seed = 1; seed <= 3000; seed++) {
    let n = seed;
    const pick = list => {
      n = (Math.imul(n, 1103515245) + 12345) >>> 0;
      return list[(n >>> 16) % list.length];
    };
    let disk = pick(values);
    let shown = disk;
    let write = null;
    let confirmId = 0;
    let choice = null;
    const pending = [];
    const trace = [disk];
    let state = bootReady({ theme: 'day', barConfig: { background: disk } }).state;
    const send = (event, payload) => {
      const res = stepBar(state, event, payload);
      state = res.state;
      if (res.writeEffect !== null) write = res.writeEffect;
      if (res.confirmId > 0) confirmId = res.confirmId;
    };
    const run = {
      choose() {
        choice = pick(values);
        send('userSlot', { slug: 'day', value: choice });
      },
      finish() {
        const done = write;
        write = null;
        if (disk !== done.target) pending.push(disk = done.target);
        send('writeFinished', { id: done.id, ok: true, barConfig: { background: shown } });
      },
      notify() {
        shown = pending.shift();
        send('live', { barConfig: { background: shown } });
      },
      confirm() {
        const id = confirmId;
        confirmId = 0;
        send('writeConfirmed', { confirmId: id, barConfig: { background: disk } });
      }
    };
    for (let i = 0; i < 30; i++) {
      const ready = i < 10 ? ['choose'] : [];
      if (write !== null) ready.push('finish');
      if (pending.length > 0) ready.push('notify');
      if (confirmId > 0) ready.push('confirm');
      if (ready.length === 0) break;
      const action = pick(ready);
      run[action]();
      trace.push(`${action}:${disk}/${shown}`);
    }
    while (write !== null || pending.length > 0 || confirmId > 0) {
      run[write !== null ? 'finish' : pending.length > 0 ? 'notify' : 'confirm']();
    }
    assert.deepEqual([state.memory.day, disk], [choice, choice], `seed ${seed}: ${trace.join(' ')}`);
  }
}

// 13b. Rollback failures (commit-then-rollback) preserve user choices across retries, queued switches,
// and failed confirmation reads.
{
  const clear = { background: 'none' };
  const glassy = { background: 'glassy' };

  // Repro A: Glassy -> Clear (ok) -> Glassy (fail w/ rollback to Clear) while QML still shows Glassy.
  let r = bootReady({ theme: 'day', barConfig: glassy });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  const w1 = r.writeEffect.id;
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  r = stepBar(r.state, 'writeFinished', { id: w1, ok: true, barConfig: glassy });
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: false, barConfig: glassy });
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: clear });
  for (const cfg of [clear, glassy, clear]) {
    r = stepBar(r.state, 'live', { barConfig: cfg });
    if (r.confirmId > 0) r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: clear });
    assert.equal(r.persistMemory, false);
    assert.equal(r.state.memory.day, 'glassy');
  }

  // Repro B: Clear -> Glassy (fail w/ rollback) -> retry Glassy (succeeds) before [glassy, none] arrive.
  r = bootReady({ theme: 'day', barConfig: clear });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: false, barConfig: clear });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const retryId = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: glassy });
  r = stepBar(r.state, 'writeFinished', { id: retryId, ok: true, barConfig: glassy });
  r = stepBar(r.state, 'live', { barConfig: clear });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  assert(r.confirmId > 0);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: glassy });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');

  // If a failed write leaves its target on disk while a different choice was queued, rollback confirmation reconciles it.
  r = bootReady({ theme: 'day', barConfig: clear });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const stuckId = r.writeEffect.id;
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  r = stepBar(r.state, 'live', { barConfig: glassy });
  r = stepBar(r.state, 'writeFinished', { id: stuckId, ok: false, barConfig: glassy });
  assert(r.confirmId > 0);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.confirmId, barConfig: glassy });
  assert.equal(r.writeEffect && r.writeEffect.target, 'none');

  // Seeded walks with no-op failures, commit-then-rollback failures, and failed confirmation reads.
  const values = ['none', 'glassy', 'opaque'];
  for (let seed = 1; seed <= 2000; seed++) {
    let n = seed + 50000;
    const pick = list => {
      n = (Math.imul(n, 1103515245) + 12345) >>> 0;
      return list[(n >>> 16) % list.length];
    };
    let disk = pick(values), shown = disk, write = null, confirmId = 0, choice = null;
    const pending = [];
    let state = bootReady({ theme: 'day', barConfig: { background: disk } }).state;
    const send = (ev, pl) => {
      const res = stepBar(state, ev, pl);
      state = res.state;
      if (res.writeEffect !== null) write = res.writeEffect;
      if (res.confirmId > 0) confirmId = res.confirmId;
    };
    for (let i = 0; i < 30; i++) {
      const ready = i < 10 ? ['choose'] : [];
      if (write !== null) ready.push('ok', 'fail_noop', 'fail_rb');
      if (pending.length > 0) ready.push('notify');
      if (confirmId > 0) ready.push('confirm_ok', 'confirm_fail');
      if (ready.length === 0) break;
      const act = pick(ready);
      if (act === 'choose') {
        choice = pick(values);
        send('userSlot', { slug: 'day', value: choice });
      } else if (act === 'ok') {
        const w = write; write = null;
        if (disk !== w.target) pending.push(disk = w.target);
        send('writeFinished', { id: w.id, ok: true, barConfig: { background: shown } });
      } else if (act === 'fail_noop') {
        const w = write; write = null;
        send('writeFinished', { id: w.id, ok: false, barConfig: { background: shown } });
      } else if (act === 'fail_rb') {
        const w = write; write = null;
        if (disk !== w.target) { pending.push(w.target); pending.push(disk); }
        send('writeFinished', { id: w.id, ok: false, barConfig: { background: shown } });
      } else if (act === 'notify') {
        shown = pending.shift();
        send('live', { barConfig: { background: shown } });
      } else if (act === 'confirm_ok') {
        const cid = confirmId; confirmId = 0;
        send('writeConfirmed', { confirmId: cid, barConfig: { background: disk } });
      } else {
        const cid = confirmId; confirmId = 0;
        send('writeConfirmed', { confirmId: cid, ok: false });
      }
    }
    while (write !== null || pending.length > 0 || confirmId > 0) {
      if (write !== null) {
        const w = write; write = null;
        if (disk !== w.target) pending.push(disk = w.target);
        send('writeFinished', { id: w.id, ok: true, barConfig: { background: shown } });
      } else if (pending.length > 0) {
        shown = pending.shift();
        send('live', { barConfig: { background: shown } });
      } else {
        const cid = confirmId; confirmId = 0;
        send('writeConfirmed', { confirmId: cid, barConfig: { background: disk } });
      }
    }
    if (choice !== null) assert.equal(state.memory.day, choice, `rollback seed ${seed}`);
  }
}

// 14. A theme name that never matches stops the wallpaper probe until a fresh event; its wallpaper is never accepted.
{
  const start = bootReady({ theme: 'day', barConfig: { background: 'none' } }).state;
  const probe = (state, extra) => stepBar(state, 'wallpaper', Object.assign({
    gen: state.themeGen, renderable: false, fileId: 'next', switching: false
  }, extra));

  let r = probe(start, { theme: '', themeRejected: true });
  assert.equal(r.retryWallpaperProbe, false);
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.state.wallpaper.renderable, true);

  const retriesUntilStopped = first => {
    let count = 0;
    for (r = first; r.retryWallpaperProbe; count++) {
      assert(count < 50, 'mismatch retries must be bounded');
      assert.equal(r.wallpaperAccepted, false);
      r = probe(r.state, { theme: 'night', retried: true });
    }
    return count;
  };
  const budget = retriesUntilStopped(probe(start, { theme: 'night' }));
  assert(budget > 0);
  // A fresh event gets the full budget again, and a held theme lock does not use it up.
  assert.equal(retriesUntilStopped(probe(r.state, { theme: 'night' })), budget);
  r = probe(r.state, { switching: true, retried: true });
  assert.equal(r.retryWallpaperProbe, true);
  assert.equal(retriesUntilStopped(probe(r.state, { theme: 'night', retried: true })), budget);

  r = stepBar(r.state, 'theme', 'night');
  r = probe(r.state, { theme: 'night', renderable: true });
  assert.equal(r.wallpaperAccepted, true);
}

// 15. Active background intros defer automatic glassy transitions (which trigger Hyprland reloads),
// while none<->opaque and manual panel clicks remain immediate.
{
  // Entering glassy mid-intro defers until intro ends; inactive-slot edits and stale gens keep polling.
  let r = bootReady({
    theme: 'day',
    barConfig: { background: 'none' },
    memory: { day: 'none', night: 'glassy', alt: 'opaque' }
  });
  r = stepBar(r.state, 'theme', 'night');
  const nightGen = r.state.themeGen;
  r = stepBar(r.state, 'wallpaper', { gen: nightGen, renderable: true, fileId: 'n1', switching: false, introActive: true });
  assert.equal(r.wallpaperAccepted, true);
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);

  // Editing an inactive slot must not cancel the intro poll for the active theme.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'opaque' });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);
  assert.equal(r.persistMemory, true);

  // Stale intro gen is ignored and keeps polling.
  r = stepBar(r.state, 'intro', { gen: nightGen - 1, active: false });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);

  // Still active keeps polling.
  r = stepBar(r.state, 'intro', { gen: nightGen, active: true });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);

  // Intro finishes -> glassy write fires immediately and stops polling.
  r = stepBar(r.state, 'intro', { gen: nightGen, active: false });
  assert.equal(r.writeEffect && r.writeEffect.target, 'glassy');
  assert.equal(r.pollIntro, false);
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  // Leaving glassy mid-intro (glassy -> opaque) also defers until intro ends.
  r = stepBar(r.state, 'theme', 'alt');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'a1', switching: false, introActive: true });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);
  r = stepBar(r.state, 'intro', { gen: r.state.themeGen, active: false });
  assert.equal(r.writeEffect && r.writeEffect.target, 'opaque');
  assert.equal(r.pollIntro, false);
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  // Non-glassy switch (opaque -> none) during an active intro applies immediately.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'd2', switching: false, introActive: true });
  assert.equal(r.writeEffect && r.writeEffect.target, 'none');
  assert.equal(r.pollIntro, false);
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'none' } });

  // Manual click on the active slot applies glassy immediately even during an active intro.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.writeEffect && r.writeEffect.target, 'glassy');
  assert.equal(r.pollIntro, false);
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  // Switching back to the live bar background mid-intro cancels deferral with zero writes.
  r = stepBar(r.state, 'theme', 'alt');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'a2', switching: false, introActive: true });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'd3', switching: false, introActive: true });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, false);

  // Queued glassy write after an in-flight none->opaque write still arms drain/confirm for lagged opaque snapshot.
  r = bootReady({
    theme: 'day',
    barConfig: { background: 'none' },
    memory: { day: 'none', alt: 'opaque', night: 'glassy' }
  });
  r = stepBar(r.state, 'theme', 'alt');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'a3', switching: false });
  const opaqueId = r.writeEffect.id;
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'theme', 'night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'n3', switching: false, introActive: true });
  // opaque finishes on disk, QML still shows stale "none"
  r = stepBar(r.state, 'writeFinished', { id: opaqueId, ok: true, barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.pollIntro, true);
  assert(r.confirmId > 0);
  // Stale "none" echo does not overwrite night's saved "glassy" preference.
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, 'glassy');
  assert.equal(r.pollIntro, true);
  r = stepBar(r.state, 'writeConfirmed', { confirmId: r.state.write.pendingConfirmId, barConfig: { background: 'opaque' } });
  assert.equal(r.state.memory.night, 'glassy');
  assert.equal(r.pollIntro, true);
  r = stepBar(r.state, 'intro', { gen: r.state.themeGen, active: false });
  assert.equal(r.writeEffect && r.writeEffect.target, 'glassy');
  assert.equal(r.pollIntro, false);
}

// 16. Bounded state-space exploration starting from a ready session, driving completions and confirmations
// solely from emitted effects (including stale completion snapshots) and never overlapping writes.
{
  const barVisited = new Set();
  function exploreBar(state, inFlightEffect, pendingConfirmId, depth) {
    const key = JSON.stringify(state) + '|' + (inFlightEffect ? inFlightEffect.id : 0) + '|' + pendingConfirmId + '|' + depth;
    if (!depth || barVisited.has(key)) return;
    barVisited.add(key);

    const actions = [
      ['theme', 'day'],
      ['theme', 'night'],
      ['wallpaper', { gen: state.themeGen, renderable: true, fileId: `${state.theme}-ok`, switching: false }],
      ['wallpaper', { gen: state.themeGen, renderable: true, fileId: `${state.theme}-intro`, switching: false, introActive: true }],
      ['wallpaper', { gen: state.themeGen, renderable: false, fileId: `${state.theme}-bad`, switching: false }],
      ['intro', { gen: state.themeGen, active: false }],
      ['capability', 'legacy'],
      ['capability', 'modern'],
      ['memory', { status: 'ready', data: { day: 'glassy', night: true } }],
      ['memory', { status: 'failed' }],
      ['userSlot', { slug: 'day', value: 'glassy' }],
      ['userSlot', { slug: 'night', value: 'none' }],
      ['live', { barConfig: { background: 'none' } }],
      ['live', { barConfig: { transparent: false } }],
      ['live', { barConfig: null }],
      ['sync', null]
    ];
    if (inFlightEffect) {
      actions.push(['writeFinished', { id: inFlightEffect.id, ok: true, barConfig: { background: inFlightEffect.target } }]);
      actions.push(['writeFinished', { id: inFlightEffect.id, ok: true, barConfig: { background: 'none' } }]);
      actions.push(['writeFinished', { id: inFlightEffect.id, ok: false, barConfig: { background: 'glassy' } }]);
    }
    if (pendingConfirmId > 0) {
      actions.push(['writeConfirmed', { confirmId: pendingConfirmId, barConfig: { background: 'none' } }]);
      actions.push(['writeConfirmed', { confirmId: pendingConfirmId, barConfig: { background: 'glassy' } }]);
    }

    for (const [ev, pl] of actions) {
      const res = stepBar(state, ev, pl);
      if (inFlightEffect && res.writeEffect !== null) {
        // Must never start a second write while one is in flight (unless writeFinished retired it).
        assert.equal(ev, 'writeFinished');
        assert.notEqual(res.writeEffect.id, inFlightEffect.id);
      }
      if (!res.state.wallpaper.renderable && res.state.wallpaper.ready
          && res.state.barKnown && res.state.theme !== ''
          && res.state.memoryState !== 'loading' && res.state.capability !== 'unknown'
          && res.writeEffect !== null) {
        assert.equal(res.writeEffect.target, 'opaque');
      }
      const retiredInFlight = ev === 'writeFinished' && inFlightEffect && pl.id === inFlightEffect.id;
      const nextInFlight = res.writeEffect !== null ? res.writeEffect : (retiredInFlight ? null : inFlightEffect);
      const nextConfirm = res.confirmId > 0
        ? res.confirmId
        : (res.writeEffect !== null || (ev === 'writeConfirmed' && pl.confirmId === pendingConfirmId) ? 0 : pendingConfirmId);
      exploreBar(res.state, nextInFlight, nextConfirm, depth - 1);
    }
  }
  const readyStart = bootReady({ theme: 'day', barConfig: { background: 'glassy' } });
  exploreBar(readyStart.state, readyStart.writeEffect, readyStart.confirmId, 3);
  console.log(`Bar background states explored: ${barVisited.size}; bar background regressions passed.`);
}
