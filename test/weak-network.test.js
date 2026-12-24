import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import { runWeakNetworkStream } from '../src/weak-network.js';
import { readImeiFrame, readAvlFrame, encodeAck } from '../src/protocol/codec.js';
import { buildScenario } from '../src/scenarios.js';

function startTestServer() {
  const received = [];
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
        received.push(...parsed.packet.records);
        socket.write(encodeAck(parsed.packet.records.length));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, received });
    });
  });
}

test('weak-network mode drops, buffers, reconnects, and delivers all records without loss or duplicates', async () => {
  const { server, port, received } = await startTestServer();
  const records = buildScenario('after-hours').tracks[0].records;
  try {
    const res = await runWeakNetworkStream({
      host: '127.0.0.1',
      port,
      imei: '356307042441013',
      records,
      intervalMs: 5,
      dropProb: 0.4,
      reconnectProb: 0.4,
      seed: 'c4-repro-seed',
    });

    assert.equal(res.connectedInitially, true);
    assert.ok(res.simulatedDrops > 0, 'expected at least one simulated link drop');
    assert.ok(res.stats.linkDrops >= res.simulatedDrops);
    assert.ok(res.stats.connects > 1, 'expected at least one reconnect');
    assert.equal(res.stats.queued, records.length);
    assert.equal(res.stats.acked, records.length);
    assert.equal(res.pending, 0);

    // Every original timestamp must arrive with 0 missing and 0 duplicates.
    const expectedTs = records.map((r) => r.timestampMs);
    const actualTs = received.map((r) => Number(r.timestampMs));
    assert.equal(actualTs.length, expectedTs.length);
    assert.deepEqual(actualTs, expectedTs);
  } finally {
    server.close();
  }
});

test('weak-network drop/reconnect pattern is reproducible for the same seed', async () => {
  const s1 = await startTestServer();
  const s2 = await startTestServer();
  const records = buildScenario('after-hours').tracks[0].records;
  try {
    const r1 = await runWeakNetworkStream({
      host: '127.0.0.1',
      port: s1.port,
      imei: '356307042441013',
      records,
      intervalMs: 2,
      dropProb: 0.35,
      reconnectProb: 0.45,
      seed: 'deterministic-42',
    });
    const r2 = await runWeakNetworkStream({
      host: '127.0.0.1',
      port: s2.port,
      imei: '356307042441013',
      records,
      intervalMs: 2,
      dropProb: 0.35,
      reconnectProb: 0.45,
      seed: 'deterministic-42',
    });

    const drops1 = r1.events.filter((e) => e.type === 'weak-drop').map((e) => e.index);
    const drops2 = r2.events.filter((e) => e.type === 'weak-drop').map((e) => e.index);
    assert.deepEqual(drops1, drops2);
    assert.ok(drops1.length > 0);
  } finally {
    s1.server.close();
    s2.server.close();
  }
});
