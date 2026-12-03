import assert from 'node:assert/strict';
import test from 'node:test';
import { rcGet, rcSet } from '../src/main/vlc';
import { props } from '../src/main/webcam';
import { parseRecordLine, recordFile } from '../src/main/record';
import { cleanCommand } from '../src/main/web';
import { cells, LAYOUTS, stage } from '../src/ui/layouts';
import { columns, patternStd, PATTERNS, rgbaToUyvy, timecode, tone } from '../src/ui/patterngen';

test('VLC preferences: reading and setting lines in vlcrc', () => {
  const rc = '[core]\n#vout=\n# aout=\naout=pulse\n';
  assert.equal(rcGet(rc, 'vout'), '');
  assert.equal(rcGet(rc, 'aout'), 'pulse');
  let r = rcSet(rc, 'vout', 'ndi');
  r = rcSet(r, 'aout', 'ndi');
  assert.equal(rcGet(r, 'vout'), 'ndi');
  assert.equal(rcGet(r, 'aout'), 'ndi');
  assert.equal((r.match(/^#?vout=/gm) ?? []).length, 1);
  // Back to VLC's own outputs: commented out.
  r = rcSet(r, 'vout', '');
  assert.equal(rcGet(r, 'vout'), '');
  assert.match(r, /^#vout=$/m);
  // A setting that isn't there yet is added.
  assert.equal(rcGet(rcSet('', 'ndi-name', 'Stage left'), 'ndi-name'), 'Stage left');
});

test('multiviewer layouts have their number of tiles, inside the picture, not overlapping', () => {
  for (const l of LAYOUTS) {
    const cs = cells(l.id);
    assert.equal(cs.length, l.tiles, l.id);
    let area = 0;
    for (const c of cs) {
      assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1 + 1e-9 && c.y + c.h <= 1 + 1e-9, `${l.id} inside`);
      area += c.w * c.h;
    }
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i], b = cs[j];
      const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      assert.ok(overlap < 1e-9, `${l.id}: tiles ${i} and ${j} overlap`);
    }
    // Grids fill the picture; side by side is a band through the middle.
    assert.ok(area <= 1 + 1e-9 && area >= (l.id === '2' ? 0.5 - 1e-9 : 1 - 1e-9), `${l.id} area ${area}`);
  }
  const st = stage(1920, 1200);
  assert.equal(st.w, 1920);
  assert.equal(st.h, 1080);
  assert.equal(st.y, 60);
});

test('pattern columns cover the width exactly', () => {
  for (const [w, n] of [[1920, 7], [1280, 8], [3840, 11], [1366, 7]]) {
    const c = columns(w, n);
    assert.equal(c.length, n);
    assert.equal(c[0][0], 0);
    for (let i = 1; i < n; i++) assert.equal(c[i][0], c[i - 1][0] + c[i - 1][1]);
    assert.equal(c[n - 1][0] + c[n - 1][1], w);
  }
});

test('timecode counts whole frames', () => {
  assert.equal(timecode(0, 25), '00:00:00:00');
  assert.equal(timecode(24, 25), '00:00:00:24');
  assert.equal(timecode(25, 25), '00:00:01:00');
  assert.equal(timecode(25 * 3661 + 7, 25), '01:01:01:07');
  assert.equal(timecode(30, 30000 / 1001), '00:00:01:00');
});

test('tones: level, the left channel’s break, and the sync beep', () => {
  const rate = 48000;
  const peak = (a: Float32Array, from: number, to: number) => a.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const t = tone('tone', 0, rate, rate, 2, -20);
  assert.ok(Math.abs(peak(t, 0, rate) - 0.1) < 0.001, '-20 dBFS is 0.1');
  assert.ok(Math.abs(peak(t, rate, rate * 2) - 0.1) < 0.001, 'both channels');
  // Ident: left is silent for the first 250 ms of every 3 s, right never is.
  const id = tone('ident', 0, rate, rate, 2, -18);
  assert.equal(peak(id, 0, rate * 0.25), 0);
  assert.ok(peak(id, rate * 0.3, rate) > 0.1);
  assert.ok(peak(id, rate, rate + rate * 0.25) > 0.1);
  // Sync: 100 ms of tone at the start of each second, aligned to whole seconds.
  const sy = tone('sync', rate * 5 - 100, 1000, rate, 1, -20);
  assert.equal(peak(sy, 0, 100), 0);
  assert.ok(peak(sy, 100, 1000) > 0.09);
  assert.equal(peak(tone('off', 0, 512, rate, 2, -20), 0, 1024), 0);
});

test('virtual device names are quoted the way pactl hands them to its module', () => {
  assert.equal(props('sink', 'NDI Webcam Audio (to the microphone)'), `sink_properties="device.description='NDI Webcam Audio (to the microphone)'"`);
  // Quotes in a name would end the quoting early: they're left out.
  assert.equal(props('source', `Bob's "mic"`), `source_properties="device.description='Bobs mic'"`);
});

test('the discovery server’s output is read: port, sources and counts', async () => {
  const { parseLine } = await import('../src/main/discovery');
  assert.deepEqual(parseLine('    0:00:00 : Running server on port: 5490'), { port: 5490 });
  assert.deepEqual(parseLine('    0:00:01 : Added Source : UBUNTU (Via discovery)'), { added: 'UBUNTU (Via discovery)' });
  assert.deepEqual(parseLine('    0:00:06 : Removed Source : UBUNTU (Via discovery)'), { removed: 'UBUNTU (Via discovery)' });
  assert.deepEqual(parseLine('    0:00:01 : Num of source (legacy) listeners : 1'), { count: ['Num of source (legacy) listeners', 1] });
  assert.deepEqual(parseLine('NDI Discovery Service v6.4.0.2'), {});
});

test('601 and 709 patterns go out with their own standard\'s Y\'CbCr codes', () => {
  // 75% red, two pixels: BT.601 gives Y 65 Cb 100 Cr 212; BT.709 gives Y 51 Cb 109 Cr 212 (limited range).
  const px = new Uint8Array([191, 0, 0, 255, 191, 0, 0, 255]);
  assert.deepEqual([...rgbaToUyvy(px, 2, 1, '601')], [100, 65, 212, 65]);
  assert.deepEqual([...rgbaToUyvy(px, 2, 1, '709')], [109, 51, 212, 51]);
  // Greys are the same in both: overlays don't change.
  const g = new Uint8Array([128, 128, 128, 255, 255, 255, 255, 255]);
  assert.deepEqual([...rgbaToUyvy(g, 2, 1, '601')], [...rgbaToUyvy(g, 2, 1, '709')]);
  assert.equal(patternStd('field-cyan-601'), '601');
  assert.equal(patternStd('bars601'), '601');
  assert.equal(patternStd('bars709'), '709');
  assert.equal(patternStd('smpte'), '709');
});

test('every Windows test pattern is there, with unique ids', () => {
  const ids = PATTERNS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const label of ['Bars 601', 'Bars 709f', 'Yellow Window 709', 'IRE Field 5', 'IRE Field 100', 'IRE Low 2 Vert', 'Luma Zone Plate', 'Needle Pulse F', 'Vert Rez', 'YC', 'horzpix2', 'Color Ramp', 'Crosshatch', 'Phase 0', 'Burst']) {
    assert.ok(PATTERNS.some((p) => p.label === label), label);
  }
});

test('recordings: file names and what the recorder says', () => {
  assert.equal(recordFile('/tmp/rec', 'STUDIO-PC (Cam 1/2)', new Date(2026, 11, 3, 9, 5, 7)), '/tmp/rec/STUDIO-PC (Cam 1 2) 2026-12-03 09.05.07.mov');
  assert.deepEqual(parseRecordLine('[14:20:24.138]: <record_started filename="/tmp/a.mov" filename_pvw="/tmp/a.mov.preview" frame_rate_n="60000" frame_rate_d="1001"/>'), { started: true, file: '/tmp/a.mov', rate: 60000 / 1001 });
  assert.deepEqual(parseRecordLine('[14:20:24.244]: <recording no_frames="2" timecode="732242024123" vu_dB="-20.638922"/>'), { frames: 2, vuDb: -20.638922 });
  assert.deepEqual(parseRecordLine('[14:20:27.696]: <record_stopped no_frames="229" last_timecode="732273722393"/>'), { stopped: true, frames: 229 });
  assert.deepEqual(parseRecordLine('NDI Stream Record v6'), {});
});

test('web control: only known commands, of the right kinds, get through', () => {
  assert.deepEqual(cleanCommand({ source: 'A (B)', muted: true, volume: 3, evil: 'x', mode: 'other' }), { source: 'A (B)', muted: true, volume: 1 });
  assert.deepEqual(cleanCommand({ tile: { index: 2, source: 'X' }, audioTile: 1, record: false }), { tile: { index: 2, source: 'X' }, audioTile: 1, record: false });
  assert.deepEqual(cleanCommand({ tile: { index: -1, source: 'X' }, audioTile: 'a' }), {});
  assert.deepEqual(cleanCommand(null), {});
});
