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
  assert(['none', 'glassy', 'opaque'].includes(res.state.live));
  assert(['unknown', 'legacy', 'modern'].includes(res.state.capability));
  assert(['loading', 'ready', 'missing', 'failed'].includes(res.state.memoryState));
  if (res.writeEffect !== null) {
    assert.equal(typeof res.writeEffect.id, 'number');
    assert(res.writeEffect.id >= 1);
    assert(['none', 'glassy', 'opaque'].includes(res.writeEffect.target));
    if (res.state.capability === 'legacy') assert.notEqual(res.writeEffect.target, 'glassy');
  }
  for (const v of Object.values(res.state.memory)) {
    assert(['none', 'glassy', 'opaque'].includes(v));
  }
  return res;
}

function bootReady(opts) {
  const o = opts || {};
  let r = stepBar(bar.initial(), 'capability', o.capability || 'modern');
  r = stepBar(r.state, 'memory', o.memory || { status: 'ready', data: {} });
  r = stepBar(r.state, 'theme', o.theme || 'catppuccin-latte');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: o.renderable !== false });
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

  // Switch to nord (glassy), then to tokyo-night (opaque), then back to nord (must restore glassy, not opaque).
  r = stepBar(r.state, 'theme', 'nord');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'glassy' } });

  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  r = stepBar(r.state, 'theme', 'nord');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 3. Inactive-slot selection is retained across unrelated edits and applied upon switching to that slot.
{
  let r = bootReady({ theme: 'catppuccin-latte', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'tokyo-night', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'theme', 'tokyo-night');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 4. Completion-without-echo: Clear -> Glassy -> Clear completes back on Clear, then manual Opaque is kept.
{
  let r = bootReady({ theme: 'catppuccin-latte', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'glassy' });
  const w1 = r.writeEffect;
  assert.equal(w1.target, 'glassy');

  // User switches back to Clear before w1 exits; no second concurrent write starts.
  r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'none' });
  assert.equal(r.writeEffect, null);

  // w1 finishes with Glassy on disk; reducer now starts w2 for Clear.
  r = stepBar(r.state, 'writeFinished', { id: w1.id, ok: true, barConfig: { background: 'glassy' } });
  const w2 = r.writeEffect;
  assert.equal(w2.target, 'none');

  // w2 finishes back on Clear (no further live signal arrives because bar ended on Clear).
  r = stepBar(r.state, 'writeFinished', { id: w2.id, ok: true, barConfig: { background: 'none' } });
  assert.equal(r.writeEffect, null);

  // User later switches manually to Opaque through Omarchy: must be recorded and not undone.
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory['catppuccin-latte'], 'opaque');
}

// 5. Undecodable wallpaper holds glassy off to opaque, restores glassy, and never contaminates another theme.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'glassy' } });
  const dayGen = r.state.themeGen;
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  // Switch to night (no stored pref, renderable wallpaper): theme event arrives before night's probe.
  r = stepBar(r.state, 'theme', 'night');
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect, null);
  assert.equal(r.state.memory.night, undefined);

  // Stale undecodable probe from day must be discarded; night's renderable probe must not record opaque.
  r = stepBar(r.state, 'wallpaper', { gen: dayGen, renderable: false });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.night, undefined);

  // Returning to day with a renderable wallpaper restores glassy.
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  assert.equal(r.writeEffect.target, 'glassy');
}

// 6. Failed Glassy write whose rollback echo arrives after exit does not erase Glassy or retry-loop,
// and an unrelated queued target during failure still runs.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId = r.writeEffect.id;
  assert.equal(r.writeEffect.target, 'glassy');

  // omarchy-bar committed glassy briefly before sync_glass failed and exited non-zero,
  // with FileView still showing glassy at exit and rolling back to none moments later.
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  r = stepBar(r.state, 'writeFinished', { id: failId, ok: false, barConfig: { background: 'glassy' } });
  assert.equal(r.writeEffect, null);
  assert.equal(r.state.memory.day, 'glassy');

  // Delayed rollback to Clear lands: must preserve glassy in memory and not auto-retry failed target.
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect, null);

  // A subsequent manual choice of Opaque still records normally.
  r = stepBar(r.state, 'live', { barConfig: { background: 'opaque' } });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'opaque');

  // Queuing a different target while a write fails still runs the queued target.
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  const failId2 = r.writeEffect.id;
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'none' });
  r = stepBar(r.state, 'writeFinished', { id: failId2, ok: false, barConfig: { background: 'opaque' } });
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

// 8. Capability detection vs config shape: modern shell with legacy key, legacy shell with omitted keys,
// and clamping that preserves stored Glassy across legacy->modern capability restoration.
{
  assert.deepEqual(clonePlain(bar.encodeBarConfig({ transparent: true }, 'glassy', true)), { background: 'glassy' });
  assert.deepEqual(clonePlain(bar.encodeBarConfig({ background: 'none' }, 'opaque', false)), { background: 'none', transparent: false });
  assert.deepEqual(clonePlain(bar.cliArgsForTarget('glassy', true)), ['glassy']);
  assert.deepEqual(clonePlain(bar.cliArgsForTarget('none', false)), ['true']);

  // Modern capability with legacy config key still reads Clear and writes Glassy.
  let r = bootReady({
    capability: 'modern',
    theme: 'day',
    memory: { status: 'ready', data: { day: 'glassy' } },
    barConfig: { transparent: true }
  });
  assert.equal(r.writeEffect.target, 'glassy');

  // Legacy capability with omitted bar keys clamps Glassy to Opaque without destroying stored Glassy.
  r = bootReady({
    capability: 'legacy',
    theme: 'day',
    memory: { status: 'ready', data: { day: 'glassy' } },
    barConfig: {}
  });
  assert.equal(r.writeEffect.target, 'opaque');
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { transparent: false } });
  r = stepBar(r.state, 'capability', 'modern');
  assert.equal(r.writeEffect.target, 'glassy');
}

// 9. Duplicate reconciliation suppression while an identical write is already in flight.
{
  let r = bootReady({ theme: 'day', barConfig: { background: 'none' } });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.writeEffect.target, 'glassy');
  r = stepBar(r.state, 'memory', { status: 'ready', data: { day: 'glassy' } });
  assert.equal(r.writeEffect, null);
  r = stepBar(r.state, 'sync');
  assert.equal(r.writeEffect, null);
}

// 10. Memory initialization guard: loading holds off captures/writes, failed preserves prior snapshot & refuses persistence.
{
  let r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: false });
  r = stepBar(r.state, 'live', { barConfig: { background: 'glassy' } });
  assert.equal(r.persistMemory, false);
  assert.equal(r.writeEffect, null);

  // Ready arrives with empty map: now undecodable guard captures glassy and switches live to opaque.
  r = stepBar(r.state, 'memory', { status: 'ready', data: {} });
  assert.equal(r.persistMemory, true);
  assert.equal(r.state.memory.day, 'glassy');
  assert.equal(r.writeEffect.target, 'opaque');
  r = stepBar(r.state, 'writeFinished', { id: r.writeEffect.id, ok: true, barConfig: { background: 'opaque' } });

  // Transient reload failure preserves existing memory and refuses to persist over disk.
  r = stepBar(r.state, 'memory', { status: 'failed' });
  assert.equal(r.persistMemory, false);
  assert.equal(r.state.memory.day, 'glassy');
  r = stepBar(r.state, 'userSlot', { slug: 'night', value: 'none' });
  assert.equal(r.persistMemory, false);

  // Missing file on fresh install initializes empty and enables persistence.
  r = stepBar(bar.initial(), 'capability', 'modern');
  r = stepBar(r.state, 'theme', 'day');
  r = stepBar(r.state, 'wallpaper', { gen: r.state.themeGen, renderable: true });
  r = stepBar(r.state, 'live', { barConfig: { background: 'none' } });
  r = stepBar(r.state, 'memory', { status: 'missing' });
  r = stepBar(r.state, 'userSlot', { slug: 'day', value: 'glassy' });
  assert.equal(r.persistMemory, true);
  assert.equal(r.writeEffect.target, 'glassy');
}

// 11. Bounded state-space exploration across themes, wallpapers, memory loads, capability, live updates,
// write completions, and syncs.
{
  const barVisited = new Set();
  function exploreBar(state, depth) {
    // Only capture observable invariants, avoiding reimplementing effectiveTarget.
    const key = JSON.stringify(state) + '|' + depth;
    if (!depth || barVisited.has(key)) return;
    barVisited.add(key);

    const actions = [
      ['theme', 'day'],
      ['theme', 'night'],
      ['wallpaper', { gen: state.themeGen, renderable: true }],
      ['wallpaper', { gen: state.themeGen, renderable: false }],
      ['capability', 'modern'],
      ['capability', 'legacy'],
      ['memory', { status: 'ready', data: { day: 'glassy', night: true } }],
      ['memory', { status: 'failed' }],
      ['userSlot', { slug: 'day', value: 'glassy' }],
      ['userSlot', { slug: 'night', value: 'none' }],
      ['live', { barConfig: { background: 'none' } }],
      ['live', { barConfig: { transparent: false } }],
      ['live', { barConfig: null }],
      ['sync', null],
      ['writeSettled', null]
    ];
    if (state.write.inFlight) {
      actions.push(['writeFinished', { id: state.write.inFlight.id, ok: true, barConfig: { background: state.write.inFlight.target } }]);
      actions.push(['writeFinished', { id: state.write.inFlight.id, ok: false, barConfig: { background: state.write.inFlight.prevLive } }]);
    }

    for (const [ev, pl] of actions) {
      const res = stepBar(state, ev, pl);
      if (res.state.barKnown && res.state.theme !== '' && res.state.wallpaper.ready
          && res.state.memoryState !== 'loading' && res.state.capability !== 'unknown'
          && !res.state.wallpaper.renderable && res.writeEffect !== null) {
        assert.equal(res.writeEffect.target, 'opaque');
      }
      exploreBar(res.state, depth - 1);
    }
  }
  exploreBar(bar.initial(), 3);
  exploreBar(bootReady({ theme: 'day', barConfig: { background: 'glassy' } }).state, 3);
  console.log(`Bar background states explored: ${barVisited.size}; bar background regressions passed.`);
}
