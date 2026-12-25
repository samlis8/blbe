const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHealthSamplePlayer } = require('../src/health-sample-player');

function fixture() {
  const children = []; let deadline; let cleared = 0;
  const player = createHealthSamplePlayer({ spawn(command, args, options) {
    const child = new EventEmitter(); child.kills = 0; child.kill = () => { child.kills++; };
    children.push({ child, command, args, options }); queueMicrotask(() => child.emit('spawn')); return child;
  }, setTimer(fn) { deadline = fn; return 1; }, clearTimer() { cleared++; } });
  return { player, children, expire: () => deadline(), cleared: () => cleared };
}

test('plays via independent macOS audio process and repeats until stopped or deadline', async () => {
  const f = fixture(); await f.player.play('/test sample.wav');
  assert.equal(f.children[0].command, '/usr/bin/afplay');
  assert.deepEqual(f.children[0].args, ['/test sample.wav']);
  f.children[0].child.emit('close', 0);
  assert.equal(f.children.length, 2);
  f.expire(); assert.equal(f.children[1].child.kills, 1);
  f.children[1].child.emit('close', 0); assert.equal(f.children.length, 2);
});

test('replay replaces prior process and late exit cannot restart it', async () => {
  const f = fixture(); await f.player.play('/one.wav'); await f.player.play('/two.wav');
  assert.equal(f.children[0].child.kills, 1);
  f.children[0].child.emit('close', 0); assert.equal(f.children.length, 2);
  f.player.stop(); assert.equal(f.children[1].child.kills, 1);
  assert.ok(f.cleared() >= 2);
});

test('launch failure is reported instead of claiming playback', async () => {
  const player = createHealthSamplePlayer({spawn() {const child=new EventEmitter(); queueMicrotask(()=>child.emit('error',new Error('missing')));return child;}});
  await assert.rejects(player.play('/missing.wav'), /无法播放/);
});
