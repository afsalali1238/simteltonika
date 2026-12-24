import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import {
  makeBaselineRecord,
  buildBadDataFrames,
  runBadDataSuite,
} from '../src/bad-data.js';
import { readImeiFrame, readAvlFrame, encodeAck } from '../src/protocol/codec.js';

test('buildBadDataFrames generates distinct malformed frames rejected by readAvlFrame', () => {
  const { valid, cases } = buildBadDataFrames(makeBaselineRecord());
  assert.ok(readAvlFrame(valid).packet.crcValid);

  const byName = Object.fromEntries(cases.map((c) => [c.name, c.frame]));
  assert.throws(() => readAvlFrame(byName['bad-preamble']), /preamble/i);
  assert.throws(() => readAvlFrame(byName['invalid-crc']), /crc/i);
  assert.equal(readAvlFrame(byName['truncated-frame']), null);
  assert.throws(() => readAvlFrame(byName['trailing-bytes']), /trailing bytes/i);
  assert.throws(() => readAvlFrame(byName['count-mismatch']), /mismatch/i);
  assert.throws(() => readAvlFrame(byName['unsupported-codec']), /unsupported codec/i);
});

test('runBadDataSuite probes a live TCP receiver with malformed packets, canary, and duplicates', async () => {
  const stored = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let imei = null;
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!imei) {
        const frame = readImeiFrame(buf);
        if (!frame) return;
        imei = frame.imei;
        buf = buf.subarray(frame.bytesConsumed);
        socket.write(Buffer.from([0x01]));
      }
      while (buf.length > 0) {
        let parsed;
        try {
          parsed = readAvlFrame(buf);
        } catch {
          socket.destroy();
          return;
        }
        if (!parsed) break;
        buf = buf.subarray(parsed.bytesConsumed);
        stored.push(...parsed.packet.records);
        socket.write(encodeAck(parsed.packet.records.length));
      }
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const report = await runBadDataSuite({
      host: '127.0.0.1',
      port,
      imei: '356307042441013',
      timeoutMs: 300,
    });

    assert.equal(report.malformed.length, 6);
    for (const r of report.malformed) {
      assert.equal(r.acks.length, 0, `${r.name} must never be ACKed`);
      if (r.name === 'truncated-frame') {
        assert.equal(r.outcome, 'timeout-no-ack');
      } else {
        assert.equal(r.outcome, 'closed-by-server');
      }
    }
    assert.equal(report.canary.outcome, 'acked');
    assert.deepEqual(report.canary.acks, [1]);
    assert.equal(report.duplicate.outcome, 'acked');
    assert.deepEqual(report.duplicate.acks, [1, 1]);
    assert.equal(stored.length, 3); // 1 canary + 2 duplicate transmissions
  } finally {
    server.close();
  }
});
