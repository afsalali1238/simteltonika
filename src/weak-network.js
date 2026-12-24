// ─────────────────────────────────────────────────────────────────────────────
// src/weak-network.js — reproducible weak-network instability mode (Part C4).
//
// Models an unstable cellular link by randomly dropping the active TCP socket
// and recovering on later ticks using the deterministic seeded PRNG (`makeRng`).
// Records produced while offline accumulate in BufferedDevice and drain in
// original timestamp order after reconnection and re-handshake.
// ─────────────────────────────────────────────────────────────────────────────

import { BufferedDevice } from './buffered-device.js';
import { makeRng } from './phases.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Destroy an open device socket cleanly and wait for its `close` event so
 * BufferedDevice marks the link down deterministically before the next tick.
 */
async function dropDeviceLink(dev) {
  const sock = dev.dev?.socket;
  if (!sock || sock.destroyed) return false;
  const closed = new Promise((resolve) => sock.once('close', resolve));
  sock.destroy();
  await closed;
  return true;
}

/**
 * Stream `records` over an unstable network driven by `seed`.
 * Guarantees a final reconnection attempt so buffered records can flush unless
 * `allowTrailingOffline` is true or `signal` aborts.
 */
export async function runWeakNetworkStream({
  host,
  port,
  imei,
  codec = '8E',
  records,
  intervalMs = 200,
  perPacket = 1,
  bufferEnabled = true,
  maxRecords = 1000,
  dropProb = 0.25,
  reconnectProb = 0.5,
  seed = 'weak-network',
  onEvent,
  signal,
}) {
  if (dropProb < 0 || dropProb > 1 || reconnectProb < 0 || reconnectProb > 1) {
    throw new Error('dropProb and reconnectProb must be between 0 and 1');
  }

  const rng = makeRng(String(seed));
  const dev = new BufferedDevice({
    host,
    port,
    imei,
    codec,
    bufferEnabled,
    maxRecords,
    perPacket,
    onEvent,
  });

  const events = [];
  const log = (type, detail = {}) => {
    const entry = { type, ...detail };
    events.push(entry);
    onEvent?.(entry);
  };

  let stopped = false;
  const onAbort = () => {
    stopped = true;
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (!(await dev.connect())) {
      return {
        connectedInitially: false,
        stats: dev.stats,
        pending: dev.pending,
        simulatedDrops: 0,
        events,
      };
    }

    let simulatedDrops = 0;

    for (let i = 0; i < records.length; i++) {
      if (stopped) break;
      const rec = records[i];

      // Decide whether an online link drops before this tick's send.
      if (dev.connected && i > 0 && rng() < dropProb) {
        if (await dropDeviceLink(dev)) {
          simulatedDrops++;
          log('weak-drop', { index: i, buffered: dev.pending });
        }
      }

      dev.enqueue([rec]);

      if (!dev.connected) {
        if (rng() < reconnectProb) {
          if (await dev.connect()) {
            log('weak-reconnect', { index: i, buffered: dev.pending });
          }
        }
      }

      if (dev.connected) {
        await dev.flush();
      }

      if (intervalMs > 0 && i + 1 < records.length && !stopped) {
        await sleep(intervalMs);
      }
    }

    // Ensure any remaining buffered records drain after the run if the server is reachable.
    if (!stopped && dev.pending > 0) {
      if (!dev.connected) {
        if (await dev.connect()) {
          log('weak-reconnect-final', { buffered: dev.pending });
        }
      }
      if (dev.connected) {
        await dev.flush();
      }
    }

    return {
      connectedInitially: true,
      stats: { ...dev.stats },
      pending: dev.pending,
      simulatedDrops,
      events,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    dev.close();
  }
}
