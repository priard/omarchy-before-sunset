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
for(let i=0;i<4;i++) { s=m.transition(s,'start'); s=m.transition(s,'failure'); }
assert.equal(s.phase,'exhausted');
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
    fileId: o.fileId || `${o.theme || 'catppuccin-latte'}-bg`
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
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'nord-bg' });
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'night-bg' });
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  r = stepBar(r.state, 'theme', 'nord');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'nord-bg-2' });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 3. Inactive-slot selection is retained across unrelated edits and applied upon switching to that slot.
{
  let r = bootReady({ theme: 'catppuccin-latte', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'tokyo-night', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'tokyo-bg' });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 4. Stale snapshots, delayed echo, stale completion IDs, distinct write IDs, and no-echo completion.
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

  // w2 finishes with stale Glassy snapshot still visible -> enters apply settlement and requests authoritative read.
  r = stepBar(r.state, 'writeFinished', { id: w2.id, ok: true, barConfig: { background: 'glassy' } });
  assert.equal(r.verifyAuthoritative, true);
  assert.equal(r.writeEffect, null);

  // Stale Glassy live echo during apply settlement must not clobber Clear.
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);

  // Authoritative read confirms Clear on disk; later manual Opaque is kept and not undone.
  r = stepBar(r.state, 'writeConfirmed', { barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory['catppuccin-latte'], 'opaque');
}

// 5. Undecodable wallpaper holds glassy off to opaque, rejects stale Day probe and old symlink under Night,
// and restores glassy on return to Day.
{
  let r = bootReady({ theme: 'day', fileId: 'day-heic', barConfig: { background: 'glassy' } });
  const dayGen = r.state.themeGen;
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false, fileId: 'day-heic' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  // Switch to night (no stored pref, renderable wallpaper): theme arrives before background symlink updates.
  r = stepBar(r.state, 'theme', 'night');
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect, null);
  assert.equal(r.state.memory.night, undefined);

  // Probe tagged with Day's generation is discarded.
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false, fileId: 'day-heic' });
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.state.memory.night, undefined);

  // Probe tagged with Night's generation while symlink STILL points to Day's fileId defers and does not pollute Night.
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: false, fileId: 'day-heic', settled: false });
  assert.equal(r.wallpaperAccepted, false);
  assert.equal(r.scheduleWallpaperSettle, true);
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);

  // Night's actual renderable wallpaper arrives: accepted cleanly with no opaque preference recorded for Night.
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'night-png' });
  assert.equal(r.wallpaperAccepted, true);
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);

  // Returning to day with a renderable wallpaper restores glassy.
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-png' });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 6. Failed Glassy rollback before/after exit, duplicate memory/wallpaper notifications, and queued target on failure.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId = r.writeEffect.id;

  // Command commits glassy briefly, fails, and exits before FileView delivers the rollback to none.
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeFinished', { id: failId, ok: false, barConfig: { background: 'glassy' } });
  assert.equal(r.verifyAuthoritative, true);
  assert.equal(r.writeEffect, null);
  assert.equal(r.state.memory.day, 'glassy');

  // Even without a timer clearing rollback, an identical memory reload or unchanged wallpaper probe
  // does NOT re-trigger the failed Glassy command, and delayed rollback to Clear preserves Glassy.
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'glassy' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg' });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect, null);

  // Rollback observed BEFORE exit also preserves Glassy and settles cleanly.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId2 = r.writeEffect.id;
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'writeFinished', { id: failId2, ok: false, barConfig: { background: 'none' } });
  assert.equal(r.verifyAuthoritative, false);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect, null);

  // Queuing a different target while a write fails still runs the queued target.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'opaque' });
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
}

// 9. Duplicate reconciliation suppression and bounded confirmation when command exits 0 yet disk disagrees.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const w1 = r.writeEffect;
  assert.equal(w1.target, 'glassy');
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'glassy' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'sync');
  assert.equal(r.writeEffect, null);

  // Command exits 0 with stale snapshot, then authoritative disk read still shows Clear -> no retry loop.
  r = stepBar(r.state, 'writeFinished', { id: w1.id, ok: true, barConfig: { background: 'none' } });
  assert.equal(r.verifyAuthoritative, true);
  r = stepBar(r.state, 'writeConfirmed', { barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);
}

// 10. Dirty preference edits during loading and failed memory reads survive recovery and persist cleanly.
{
  let r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg' });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  // Edit while memory is still loading.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.persistMemory, false);
  // Ready arrives carrying old Clear preference on disk: dirty Glassy edit wins and triggers persistence.
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'none', night: 'opaque' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.state.memory.night, 'opaque');
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  // Transient read failure preserves prior data, refuses persistence, and merges dirty edits upon recovery.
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

  // Missing file initializes empty and persists dirty or subsequent edits.
  r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true, fileId: 'day-bg' });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'memory', { status: 'missing' });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect.target, 'glassy');
}

// 11. Bounded state-space exploration starting from a ready session, driving completions from emitted
// writeEffects (never reading private reducer fields).
{
  const barVisited = new Set();
  function exploreBar(state, inFlightEffect, depth) {
    const key = JSON.stringify(state) + '|' + (inFlightEffect ? inFlightEffect.id : 0) + '|' + depth;
    if (!depth || barVisited.has(key)) return;
    barVisited.add(key);

    const actions = [
      ['theme', 'day'],
      ['theme', 'night'],
      ['wallpaper', { gen: state.themeGen, renderable: true, fileId: `${state.theme}-ok` }],
      ['wallpaper', { gen: state.themeGen, renderable: false, fileId: `${state.theme}-bad` }],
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
      actions.push(['writeFinished', { id: inFlightEffect.id, ok: false, barConfig: { background: 'none' } }]);
    }

    for (const [ev, pl] of actions) {
      const res = stepBar(state, ev, pl);
      if (inFlightEffect && res.writeEffect !== null) {
        assert.notEqual(res.writeEffect.id, inFlightEffect.id);
      }
      if (!res.state.wallpaper.renderable && res.state.wallpaper.ready
          && res.state.barKnown && res.state.theme !== ''
          && res.state.memoryState !== 'loading' && res.state.capability !== 'unknown'
          && res.writeEffect !== null) {
        assert.equal(res.writeEffect.target, 'opaque');
      }
      const nextEffect = res.writeEffect !== null
        ? res.writeEffect
        : (ev === 'writeFinished' && inFlightEffect && pl.id === inFlightEffect.id ? null : inFlightEffect);
      exploreBar(res.state, nextEffect, depth - 1);
    }
  }
  const readyStart = bootReady({ theme: 'day', barConfig: { background: 'glassy' } });
  exploreBar(readyStart.state, readyStart.writeEffect, 3);
  console.log(`Bar background states explored: ${barVisited.size}; bar background regressions passed.`);
}
