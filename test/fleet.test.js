import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import { runFleet, buildContinuousRecords } from '../src/fleet.js';
import { readImeiFrame, readAvlFrame, encodeAck } from '../src/protocol/codec.js';
import { buildScenario } from '../src/scenarios.js';

function startTestReceiver() {
  const receivedByImei = new Map();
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
        if (!receivedByImei.has(imei)) receivedByImei.set(imei, []);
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
        receivedByImei.get(imei).push(...parsed.packet.records);
        socket.write(encodeAck(parsed.packet.records.length));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, receivedByImei });
    });
  });
}

test('buildContinuousRecords loops cleanly with strictly advancing timestamps when targetCount > track length', () => {
  const template = buildScenario('yard-idle').tracks[0].records; // 14 records
  const extended = buildContinuousRecords(template, {
    targetCount: 30,
    intervalMs: 10_000,
    liveTime: true,
    startMs: 1_800_000_000_000,
  });
  assert.equal(extended.length, 30);
  assert.equal(extended[0].timestampMs, 1_800_000_000_000);
  for (let i = 1; i < extended.length; i++) {
    assert.equal(extended[i].timestampMs - extended[i - 1].timestampMs, 10_000);
  }
});

test('runFleet runs 50 concurrent trackers with distinct IMEIs and delivers all records', async () => {
  const { server, port, receivedByImei } = await startTestReceiver();
  try {
    const res = await runFleet({
      host: '127.0.0.1',
      port,
      count: 50,
      serialBase: 600_000,
      scenario: 'yard-idle',
      records: 3,
      intervalMs: 0,
      liveTime: true,
    });
    assert.equal(res.passed, true);
    assert.equal(res.accepted, 50);
    assert.equal(res.rejected, 0);
    assert.equal(res.imeis.length, 50);
    assert.equal(new Set(res.imeis).size, 50);
    assert.equal(res.queued, 150);
    assert.equal(res.acked, 150);
    assert.equal(res.pending, 0);
    assert.equal(receivedByImei.size, 50);
    for (const imei of res.imeis) {
      assert.equal(receivedByImei.get(imei).length, 3);
    }
  } finally {
    server.close();
  }
});
