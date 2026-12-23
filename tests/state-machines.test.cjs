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
