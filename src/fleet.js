// ─────────────────────────────────────────────────────────────────────────────
// src/fleet.js — concurrent multi-tracker simulation (Part C3).
//
// Drives 1–500 (or more) independent BufferedDevice instances concurrently, each
// with its own minted FMC130 IMEI, TCP socket, buffer, and ACK stats. Supports
// extending or looping a base scenario track with monotonically advancing
// timestamps so long-duration scalability runs (e.g. 1 hour at 10s intervals)
// never collide on duplicate timestamps.
// ─────────────────────────────────────────────────────────────────────────────

import { BufferedDevice } from './buffered-device.js';
import { generateFleet } from './imei.js';
import { buildScenario, shiftRecordsToLiveTime } from './scenarios.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Build `count` chronological records from a template track, looping cleanly
 * with continuous monotonic timestamps if `targetCount` exceeds the base track.
 */
export function buildContinuousRecords(templateRecords, { targetCount, intervalMs, liveTime = false, startMs = Date.now() }) {
  if (!templateRecords.length) return [];
  const total = targetCount > 0 ? targetCount : templateRecords.length;
  const baseStepMs =
    intervalMs > 0
      ? intervalMs
      : templateRecords.length > 1
        ? templateRecords[1].timestampMs - templateRecords[0].timestampMs
        : 10_000;

  let records;
  if (total <= templateRecords.length) {
    records = templateRecords.slice(0, total).map((r) => ({ ...r }));
    if (liveTime) records = shiftRecordsToLiveTime(records, startMs);
  } else {
    const t0 = liveTime ? startMs : templateRecords[0].timestampMs;
    records = [];
    for (let i = 0; i < total; i++) {
      const src = templateRecords[i % templateRecords.length];
      records.push({
        ...src,
        timestampMs: t0 + i * baseStepMs,
      });
    }
  }
  return records;
}

/**
 * Run `count` simulated trackers concurrently against `host:port`.
 */
export async function runFleet({
  host,
  port,
  codec = '8E',
  scenario = 'day-cycle',
  count = 50,
  serialBase,
  records: recordLimit = 0,
  intervalMs = 1000,
  perPacket = 1,
  bufferEnabled = true,
  maxRecords = 1000,
  liveTime = false,
  onProgress,
  signal,
}) {
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error('Fleet count must be an integer between 1 and 1000.');
  }

  const built = buildScenario(scenario);
  const template = built.tracks[0]?.records ?? [];
  if (!template.length) {
    throw new Error(`Scenario "${scenario}" has no records.`);
  }

  const records = buildContinuousRecords(template, {
    targetCount: recordLimit,
    intervalMs,
    liveTime,
  });

  const imeis = generateFleet({
    count,
    ...(serialBase === undefined ? {} : { serialBase }),
  });

  const devices = imeis.map(
    (imei) =>
      new BufferedDevice({
        host,
        port,
        imei,
        codec,
        bufferEnabled,
        maxRecords,
        perPacket,
      }),
  );

  let stopped = false;
  const onAbort = () => {
    stopped = true;
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const startedAt = Date.now();
  try {
    const connectResults = await Promise.all(devices.map((d) => d.connect()));
    const accepted = connectResults.filter(Boolean).length;
    const rejected = count - accepted;

    if (rejected > 0) {
      return {
        imeis,
        accepted,
        rejected,
        recordsPerDevice: records.length,
        queued: 0,
        sent: 0,
        acked: 0,
        pending: 0,
        linkDrops: 0,
        ackMismatches: 0,
        durationMs: Date.now() - startedAt,
        passed: false,
      };
    }

    for (let i = 0; i < records.length; i++) {
      if (stopped) break;
      const tickStart = Date.now();

      await Promise.all(
        devices.map(async (device) => {
          device.enqueue([records[i]]);
          if (!device.connected) {
            await device.connect();
          }
          if (device.connected) {
            await device.flush();
          }
        }),
      );

      onProgress?.({
        index: i,
        total: records.length,
        totalAcked: devices.reduce((sum, d) => sum + d.stats.acked, 0),
        expectedAcked: count * (i + 1),
      });

      if (intervalMs > 0 && i + 1 < records.length && !stopped) {
        const elapsed = Date.now() - tickStart;
        const waitMs = Math.max(0, intervalMs - elapsed);
        if (waitMs > 0) await sleep(waitMs);
      }
    }

    // Final flush for any device that buffered on an earlier transient drop.
    if (!stopped) {
      await Promise.all(
        devices.map(async (device) => {
          if (device.pending > 0) {
            if (!device.connected) await device.connect();
            if (device.connected) await device.flush();
          }
        }),
      );
    }

    const totals = devices.reduce(
      (sum, d) => ({
        queued: sum.queued + d.stats.queued,
        sent: sum.sent + d.stats.sent,
        acked: sum.acked + d.stats.acked,
        pending: sum.pending + d.pending,
        linkDrops: sum.linkDrops + d.stats.linkDrops,
        ackMismatches: sum.ackMismatches + d.stats.ackMismatches,
      }),
      { queued: 0, sent: 0, acked: 0, pending: 0, linkDrops: 0, ackMismatches: 0 },
    );

    return {
      imeis,
      accepted,
      rejected,
      recordsPerDevice: records.length,
      ...totals,
      durationMs: Date.now() - startedAt,
      passed:
        !stopped &&
        totals.queued === count * records.length &&
        totals.acked === totals.queued &&
        totals.pending === 0 &&
        totals.ackMismatches === 0,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    for (const d of devices) d.close();
  }
}
