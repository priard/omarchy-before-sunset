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

assert.equal(bar.normalize(true), 'none');
assert.equal(bar.normalize(false), 'opaque');
assert.equal(bar.normalize('glassy'), 'glassy');
assert.equal(bar.normalize('bogus'), null);
assert.deepEqual(
  JSON.parse(JSON.stringify(bar.normalizeMemory({ 'catppuccin-latte': true, 'tokyo-night': false, nord: 'glassy', bad: 42 }))),
  { 'catppuccin-latte': 'none', 'tokyo-night': 'opaque', nord: 'glassy' }
);

function stepBar(state, event, payload) {
  const res = bar.transition(state, event, payload);
  // Invariants checked on every transition.
  assert(['none', 'glassy', 'opaque'].includes(res.state.live));
  assert(res.state.pendingTarget === null || ['none', 'glassy', 'opaque'].includes(res.state.pendingTarget));
  for (const v of Object.values(res.state.memory)) {
    assert(['none', 'glassy', 'opaque'].includes(v));
  }
  if (!res.state.supportsBackground && res.writeTarget !== null) {
    assert.notEqual(res.writeTarget, 'glassy');
  }
  return res;
}

// 1. Startup on glassy with no stored preference must not overwrite glassy or pollute memory,
// even when QML emits both onBarBackgroundChanged and onBarStateKnownChanged.
let bs = bar.initial();
let r = stepBar(bs, 'theme', 'catppuccin-latte');
assert.equal(r.writeTarget, null);
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);
assert.equal(r.memoryChanged, false);
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);
assert.equal(r.memoryChanged, false);
assert.deepEqual(JSON.parse(JSON.stringify(r.state.memory)), {});

// 2. Switching between a glassy day theme and an opaque/clear night theme preserves glassy.
r = stepBar(r.state, 'memory', { 'catppuccin-latte': 'glassy', 'tokyo-night': false });
assert.equal(r.writeTarget, null);
r = stepBar(r.state, 'theme', 'tokyo-night');
assert.equal(r.writeTarget, 'opaque');
r = stepBar(r.state, 'live', { live: 'opaque', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);
assert.equal(r.state.pendingTarget, null);
r = stepBar(r.state, 'theme', 'catppuccin-latte');
assert.equal(r.writeTarget, 'glassy');
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);
assert.equal(r.state.memory['catppuccin-latte'], 'glassy');

// 3. Undecodable wallpaper holds glassy off to opaque, captures preference if unset, and restores glassy.
bs = bar.initial();
r = stepBar(bs, 'theme', 'catppuccin-latte');
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false });
r = stepBar(r.state, 'wallpaper', false);
assert.equal(r.memoryChanged, true);
assert.equal(r.state.memory['catppuccin-latte'], 'glassy');
assert.equal(r.writeTarget, 'opaque');
r = stepBar(r.state, 'live', { live: 'opaque', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);
r = stepBar(r.state, 'wallpaper', true);
assert.equal(r.writeTarget, 'glassy');
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, null);

// 4. External bar cycling is recorded per theme, and panel selection applies to active slot only.
r = stepBar(r.state, 'live', { live: 'none', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.memoryChanged, true);
assert.equal(r.state.memory['catppuccin-latte'], 'none');
r = stepBar(r.state, 'userSlot', { slug: 'tokyo-night', value: 'glassy' });
assert.equal(r.memoryChanged, true);
assert.equal(r.writeTarget, null); // inactive slot
r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'glassy' });
assert.equal(r.memoryChanged, true);
assert.equal(r.writeTarget, 'glassy');

// 5. Superseded in-flight write ignores intermediate echo without recording it as user choice.
r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'none' });
assert.equal(r.writeTarget, 'none');
assert.equal(r.state.pendingTarget, 'none');
r = stepBar(r.state, 'live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: true });
assert.equal(r.memoryChanged, false);
assert.equal(r.state.pendingTarget, 'none');
r = stepBar(r.state, 'live', { live: 'none', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.memoryChanged, false);
assert.equal(r.state.pendingTarget, null);

// 6. Failed write clears pendingTarget; empty config flicker resets baselineKnown without polluting memory.
r = stepBar(r.state, 'userSlot', { slug: 'catppuccin-latte', value: 'glassy' });
assert.equal(r.state.pendingTarget, 'glassy');
r = stepBar(r.state, 'applyFailed');
assert.equal(r.state.pendingTarget, null);
r = stepBar(r.state, 'live', { live: 'opaque', barKnown: false, supportsBackground: true, applyRunning: false });
assert.equal(r.state.baselineKnown, false);
assert.equal(r.memoryChanged, false);
r = stepBar(r.state, 'live', { live: 'none', barKnown: true, supportsBackground: true, applyRunning: false });
assert.equal(r.writeTarget, 'glassy');
assert.equal(r.state.memory['catppuccin-latte'], 'glassy');

// 7. Pre-4.5 shell without bar.background clamps glassy to opaque.
bs = bar.initial();
r = stepBar(bs, 'theme', 'catppuccin-latte');
r = stepBar(r.state, 'memory', { 'catppuccin-latte': 'glassy' });
r = stepBar(r.state, 'live', { live: 'none', barKnown: true, supportsBackground: false, applyRunning: false });
assert.equal(r.writeTarget, 'opaque');

// 8. Explore reachable bar background states across themes, wallpapers, live updates, and failures.
const barVisited = new Set();
function exploreBar(state, depth) {
  if (state.barKnown && state.theme !== '' && !state.wallpaperRenderable) {
    assert.equal(bar.effectiveTarget(state), 'opaque');
  }
  const key = JSON.stringify(state) + '|' + depth;
  if (!depth || barVisited.has(key)) return;
  barVisited.add(key);
  const nextSteps = [
    ['theme', 'day'],
    ['theme', 'night'],
    ['wallpaper', true],
    ['wallpaper', false],
    ['userSlot', { slug: 'day', value: 'glassy' }],
    ['userSlot', { slug: 'night', value: 'none' }],
    ['live', { live: 'none', barKnown: true, supportsBackground: true, applyRunning: false }],
    ['live', { live: 'glassy', barKnown: true, supportsBackground: true, applyRunning: false }],
    ['live', { live: 'opaque', barKnown: true, supportsBackground: true, applyRunning: false }],
    ['live', { live: 'opaque', barKnown: false, supportsBackground: true, applyRunning: false }],
    ['applyFailed', null]
  ];
  for (const [ev, pl] of nextSteps) {
    exploreBar(stepBar(state, ev, pl).state, depth - 1);
  }
}
exploreBar(bar.initial(), 4);
console.log(`Bar background states explored: ${barVisited.size}; bar background regressions passed.`);
