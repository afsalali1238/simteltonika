
// ─────────────────────────────────────────────────────────────────────────────
// src/simulator/scenarios.js — the scenario ENGINE (Module 9).
//
// phases.js supplies the vocabulary (what is the machine doing this tick?).
// This file turns a named, declarative scenario into concrete Teltonika AVL
// records: it walks the phase plan, advances the GPS track, ticks the engine
// hour-meter, and assembles the IO elements. device.js then puts those records
// on the wire as genuine Codec 8/8E bytes.
//
// Why a registry and not one flat loop: the simulator is the TEST BENCH for
// everything downstream (the ledger, the rules engine, D1, soak tests). Those
// need to replay a named, deterministic story — above all the D1 handover.
//
// Three rules this file obeys:
//
//   • ALIGNED WITH THE SEED.
//   • ABSENCE IS NOT ZERO (invariant 3).
//   • DETERMINISTIC. Same scenario + seed produces identical records.
//
// Fuel/RPM values added here are synthetic CAN test data. They are not
// measurements from a real CAT machine.
// ─────────────────────────────────────────────────────────────────────────────

import { IO } from './avl-io.js';
import { DEMO_DEVICES as DEVICES } from './demo-devices.js';
import { PHASES, runPhasePlan, makeRng, advance, distanceMeters } from './phases.js';

const D1 = DEVICES[0].imei;
const D2 = DEVICES[1].imei;

export const HANDOVER_TS_MS = Date.parse('2025-06-01T00:00:00Z');

export const SITE_JEBEL_ALI = {
  name: 'Jebel Ali yard',
  lat: 25.0157,
  lon: 55.0611,
  radiusM: 400,
};

const KASPER_YARD = { lat: 25.1279, lon: 55.2265 };

// ── IO assembly ──────────────────────────────────────────────────────────────

export function buildIo({
  ignition,
  movement,
  engineSeconds,
  engineCountedSeconds,

  // Synthetic CAN fuel/RPM values.
  fuelConsumedDeciliters,
  fuelLevelDeciliters,
  engineRpm,
  fuelLevelPercent,
  fuelRateDecilitersPerHour,

  programNumber,
  gnssStatus,
  externalVoltageMv,
  batteryPct,
  unplug,
  harshEventTypeId,
  harshEventValue,
  dataMode,
  gsmSignal,
  pdopRaw,
  hdopRaw,
  speedKmh,
  gsmCellId,
  gsmAreaCode,
  gsmOperator,
  batteryVoltageMv,
  batteryCurrentMa,
  tripOdometerM,
  totalOdometerM,
  digitalInput1,
  digitalInput2,
  analogInput1Mv,
  digitalOutput1,
  axisX,
  axisY,
  axisZ,
  iccid,
}) {
  const io = [];

  if (ignition != null) {
    io.push({ id: IO.IGNITION, size: 1, value: ignition ? 1 : 0 });
  }

  if (movement != null) {
    io.push({ id: IO.MOVEMENT, size: 1, value: movement ? 1 : 0 });
  }

  if (gnssStatus != null) {
    io.push({ id: IO.GNSS_STATUS, size: 1, value: gnssStatus });
  }

  if (programNumber != null) {
    io.push({ id: IO.CAN_PROGRAM_NUMBER, size: 4, value: programNumber });
  }

  if (engineSeconds != null) {
    io.push({
      id: IO.ENGINE_WORKTIME_MIN,
      size: 4,
      value: Math.floor(engineSeconds / 60),
    });
  }

  if (engineCountedSeconds != null) {
    io.push({
      id: IO.ENGINE_WORKTIME_COUNTED_MIN,
      size: 4,
      value: Math.floor(engineCountedSeconds / 60),
    });
  }

  // ── CAN fuel and engine fields ──
  // Fuel consumed and fuel level are encoded in 0.1 litre units.
  // Fuel rate is encoded in 0.1 litre/hour units.

  if (fuelConsumedDeciliters != null) {
    io.push({
      id: IO.FUEL_CONSUMED,
      size: 4,
      value: Math.round(fuelConsumedDeciliters),
    });
  }

  if (fuelLevelDeciliters != null) {
    io.push({
      id: IO.FUEL_LEVEL_LITERS,
      size: 2,
      value: Math.round(fuelLevelDeciliters),
    });
  }

  if (engineRpm != null) {
    io.push({
      id: IO.ENGINE_RPM,
      size: 2,
      value: Math.round(engineRpm),
    });
  }

  if (fuelLevelPercent != null) {
    io.push({
      id: IO.FUEL_LEVEL_PERCENT,
      size: 1,
      value: Math.round(fuelLevelPercent),
    });
  }

  if (fuelRateDecilitersPerHour != null) {
    io.push({
      id: IO.FUEL_RATE,
      size: 2,
      value: Math.round(fuelRateDecilitersPerHour),
    });
  }

  if (externalVoltageMv != null) {
    io.push({
      id: IO.EXTERNAL_VOLTAGE_MV,
      size: 2,
      value: Math.round(externalVoltageMv),
    });
  }

  if (batteryPct != null) {
    io.push({
      id: IO.BATTERY_LEVEL_PCT,
      size: 1,
      value: Math.round(batteryPct),
    });
  }

  if (unplug != null) {
    io.push({
      id: IO.UNPLUG_DETECTED,
      size: 1,
      value: unplug ? 1 : 0,
    });
  }

  if (harshEventTypeId != null) {
    io.push({
      id: IO.GREEN_DRIVING_TYPE,
      size: 1,
      value: harshEventTypeId,
    });

    io.push({
      id: IO.GREEN_DRIVING_VALUE,
      size: 1,
      value: Math.min(255, Math.max(0, Math.round(harshEventValue ?? 0))),
    });
  }

  // ── FMC130 permanent I/O elements ──

  if (dataMode != null) {
    io.push({ id: IO.DATA_MODE, size: 1, value: dataMode });
  }

  if (gsmSignal != null) {
    io.push({ id: IO.GSM_SIGNAL, size: 1, value: gsmSignal });
  }

  if (pdopRaw != null) {
    io.push({ id: IO.GNSS_PDOP, size: 2, value: pdopRaw });
  }

  if (hdopRaw != null) {
    io.push({ id: IO.GNSS_HDOP, size: 2, value: hdopRaw });
  }

  if (speedKmh != null) {
    io.push({ id: IO.SPEED, size: 2, value: speedKmh });
  }

  if (gsmCellId != null) {
    io.push({ id: IO.GSM_CELL_ID, size: 2, value: gsmCellId });
  }

  if (gsmAreaCode != null) {
    io.push({ id: IO.GSM_AREA_CODE, size: 2, value: gsmAreaCode });
  }

  if (gsmOperator != null) {
    io.push({ id: IO.ACTIVE_GSM_OPERATOR, size: 4, value: gsmOperator });
  }

  if (batteryVoltageMv != null) {
    io.push({
      id: IO.BATTERY_VOLTAGE_MV,
      size: 2,
      value: Math.round(batteryVoltageMv),
    });
  }

  if (batteryCurrentMa != null) {
    io.push({
      id: IO.BATTERY_CURRENT_MA,
      size: 2,
      value: Math.round(batteryCurrentMa),
    });
  }

  if (tripOdometerM != null) {
    io.push({
      id: IO.TRIP_ODOMETER_M,
      size: 4,
      value: Math.round(tripOdometerM),
    });
  }

  if (totalOdometerM != null) {
    io.push({
      id: IO.TOTAL_ODOMETER_M,
      size: 4,
      value: Math.round(totalOdometerM),
    });
  }

  if (digitalInput1 != null) {
    io.push({ id: IO.DIGITAL_INPUT_1, size: 1, value: digitalInput1 });
  }

  if (digitalInput2 != null) {
    io.push({ id: IO.DIGITAL_INPUT_2, size: 1, value: digitalInput2 });
  }

  if (analogInput1Mv != null) {
    io.push({ id: IO.ANALOG_INPUT_1, size: 2, value: analogInput1Mv });
  }

  if (digitalOutput1 != null) {
    io.push({ id: IO.DIGITAL_OUTPUT_1, size: 1, value: digitalOutput1 });
  }

  // Axis X/Y/Z use signed values represented as unsigned 16-bit integers.
  const u16 = (v) => (v < 0 ? v + 0x10000 : v);

  if (axisX != null) {
    io.push({ id: IO.AXIS_X, size: 2, value: u16(axisX) });
  }

  if (axisY != null) {
    io.push({ id: IO.AXIS_Y, size: 2, value: u16(axisY) });
  }

  if (axisZ != null) {
    io.push({ id: IO.AXIS_Z, size: 2, value: u16(axisZ) });
  }

  if (iccid != null) {
    io.push({ id: IO.ICCID, size: 8, value: iccid });
  }

  return io;
}

// Teltonika Green Driving event type codes (AVL 253).
const GREEN_DRIVING_TYPE_ID = {
  accel: 1,
  brake: 2,
  corner: 3,
};

// ── Legacy single-session generator ──────────────────────────────────────────

export function makeScenario({
  startTsMs = Date.parse('2025-03-01T06:00:00Z'),
  stepMs = 1000,
  lat0 = 25.2048,
  lon0 = 55.2708,
  engineSeconds0 = 3600,
} = {}) {
  let engineSeconds = engineSeconds0;

  return function step(i) {
    const ignition = true;
    const movement = i % 10 !== 0;

    if (ignition) {
      engineSeconds += Math.round(stepMs / 1000);
    }

    const speed = movement ? 18 + (i % 6) : 0;

    return {
      timestampMs: startTsMs + i * stepMs,
      priority: 0,
      gps: {
        lat: lat0 + i * 0.00012,
        lon: lon0 + i * 0.00009,
        altitude: 10,
        angle: (i * 15) % 360,
        satellites: 9,
        speed,
      },
      eventIoId: IO.IGNITION,
      io: buildIo({ ignition, movement, engineSeconds }),
    };
  };
}

// ── Reusable phase plans ─────────────────────────────────────────────────────

const DAY_PLAN = [
  { phase: 'off', ticks: 2 },
  { phase: 'startup', ticks: 3 },
  { phase: 'travel', ticks: 8, opts: { speedKmh: 42 } },
  { phase: 'work', ticks: 14, opts: { dutyCycle: 3 } },
  { phase: 'idle', ticks: 5 },
  { phase: 'work', ticks: 8, opts: { dutyCycle: 4 } },
  { phase: 'travel', ticks: 6, opts: { speedKmh: 36 } },
  { phase: 'shutdown', ticks: 2 },
];

const SHORT_SHIFT = [
  { phase: 'startup', ticks: 2 },
  { phase: 'work', ticks: 6, opts: { dutyCycle: 3 } },
  { phase: 'idle', ticks: 2 },
  { phase: 'shutdown', ticks: 1 },
];

// ── The scenario registry ────────────────────────────────────────────────────

export const SCENARIOS = {
  'day-cycle': {
    description:
      'One believable working day for D1 on Excavator X (Tenant A, CAN): off → ' +
      'startup → travel → work → idle → work → travel → shutdown.',
    proves: [
      'engine hours accrue only while the engine runs',
      'state transitions',
    ],
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X',
        startTsIso: '2025-03-03T05:00:00Z',
        stepMs: 60_000,
        origin: { lat: 25.2048, lon: 55.2708 },
        heading0: 70,
        engineSeconds0: 3600,
        emitEngine: true,
        programNumber: 1261,
        plan: DAY_PLAN,
      },
    ],
  },

  'after-hours': {
    description:
      'D1 on Excavator X started up and worked late in the evening.',
    proves: [
      'ignition outside working hours is visible in the record stream',
    ],
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X (after hours)',
        startTsIso: '2025-03-05T19:30:00Z',
        stepMs: 60_000,
        origin: { lat: 25.2048, lon: 55.2708 },
        heading0: 120,
        engineSeconds0: 18_000,
        emitEngine: true,
        programNumber: 1261,
        plan: [
          { phase: 'startup', ticks: 2 },
          { phase: 'work', ticks: 10, opts: { dutyCycle: 3 } },
          { phase: 'idle', ticks: 3 },
          { phase: 'shutdown', ticks: 1 },
        ],
      },
    ],
  },

  handover: {
    description:
      'One physical device, two shifts straddling the seeded handover instant. ' +
      'Before it, Excavator X / Tenant A (CAN supported); after it, Generator Y ' +
      '/ Tenant B (no CAN program).',
    proves: [
      'invariant 6 — records attribute by their own timestamp',
      'invariant 9 — a non-CAN asset yields no billable engine data',
    ],
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X (before handover, Tenant A)',
        startTsIso: '2025-05-31T23:49:00Z',
        stepMs: 60_000,
        origin: { lat: 25.2048, lon: 55.2708 },
        heading0: 45,
        engineSeconds0: 250_000,
        emitEngine: true,
        programNumber: 1261,
        plan: SHORT_SHIFT,
      },
      {
        imei: D1,
        label: 'D1 / Generator Y (after handover, Tenant B)',
        startTsIso: '2025-06-01T00:01:00Z',
        stepMs: 60_000,
        origin: { lat: 24.47, lon: 54.37 },
        heading0: 200,
        engineSeconds0: 253_000,
        emitEngine: true,
        plan: SHORT_SHIFT,
      },
    ],
  },

  'yard-idle': {
    description:
      'The unassigned FMC920 sitting in Kasper yard. No CAN adapter is fitted.',
    proves: [
      'invariant 7 — an unassigned device falls back to its owner tenant',
      'invariant 9 — position + ignition only, no engine data',
      'invariant 3 — the engine signal is absent, not zero',
    ],
    tracks: [
      {
        imei: D2,
        label: 'D2 / unassigned (Kasper yard)',
        startTsIso: '2025-03-03T05:00:00Z',
        stepMs: 60_000,
        origin: KASPER_YARD,
        heading0: 0,
        engineSeconds0: 0,
        emitEngine: false,
        plan: [
          { phase: 'off', ticks: 6 },
          { phase: 'startup', ticks: 2 },
          { phase: 'idle', ticks: 3 },
          { phase: 'shutdown', ticks: 3 },
        ],
      },
    ],
  },

  'geofence-cross': {
    description:
      'D1 drives out of the Jebel Ali site boundary and back in again.',
    proves: [
      'a position stream that leaves and re-enters a named site',
    ],
    site: SITE_JEBEL_ALI,
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X (leaves and re-enters site)',
        startTsIso: '2025-04-10T05:00:00Z',
        stepMs: 60_000,
        origin: {
          lat: SITE_JEBEL_ALI.lat,
          lon: SITE_JEBEL_ALI.lon,
        },
        heading0: 90,
        engineSeconds0: 120_000,
        emitEngine: true,
        programNumber: 1261,
        plan: [
          { phase: 'work', ticks: 4, opts: { dutyCycle: 4 } },
          { phase: 'travel', ticks: 6, opts: { speedKmh: 50 } },
          { phase: 'idle', ticks: 2 },
          { phase: 'travel', ticks: 6, opts: { speedKmh: 50 } },
          { phase: 'work', ticks: 3, opts: { dutyCycle: 3 } },
        ],
        headingFlipAtTick: 12,
      },
    ],
  },

  'ecu-counted-only': {
    description:
      'D1 on Excavator X where the CAN program exposes only AVL 103.',
    proves: [
      'invariant 5 — tracker-side accumulator is refused as billing evidence',
      'invariant 4 — it is dropped, not relabelled source:ecu',
    ],
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X (only AVL 103 available)',
        startTsIso: '2025-04-20T05:00:00Z',
        stepMs: 60_000,
        origin: { lat: 25.2048, lon: 55.2708 },
        heading0: 60,
        engineSeconds0: 140_000,
        emitEngine: false,
        emitCountedOnly: true,
        programNumber: 1261,
        plan: SHORT_SHIFT,
      },
    ],
  },

  tamper: {
    description:
      'D1 is working normally, then the harness is pulled and external voltage ' +
      'collapses. Ignition becomes unknown rather than false.',
    proves: [
      'invariant 3 — a lost signal is null, never 0/false',
      'the power-cut pattern a tamper/unplug rule fires on',
    ],
    tracks: [
      {
        imei: D1,
        label: 'D1 / Excavator X (unplugged mid-shift)',
        startTsIso: '2025-04-15T06:00:00Z',
        stepMs: 60_000,
        origin: { lat: 25.2048, lon: 55.2708 },
        heading0: 15,
        engineSeconds0: 130_000,
        emitEngine: true,
        programNumber: 1261,
        power: true,
        plan: [
          { phase: 'startup', ticks: 2 },
          { phase: 'work', ticks: 6, opts: { dutyCycle: 3 } },
          {
            phase: 'unplugged',
            ticks: 5,
            opts: { batteryPct: 100, drainPctPerTick: 8 },
          },
        ],
      },
    ],
  },

  'dic-to-reem': {
    description:
      'D2 support vehicle drives from Dubai Internet City to Al Reem Island.',
    proves: [
      'a long multi-leg travel plan with realistic highway speeds',
      'a harsh-braking event is represented in AVL 253/254',
    ],
    tracks: [
      {
        imei: D2,
        label: 'D2 / support vehicle (Dubai Internet City → Al Reem Island)',
        startTsIso: '2025-05-10T05:30:00Z',
        stepMs: 60_000,
        origin: { lat: 25.0940, lon: 55.1568 },
        heading0: 233,
        engineSeconds0: 0,
        emitEngine: false,
        plan: [
          { phase: 'off', ticks: 2 },
          { phase: 'startup', ticks: 2 },
          { phase: 'travel', ticks: 6, opts: { speedKmh: 60 } },
          { phase: 'travel', ticks: 20, opts: { speedKmh: 110 } },
          { phase: 'travel', ticks: 20, opts: { speedKmh: 130 } },
          {
            phase: 'brake',
            ticks: 1,
            opts: { toSpeedKmh: 15, gForce: 0.75 },
          },
          { phase: 'idle', ticks: 2 },
          { phase: 'travel', ticks: 6, opts: { speedKmh: 100 } },
          { phase: 'travel', ticks: 4, opts: { speedKmh: 40 } },
          { phase: 'idle', ticks: 2 },
          { phase: 'shutdown', ticks: 1 },
        ],
      },
    ],
  },
};

export const SCENARIO_NAMES = Object.keys(SCENARIOS);
export const DEFAULT_SCENARIO = 'day-cycle';

// ── Materialisation ──────────────────────────────────────────────────────────

const NOMINAL_SUPPLY_MV = 27_400;
const GNSS_FIX = 1;

function materializeTrack(track, { seed, stepMs, limit }) {
  const rng = makeRng(`${seed}:${track.imei}:${track.startTsIso}`);
  const signals = runPhasePlan(track.plan, rng);
  const step = stepMs ?? track.stepMs ?? 60_000;
  const startTsMs = Date.parse(track.startTsIso);
  const stepSeconds = Math.round(step / 1000);

  const isFmc130 = track.imei === D1;

  const gsmCellId = isFmc130 ? 20_000 + Math.floor(rng() * 5_000) : null;
  const gsmAreaCode = isFmc130 ? 100 + Math.floor(rng() * 50) : null;

  const iccid = isFmc130
    ? 8_997_100_000_000_000n + BigInt(track.imei.slice(-6))
    : null;

  let engineSeconds = track.engineSeconds0 ?? 0;

  // Synthetic fuel state for CAN testing.
  // Raw fuel values are represented in decilitres (0.1 litre).
  const fuelCapacityDeciliters = track.fuelCapacityDeciliters ?? 3000;
  let fuelLevelDeciliters = track.fuelLevelDeciliters0 ?? 2400;
  let fuelConsumedDeciliters = track.fuelConsumedDeciliters0 ?? 0;

  let heading = track.heading0 ?? 0;
  let pos = { ...track.origin };
  let totalOdometerM = track.odometerM0 ?? 0;
  let tripOdometerM = 0;
  let prevPhase = null;

  const records = [];
  const take = limit && limit > 0
    ? Math.min(limit, signals.length)
    : signals.length;

  for (let i = 0; i < take; i++) {
    const s = signals[i];

    if (s.engineRunning) {
      engineSeconds += stepSeconds;
    }

    if (track.headingFlipAtTick != null && i === track.headingFlipAtTick) {
      heading += 180;
    }

    heading = (heading + (s.headingDelta ?? 0) + 360) % 360;

    const posBefore = pos;

    if (s.movement === true && s.speedKmh > 0) {
      pos = advance(pos, {
        speedKmh: s.speedKmh,
        stepMs: step,
        headingDeg: heading,
      });
    }

    if (s.phase === 'startup' && prevPhase !== 'startup') {
      tripOdometerM = 0;
    }

    const deltaM =
      s.movement === true && s.speedKmh > 0
        ? distanceMeters(posBefore, pos)
        : 0;

    tripOdometerM += deltaM;
    totalOdometerM += deltaM;
    prevPhase = s.phase;

    // CAN engine counters.
    const canRead = s.ignition === true;

    const engineIo =
      canRead && track.emitEngine === true
        ? engineSeconds
        : null;

    const engineCountedIo =
      canRead && track.emitCountedOnly === true
        ? engineSeconds
        : null;

    // Fuel and RPM fields require an explicitly configured CAN program.
    // This intentionally excludes Generator Y after the handover.
    const canFuelRead =
      canRead &&
      track.emitEngine === true &&
      track.programNumber != null;

    let fuelConsumedIo = null;
    let fuelLevelIo = null;
    let engineRpmIo = null;
    let fuelLevelPercentIo = null;
    let fuelRateIo = null;

    if (canFuelRead) {
      const fuelRateByPhase = {
        startup: 6,
        idle: 5,
        work: 18,
        travel: 12,
      };

      const rpmByPhase = {
        startup: 700,
        idle: 850,
        work: 1800,
        travel: 1500,
      };

      const engineRunning = s.engineRunning === true;
      const variation = i % 4;

      const fuelRateLitersPerHour = engineRunning
        ? (fuelRateByPhase[s.phase] ?? 5) + variation * 0.5
        : 0;

      const fuelRateDecilitersPerHour = Math.round(
        fuelRateLitersPerHour * 10,
      );

      // Litres/hour × seconds / 3600 = litres consumed.
      // Multiply by 10 to store the result in decilitres.
      const fuelConsumedThisTick =
        (fuelRateLitersPerHour * stepSeconds) / 360;

      fuelConsumedDeciliters += fuelConsumedThisTick;

      fuelLevelDeciliters = Math.max(
        0,
        fuelLevelDeciliters - fuelConsumedThisTick,
      );

      fuelConsumedIo = Math.round(fuelConsumedDeciliters);
      fuelLevelIo = Math.round(fuelLevelDeciliters);

      engineRpmIo = engineRunning
        ? (rpmByPhase[s.phase] ?? 900) + variation * 15
        : 0;

      fuelLevelPercentIo = Math.max(
        0,
        Math.min(
          100,
          Math.round(
            (fuelLevelDeciliters / fuelCapacityDeciliters) * 100,
          ),
        ),
      );

      fuelRateIo = fuelRateDecilitersPerHour;
    }

    // Power/tamper IO.
    const wantPower =
      track.power === true || s.externalVoltageMv != null;

    const externalVoltageMv = !wantPower
      ? null
      : s.externalVoltageMv != null
        ? s.externalVoltageMv
        : s.engineRunning
          ? NOMINAL_SUPPLY_MV
          : 24_600;

    const batteryPct = !wantPower
      ? null
      : (s.batteryPct ?? 100);

    const batteryVoltageMv = !wantPower
      ? null
      : 3300 + (batteryPct / 100) * 900;

    const batteryCurrentMa = !wantPower
      ? null
      : externalVoltageMv > 0
        ? 60 + Math.round(rng() * 40)
        : 90 + Math.round(rng() * 60);

    const harshEventTypeId = s.harshEventType
      ? GREEN_DRIVING_TYPE_ID[s.harshEventType]
      : null;

    const gnssStatus = s.ignition == null ? null : GNSS_FIX;
    const hasFix = gnssStatus === GNSS_FIX;

    const jitterMg = () =>
      Math.round((rng() - 0.5) * (s.movement ? 120 : 40));

    let axisX = jitterMg();
    let axisY = jitterMg();
    const axisZ = 980 + jitterMg();

    if (harshEventTypeId === GREEN_DRIVING_TYPE_ID.brake) {
      axisX -= Math.round((s.harshEventValue ?? 0) * 10);
    } else if (harshEventTypeId === GREEN_DRIVING_TYPE_ID.accel) {
      axisX += Math.round((s.harshEventValue ?? 0) * 10);
    } else if (harshEventTypeId === GREEN_DRIVING_TYPE_ID.corner) {
      axisY += Math.round((s.harshEventValue ?? 0) * 10);
    }

    records.push({
      timestampMs: startTsMs + i * step,

      priority:
        s.unplugEvent || harshEventTypeId != null
          ? 1
          : 0,

      gps: {
        lat: pos.lat,
        lon: pos.lon,
        altitude: 10,
        angle: Math.round(heading),
        satellites: s.ignition == null ? 0 : 9,
        speed: Math.max(0, Math.round(s.speedKmh ?? 0)),
      },

      eventIoId: s.unplugEvent
        ? IO.UNPLUG_DETECTED
        : harshEventTypeId != null
          ? IO.GREEN_DRIVING_TYPE
          : IO.IGNITION,

      io: buildIo({
        ignition: s.ignition,
        movement: s.movement,
        engineSeconds: engineIo,
        engineCountedSeconds: engineCountedIo,

        // New CAN fuel and RPM fields.
        fuelConsumedDeciliters: fuelConsumedIo,
        fuelLevelDeciliters: fuelLevelIo,
        engineRpm: engineRpmIo,
        fuelLevelPercent: fuelLevelPercentIo,
        fuelRateDecilitersPerHour: fuelRateIo,

        programNumber: canRead
          ? (track.programNumber ?? null)
          : null,

        gnssStatus,
        externalVoltageMv,
        batteryPct,
        harshEventTypeId,
        harshEventValue: s.harshEventValue,
        unplug: s.unplugEvent ? true : null,

        dataMode: isFmc130 ? 0 : undefined,
        gsmSignal: isFmc130
          ? 3 + Math.round(rng() * 2)
          : undefined,

        pdopRaw:
          isFmc130 && hasFix
            ? 10 + Math.round(rng() * 10)
            : undefined,

        hdopRaw:
          isFmc130 && hasFix
            ? 8 + Math.round(rng() * 7)
            : undefined,

        speedKmh: isFmc130
          ? Math.max(0, Math.round(s.speedKmh ?? 0))
          : undefined,

        gsmCellId: isFmc130 ? gsmCellId : undefined,
        gsmAreaCode: isFmc130 ? gsmAreaCode : undefined,
        gsmOperator: isFmc130 ? 42_402 : undefined,

        batteryVoltageMv,
        batteryCurrentMa,

        tripOdometerM: isFmc130 ? tripOdometerM : undefined,
        totalOdometerM: isFmc130 ? totalOdometerM : undefined,

        digitalInput1: isFmc130
          ? (s.ignition == null ? null : s.ignition ? 1 : 0)
          : undefined,

        digitalInput2: isFmc130 ? 0 : undefined,
        analogInput1Mv: isFmc130 ? 0 : undefined,
        digitalOutput1: isFmc130 ? 0 : undefined,

        axisX: isFmc130 ? axisX : undefined,
        axisY: isFmc130 ? axisY : undefined,
        axisZ: isFmc130 ? axisZ : undefined,

        iccid: isFmc130 ? iccid : undefined,
      }),

      _phase: s.phase,
    });
  }

  return {
    imei: track.imei,
    label: track.label,
    records,
  };
}

export function buildScenario(name = DEFAULT_SCENARIO, opts = {}) {
  const def = SCENARIOS[name];

  if (!def) {
    throw new Error(
      `unknown scenario "${name}" — known scenarios: ${SCENARIO_NAMES.join(', ')}`,
    );
  }

  const seed = opts.seed ?? name;

  return {
    name,
    description: def.description,
    proves: def.proves ?? [],
    site: def.site,

    tracks: def.tracks.map((t) =>
      materializeTrack(t, {
        seed,
        stepMs: opts.stepMs,
        limit: opts.records,
      }),
    ),
  };
}

export function scenarioRecords(built) {
  return built.tracks
    .flatMap((t) =>
      t.records.map((r) => ({
        imei: t.imei,
        ...r,
      })),
    )
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

/**
 * Select all records for `imei` across every matching track in a built scenario,
 * sorted chronologically. Falls back to the first track if no track matches `imei`.
 */
export function selectRecordsForImei(built, imei) {
  const matching = built.tracks.filter((t) => t.imei === imei);
  const selected = matching.length > 0 ? matching : [built.tracks[0]];
  const records = selected
    .flatMap((t) => t.records)
    .sort((a, b) => a.timestampMs - b.timestampMs);
  return {
    records,
    matched: matching.length > 0,
    replayedFrom: matching.length > 0 ? null : built.tracks[0].imei,
  };
}

/**
 * Shift a chronological record array so the first record starts at `startMs`
 * while preserving the exact relative intervals between records.
 */
export function shiftRecordsToLiveTime(records, startMs = Date.now()) {
  if (!records.length) return [];
  const originalStartMs = records[0].timestampMs;
  return records.map((rec) => ({
    ...rec,
    timestampMs: startMs + (rec.timestampMs - originalStartMs),
  }));
}

export { distanceMeters, PHASES };
