// ─────────────────────────────────────────────────────────────────────────────
// src/bad-data.js — malformed packet & duplicate-record generators (Part C5).
//
// Intentionally produces damaged Codec 8E frames and duplicate AVL packets so
// an engineer can verify that the receiving server:
//   1. rejects malformed framing/CRCs without crashing or ACKing corrupt bytes,
//   2. stays healthy for subsequent valid packets, and
//   3. handles duplicate records explicitly (ideally deduplicating by key).
// ─────────────────────────────────────────────────────────────────────────────

import net from 'node:net';
import {
  CODEC_8E,
  crc16,
  encodeAvlPacket,
  encodeImei,
} from './protocol/codec.js';

/** Build a small valid baseline AVL record for fault-injection tests. */
export function makeBaselineRecord(timestampMs = Date.UTC(2025, 8, 1, 12, 0, 0)) {
  return {
    timestampMs,
    priority: 0,
    gps: {
      lat: 25.2048,
      lon: 55.2708,
      altitude: 10,
      angle: 90,
      satellites: 9,
      speed: 0,
    },
    eventIoId: 239,
    io: [
      { id: 239, size: 1, value: 1 },
      { id: 240, size: 1, value: 0 },
      { id: 102, size: 4, value: 120 },
    ],
  };
}

/** Generate the full suite of bad-data wire frames from a baseline record. */
export function buildBadDataFrames(record = makeBaselineRecord()) {
  const valid = encodeAvlPacket({ codecId: CODEC_8E, records: [record] });
  const dataLen = valid.readUInt32BE(4);

  // 1. Non-zero preamble (0xdeadbeef instead of 0x00000000).
  const badPreamble = Buffer.from(valid);
  badPreamble.writeUInt32BE(0xdeadbeef, 0);

  // 2. Corrupted CRC-16 (last 2 bytes XORed with 0xFFFF).
  const invalidCrc = Buffer.from(valid);
  invalidCrc[invalidCrc.length - 1] ^= 0xff;
  invalidCrc[invalidCrc.length - 2] ^= 0xff;

  // 3. Truncated frame (cut in the middle of the payload).
  const truncated = Buffer.from(valid.subarray(0, Math.floor(valid.length / 2)));

  // 4. Trailing byte inside declared data field with recomputed valid CRC.
  const trailingByte = Buffer.concat([
    valid.subarray(0, 8),
    valid.subarray(8, 8 + dataLen),
    Buffer.from([0xaa]),
    valid.subarray(8 + dataLen),
  ]);
  trailingByte.writeUInt32BE(dataLen + 1, 4);
  trailingByte.writeUInt32BE(
    crc16(trailingByte.subarray(8, 8 + dataLen + 1)),
    8 + dataLen + 1,
  );

  // 5. Record count mismatch (Number of Data 1 = 1, Number of Data 2 = 2) with valid CRC.
  const countMismatch = Buffer.from(valid);
  countMismatch[8 + dataLen - 1] = 2;
  countMismatch.writeUInt32BE(
    crc16(countMismatch.subarray(8, 8 + dataLen)),
    8 + dataLen,
  );

  // 6. Unsupported Codec ID (0x0C / Codec 12 command byte inside AVL framing, valid CRC).
  const unsupportedCodec = Buffer.from(valid);
  unsupportedCodec[8] = 0x0c;
  unsupportedCodec.writeUInt32BE(
    crc16(unsupportedCodec.subarray(8, 8 + dataLen)),
    8 + dataLen,
  );

  return {
    valid,
    cases: [
      { name: 'bad-preamble', description: 'Non-zero preamble (0xdeadbeef)', frame: badPreamble },
      { name: 'invalid-crc', description: 'Flipped CRC-16 checksum', frame: invalidCrc },
      { name: 'truncated-frame', description: 'Frame cut mid-payload', frame: truncated },
      { name: 'trailing-bytes', description: '1 extra unconsumed byte inside declared length (valid CRC)', frame: trailingByte },
      { name: 'count-mismatch', description: 'Number of Data 1 (1) != Number of Data 2 (2) (valid CRC)', frame: countMismatch },
      { name: 'unsupported-codec', description: 'Codec ID 0x0C inside AVL wrapper (valid CRC)', frame: unsupportedCodec },
    ],
  };
}

/**
 * Open one TCP connection, complete the IMEI handshake, write `frames[]`,
 * and observe the server's reply or socket behaviour within `timeoutMs`.
 */
async function probeTcpFrames({ host, port, imei, frames, timeoutMs = 1500 }) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let handshaked = false;
    let settled = false;
    const acks = [];
    let timer;

    const finish = (outcome, extra = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ outcome, acks, ...extra });
    };

    timer = setTimeout(() => {
      finish(handshaked ? 'timeout-no-ack' : 'timeout-handshake');
    }, timeoutMs);

    socket.on('error', (err) => finish('socket-error', { error: err.message }));
    socket.on('close', () => finish(handshaked ? 'closed-by-server' : 'closed-during-handshake'));

    socket.on('connect', () => {
      socket.write(encodeImei(imei));
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshaked) {
        const reply = buf[0];
        buf = buf.subarray(1);
        if (reply !== 0x01) {
          finish('handshake-rejected', { replyHex: reply.toString(16).padStart(2, '0') });
          return;
        }
        handshaked = true;
        for (const frame of frames) socket.write(frame);
      }

      while (handshaked && buf.length >= 4) {
        acks.push(buf.readUInt32BE(0));
        buf = buf.subarray(4);
      }
      if (handshaked && acks.length >= frames.length) {
        finish('acked');
      }
    });
  });
}

/**
 * Execute the Part C5 bad-data & duplicate-record test suite against `host:port`.
 * Sends each malformed case on a fresh connection, checks a valid canary packet
 * afterwards to confirm the server stayed alive, then sends a duplicate packet twice.
 */
export async function runBadDataSuite({
  host,
  port,
  imei,
  timestampMs = Date.UTC(2025, 8, 1, 12, 0, 0),
  timeoutMs = 1500,
}) {
  const { valid, cases } = buildBadDataFrames(makeBaselineRecord(timestampMs));
  const results = [];

  for (const c of cases) {
    const res = await probeTcpFrames({ host, port, imei, frames: [c.frame], timeoutMs });
    results.push({
      name: c.name,
      description: c.description,
      bytesSent: c.frame.length,
      hex: c.frame.toString('hex'),
      ...res,
    });
  }

  // Canary packet with a distinct timestamp (+60s) to confirm the server is healthy.
  const canaryFrame = encodeAvlPacket({
    codecId: CODEC_8E,
    records: [makeBaselineRecord(timestampMs + 60_000)],
  });
  const canary = await probeTcpFrames({ host, port, imei, frames: [canaryFrame], timeoutMs });

  // Duplicate delivery: send the exact same valid frame twice on one connection.
  const duplicate = await probeTcpFrames({
    host,
    port,
    imei,
    frames: [valid, valid],
    timeoutMs,
  });

  return {
    malformed: results,
    canary: { name: 'canary-valid', bytesSent: canaryFrame.length, hex: canaryFrame.toString('hex'), ...canary },
    duplicate: {
      name: 'duplicate-2x',
      bytesSent: valid.length * 2,
      hex: valid.toString('hex'),
      transmissions: 2,
      ...duplicate,
    },
  };
}
