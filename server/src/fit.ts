// FIT parsing, read-only device/source inspection and plausibility checks.
// Device messages and source strings are never rewritten. CRC maintenance
// follows the coverage convention detected in the input file.

export type CheckStatus = "pass" | "warn" | "fail";
export type Verdict = "pass" | "warn" | "fail";

export interface CheckItem {
  id: string;
  title: string;
  status: CheckStatus;
  evidence: string;
  details: string[];
  // Only the true problems (healthy statistics stay in details/evidence).
  problems: string[];
  // Report-only notices on a passing check. They are displayed visibly,
  // but never move the verdict, gate delivery, or create a repair item.
  notices?: string[];
  // True when this check alone should hold the record for user confirmation.
  gate: boolean;
}

export interface RepairPlanItem {
  id: string;
  title: string;
  count: number;
  fixable: boolean;
  description: string;
  // Meter-precise problem segments, e.g. "第 99.463–99.512 km：记录坡度
  // 平均 8.2% → 修正为推算 2.1%（共 50 米）".
  meterSegments: string[];
  // high: safe to one-tap repair; medium: plausible but the user must opt
  // in (default unchecked); low: annotate only, never auto-repair.
  confidence: "high" | "medium" | "low";
  defaultSelected: boolean;
}

export interface ReportMetrics {
  problemMeters: number | null;
  over5Meters: number | null;
  uphillZeroPowerMeters: number | null;
  hrJumpCount: number;
  pauseNonZeroCount: number;
  startJumpCount: number;
}

export interface PerKmStat {
  km: number; // 0-based kilometre index
  avgGrade: number | null;
  maxGrade: number | null;
  minGrade: number | null;
  ascentM: number;
  descentM: number;
  problemMeters: number;
  over5Meters: number;
  avgSpeedKmh: number | null;
}

export interface MeterSummary {
  totalMeters: number;
  checkedMeters: number;
  meanAbsDiff: number | null;
  over5Meters: number;
  over10Meters: number;
  over5Pct: number;
  over10Pct: number;
  worstDiff: number | null;
  worstAtKm: number | null;
  jumpMeters: number;
  uphillZeroPowerMeters: number;
  steepFastMeters: number;
  pauseMeters: number;
  driftSegments: { startKm: number; endKm: number; driftM: number }[];
  smoothingNote: string;
  perKm: PerKmStat[];
}

export interface MeterRow {
  meter: number; // absolute distance in metres from activity start
  altitude: number | null;
  recordedGrade: number | null;
  derivedGrade: number | null;
  diff: number | null;
  speedKmh: number | null;
  power: number | null;
  hr: number | null;
  cadence: number | null;
  problems: string[]; // grade-mismatch | grade-jump | uphill-zero-power | steep-fast
}

export interface AppliedRepair {
  id: string;
  title: string;
  count: number;
  description: string;
}

export interface SimChange {
  where: string;
  before: string;
  after: string;
}

export interface FitSummary {
  startTimeUtc: string | null;
  startTimeBeijing: string | null;
  localOffsetNote: string | null;
  // Activity end instant (session/activity end timestamp, else
  // start + total_elapsed_time, else last record). Drives the
  // scheduled-upload rule: future end -> cron at the Beijing-time
  // expression of this instant; past end -> upload immediately.
  endTimeUtc: string | null;
  endTimeBeijing: string | null;
  // End instant rendered in the track's local timezone. Starts as the
  // activity.local_timestamp offset rendering; the async finalize step
  // upgrades it to the IANA timezone resolved from the GPS track.
  endTimeLocal: string | null;
  endTimezone: string | null;
  endTimezoneSource: string | null;
  endTimeSource: string | null;
  distanceKm: number | null;
  timerSec: number | null;
  elapsedSec: number | null;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  ascentM: number | null;
  descentM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgPower: number | null;
  maxPower: number | null;
  avgCadence: number | null;
  recordCount: number;
  lapCount: number;
  sportName: string | null;
  deviceNameBefore: string | null;
  deviceNameAfter: string | null;
  garminProduct: number | null;
  manufacturer: number | null;
}

// Second-opinion validation with Garmin's official FIT JavaScript SDK
// (@garmin/fitsdk), run on the corrected bytes in actions.ts. The SDK only
// decodes; the corrected file is never re-encoded with it (re-encoding would
// drop unknown/developer fields the surgical byte fix preserves).
export interface SdkCheck {
  status: "pass" | "warn" | "fail" | "unavailable";
  sdkVersion: string;
  profileVersion: string | null;
  isFit: boolean | null;
  integrityOk: boolean | null;
  decodeErrorCount: number;
  decodeErrors: string[];
  // Cross-checks against this space's own parser, one line each.
  comparisons: string[];
  mismatches: string[];
  checkedAt: string;
  // True when this was a read-only backfill for a historical record
  // (detail view); it never changed that record's queue status.
  readOnlyBackfill: boolean;
}

// Hard gate for the user's GPS rule: correction/repair may change speed,
// power, HR, cadence, grade, distance and summaries, but the map data
// (record position_lat/position_long, altitude/enhanced_altitude, and the
// start/end/bounding-box coordinates on lap/session/course_point) must be
// byte-for-byte identical before and after. Compared point by point on the
// raw field bytes, never on rounded degrees.
export interface GpsIntegrityCheck {
  status: "pass" | "fail" | "unavailable";
  gpsPointCountBefore: number;
  gpsPointCountAfter: number;
  recordCountBefore: number;
  recordCountAfter: number;
  altitudePointCountBefore: number;
  altitudePointCountAfter: number;
  protectedFieldCountBefore: number;
  protectedFieldCountAfter: number;
  mismatchCount: number;
  maxCoordinateDeviationSemicircles: number;
  maxAltitudeDeviationRaw: number;
  beforeHash: string;
  afterHash: string;
  firstMismatch: string | null;
  evidence: string;
}

// Weather (weather_conditions, mesg 128) state for the report. "existing":
// the file already carried weather and it was left byte-for-byte alone.
// "added": the space fetched Open-Meteo weather for the track's GPS
// positions + activity times and wrote standard weather_conditions
// messages into the corrected file. "not_added": no weather could be
// added (no GPS track, API failure, date out of range, or the written
// file failed re-validation and was discarded) — reason says why, the
// record is never blocked from the upload queue for this alone, and
// nothing is faked. Null on reports stored before this rule existed.
export interface WeatherEntryInfo {
  timeUtc: string; // ISO 8601 UTC
  temperatureC: number | null;
  feelsLikeC: number | null;
  conditionLabel: string | null;
  windSpeedKmh: number | null;
  windDirectionDeg: number | null;
  humidityPct: number | null;
  precipProbPct: number | null;
  precipitationMm: number | null;
}

export interface WeatherInfo {
  status: "existing" | "added" | "not_added";
  count: number;
  // Sampling points taken from the track (added/not_added only).
  sampledCount: number | null;
  startTimeUtc: string | null;
  endTimeUtc: string | null;
  tempMinC: number | null;
  tempMaxC: number | null;
  conditions: string[];
  // e.g. "Open-Meteo 历史实况（ERA5 archive API）"; null for existing.
  source: string | null;
  isForecast: boolean;
  reason: string | null;
  entries: WeatherEntryInfo[];
}

export interface FitReport {
  parseError: string | null;
  sdkCheck: SdkCheck | null;
  gpsCheck: GpsIntegrityCheck | null;
  weather: WeatherInfo | null;
  summary: FitSummary;
  checks: CheckItem[];
  simChanges: SimChange[];
  simScanBefore: number;
  simScanAfter: number;
  rawScanAfter: number;
  hasSimFields: boolean;
  verdict: Verdict;
  verdictReasons: string[];
  slopeGate: boolean;
  slopeIssues: string[];
  repairPlan: RepairPlanItem[];
  // Repair-plan / slope-gate logic version. v2 (2026-12-12): the slope
  // gate excludes true-coasting zero-power points (same classification
  // as the repair plan), and annotate-only power items gain a medium
  // opt-in interpolation item. v3 (2026-12-12, Spain sample misses):
  // no-grade files keep going on altitude-derived grade, plus altitude
  // cliff (100 m sustained grade), ascent cross-check, Estimated/GPX
  // provenance-trace scan, and synthetic-data feature hints. v4
  // (2026-12-12, v2 sample misses): batch unnamed generic course_point
  // provenance, stationary-segment/timer-event reconciliation, and
  // stationary heart-rate recovery rate. v5 (2026-12-12, Calpe sample):
  // start heart-rate rise, cadence/power one-second switch transitions,
  // repeated stop/start speed templates, plus report-only constant
  // altitude and 14-15% critical-grade notices. Stored
  // reports from an older version are refreshed read-only on display
  // (status/schedule untouched) so stock records immediately show the
  // new checks without a re-upload.
  repairPlanVersion: number;
  meterSummary: MeterSummary | null;
  metrics: ReportMetrics;
}

export const REPAIR_PLAN_VERSION = 5;

// ---------------------------------------------------------------- CRC-16

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001,
  0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

export function fitCrc(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i] ?? 0;
    crc = (CRC_TABLE[(crc ^ byte) & 0x0f] ?? 0) ^ (crc >> 4);
    crc = (CRC_TABLE[(crc ^ (byte >> 4)) & 0x0f] ?? 0) ^ (crc >> 4);
  }
  return crc & 0xffff;
}

// ---------------------------------------------------------------- parser

interface FieldDef {
  num: number;
  size: number;
  baseType: number;
}

interface MessageDef {
  globalNum: number;
  bigEndian: boolean;
  fields: FieldDef[];
  devFieldSizes: number[];
  totalSize: number;
}

export interface FieldValue {
  num: number;
  offset: number;
  size: number;
  baseType: number;
  value: number | string | null;
}

export interface FitMessage {
  globalNum: number;
  bigEndian: boolean;
  fields: FieldValue[];
  timestamp: number | null; // FIT epoch seconds
  // Byte offset of this message's header byte, and its local message
  // type. Weather insertion splices new messages in at these offsets.
  offset: number;
  localType: number;
}

export interface ParsedFit {
  headerSize: number;
  dataSize: number;
  messages: FitMessage[];
  // Local message types the file defines anywhere; weather insertion
  // picks one outside this set so its definition can never clobber a
  // definition the original messages still rely on.
  usedLocalTypes: number[];
  headerCrcOk: boolean | null; // null = no header CRC present
  fileCrcOk: boolean;
  crcCoversHeader: boolean; // convention detected from the original file
  trailingBytes: number;
}

const BASE_TYPE_SIZE: Record<number, number> = {
  0: 1, 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 1, 8: 4, 9: 8, 10: 1,
  11: 2, 12: 4, 13: 1, 14: 8, 15: 8, 16: 8,
};

const BASE_TYPE_INVALID: Record<number, number> = {
  0: 0xff, 1: 0x7f, 2: 0xff, 3: 0x7fff, 4: 0xffff, 5: 0x7fffffff,
  6: 0xffffffff, 10: 0, 11: 0, 12: 0, 13: 0xff, 16: 0,
};

function readUint(
  bytes: Uint8Array,
  offset: number,
  size: number,
  bigEndian: boolean,
): number {
  let v = 0;
  if (bigEndian) {
    for (let i = 0; i < size; i++) v = v * 256 + (bytes[offset + i] ?? 0);
  } else {
    for (let i = size - 1; i >= 0; i--) v = v * 256 + (bytes[offset + i] ?? 0);
  }
  return v;
}

function decodeField(
  bytes: Uint8Array,
  offset: number,
  def: FieldDef,
  bigEndian: boolean,
): number | string | null {
  const type = def.baseType & 0x1f;
  if (type === 7) {
    // string: bytes up to first NUL
    let end = offset;
    const limit = offset + def.size;
    while (end < limit && (bytes[end] ?? 0) !== 0) end++;
    const slice = bytes.subarray(offset, end);
    return new TextDecoder("utf-8", { fatal: false }).decode(slice);
  }
  const unit = BASE_TYPE_SIZE[type] ?? 1;
  if (def.size < unit) return null;
  // Arrays: take the first element (all fields we read are scalar).
  let raw = readUint(bytes, offset, unit, bigEndian);
  const invalid = BASE_TYPE_INVALID[type];
  if (invalid !== undefined && raw === invalid) return null;
  // Signed types
  if (type === 1 && raw >= 0x80) raw -= 0x100;
  if (type === 3 && raw >= 0x8000) raw -= 0x10000;
  if (type === 5 && raw >= 0x80000000) raw -= 0x100000000;
  if (type === 8 || type === 9) {
    const buf = new DataView(bytes.buffer, bytes.byteOffset + offset, unit);
    const f = type === 8 ? buf.getFloat32(0, !bigEndian) : buf.getFloat64(0, !bigEndian);
    return Number.isFinite(f) ? f : null;
  }
  return raw;
}

export function parseFit(bytes: Uint8Array): ParsedFit {
  if (bytes.length < 14) throw new Error("文件太小，不是有效的 FIT 文件");
  const headerSize = bytes[0] ?? 0;
  if (headerSize !== 12 && headerSize !== 14) {
    throw new Error(`FIT 头长度异常（${headerSize}），不是有效的 FIT 文件`);
  }
  const magic = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
  if (magic !== ".FIT") throw new Error("文件头缺少 .FIT 标记，不是 FIT 文件");
  const dataSize = readUint(bytes, 4, 4, false);
  const dataEnd = headerSize + dataSize;
  if (dataEnd + 2 > bytes.length) {
    throw new Error("文件被截断：数据段长度超过文件实际大小");
  }

  // Header CRC (14-byte header only; 0x0000 means absent)
  let headerCrcOk: boolean | null = null;
  if (headerSize === 14) {
    const stored = readUint(bytes, 12, 2, false);
    if (stored !== 0) headerCrcOk = fitCrc(bytes, 0, 12) === stored;
  }
  // File CRC: detect coverage convention from the original file.
  const storedFileCrc = readUint(bytes, dataEnd, 2, false);
  const crcDataOnly = fitCrc(bytes, headerSize, dataEnd);
  const crcWithHeader = fitCrc(bytes, 0, dataEnd);
  let fileCrcOk = false;
  let crcCoversHeader = headerSize === 12 || headerCrcOk === null;
  if (crcDataOnly === storedFileCrc && crcWithHeader !== storedFileCrc) {
    fileCrcOk = true;
    crcCoversHeader = false;
  } else if (crcWithHeader === storedFileCrc) {
    fileCrcOk = true;
    crcCoversHeader = true;
  }

  const defs = new Map<number, MessageDef>();
  const messages: FitMessage[] = [];
  const usedLocalTypes = new Set<number>();
  let pos = headerSize;
  let lastTimestamp: number | null = null;

  while (pos < dataEnd) {
    const headerOffset = pos;
    const header = bytes[pos] ?? 0;
    pos++;
    if (header & 0x80) {
      // Compressed timestamp data record
      const localType = (header >> 5) & 0x03;
      const timeOffset = header & 0x1f;
      const def = defs.get(localType);
      if (!def) throw new Error(`记录引用了未定义的消息类型 ${localType}`);
      if (pos + def.totalSize > dataEnd) throw new Error("数据记录超出文件范围");
      let ts: number | null = null;
      if (lastTimestamp !== null) {
        ts = (lastTimestamp & ~0x1f) | timeOffset;
        if (ts < lastTimestamp) ts += 32;
        lastTimestamp = ts;
      }
      const msg = readDataMessage(bytes, pos, def, headerOffset, localType);
      if (msg.timestamp === null) msg.timestamp = ts;
      else lastTimestamp = msg.timestamp;
      messages.push(msg);
      pos += def.totalSize;
    } else if (header & 0x40) {
      // Definition record
      const localType = header & 0x0f;
      const hasDev = (header & 0x20) !== 0;
      if (pos + 5 > dataEnd) throw new Error("定义记录被截断");
      const bigEndian = (bytes[pos + 1] ?? 0) === 1;
      const globalNum = readUint(bytes, pos + 2, 2, bigEndian);
      const numFields = bytes[pos + 4] ?? 0;
      pos += 5;
      const fields: FieldDef[] = [];
      let totalSize = 0;
      for (let i = 0; i < numFields; i++) {
        if (pos + 3 > dataEnd) throw new Error("定义记录字段被截断");
        const f: FieldDef = {
          num: bytes[pos] ?? 0,
          size: bytes[pos + 1] ?? 0,
          baseType: bytes[pos + 2] ?? 0,
        };
        fields.push(f);
        totalSize += f.size;
        pos += 3;
      }
      const devFieldSizes: number[] = [];
      if (hasDev) {
        const numDev = bytes[pos] ?? 0;
        pos++;
        for (let i = 0; i < numDev; i++) {
          if (pos + 3 > dataEnd) throw new Error("开发者字段定义被截断");
          const size = bytes[pos + 1] ?? 0;
          devFieldSizes.push(size);
          totalSize += size;
          pos += 3;
        }
      }
      defs.set(localType, { globalNum, bigEndian, fields, devFieldSizes, totalSize });
      usedLocalTypes.add(localType);
    } else {
      // Normal data record
      const localType = header & 0x0f;
      const def = defs.get(localType);
      if (!def) throw new Error(`记录引用了未定义的消息类型 ${localType}`);
      if (pos + def.totalSize > dataEnd) throw new Error("数据记录超出文件范围");
      const msg = readDataMessage(bytes, pos, def, headerOffset, localType);
      if (msg.timestamp !== null) lastTimestamp = msg.timestamp;
      messages.push(msg);
      pos += def.totalSize;
    }
  }

  return {
    headerSize,
    dataSize,
    messages,
    usedLocalTypes: [...usedLocalTypes].sort((a, b) => a - b),
    headerCrcOk,
    fileCrcOk,
    crcCoversHeader,
    trailingBytes: bytes.length - (dataEnd + 2),
  };
}

function readDataMessage(
  bytes: Uint8Array,
  start: number,
  def: MessageDef,
  headerOffset: number,
  localType: number,
): FitMessage {
  const fields: FieldValue[] = [];
  let pos = start;
  let timestamp: number | null = null;
  for (const f of def.fields) {
    const value = decodeField(bytes, pos, f, def.bigEndian);
    fields.push({ num: f.num, offset: pos, size: f.size, baseType: f.baseType, value });
    if (f.num === 253 && typeof value === "number") timestamp = value;
    pos += f.size;
  }
  return {
    globalNum: def.globalNum,
    bigEndian: def.bigEndian,
    fields,
    timestamp,
    offset: headerOffset,
    localType,
  };
}

function fieldNum(msg: FitMessage, num: number): number | null {
  const f = msg.fields.find((x) => x.num === num);
  return f && typeof f.value === "number" ? f.value : null;
}

function fieldStr(msg: FitMessage, num: number): string | null {
  const f = msg.fields.find((x) => x.num === num);
  return f && typeof f.value === "string" ? f.value : null;
}

// ------------------------------------------------- GPS/map-data hard gate
//
// The user rule is absolute: repairing unrealistic speed/power/HR/cadence/
// grade data must never modify the GPS/GPX map data. Two layers enforce it:
// (1) writeFieldValue refuses every protected map field below, and string
// cleaning never touches record/course_point messages; (2) after every
// correction/repair the protected raw field bytes are compared point by
// point against the pre-change file (compareGpsIntegrity), and any
// mismatch fails the verdict and holds the record out of the upload queue.
const PROTECTED_MAP_FIELDS: Record<number, ReadonlySet<number>> = {
  // session: start_position_lat/long, nec_lat/long, swc_lat/long,
  // total_ascent/descent (altitude-derived summaries)
  18: new Set([3, 4, 22, 23, 29, 30, 31, 32]),
  // lap: start/end_position_lat/long, total_ascent/descent
  19: new Set([3, 4, 5, 6, 42, 43]),
  // record: position_lat/long, altitude, gps_accuracy, enhanced_altitude
  20: new Set([0, 1, 2, 31, 78]),
  // course_point: position_lat/long, altitude
  32: new Set([2, 3, 4]),
};

function isProtectedMapField(globalNum: number, fieldNumValue: number): boolean {
  return PROTECTED_MAP_FIELDS[globalNum]?.has(fieldNumValue) ?? false;
}

interface ProtectedEntry {
  globalNum: number;
  fieldNum: number;
  rawHex: string;
  value: number | null;
  recordIndex: number | null;
}

interface ProtectedSnapshot {
  entries: ProtectedEntry[];
  gpsPointCount: number;
  altitudePointCount: number;
  recordCount: number;
  hash: string;
}

function fnv1a64Hex(bytes: Uint8Array): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function protectedSnapshot(bytes: Uint8Array): ProtectedSnapshot {
  const parsed = parseFit(bytes);
  const entries: ProtectedEntry[] = [];
  let gpsPointCount = 0;
  let altitudePointCount = 0;
  let recordCount = 0;
  const canonical: number[] = [];
  for (const msg of parsed.messages) {
    const isRecord = msg.globalNum === 20;
    const recordIndex = isRecord ? recordCount : null;
    if (isRecord) {
      recordCount++;
      const latRaw = fieldNum(msg, 0);
      const lonRaw = fieldNum(msg, 1);
      if (latRaw !== null && lonRaw !== null) {
        const lat = (latRaw * 180) / 2 ** 31;
        const lon = (lonRaw * 180) / 2 ** 31;
        if (
          Math.abs(lat) <= 90 &&
          Math.abs(lon) <= 180 &&
          !(lat === 0 && lon === 0)
        ) {
          gpsPointCount++;
        }
      }
      if (fieldNum(msg, 78) !== null || fieldNum(msg, 2) !== null) {
        altitudePointCount++;
      }
    }
    for (const f of msg.fields) {
      if (!isProtectedMapField(msg.globalNum, f.num)) continue;
      const raw = bytes.subarray(f.offset, f.offset + f.size);
      entries.push({
        globalNum: msg.globalNum,
        fieldNum: f.num,
        rawHex: Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join(""),
        value: typeof f.value === "number" ? f.value : null,
        recordIndex,
      });
      canonical.push(msg.globalNum & 0xff, (msg.globalNum >> 8) & 0xff, f.num, f.size);
      for (const b of raw) canonical.push(b);
    }
  }
  return {
    entries,
    gpsPointCount,
    altitudePointCount,
    recordCount,
    hash: fnv1a64Hex(new Uint8Array(canonical)),
  };
}

export function compareGpsIntegrity(
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
): GpsIntegrityCheck {
  let before: ProtectedSnapshot | null = null;
  let after: ProtectedSnapshot | null = null;
  let beforeError: string | null = null;
  let afterError: string | null = null;
  try {
    before = protectedSnapshot(beforeBytes);
  } catch (e) {
    beforeError = e instanceof Error ? e.message : String(e);
  }
  try {
    after = protectedSnapshot(afterBytes);
  } catch (e) {
    afterError = e instanceof Error ? e.message : String(e);
  }
  if (!before || !after) {
    const status = before && !after ? "fail" : "unavailable";
    const evidence =
      status === "fail"
        ? `GPS 轨迹硬校验不通过：修正/修复后的文件无法解析（${afterError}），无法证明轨迹未被改动，已停在待确认、绝不进上传队列。`
        : `GPS 轨迹硬校验未完成：原文件无法解析（${beforeError}），没有可比对的原始轨迹；这不算通过。`;
    return {
      status,
      gpsPointCountBefore: before?.gpsPointCount ?? 0,
      gpsPointCountAfter: after?.gpsPointCount ?? 0,
      recordCountBefore: before?.recordCount ?? 0,
      recordCountAfter: after?.recordCount ?? 0,
      altitudePointCountBefore: before?.altitudePointCount ?? 0,
      altitudePointCountAfter: after?.altitudePointCount ?? 0,
      protectedFieldCountBefore: before?.entries.length ?? 0,
      protectedFieldCountAfter: after?.entries.length ?? 0,
      mismatchCount: status === "fail" ? 1 : 0,
      maxCoordinateDeviationSemicircles: 0,
      maxAltitudeDeviationRaw: 0,
      beforeHash: before?.hash ?? "",
      afterHash: after?.hash ?? "",
      firstMismatch: evidence,
      evidence,
    };
  }

  let mismatchCount = 0;
  let maxCoordinateDeviationSemicircles = 0;
  let maxAltitudeDeviationRaw = 0;
  let firstMismatch: string | null = null;
  const total = Math.max(before.entries.length, after.entries.length);
  for (let i = 0; i < total; i++) {
    const a = before.entries[i];
    const b = after.entries[i];
    const same =
      a !== undefined &&
      b !== undefined &&
      a.globalNum === b.globalNum &&
      a.fieldNum === b.fieldNum &&
      a.rawHex === b.rawHex;
    if (same) continue;
    mismatchCount++;
    if (a && b && a.value !== null && b.value !== null) {
      const deviation = Math.abs(b.value - a.value);
      const isCoordinate =
        (a.globalNum === 20 && (a.fieldNum === 0 || a.fieldNum === 1)) ||
        (a.globalNum === 18 && [3, 4, 29, 30, 31, 32].includes(a.fieldNum)) ||
        (a.globalNum === 19 && [3, 4, 5, 6].includes(a.fieldNum)) ||
        (a.globalNum === 32 && (a.fieldNum === 2 || a.fieldNum === 3));
      if (isCoordinate) {
        maxCoordinateDeviationSemicircles = Math.max(
          maxCoordinateDeviationSemicircles,
          deviation,
        );
      } else {
        maxAltitudeDeviationRaw = Math.max(maxAltitudeDeviationRaw, deviation);
      }
    }
    if (firstMismatch === null) {
      const where = a
        ? a.recordIndex !== null
          ? `第 ${a.recordIndex + 1} 个 record 点`
          : `message ${a.globalNum}`
        : "新增字段";
      firstMismatch =
        `${where} field ${a?.fieldNum ?? b?.fieldNum ?? "?"}：` +
        `原值 ${a ? `${a.value ?? "空"}（raw ${a.rawHex}）` : "无"} → ` +
        `新值 ${b ? `${b.value ?? "空"}（raw ${b.rawHex}）` : "无"}`;
    }
  }
  if (before.recordCount !== after.recordCount && firstMismatch === null) {
    firstMismatch = `record 点数 ${before.recordCount} → ${after.recordCount}`;
  }
  const failed =
    mismatchCount > 0 ||
    before.recordCount !== after.recordCount ||
    before.gpsPointCount !== after.gpsPointCount ||
    before.altitudePointCount !== after.altitudePointCount;
  const evidence = failed
    ? `GPS 轨迹硬校验不通过：原文件 ${before.gpsPointCount} 个 GPS 点、修正/修复后 ${after.gpsPointCount} 个，` +
      `受保护地图字段 ${before.entries.length} → ${after.entries.length} 个，不一致 ${mismatchCount} 处` +
      `${firstMismatch ? `（首处：${firstMismatch}）` : ""}，坐标最大偏差 ${maxCoordinateDeviationSemicircles} semicircles。` +
      `已停在待确认、绝不进上传队列。`
    : before.gpsPointCount > 0
      ? `GPS 轨迹未修改：${before.gpsPointCount} 点逐点一致（position_lat/position_long 原始字节全同，最大偏差 0 semicircles）；` +
        `海拔 ${before.altitudePointCount} 点逐点一致；受保护地图字段共 ${before.entries.length} 个，序列哈希 ${before.hash}。`
      : `GPS 轨迹未修改：这条记录没有有效 GPS 坐标（0 点），海拔 ${before.altitudePointCount} 点逐点一致；` +
        `受保护地图字段共 ${before.entries.length} 个，序列哈希 ${before.hash}。`;
  return {
    status: failed ? "fail" : "pass",
    gpsPointCountBefore: before.gpsPointCount,
    gpsPointCountAfter: after.gpsPointCount,
    recordCountBefore: before.recordCount,
    recordCountAfter: after.recordCount,
    altitudePointCountBefore: before.altitudePointCount,
    altitudePointCountAfter: after.altitudePointCount,
    protectedFieldCountBefore: before.entries.length,
    protectedFieldCountAfter: after.entries.length,
    mismatchCount,
    maxCoordinateDeviationSemicircles,
    maxAltitudeDeviationRaw,
    beforeHash: before.hash,
    afterHash: after.hash,
    firstMismatch,
    evidence,
  };
}

// Merge the GPS hard gate into a report: replaces any previous GPS check
// item, fails the verdict on any mismatch (which holds the record in
// pending_confirm via the existing status logic), and never lets an
// "unavailable" comparison masquerade as a pass.
export function withGpsIntegrityCheck(
  report: FitReport,
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
): FitReport {
  const gps = compareGpsIntegrity(beforeBytes, afterBytes);
  const status =
    gps.status === "pass"
      ? ("pass" as const)
      : gps.status === "fail"
        ? ("fail" as const)
        : ("warn" as const);
  const checks = [
    ...report.checks.filter((c) => c.id !== "gps-integrity"),
    {
      id: "gps-integrity",
      title: "GPS 轨迹未修改（硬校验）",
      status,
      evidence: gps.evidence,
      details: [
        `比对范围：record position_lat/position_long、altitude/enhanced_altitude/gps_accuracy，session/lap 起终点与边界坐标、爬升/下降汇总，course_point 坐标/海拔；全部按原始字节逐点比对，不看四舍五入后的经纬度。`,
        `GPS 点 ${gps.gpsPointCountBefore} → ${gps.gpsPointCountAfter}；record ${gps.recordCountBefore} → ${gps.recordCountAfter}；海拔点 ${gps.altitudePointCountBefore} → ${gps.altitudePointCountAfter}；受保护字段 ${gps.protectedFieldCountBefore} → ${gps.protectedFieldCountAfter}。`,
        `序列哈希（FNV-1a 64）：原 ${gps.beforeHash || "—"} / 后 ${gps.afterHash || "—"}；坐标最大偏差 ${gps.maxCoordinateDeviationSemicircles} semicircles，海拔原始值最大偏差 ${gps.maxAltitudeDeviationRaw}。`,
      ],
      problems: gps.status === "pass" ? [] : [gps.evidence],
      gate: gps.status === "fail",
    },
  ];
  const verdict =
    gps.status === "fail"
      ? ("fail" as const)
      : gps.status === "unavailable" && report.verdict === "pass"
        ? ("warn" as const)
        : report.verdict;
  const verdictReasons = checks
    .filter((c) => c.status !== "pass")
    .map(
      (c) =>
        `${c.title}${c.status === "fail" ? "不通过" : "警告"}：${c.problems.length > 0 ? c.problems.join("；") : c.evidence}`,
    );
  return { ...report, gpsCheck: gps, checks, verdict, verdictReasons };
}


// ------------------------------------------------------------- weather
//
// User rule (2026-12-11): if the FIT file has no weather data, fetch the
// local weather for the track's GPS positions + activity times (Open-Meteo,
// fetching lives in weather.ts) and write it in as standard
// weather_conditions messages (mesg 128). Existing weather is never
// overwritten. Field numbers/types/scales per the official FIT profile
// (@garmin/fitsdk profile.js, mesg 128):
//   253 timestamp uint32 (dateTime)   0 weather_report enum
//     (0 current, 1 hourly_forecast)  1 temperature sint8 °C
//   2 condition enum (weatherStatus)  3 wind_direction uint16 degrees
//   4 wind_speed uint16 scale 1000 m/s
//   5 precipitation_probability uint8 (0-100)
//   6 temperature_feels_like sint8 °C 7 relative_humidity uint8 %
// Missing values are written as the base type's invalid value, never
// invented. GPS/map fields are untouched (insertion only splices whole
// new messages between existing bytes) and the GPS hard gate re-compares
// afterwards as usual.

export const WEATHER_MESG_NUM = 128;

// FIT weatherStatus enum -> Chinese label.
const WEATHER_CONDITION_LABELS: Record<number, string> = {
  0: "晴",
  1: "少云",
  2: "多云",
  3: "雨",
  4: "雪",
  5: "大风",
  6: "雷暴",
  7: "雨雪混合",
  8: "雾",
  11: "霾",
  12: "冰雹",
  13: "阵雨",
  14: "阵性雷暴",
  15: "未知降水",
  16: "小雨",
  17: "大雨",
  18: "小雪",
  19: "大雪",
  20: "小雨夹雪",
  21: "大雨夹雪",
  22: "阴",
};

export function weatherConditionLabel(code: number | null): string | null {
  if (code === null) return null;
  return WEATHER_CONDITION_LABELS[code] ?? `天气状况代码 ${code}`;
}

// WMO weather_code (Open-Meteo) -> FIT weatherStatus enum. Full WMO table
// Open-Meteo can return; unknown codes map to null (field left invalid).
const WMO_TO_FIT_CONDITION: Record<number, number> = {
  0: 0, // clear sky -> clear
  1: 1, // mainly clear -> partlyCloudy
  2: 1, // partly cloudy -> partlyCloudy
  3: 22, // overcast -> cloudy
  45: 8, // fog -> fog
  48: 8, // depositing rime fog -> fog
  51: 16, // light drizzle -> lightRain
  53: 3, // moderate drizzle -> rain
  55: 3, // dense drizzle -> rain
  56: 7, // light freezing drizzle -> wintryMix
  57: 7, // dense freezing drizzle -> wintryMix
  61: 16, // slight rain -> lightRain
  63: 3, // moderate rain -> rain
  65: 17, // heavy rain -> heavyRain
  66: 20, // light freezing rain -> lightRainSnow
  67: 21, // heavy freezing rain -> heavyRainSnow
  71: 18, // slight snow -> lightSnow
  73: 4, // moderate snow -> snow
  75: 19, // heavy snow -> heavySnow
  77: 18, // snow grains -> lightSnow
  80: 13, // slight rain showers -> scatteredShowers
  81: 13, // moderate rain showers -> scatteredShowers
  82: 17, // violent rain showers -> heavyRain
  85: 18, // slight snow showers -> lightSnow
  86: 19, // heavy snow showers -> heavySnow
  95: 6, // thunderstorm -> thunderstorms
  96: 12, // thunderstorm with slight hail -> hail
  99: 12, // thunderstorm with heavy hail -> hail
};

export function wmoToFitCondition(wmoCode: number | null): number | null {
  if (wmoCode === null) return null;
  return WMO_TO_FIT_CONDITION[wmoCode] ?? null;
}

function weatherEntryFromMessage(msg: FitMessage): WeatherEntryInfo {
  const ts = msg.timestamp;
  const windRaw = fieldNum(msg, 4);
  return {
    timeUtc: ts === null ? "" : fitTsToDate(ts).toISOString(),
    temperatureC: fieldNum(msg, 1),
    feelsLikeC: fieldNum(msg, 6),
    conditionLabel: weatherConditionLabel(fieldNum(msg, 2)),
    windSpeedKmh: windRaw === null ? null : round((windRaw / 1000) * 3.6, 1),
    windDirectionDeg: fieldNum(msg, 3),
    humidityPct: fieldNum(msg, 7),
    precipProbPct: fieldNum(msg, 5),
    precipitationMm: null,
  };
}

export function summarizeWeatherEntries(
  entries: WeatherEntryInfo[],
): Pick<
  WeatherInfo,
  "startTimeUtc" | "endTimeUtc" | "tempMinC" | "tempMaxC" | "conditions"
> {
  const temps = entries
    .map((e) => e.temperatureC)
    .filter((v): v is number => v !== null);
  const conditions: string[] = [];
  for (const e of entries) {
    if (e.conditionLabel && !conditions.includes(e.conditionLabel)) {
      conditions.push(e.conditionLabel);
    }
  }
  const times = entries.map((e) => e.timeUtc).filter((t) => t !== "");
  return {
    startTimeUtc: times.length ? (times[0] ?? null) : null,
    endTimeUtc: times.length ? (times[times.length - 1] ?? null) : null,
    tempMinC: temps.length ? Math.min(...temps) : null,
    tempMaxC: temps.length ? Math.max(...temps) : null,
    conditions,
  };
}

// Weather already in the file, or null when there is none. Read-only.
export function existingWeatherInfo(bytes: Uint8Array): WeatherInfo | null {
  let parsed: ParsedFit;
  try {
    parsed = parseFit(bytes);
  } catch {
    return null;
  }
  const msgs = parsed.messages.filter((m) => m.globalNum === WEATHER_MESG_NUM);
  if (msgs.length === 0) return null;
  const entries = msgs.map(weatherEntryFromMessage);
  return {
    status: "existing",
    count: msgs.length,
    sampledCount: null,
    ...summarizeWeatherEntries(entries),
    source: null,
    isForecast: msgs.some((m) => fieldNum(m, 0) === 1),
    reason: null,
    entries,
  };
}

export function notAddedWeatherInfo(
  reason: string,
  sampledCount: number | null = null,
): WeatherInfo {
  return {
    status: "not_added",
    count: 0,
    sampledCount,
    startTimeUtc: null,
    endTimeUtc: null,
    tempMinC: null,
    tempMaxC: null,
    conditions: [],
    source: null,
    isForecast: false,
    reason,
    entries: [],
  };
}

export interface WeatherSamplePoint {
  fitTs: number; // FIT epoch seconds of the actual track point
  lat: number;
  lon: number;
}

// Sampling points for the weather fetch: track start, then one actual
// track point per interval (hourly; longer activities stretch the
// interval so the total stays capped), plus the finish when it is more
// than 30 minutes past the previous point. Null when the track has no
// valid GPS position at all.
export function weatherSamplePoints(
  bytes: Uint8Array,
): WeatherSamplePoint[] | null {
  let parsed: ParsedFit;
  try {
    parsed = parseFit(bytes);
  } catch {
    return null;
  }
  const gps = extractSamples(parsed).filter(
    (s) =>
      s.lat !== null &&
      s.lon !== null &&
      Math.abs(s.lat) <= 90 &&
      Math.abs(s.lon) <= 180 &&
      !(s.lat === 0 && s.lon === 0),
  );
  if (gps.length === 0) return null;
  const first = gps[0];
  const last = gps[gps.length - 1];
  if (!first || !last) return null;
  const durationSec = Math.max(0, last.t - first.t);
  // Hourly, capped at ~24 intervals (25 points with start+finish).
  const intervalSec =
    durationSec <= 23 * 3600
      ? 3600
      : Math.ceil(durationSec / 23 / 3600) * 3600;
  const picked: Sample[] = [first];
  let nextAt = first.t + intervalSec;
  for (const s of gps) {
    if (s.t >= nextAt && s.t < last.t) {
      picked.push(s);
      nextAt = first.t + intervalSec * picked.length;
    }
  }
  const prev = picked[picked.length - 1];
  if (prev && last.t - prev.t > 30 * 60) picked.push(last);
  return picked
    .filter((s) => s.lat !== null && s.lon !== null)
    .map((s) => ({ fitTs: s.t, lat: s.lat ?? 0, lon: s.lon ?? 0 }));
}

export interface WeatherEntryInput {
  fitTs: number;
  // 0 = current (historical/observed), 1 = hourly_forecast (future).
  reportType: 0 | 1;
  temperatureC: number;
  feelsLikeC: number | null;
  conditionCode: number | null; // FIT weatherStatus enum
  windDirectionDeg: number | null;
  windSpeedMs: number | null;
  precipProbPct: number | null;
  humidityPct: number | null;
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

function weatherDefinitionBytes(localType: number): number[] {
  const fieldDefs: [number, number, number][] = [
    [253, 4, 0x86], // timestamp uint32
    [0, 1, 0x00], // weather_report enum
    [1, 1, 0x01], // temperature sint8
    [2, 1, 0x00], // condition enum
    [3, 2, 0x84], // wind_direction uint16
    [4, 2, 0x84], // wind_speed uint16, scale 1000 m/s
    [5, 1, 0x02], // precipitation_probability uint8
    [6, 1, 0x01], // temperature_feels_like sint8
    [7, 1, 0x02], // relative_humidity uint8
  ];
  const out: number[] = [
    0x40 | localType,
    0, // reserved
    0, // little-endian architecture
    WEATHER_MESG_NUM & 0xff,
    (WEATHER_MESG_NUM >> 8) & 0xff,
    fieldDefs.length,
  ];
  for (const [num, size, base] of fieldDefs) out.push(num, size, base);
  return out;
}

function weatherDataBytes(localType: number, e: WeatherEntryInput): number[] {
  const sint8 = (v: number | null): number =>
    v === null ? 0x7f : clampInt(v, -126, 126) & 0xff;
  const uint8 = (v: number | null): number =>
    v === null ? 0xff : clampInt(v, 0, 100);
  const windDir =
    e.windDirectionDeg === null
      ? 0xffff
      : clampInt(((e.windDirectionDeg % 360) + 360) % 360, 0, 359);
  const windSpeed =
    e.windSpeedMs === null
      ? 0xffff
      : clampInt(e.windSpeedMs * 1000, 0, 65534);
  return [
    localType,
    e.fitTs & 0xff,
    (e.fitTs >> 8) & 0xff,
    (e.fitTs >> 16) & 0xff,
    (e.fitTs >>> 24) & 0xff,
    e.reportType,
    sint8(e.temperatureC),
    e.conditionCode === null ? 0xff : e.conditionCode & 0xff,
    windDir & 0xff,
    (windDir >> 8) & 0xff,
    windSpeed & 0xff,
    (windSpeed >> 8) & 0xff,
    uint8(e.precipProbPct),
    sint8(e.feelsLikeC),
    uint8(e.humidityPct),
  ];
}

// Splice weather messages into the file. Chronological mode puts each
// message just before the first existing message with a later timestamp
// (definition emitted once, at the first insertion, on a local type the
// file never defines, so no original definition is clobbered). The
// result is verified by re-parsing: weather count, every record
// timestamp, and the GPS protected-field sequence must be unchanged;
// any doubt falls back to appending the whole block at the end of the
// data section. Header dataSize and both CRCs are recomputed either way.
export function insertWeatherConditions(
  bytes: Uint8Array,
  entries: WeatherEntryInput[],
): { bytes: Uint8Array; mode: "chronological" | "appended" } {
  const parsed = parseFit(bytes);
  const sorted = [...entries].sort((a, b) => a.fitTs - b.fitTs);
  const used = new Set(parsed.usedLocalTypes);
  let localType = 15;
  while (localType > 0 && used.has(localType)) localType--;
  const definition = weatherDefinitionBytes(localType);
  const dataEnd = parsed.headerSize + parsed.dataSize;

  const build = (
    insertions: { offset: number; chunk: number[] }[],
  ): Uint8Array => {
    const insertedTotal = insertions.reduce((a, i) => a + i.chunk.length, 0);
    const grown = new Uint8Array(bytes.length + insertedTotal);
    let src = 0;
    let dst = 0;
    for (const ins of insertions) {
      grown.set(bytes.subarray(src, ins.offset), dst);
      dst += ins.offset - src;
      grown.set(new Uint8Array(ins.chunk), dst);
      dst += ins.chunk.length;
      src = ins.offset;
    }
    grown.set(bytes.subarray(src, dataEnd), dst);
    dst += dataEnd - src;
    dst += 2; // file CRC placeholder, rewritten by recomputeCrcs
    grown.set(bytes.subarray(dataEnd + 2), dst);
    const newDataSize = parsed.dataSize + insertedTotal;
    grown[4] = newDataSize & 0xff;
    grown[5] = (newDataSize >> 8) & 0xff;
    grown[6] = (newDataSize >> 16) & 0xff;
    grown[7] = (newDataSize >>> 24) & 0xff;
    recomputeCrcs(grown, { ...parsed, dataSize: newDataSize });
    return grown;
  };

  const verify = (candidate: Uint8Array): boolean => {
    try {
      const reparsed = parseFit(candidate);
      if (!reparsed.fileCrcOk || reparsed.headerCrcOk === false) return false;
      const weatherCount = reparsed.messages.filter(
        (m) => m.globalNum === WEATHER_MESG_NUM,
      ).length;
      if (weatherCount !== sorted.length) return false;
      const beforeTs = parsed.messages
        .filter((m) => m.globalNum === 20)
        .map((m) => m.timestamp);
      const afterTs = reparsed.messages
        .filter((m) => m.globalNum === 20)
        .map((m) => m.timestamp);
      if (beforeTs.length !== afterTs.length) return false;
      for (let i = 0; i < beforeTs.length; i++) {
        if (beforeTs[i] !== afterTs[i]) return false;
      }
      return compareGpsIntegrity(bytes, candidate).status === "pass";
    } catch {
      return false;
    }
  };

  if (!used.has(localType)) {
    // Group entries by insertion offset (first message with a later
    // timestamp; entries past the last timestamp go at the data end).
    const byOffset = new Map<number, number[]>();
    let first = true;
    for (const e of sorted) {
      const target = parsed.messages.find(
        (m) => m.timestamp !== null && m.timestamp > e.fitTs,
      );
      const offset = target ? target.offset : dataEnd;
      const chunk = byOffset.get(offset) ?? [];
      if (first) {
        chunk.push(...definition);
        first = false;
      }
      chunk.push(...weatherDataBytes(localType, e));
      byOffset.set(offset, chunk);
    }
    const insertions = [...byOffset.entries()]
      .map(([offset, chunk]) => ({ offset, chunk }))
      .sort((a, b) => a.offset - b.offset);
    const candidate = build(insertions);
    if (verify(candidate)) return { bytes: candidate, mode: "chronological" };
  }

  const block: number[] = [...definition];
  for (const e of sorted) block.push(...weatherDataBytes(localType, e));
  const candidate = build([{ offset: dataEnd, chunk: block }]);
  if (!verify(candidate)) {
    throw new Error("天气消息写入后复检未通过（解析/CRC/GPS 比对），已放弃添加");
  }
  return { bytes: candidate, mode: "appended" };
}

function fmtWeatherTimeUtc(iso: string): string {
  // "2026-12-11T19:11:00.000Z" -> "2026-12-11 19:11 UTC"
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "时间未知";
}

export function weatherEvidenceLine(w: WeatherInfo): string {
  if (w.status === "existing") {
    return (
      `已有天气数据 ${w.count} 条（weather_conditions），未改动` +
      (w.tempMinC !== null
        ? `；温度 ${w.tempMinC}–${w.tempMaxC}°C` +
          (w.conditions.length ? `，${w.conditions.join("/")}` : "")
        : "") +
      (w.isForecast ? "；含预报条目（hourly_forecast）" : "")
    );
  }
  if (w.status === "added") {
    return (
      `已按轨迹 GPS 位置与活动时间添加天气 ${w.count} 条` +
      (w.sampledCount !== null && w.sampledCount !== w.count
        ? `（采样 ${w.sampledCount} 点，其余点接口无数据未写）`
        : "") +
      (w.startTimeUtc
        ? `，${fmtWeatherTimeUtc(w.startTimeUtc)} 至 ${fmtWeatherTimeUtc(w.endTimeUtc ?? "")}`
        : "") +
      (w.tempMinC !== null ? `，温度 ${w.tempMinC}–${w.tempMaxC}°C` : "") +
      (w.conditions.length ? `，主要天气 ${w.conditions.join("/")}` : "") +
      (w.source ? `；数据来源 ${w.source}` : "") +
      (w.isForecast ? "（预报数据）" : "")
    );
  }
  return `天气未添加：${w.reason ?? "原因未知"}。不编造天气，也不因此阻断上传队列。`;
}

// Merge the weather outcome into a report as one check item. Failure to
// add weather only warns (gate=false): it never holds the upload queue.
export function withWeatherCheck(
  report: FitReport,
  weather: WeatherInfo,
): FitReport {
  const status = weather.status === "not_added" ? "warn" : "pass";
  const details: string[] = [];
  // Future activity (2026-12-12): the end instant has not happened yet,
  // so any weather attached to it can only be a forecast, never an
  // observation. Say so in the evidence line itself, not just as a
  // parenthetical, and leave the scheduled-upload logic untouched.
  const endUtc = report.summary.endTimeUtc;
  const endMs = endUtc
    ? Date.parse(`${endUtc.slice(0, 10).replaceAll("/", "-")}T${endUtc.slice(11, 19)}Z`)
    : NaN;
  const activityInFuture = Number.isFinite(endMs) && endMs > Date.now();
  const futureNote = activityInFuture
    ? `活动结束时间还没到（${report.summary.endTimeBeijing ?? endUtc ?? ""}），这里的天气是预报、不是实测`
    : null;
  if (futureNote) details.push(futureNote);
  if (weather.status !== "not_added") {
    for (const e of weather.entries) {
      details.push(
        `${fmtWeatherTimeUtc(e.timeUtc)}：${e.temperatureC ?? "—"}°C` +
          (e.feelsLikeC !== null ? `（体感 ${e.feelsLikeC}°C）` : "") +
          (e.conditionLabel ? ` ${e.conditionLabel}` : "") +
          (e.windSpeedKmh !== null
            ? ` 风速 ${e.windSpeedKmh} km/h${e.windDirectionDeg !== null ? `（${e.windDirectionDeg}°）` : ""}`
            : "") +
          (e.humidityPct !== null ? ` 湿度 ${e.humidityPct}%` : "") +
          (e.precipProbPct !== null ? ` 降水概率 ${e.precipProbPct}%` : "") +
          (e.precipitationMm !== null
            ? ` 降水量 ${e.precipitationMm} mm（历史接口无降水概率字段，该字段已省略未编造）`
            : ""),
      );
    }
    if (weather.source) details.push(`数据来源：${weather.source}`);
    if (weather.status === "added") {
      details.push(
        "采样点为轨迹起点、活动期间每小时的实际位置与终点（长活动封顶约 25 条）；坐标只发采样点并保留 2 位小数。天气以标准 weather_conditions 消息按时间顺序写入，GPS 经纬度/海拔未改动。",
      );
    }
  }
  const checks = [
    ...report.checks.filter((c) => c.id !== "weather"),
    {
      id: "weather",
      title: "天气数据",
      status: status as CheckStatus,
      evidence:
        weatherEvidenceLine(weather) +
        (futureNote && weather.status !== "not_added"
          ? `；${futureNote}`
          : ""),
      details,
      problems:
        weather.status === "not_added"
          ? [`天气未添加：${weather.reason ?? "原因未知"}（不阻断上传队列）`]
          : [],
      gate: false,
    },
  ];
  const verdict: Verdict = checks.some((c) => c.status === "fail")
    ? "fail"
    : checks.some((c) => c.status === "warn")
      ? "warn"
      : "pass";
  const verdictReasons = checks
    .filter((c) => c.status !== "pass")
    .map(
      (c) =>
        `${c.title}${c.status === "fail" ? "不通过" : "警告"}：${c.problems.length > 0 ? c.problems.join("；") : c.evidence}`,
    );
  return { ...report, weather, checks, verdict, verdictReasons };
}

// ------------------------------------------------------- source inspection

const SIM_WORD = /\bSIM\b|\bvirtual\b|\bsimulation\b|\bsimulated\b|\bsimulator\b/i;

const MESSAGE_NAMES: Record<number, string> = {
  0: "file_id",
  12: "sport",
  18: "session",
  19: "lap",
  20: "record",
  21: "event",
  23: "device_info",
  34: "activity",
  49: "file_creator",
  160: "gps_metadata",
  206: "field_description",
  207: "developer_data_id",
};

function fieldLabel(globalNum: number, fieldNumValue: number): string {
  const msg = MESSAGE_NAMES[globalNum] ?? `message_${globalNum}`;
  if (globalNum === 0 && fieldNumValue === 8) return `${msg}.product_name`;
  if (globalNum === 23 && fieldNumValue === 27) return `${msg}.product_name`;
  if (globalNum === 23 && fieldNumValue === 19) return `${msg}.descriptor`;
  if (globalNum === 12 && fieldNumValue === 3) return `${msg}.name`;
  if (globalNum === 18 && fieldNumValue === 110) return `${msg}.sport_profile_name`;
  if (globalNum === 206 && fieldNumValue === 3) return `${msg}.field_name`;
  if (globalNum === 206 && fieldNumValue === 8) return `${msg}.units`;
  return `${msg}.field_${fieldNumValue}`;
}

interface StringFieldRef {
  globalNum: number;
  msg: FitMessage;
  field: FieldValue;
  value: string;
}

function stringFields(parsed: ParsedFit): StringFieldRef[] {
  const out: StringFieldRef[] = [];
  for (const msg of parsed.messages) {
    for (const f of msg.fields) {
      if ((f.baseType & 0x1f) === 7 && typeof f.value === "string") {
        out.push({ globalNum: msg.globalNum, msg, field: f, value: f.value });
      }
    }
  }
  return out;
}

// device_index 0 is the creator (the computer itself); every other
// device_info describes a paired sensor (HR strap, power meter, cadence)
// and must never be rewritten into the computer identity.
function isMainDeviceInfo(msg: FitMessage): boolean {
  return msg.globalNum === 23 && fieldNum(msg, 0) === 0;
}

function isSensorDeviceInfo(msg: FitMessage): boolean {
  return msg.globalNum === 23 && fieldNum(msg, 0) !== null && !isMainDeviceInfo(msg);
}

function rawSimScan(bytes: Uint8Array): number {
  // Latin-1 view so byte offsets stay 1:1; count textual simulation markers.
  let text = "";
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    text += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const matches = text.match(/SIM |SIM\x00|virtual|simulation/gi);
  return matches ? matches.length : 0;
}

// Recompute CRCs with the original file's own coverage convention.
export function recomputeCrcs(bytes: Uint8Array, parsed: ParsedFit): void {
  const dataEnd = parsed.headerSize + parsed.dataSize;
  if (parsed.headerSize === 14 && parsed.headerCrcOk !== null) {
    const hcrc = fitCrc(bytes, 0, 12);
    bytes[12] = hcrc & 0xff;
    bytes[13] = (hcrc >> 8) & 0xff;
  }
  const fcrc = parsed.crcCoversHeader
    ? fitCrc(bytes, 0, dataEnd)
    : fitCrc(bytes, parsed.headerSize, dataEnd);
  bytes[dataEnd] = fcrc & 0xff;
  bytes[dataEnd + 1] = (fcrc >> 8) & 0xff;
}

// Write an integer field value in place (same size/endianness as defined).
// GPS/map fields are refused unconditionally: no caller, present or
// future, can rewrite coordinates or altitude through this helper.
function writeFieldValue(
  bytes: Uint8Array,
  msg: FitMessage,
  fieldNumValue: number,
  value: number,
): boolean {
  if (msg.globalNum === 0 || msg.globalNum === 23 || isProtectedMapField(msg.globalNum, fieldNumValue)) return false;
  const f = msg.fields.find((x) => x.num === fieldNumValue);
  if (!f || f.size < 1 || f.size > 4) return false;
  let raw = Math.round(value);
  const mod = 256 ** f.size;
  raw = ((raw % mod) + mod) % mod;
  for (let i = 0; i < f.size; i++) {
    const byte = Math.floor(raw / 256 ** i) % 256;
    bytes[f.offset + (msg.bigEndian ? f.size - 1 - i : i)] = byte;
  }
  return true;
}

function inspectFile(bytes: Uint8Array, parsed: ParsedFit) {
  // Copy even when CRCs are valid: later repairs must not mutate the upload.
  const corrected = new Uint8Array(bytes);
  if (!parsed.fileCrcOk || parsed.headerCrcOk === false) recomputeCrcs(corrected, parsed);
  const markers = stringFields(parsed).filter(s => SIM_WORD.test(s.value));
  // Re-parse the corrected bytes to prove they still validate.
  let reparseOk = false;
  let reparseNote = "";

  try {
    const reparsed = parseFit(corrected);

    reparseOk =
      reparsed.fileCrcOk &&
      reparsed.headerCrcOk !== false &&
      reparsed.messages.length === parsed.messages.length;
    reparseNote = reparseOk
      ? `修正后重新解析通过：${reparsed.messages.length} 条消息，CRC 校验通过`
      : "修正后重新解析未通过 CRC 或消息数不一致";
  } catch (e) {
    reparseNote = `修正后重新解析失败：${e instanceof Error ? e.message : String(e)}`;
  }

  return { corrected, markers, rawScanAfter: rawSimScan(corrected), reparseOk, reparseNote };
}

// ---------------------------------------------------------------- checks

const FIT_EPOCH_OFFSET = 631065600; // 1989-12-31T00:00:00Z

function fitTsToDate(ts: number): Date {
  return new Date((ts + FIT_EPOCH_OFFSET) * 1000);
}

function fmtDateTime(d: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
  return parts;
}

function fmtDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}小时${m}分${r}秒`;
  return `${m}分${r}秒`;
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function round(v: number, digits = 1): number {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

// Meter-precise position, e.g. 99463 m -> "99.463 km".
function fmtKmM(meters: number): string {
  return `${(meters / 1000).toFixed(3)} km`;
}

interface Sample {
  msg: FitMessage;
  t: number; // FIT ts
  speed: number | null; // m/s
  grade: number | null; // %
  altitude: number | null; // m
  distance: number | null; // m
  hr: number | null;
  cadence: number | null;
  power: number | null;
  lat: number | null;
  lon: number | null;
}

function extractSamples(parsed: ParsedFit): Sample[] {
  const out: Sample[] = [];
  for (const msg of parsed.messages) {
    if (msg.globalNum !== 20 || msg.timestamp === null) continue;
    const speedRaw = fieldNum(msg, 73) ?? fieldNum(msg, 6);
    const altRaw = fieldNum(msg, 78) ?? fieldNum(msg, 2);
    const gradeRaw = fieldNum(msg, 9);
    const distRaw = fieldNum(msg, 5);
    const latRaw = fieldNum(msg, 0);
    const lonRaw = fieldNum(msg, 1);
    out.push({
      msg,
      t: msg.timestamp,
      speed: speedRaw === null ? null : speedRaw / 1000,
      grade: gradeRaw === null ? null : gradeRaw / 100,
      altitude: altRaw === null ? null : altRaw / 5 - 500,
      distance: distRaw === null ? null : distRaw / 100,
      hr: fieldNum(msg, 3),
      cadence: fieldNum(msg, 4),
      power: fieldNum(msg, 7),
      lat: latRaw === null ? null : (latRaw * 180) / 2 ** 31,
      lon: lonRaw === null ? null : (lonRaw * 180) / 2 ** 31,
    });
  }
  return out;
}

function haversineM(a: Sample, b: Sample): number | null {
  if (a.lat === null || a.lon === null || b.lat === null || b.lon === null) return null;
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function worst(a: CheckStatus, b: CheckStatus): CheckStatus {
  if (a === "fail" || b === "fail") return "fail";
  if (a === "warn" || b === "warn") return "warn";
  return "pass";
}

// ------------------------------------------------------- per-meter analysis
//
// The whole activity is resampled to one row per metre of distance: each
// channel (altitude, recorded grade, speed, power, HR, cadence) is linearly
// interpolated by distance between record samples. Altitude is smoothed with
// a ±15 m moving average (31 m window) to suppress barometric/GPS noise, and
// the derived grade at each metre is the central difference of the smoothed
// altitude over a 20 m baseline (10 m either side): a raw 1 m altitude diff
// is pure noise, so the smoothing window is stated wherever derived grade is
// shown. Every metre is then checked: recorded vs derived grade, grade
// jumps, uphill zero power, and steep-but-fast speed/grade mismatch.

const METER_SMOOTH_HALF = 15; // ±15 m altitude smoothing window
const METER_DERIVE_HALF = 10; // ±10 m central-difference baseline
const METER_MAX = 500_000; // safety cap (500 km)
const SMOOTHING_NOTE =
  "逐米重采样：海拔先按 ±15 米滑动平均去噪，推算坡度 = 该米前后各 10 米（共 20 米基线）的平滑海拔差 ÷ 20 米；记录坡度、速度、功率、心率、踏频按距离线性插值到每一米。";

interface MeterAnalysis {
  startMeter: number;
  count: number;
  altitude: (number | null)[];
  smoothAltitude: (number | null)[];
  // Distance ranges (metres) spanned while paused, and GPS-altitude drift
  // ranges: excluded from repair write-back (pause data is not riding data;
  // drift must not be baked into grade).
  pauseRanges: { startM: number; endM: number }[];
  driftRanges: { startM: number; endM: number; driftM: number }[];
  derivedGrade: (number | null)[];
  recordedGrade: (number | null)[];
  speedKmh: (number | null)[];
  power: (number | null)[];
  hr: (number | null)[];
  cadence: (number | null)[];
  problems: string[][];
  summary: MeterSummary;
  // Contiguous metres where |recorded - derived| > 5, merged across gaps
  // of <= 15 m. Indices into the meter arrays.
  badSegments: { startIdx: number; endIdx: number; badMeters: number }[];
}

function channelAnchors(
  samples: Sample[],
  get: (s: Sample) => number | null,
): { d: number; v: number }[] {
  const anchors: { d: number; v: number }[] = [];
  for (const s of samples) {
    if (s.distance === null) continue;
    const v = get(s);
    if (v === null) continue;
    const last = anchors[anchors.length - 1];
    if (last && s.distance <= last.d) continue; // keep earliest at a distance
    anchors.push({ d: s.distance, v });
  }
  return anchors;
}

function interpolateChannel(
  anchors: { d: number; v: number }[],
  startMeter: number,
  count: number,
): (number | null)[] {
  const out: (number | null)[] = new Array(count).fill(null);
  if (anchors.length === 0) return out;
  let j = 0;
  for (let i = 0; i < count; i++) {
    const m = startMeter + i;
    while (j + 1 < anchors.length && (anchors[j + 1]?.d ?? Infinity) < m) j++;
    const a = anchors[j];
    const b = anchors[j + 1];
    if (!a) continue;
    if (m <= a.d) {
      out[i] = a.v;
    } else if (!b) {
      out[i] = a.v;
    } else if (b.d === a.d) {
      out[i] = b.v;
    } else {
      out[i] = a.v + ((b.v - a.v) * (m - a.d)) / (b.d - a.d);
    }
  }
  return out;
}

function buildMeterAnalysis(samples: Sample[]): MeterAnalysis | null {
  const distSamples = samples.filter((s) => s.distance !== null);
  if (distSamples.length < 10) return null;
  const firstDist = distSamples[0]?.distance ?? 0;
  let maxDist = firstDist;
  for (const s of distSamples) {
    if (s.distance !== null && s.distance > maxDist) maxDist = s.distance;
  }
  const startMeter = Math.max(0, Math.ceil(firstDist));
  const endMeter = Math.floor(maxDist);
  const count = Math.min(endMeter - startMeter + 1, METER_MAX);
  if (count < 50) return null;

  const altitude = interpolateChannel(
    channelAnchors(samples, (s) => s.altitude),
    startMeter,
    count,
  );
  const recordedGrade = interpolateChannel(
    channelAnchors(samples, (s) => s.grade),
    startMeter,
    count,
  );
  const speedMs = interpolateChannel(
    channelAnchors(samples, (s) => s.speed),
    startMeter,
    count,
  );
  const power = interpolateChannel(
    channelAnchors(samples, (s) => s.power),
    startMeter,
    count,
  );
  const hr = interpolateChannel(
    channelAnchors(samples, (s) => (s.hr !== null && s.hr > 0 ? s.hr : null)),
    startMeter,
    count,
  );
  const cadence = interpolateChannel(
    channelAnchors(samples, (s) => s.cadence),
    startMeter,
    count,
  );
  const speedKmh = speedMs.map((v) => (v === null ? null : v * 3.6));

  const hasAltitude = altitude.some((v) => v !== null);
  const hasGrade = recordedGrade.some((v) => v !== null);
  if (!hasAltitude && !hasGrade) return null;

  // Smoothed altitude via prefix sums (±15 m moving average).
  const smoothAlt: (number | null)[] = new Array(count).fill(null);
  if (hasAltitude) {
    const prefix = new Float64Array(count + 1);
    const prefixN = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const v = altitude[i];
      prefix[i + 1] = (prefix[i] ?? 0) + (v ?? 0);
      prefixN[i + 1] = (prefixN[i] ?? 0) + (v === null ? 0 : 1);
    }
    for (let i = 0; i < count; i++) {
      const lo = Math.max(0, i - METER_SMOOTH_HALF);
      const hi = Math.min(count - 1, i + METER_SMOOTH_HALF);
      const n = (prefixN[hi + 1] ?? 0) - (prefixN[lo] ?? 0);
      smoothAlt[i] =
        n > 0 ? ((prefix[hi + 1] ?? 0) - (prefix[lo] ?? 0)) / n : null;
    }
  }

  const derivedGrade: (number | null)[] = new Array(count).fill(null);
  for (let i = 0; i < count; i++) {
    const lo = Math.max(0, i - METER_DERIVE_HALF);
    const hi = Math.min(count - 1, i + METER_DERIVE_HALF);
    const aLo = smoothAlt[lo];
    const aHi = smoothAlt[hi];
    if (aLo === null || aLo === undefined || aHi === null || aHi === undefined)
      continue;
    const span = hi - lo;
    if (span < 5) continue;
    derivedGrade[i] = ((aHi - aLo) / span) * 100;
  }

  // Pause ranges: distance covered (GPS wander) while the timer was stopped
  // for >10 s. Those metres are not riding data: excluded from per-metre
  // checks and from repair write-back.
  const pauseRanges: { startM: number; endM: number }[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t <= 10) continue;
    if (a.distance === null || b.distance === null) continue;
    if (b.distance - a.distance > 20) {
      pauseRanges.push({ startM: a.distance, endM: b.distance });
    }
  }
  const inPause = (meterAbs: number) =>
    pauseRanges.some((r) => meterAbs > r.startM && meterAbs < r.endM);

  // GPS altitude drift: over a >=300 m window the smoothed altitude drifts
  // monotonically by >=8 m while recorded grade stays near zero. That is
  // barometric/GPS drift, not a hill: annotate only, never write the drift
  // into grade.
  const driftRanges: { startM: number; endM: number; driftM: number }[] = [];
  {
    const win = 300;
    let driftStart = -1;
    let driftEnd = -1;
    for (let i = 0; i + win < count; i += 50) {
      const a0 = smoothAlt[i];
      const a1 = smoothAlt[i + win];
      if (a0 === null || a0 === undefined || a1 === null || a1 === undefined)
        continue;
      const drift = a1 - a0;
      if (Math.abs(drift) < 8) continue;
      let gradeAbsSum = 0;
      let gradeN = 0;
      let sameSign = 0;
      let steps = 0;
      for (let k = i; k < i + win; k++) {
        const g = recordedGrade[k];
        if (g !== null && g !== undefined) {
          gradeAbsSum += Math.abs(g);
          gradeN++;
        }
        const s0 = smoothAlt[k];
        const s1 = smoothAlt[k + 1];
        if (s0 !== null && s0 !== undefined && s1 !== null && s1 !== undefined && s1 !== s0) {
          steps++;
          if (Math.sign(s1 - s0) === Math.sign(drift)) sameSign++;
        }
      }
      const meanAbsGrade = gradeN > 0 ? gradeAbsSum / gradeN : 99;
      const monotonic = steps > 0 && sameSign / steps >= 0.8;
      if (meanAbsGrade < 0.5 && monotonic) {
        if (driftStart === -1) driftStart = i;
        driftEnd = i + win;
      } else if (driftStart !== -1) {
        const d0 = smoothAlt[driftStart] ?? 0;
        const d1 = smoothAlt[driftEnd] ?? 0;
        driftRanges.push({
          startM: startMeter + driftStart,
          endM: startMeter + driftEnd,
          driftM: round(d1 - d0, 1),
        });
        driftStart = -1;
        driftEnd = -1;
      }
    }
    if (driftStart !== -1) {
      const d0 = smoothAlt[driftStart] ?? 0;
      const d1 = smoothAlt[driftEnd] ?? 0;
      driftRanges.push({
        startM: startMeter + driftStart,
        endM: startMeter + driftEnd,
        driftM: round(d1 - d0, 1),
      });
    }
  }

  // Per-meter checks.
  const problems: string[][] = Array.from({ length: count }, () => []);
  let checkedMeters = 0;
  let diffSum = 0;
  let over5Meters = 0;
  let over10Meters = 0;
  let worstDiff: number | null = null;
  let worstIdx = -1;
  let jumpMeters = 0;
  let uphillZeroPowerMeters = 0;
  let steepFastMeters = 0;
  let pauseMeters = 0;
  const isBad = new Array<boolean>(count).fill(false);
  for (let i = 0; i < count; i++) {
    if (inPause(startMeter + i)) {
      pauseMeters++;
      continue;
    }
    const rec = recordedGrade[i];
    const der = derivedGrade[i];
    if (rec !== null && rec !== undefined && der !== null && der !== undefined) {
      checkedMeters++;
      const diff = Math.abs(rec - der);
      diffSum += diff;
      if (diff > 5) {
        over5Meters++;
        isBad[i] = true;
        problems[i]?.push("grade-mismatch");
      }
      if (diff > 10) over10Meters++;
      if (worstDiff === null || diff > worstDiff) {
        worstDiff = diff;
        worstIdx = i;
      }
    }
    // Grade jump: recorded grade swings >=10 pp within 5 m while the
    // altitude-derived grade barely moves (<=3 pp).
    if (i >= 5) {
      const recPrev = recordedGrade[i - 5];
      const derPrev = derivedGrade[i - 5];
      if (
        rec !== null && rec !== undefined &&
        recPrev !== null && recPrev !== undefined &&
        der !== null && der !== undefined &&
        derPrev !== null && derPrev !== undefined &&
        Math.abs(rec - recPrev) >= 10 &&
        Math.abs(der - derPrev) <= 3
      ) {
        jumpMeters++;
        problems[i]?.push("grade-jump");
      }
    }
    const spd = speedKmh[i];
    const pwr = power[i];
    // No grade field at all: per-metre problem flags run on the
    // altitude-derived grade too (v3); with grade present, recorded
    // only, exactly as before.
    const gradeForProblems =
      rec !== null && rec !== undefined ? rec : hasGrade ? null : der;
    if (
      gradeForProblems !== null && gradeForProblems !== undefined && gradeForProblems >= 2 &&
      pwr !== null && pwr !== undefined && pwr < 1 &&
      spd !== null && spd !== undefined && spd > 7.2
    ) {
      uphillZeroPowerMeters++;
      problems[i]?.push("uphill-zero-power");
    }
    if (
      gradeForProblems !== null && gradeForProblems !== undefined && gradeForProblems >= 5 &&
      spd !== null && spd !== undefined && spd > 30
    ) {
      steepFastMeters++;
      problems[i]?.push("steep-fast");
    }
  }

  // Contiguous bad segments, merged across gaps <= 15 m.
  const badSegments: MeterAnalysis["badSegments"] = [];
  let segStart = -1;
  let segBad = 0;
  let lastBad = -1;
  for (let i = 0; i < count; i++) {
    if (!isBad[i]) continue;
    if (segStart === -1) {
      segStart = i;
      segBad = 0;
    } else if (i - lastBad > 16) {
      badSegments.push({ startIdx: segStart, endIdx: lastBad, badMeters: segBad });
      segStart = i;
      segBad = 0;
    }
    segBad++;
    lastBad = i;
  }
  if (segStart !== -1) {
    badSegments.push({ startIdx: segStart, endIdx: lastBad, badMeters: segBad });
  }

  // Per-kilometre rollup.
  const kmCount = Math.floor((startMeter + count - 1) / 1000) + 1;
  const perKm: PerKmStat[] = [];
  for (let km = 0; km < kmCount; km++) {
    const lo = Math.max(0, km * 1000 - startMeter);
    const hi = Math.min(count - 1, (km + 1) * 1000 - 1 - startMeter);
    if (hi < lo) continue;
    let gradeSum = 0;
    let gradeN = 0;
    let maxGrade: number | null = null;
    let minGrade: number | null = null;
    let ascent = 0;
    let descent = 0;
    let problemMeters = 0;
    let kmOver5 = 0;
    let speedSum = 0;
    let speedN = 0;
    for (let i = lo; i <= hi; i++) {
      const rec =
        recordedGrade[i] ?? (hasGrade ? null : derivedGrade[i]);
      if (rec !== null && rec !== undefined) {
        gradeSum += rec;
        gradeN++;
        maxGrade = maxGrade === null ? rec : Math.max(maxGrade, rec);
        minGrade = minGrade === null ? rec : Math.min(minGrade, rec);
      }
      if (i > lo) {
        const a = smoothAlt[i - 1];
        const b = smoothAlt[i];
        if (a !== null && a !== undefined && b !== null && b !== undefined) {
          if (b > a) ascent += b - a;
          else descent += a - b;
        }
      }
      if ((problems[i]?.length ?? 0) > 0) problemMeters++;
      if (isBad[i]) kmOver5++;
      const spd = speedKmh[i];
      if (spd !== null && spd !== undefined && spd > 0.5) {
        speedSum += spd;
        speedN++;
      }
    }
    perKm.push({
      km,
      avgGrade: gradeN > 0 ? round(gradeSum / gradeN, 1) : null,
      maxGrade: maxGrade === null ? null : round(maxGrade, 1),
      minGrade: minGrade === null ? null : round(minGrade, 1),
      ascentM: round(ascent, 1),
      descentM: round(descent, 1),
      problemMeters,
      over5Meters: kmOver5,
      avgSpeedKmh: speedN > 0 ? round(speedSum / speedN, 1) : null,
    });
  }

  const summary: MeterSummary = {
    totalMeters: count,
    checkedMeters,
    meanAbsDiff: checkedMeters > 0 ? round(diffSum / checkedMeters, 2) : null,
    over5Meters,
    over10Meters,
    over5Pct: checkedMeters > 0 ? round((over5Meters / checkedMeters) * 100, 2) : 0,
    over10Pct: checkedMeters > 0 ? round((over10Meters / checkedMeters) * 100, 2) : 0,
    worstDiff: worstDiff === null ? null : round(worstDiff, 1),
    worstAtKm: worstIdx >= 0 ? round((startMeter + worstIdx) / 1000, 3) : null,
    jumpMeters,
    uphillZeroPowerMeters,
    steepFastMeters,
    pauseMeters,
    driftSegments: driftRanges.map((r) => ({
      startKm: round(r.startM / 1000, 3),
      endKm: round(r.endM / 1000, 3),
      driftM: r.driftM,
    })),
    smoothingNote: SMOOTHING_NOTE,
    perKm,
  };

  return {
    startMeter,
    count,
    altitude,
    smoothAltitude: smoothAlt,
    pauseRanges,
    driftRanges,
    derivedGrade,
    recordedGrade,
    speedKmh,
    power,
    hr,
    cadence,
    problems,
    summary,
    badSegments,
  };
}

// Derived grade at an arbitrary distance (nearest metre), for repair
// write-back onto record samples.
function derivedGradeAt(meter: MeterAnalysis, distanceM: number): number | null {
  const idx = Math.round(distanceM) - meter.startMeter;
  if (idx < 0 || idx >= meter.count) return null;
  return meter.derivedGrade[idx] ?? null;
}

function meterSegmentText(
  meter: MeterAnalysis,
  seg: { startIdx: number; endIdx: number; badMeters: number },
): string {
  const startM = meter.startMeter + seg.startIdx;
  const endM = meter.startMeter + seg.endIdx;
  let recSum = 0;
  let derSum = 0;
  let n = 0;
  for (let i = seg.startIdx; i <= seg.endIdx; i++) {
    const rec = meter.recordedGrade[i];
    const der = meter.derivedGrade[i];
    if (rec !== null && rec !== undefined && der !== null && der !== undefined) {
      recSum += rec;
      derSum += der;
      n++;
    }
  }
  const avg =
    n > 0
      ? `记录坡度平均 ${round(recSum / n, 1)}% → 推算 ${round(derSum / n, 1)}%`
      : "";
  return `第 ${fmtKmM(startM)}–${fmtKmM(endM)}（共 ${seg.badMeters} 米差>5 个百分点${avg ? `，${avg}` : ""}）`;
}

// Per-metre rows for one kilometre, computed on demand so the client never
// receives the whole activity's metre series at once.
export function getMeterRows(
  bytes: Uint8Array,
  km: number,
): { km: number; rows: MeterRow[]; smoothingNote: string } {
  const parsed = parseFit(bytes);
  const samples = extractSamples(parsed);
  const meter = buildMeterAnalysis(samples);
  if (!meter) return { km, rows: [], smoothingNote: SMOOTHING_NOTE };
  const rows: MeterRow[] = [];
  const lo = Math.max(0, km * 1000 - meter.startMeter);
  const hi = Math.min(meter.count - 1, (km + 1) * 1000 - 1 - meter.startMeter);
  for (let i = lo; i <= hi; i++) {
    const rec = meter.recordedGrade[i] ?? null;
    const der = meter.derivedGrade[i] ?? null;
    rows.push({
      meter: meter.startMeter + i,
      altitude:
        meter.altitude[i] === null || meter.altitude[i] === undefined
          ? null
          : round(meter.altitude[i] ?? 0, 1),
      recordedGrade: rec === null ? null : round(rec, 1),
      derivedGrade: der === null ? null : round(der, 1),
      diff:
        rec === null || der === null ? null : round(Math.abs(rec - der), 1),
      speedKmh:
        meter.speedKmh[i] === null || meter.speedKmh[i] === undefined
          ? null
          : round(meter.speedKmh[i] ?? 0, 1),
      power:
        meter.power[i] === null || meter.power[i] === undefined
          ? null
          : Math.round(meter.power[i] ?? 0),
      hr:
        meter.hr[i] === null || meter.hr[i] === undefined
          ? null
          : Math.round(meter.hr[i] ?? 0),
      cadence:
        meter.cadence[i] === null || meter.cadence[i] === undefined
          ? null
          : Math.round(meter.cadence[i] ?? 0),
      problems: meter.problems[i] ?? [],
    });
  }
  return { km, rows, smoothingNote: SMOOTHING_NOTE };
}

export function analyzeFit(bytes: Uint8Array): { report: FitReport; corrected: Uint8Array | null } {
  let parsed: ParsedFit;
  try {
    parsed = parseFit(bytes);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      corrected: null,
      report: withGpsIntegrityCheck(
        {
        parseError: message,
        sdkCheck: null,
        gpsCheck: null,
        weather: null,
        summary: emptySummary(),
        checks: [
          {
            id: "integrity",
            title: "文件完整性",
            status: "fail",
            evidence: `解析失败：${message}`,
            details: [],
            problems: [`文件无法解析：${message}`],
            gate: false,
          },
        ],
        simChanges: [],
        simScanBefore: 0,
        simScanAfter: 0,
        rawScanAfter: 0,
        hasSimFields: false,
        verdict: "fail",
        verdictReasons: [`文件无法解析：${message}`],
        slopeGate: false,
        slopeIssues: [],
        repairPlan: [
          {
            id: "parse-error",
            title: "文件无法解析",
            count: 1,
            fixable: false,
            description: "为什么不修：文件结构损坏或不是有效的 FIT，无法在不编造数据的前提下修复，只标注，也没有可选修复。",
            meterSegments: [],
            confidence: "low",
            defaultSelected: false,
          },
        ],
        repairPlanVersion: REPAIR_PLAN_VERSION,
        meterSummary: null,
        metrics: {
          problemMeters: null,
          over5Meters: null,
          uphillZeroPowerMeters: null,
          hrJumpCount: 0,
          pauseNonZeroCount: 0,
          startJumpCount: 0,
        },
        },
        bytes,
        bytes,
      ),
    };
  }

  const fix = inspectFile(bytes, parsed);
  const samples = extractSamples(parsed);
  const session = parsed.messages.find((m) => m.globalNum === 18) ?? null;
  const laps = parsed.messages.filter((m) => m.globalNum === 19);
  const fileId = parsed.messages.find((m) => m.globalNum === 0) ?? null;
  const deviceInfos = parsed.messages.filter((m) => m.globalNum === 23);
  const sport = parsed.messages.find((m) => m.globalNum === 12) ?? null;
  const activity = parsed.messages.find((m) => m.globalNum === 34) ?? null;

  const summary = buildSummary(parsed, samples, session, laps, fileId, deviceInfos, sport, activity);
  const checks: CheckItem[] = [];

  const meter = buildMeterAnalysis(samples);
  // v3: no recorded grade -> altitude-derived grade mapped onto the
  // samples for the grade-dependent checks (labelled as derived).
  // Repair write-back keeps using the original samples: a derived
  // grade is evidence for checking, never a value written into the file.
  const effective = effectiveGradeSamples(samples, meter);
  checks.push(checkIntegrity(parsed, fix));
  checks.push(checkDeviceSource(fileId, deviceInfos, fix));
  const slope = checkSlopeLogic(samples, meter);
  checks.push(slope);
  const cliffs = checkAltitudeCliffs(meter);
  checks.push(cliffs);
  checks.push(checkCriticalGrade(meter));
  checks.push(checkConstantAltitude(samples));
  checks.push(checkAscentCrossCheck(meter, session, laps));
  const speedSlope = checkSpeedSlopePower(
    effective.samples,
    summary,
    effective.source,
  );
  checks.push(speedSlope);
  checks.push(checkHeartRate(samples, summary));
  checks.push(checkStartHeartRateRise(samples));
  checks.push(checkStartStop(samples, parsed));
  checks.push(checkPauseEventReconciliation(samples, parsed, session));
  checks.push(checkPauseHeartRateRecovery(samples, parsed));
  checks.push(checkRestartHeartRateRise(samples, parsed));
  checks.push(checkTimerStopRecords(samples, parsed));
  checks.push(checkSpeedSecondJumps(samples));
  checks.push(checkStopStartTemplate(samples));
  checks.push(checkCadencePower(samples));
  checks.push(checkCadencePowerSwitches(samples));
  checks.push(
    checkCrossConsistency(effective.samples, meter, effective.source),
  );
  checks.push(checkConsistency(samples, session, laps, summary));
  checks.push(checkProvenanceTraces(parsed));
  checks.push(checkSensorDeviceCompleteness(samples, parsed));
  checks.push(checkSyntheticFeatures(samples, summary));

  const verdict: Verdict = checks.some((c) => c.status === "fail")
    ? "fail"
    : checks.some((c) => c.status === "warn")
      ? "warn"
      : "pass";

  // Slope gate is graded: scattered short gaps only warn, sustained or
  // high-share problems hold the record for confirmation.
  const slopeGate = slope.gate || cliffs.gate || speedSlope.gate;
  const slopeIssues: string[] = [];
  if (slope.gate) slopeIssues.push(...slope.problems);
  if (cliffs.gate) slopeIssues.push(...cliffs.problems);
  if (speedSlope.gate) slopeIssues.push(...speedSlope.problems);

  const verdictReasons = checks
    .filter((c) => c.status !== "pass")
    .map(
      (c) =>
        `${c.title}${c.status === "fail" ? "不通过" : "警告"}：${c.problems.length > 0 ? c.problems.join("；") : c.evidence}`,
    );

  const repairPlan = buildRepairPlan(samples, checks, meter, parsed);

  const report: FitReport = {
      parseError: null,
      sdkCheck: null,
      gpsCheck: null,
      // Existing weather only; adding missing weather is the async
      // ensureWeather step in weather.ts (network fetch).
      weather: existingWeatherInfo(bytes),
      summary,
      checks,
      simChanges: [],
      simScanBefore: fix.markers.length,
      simScanAfter: fix.markers.length,
      rawScanAfter: fix.rawScanAfter,
      hasSimFields: fix.markers.length > 0,
      verdict,
      verdictReasons,
      slopeGate,
      slopeIssues,
      repairPlan,
      repairPlanVersion: REPAIR_PLAN_VERSION,
      meterSummary: meter ? meter.summary : null,
      metrics: {
        problemMeters: meter
          ? meter.summary.perKm.reduce((acc, k) => acc + k.problemMeters, 0)
          : null,
        over5Meters: meter ? meter.summary.over5Meters : null,
        uphillZeroPowerMeters: meter
          ? meter.summary.uphillZeroPowerMeters
          : null,
        hrJumpCount: countHrJumps(samples),
        pauseNonZeroCount: findPauses(parsed, samples).reduce(
          (acc, p) => acc + p.nonZeroCount,
          0,
        ),
        startJumpCount: findStartJumps(samples, parsed).length,
      },
  };
  return {
    corrected: fix.corrected,
    report: withGpsIntegrityCheck(report, bytes, fix.corrected),
  };
}

function emptySummary(): FitSummary {
  return {
    startTimeUtc: null,
    startTimeBeijing: null,
    localOffsetNote: null,
    endTimeUtc: null,
    endTimeBeijing: null,
    endTimeLocal: null,
    endTimezone: null,
    endTimezoneSource: null,
    endTimeSource: null,
    distanceKm: null,
    timerSec: null,
    elapsedSec: null,
    avgSpeedKmh: null,
    maxSpeedKmh: null,
    ascentM: null,
    descentM: null,
    avgHr: null,
    maxHr: null,
    avgPower: null,
    maxPower: null,
    avgCadence: null,
    recordCount: 0,
    lapCount: 0,
    sportName: null,
    deviceNameBefore: null,
    deviceNameAfter: null,
    garminProduct: null,
    manufacturer: null,
  };
}

// Activity end instant in FIT epoch seconds. The activity/session
// message timestamp is the end; fall back to session start +
// total_elapsed_time, then to the last record sample. This is a UTC
// instant — local/Beijing renderings are the same instant expressed in
// another timezone, never the local wall clock read as Beijing time.
function activityEndFitTs(
  session: FitMessage | null,
  activity: FitMessage | null,
  samples: Sample[],
  startTs: number | null,
): { ts: number; source: string } | null {
  if (activity?.timestamp != null) {
    return { ts: activity.timestamp, source: "activity 结束 timestamp" };
  }
  if (session?.timestamp != null) {
    return { ts: session.timestamp, source: "session 结束 timestamp" };
  }
  const elapsedRaw = session ? fieldNum(session, 7) : null;
  if (startTs !== null && elapsedRaw !== null) {
    return {
      ts: startTs + Math.round(elapsedRaw / 1000),
      source: "session 开始时间 + total_elapsed_time",
    };
  }
  const last = samples[samples.length - 1];
  if (last) return { ts: last.t, source: "最后一条 record 的 timestamp" };
  return null;
}

export interface ActivityEndInfo {
  endEpochMs: number;
  source: string;
  // Track ENDPOINT for local-timezone resolution (endpoint rule
  // 2026-12-12: a cross-timezone route is judged by where it
  // finishes): the last GPS sample. Null when the file has no GPS
  // track — callers then fall back to the file's UTC offset.
  lat: number | null;
  lon: number | null;
  // UTC offset from activity.local_timestamp, when present.
  localOffsetSec: number | null;
}

// End instant + track position, read straight from the stored corrected
// bytes at upload-click time (never from a cached summary, so a repair
// that changed the file is always honoured).
export function getActivityEndInfo(bytes: Uint8Array): ActivityEndInfo | null {
  let parsed: ParsedFit;
  try {
    parsed = parseFit(bytes);
  } catch {
    return null;
  }
  const samples = extractSamples(parsed);
  const session = parsed.messages.find((m) => m.globalNum === 18) ?? null;
  const activity = parsed.messages.find((m) => m.globalNum === 34) ?? null;
  const startTs =
    (session ? fieldNum(session, 2) : null) ??
    (samples.length > 0 ? (samples[0]?.t ?? null) : null);
  const end = activityEndFitTs(session, activity, samples, startTs);
  if (end === null) return null;
  const gps = samples.filter((x) => x.lat !== null && x.lon !== null);
  const pos = gps[gps.length - 1] ?? null;
  let localOffsetSec: number | null = null;
  if (activity) {
    const localTs = fieldNum(activity, 5);
    if (localTs !== null && activity.timestamp !== null) {
      localOffsetSec = localTs - activity.timestamp;
    }
  }
  return {
    endEpochMs: (end.ts + FIT_EPOCH_OFFSET) * 1000,
    source: end.source,
    lat: pos?.lat ?? null,
    lon: pos?.lon ?? null,
    localOffsetSec,
  };
}

function buildSummary(
  parsed: ParsedFit,
  samples: Sample[],
  session: FitMessage | null,
  laps: FitMessage[],
  fileId: FitMessage | null,
  deviceInfos: FitMessage[],
  sport: FitMessage | null,
  activity: FitMessage | null,
): FitSummary {
  const s = emptySummary();
  s.recordCount = samples.length;
  s.lapCount = laps.length;

  const startTs =
    (session ? fieldNum(session, 2) : null) ??
    (samples.length > 0 ? (samples[0]?.t ?? null) : null);
  if (startTs !== null) {
    const d = fitTsToDate(startTs);
    s.startTimeUtc = `${fmtDateTime(d, "UTC")} UTC`;
    s.startTimeBeijing = `${fmtDateTime(d, "Asia/Shanghai")}（北京时间）`;
  }
  let localOffsetSec: number | null = null;
  if (activity) {
    const localTs = fieldNum(activity, 5);
    const ts = activity.timestamp;
    if (localTs !== null && ts !== null) {
      localOffsetSec = localTs - ts;
      const offsetH = localOffsetSec / 3600;
      s.localOffsetNote = `文件本地时区偏移 UTC${offsetH >= 0 ? "+" : ""}${round(offsetH, 2)}（activity.local_timestamp 推算）`;
    }
  }
  const end = activityEndFitTs(session, activity, samples, startTs);
  if (end !== null) {
    const d = fitTsToDate(end.ts);
    s.endTimeUtc = `${fmtDateTime(d, "UTC")} UTC`;
    s.endTimeBeijing = `${fmtDateTime(d, "Asia/Shanghai")}（北京时间）`;
    s.endTimeSource = end.source;
    if (localOffsetSec !== null) {
      // Local wall clock = UTC instant + the file's own UTC offset.
      s.endTimeLocal = fmtDateTime(
        new Date(d.getTime() + localOffsetSec * 1000),
        "UTC",
      );
      s.endTimezoneSource = "无 GPS 轨迹，按文件时区偏移（activity.local_timestamp）推算";
    }
  }

  if (session) {
    const dist = fieldNum(session, 9);
    if (dist !== null) s.distanceKm = round(dist / 100000, 2);
    const timer = fieldNum(session, 8);
    if (timer !== null) s.timerSec = round(timer / 1000, 0);
    const elapsed = fieldNum(session, 7);
    if (elapsed !== null) s.elapsedSec = round(elapsed / 1000, 0);
    const avgSpeed = fieldNum(session, 124) ?? fieldNum(session, 14);
    if (avgSpeed !== null) s.avgSpeedKmh = round((avgSpeed / 1000) * 3.6, 1);
    const maxSpeed = fieldNum(session, 125) ?? fieldNum(session, 15);
    if (maxSpeed !== null) s.maxSpeedKmh = round((maxSpeed / 1000) * 3.6, 1);
    s.ascentM = fieldNum(session, 22);
    s.descentM = fieldNum(session, 23);
    s.avgHr = fieldNum(session, 16);
    s.maxHr = fieldNum(session, 17);
    s.avgPower = fieldNum(session, 20);
    s.maxPower = fieldNum(session, 21);
    s.avgCadence = fieldNum(session, 18);
  }
  // Fill gaps from the record stream.
  if (s.distanceKm === null && samples.length > 0) {
    const last = samples[samples.length - 1];
    if (last && last.distance !== null) s.distanceKm = round(last.distance / 1000, 2);
  }
  if (s.avgSpeedKmh === null && s.distanceKm !== null && s.timerSec) {
    s.avgSpeedKmh = round((s.distanceKm / s.timerSec) * 3600, 1);
  }
  if (s.maxHr === null) {
    const hrs = samples.map((x) => x.hr).filter((v): v is number => v !== null && v > 0);
    if (hrs.length) {
      s.maxHr = Math.max(...hrs);
      if (s.avgHr === null) s.avgHr = Math.round(mean(hrs) ?? 0);
    }
  }
  if (s.maxPower === null || s.avgPower === null) {
    const ps = samples.map((x) => x.power).filter((v): v is number => v !== null);
    if (ps.length) {
      if (s.maxPower === null) s.maxPower = Math.max(...ps);
      if (s.avgPower === null) s.avgPower = Math.round(mean(ps) ?? 0);
    }
  }
  if (s.avgCadence === null) {
    const cs = samples
      .map((x) => x.cadence)
      .filter((v): v is number => v !== null && v > 0);
    if (cs.length) s.avgCadence = Math.round(mean(cs) ?? 0);
  }
  if (s.avgHr === null) {
    const hs = samples.map((x) => x.hr).filter((v): v is number => v !== null && v > 0);
    if (hs.length) s.avgHr = Math.round(mean(hs) ?? 0);
  }
  if (s.ascentM === null) {
    let asc = 0;
    let desc = 0;
    let seen = false;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]?.altitude;
      const b = samples[i]?.altitude;
      if (a === null || a === undefined || b === null || b === undefined) continue;
      seen = true;
      if (b > a) asc += b - a;
      else desc += a - b;
    }
    if (seen) {
      s.ascentM = Math.round(asc);
      s.descentM = Math.round(desc);
    }
  }

  const sportNameRaw = sport ? fieldStr(sport, 3) : null;
  s.sportName = sportNameRaw;

  const mainDeviceInfos = deviceInfos.filter(isMainDeviceInfo);
  const deviceNameBefore =
    (fileId ? fieldStr(fileId, 8) || null : null) ??
    mainDeviceInfos.map((d) => fieldStr(d, 27)).find((v) => v !== null && v !== "") ??
    null;
  s.deviceNameBefore = deviceNameBefore;
  s.deviceNameAfter = deviceNameBefore;

  s.garminProduct =
    (fileId ? fieldNum(fileId, 2) : null) ??
    mainDeviceInfos.map((d) => fieldNum(d, 4)).find((v) => v !== null) ??
    null;
  s.manufacturer =
    (fileId ? fieldNum(fileId, 1) : null) ??
    mainDeviceInfos.map((d) => fieldNum(d, 2)).find((v) => v !== null) ??
    null;

  void parsed;
  return s;
}

function checkIntegrity(parsed: ParsedFit, fix: ReturnType<typeof inspectFile>): CheckItem {
  const details: string[] = [];
  const problems: string[] = [];
  let status: CheckStatus = "pass";
  if (!parsed.fileCrcOk) {
    status = "warn";
    const p = "原文件 CRC 校验不通过（文件可能被改过或损坏），修正版已按原口径重算 CRC";
    details.push(p);
    problems.push(p);
  }
  if (parsed.headerCrcOk === false) {
    status = worst(status, "warn");
    const p = "原文件 header CRC 校验不通过，修正版已重算";
    details.push(p);
    problems.push(p);
  }
  if (!fix.reparseOk) {
    status = "fail";
    details.push(fix.reparseNote);
    problems.push(fix.reparseNote);
  } else {
    details.push(fix.reparseNote);
  }
  if (parsed.trailingBytes > 0) {
    details.push(`文件尾部有 ${parsed.trailingBytes} 字节多余数据（已原样保留）`);
  }
  return {
    id: "integrity",
    title: "文件完整性",
    status,
    evidence: `${parsed.messages.length} 条消息；原文件 CRC ${parsed.fileCrcOk ? "通过" : "不通过"}；${fix.reparseOk ? "修正后重新解析校验通过" : "修正后校验失败"}`,
    details,
    problems,
    gate: false,
  };
}

function checkDeviceSource(
  fileId: FitMessage | null,
  deviceInfos: FitMessage[],
  inspection: ReturnType<typeof inspectFile>,
): CheckItem {
  const details: string[] = [];
  const problems: string[] = [];
  const describe = (msg: FitMessage, label: string, primary: boolean) => {
    const file = msg.globalNum === 0;
    const manufacturer = fieldNum(msg, file ? 1 : 2);
    const product = fieldNum(msg, file ? 2 : 4);
    const name = fieldStr(msg, file ? 8 : 27);
    details.push(`${label} · 厂商 ${manufacturer ?? "未记录"} · 产品编号 ${product ?? "未记录"} · ${name || "未记录名称"}`);
    if (!primary) return;
    if (manufacturer === null) problems.push(`${label} 缺少 manufacturer`);
    if (product === null) problems.push(`${label} 缺少 product`);
    if (name === null) problems.push(`${label} 缺少 product_name`);
  };
  if (fileId) describe(fileId, "file_id", true);
  else problems.push("缺少 file_id");
  for (const msg of deviceInfos) {
    const index = fieldNum(msg, 0);
    describe(msg, `device_info（${index === 0 ? "主设备" : index === null ? "索引未记录" : "传感器 " + index}）`, index === 0);
  }
  if (!deviceInfos.some(isMainDeviceInfo)) details.push("未记录索引为 0 的主设备，未补写");
  for (const m of inspection.markers) {
    details.push(`来源标记 · ${fieldLabel(m.globalNum, m.field.num)}「${m.value}」`);
  }
  if (!inspection.markers.length && inspection.rawScanAfter > 0)
    problems.push(`字节扫描发现 ${inspection.rawScanAfter} 处疑似标记，未在字符串字段中确认，可能为二进制巧合`);
  return {
    id: "sim", title: "设备信息与来源标记",
    status: problems.length ? "warn" : "pass",
    evidence: `${fileId ? details[0] : "缺少 file_id"} · 来源标记 ${inspection.markers.length} 处，保留原样`,
    details, problems, gate: false,
  };
}

function checkSlopeLogic(samples: Sample[], meter: MeterAnalysis | null): CheckItem {
  const withGrade = samples.filter((s) => s.grade !== null);
  const withAlt = samples.filter((s) => s.altitude !== null);
  // No recorded grade but altitude + distance (v3): do NOT stop here.
  // The altitude trace defines a grade, so report the derived grade
  // and let the cliff / speed-grade-power / cross checks run on it.
  if (withGrade.length === 0 && withAlt.length > 0 && meter) {
    const derived = meter.derivedGrade.filter(
      (v, i): v is number =>
        v !== null && !meterInPause(meter, meter.startMeter + i),
    );
    if (derived.length >= 100) {
      const lo = derived.reduce((a, b) => Math.min(a, b), Infinity);
      const hi = derived.reduce((a, b) => Math.max(a, b), -Infinity);
      const evidence = `${DERIVED_GRADE_NOTE}：逐米推算 ${derived.length} 米，推算坡度范围 ${round(lo, 1)}% 至 ${round(hi, 1)}%；海拔悬崖、速度-坡度-功率、交叉一致性都已改用推算坡度继续查（见各对应项）`;
      return {
        id: "slope",
        title: "坡度逻辑（逐米）",
        status: "warn",
        evidence,
        details: [SMOOTHING_NOTE],
        problems: [
          "记录里没有坡度（grade）字段，无记录坡度；坡度检查已改用海拔推算坡度继续（不是记录值，推算与海拔同源，无法再独立互核）",
        ],
        gate: true,
      };
    }
  }
  if (withGrade.length === 0 || withAlt.length === 0 || !meter) {
    const reason =
      withGrade.length === 0 && withAlt.length === 0
        ? "记录里没有坡度（grade）也没有海拔字段，坡度无从核对"
        : withGrade.length === 0
          ? "记录里没有坡度（grade）字段，距离/海拔数据又不足以推算坡度"
          : withAlt.length === 0
            ? "记录里没有海拔字段，无法用海拔差推算坡度核对"
            : "距离数据不足，无法逐米重采样核对坡度";
    return {
      id: "slope",
      title: "坡度逻辑（逐米）",
      status: "warn",
      evidence: reason,
      details: [],
      problems: [reason],
      gate: true,
    };
  }

  const ms = meter.summary;
  if (ms.checkedMeters < 100) {
    return {
      id: "slope",
      title: "坡度逻辑（逐米）",
      status: "warn",
      evidence: `可逐米核对的距离太短（${ms.checkedMeters} 米），无法可靠判断`,
      details: [SMOOTHING_NOTE],
      problems: [`可逐米核对的距离太短（${ms.checkedMeters} 米），无法可靠判断坡度`],
      gate: true,
    };
  }

  const grades = withGrade.map((s) => s.grade ?? 0);
  const gradeMin = Math.min(...grades);
  const gradeMax = Math.max(...grades);
  const meanDiff = ms.meanAbsDiff ?? 0;

  const segDetails = [...meter.badSegments]
    .sort((a, b) => b.badMeters - a.badMeters)
    .slice(0, 5)
    .map((seg) => meterSegmentText(meter, seg));

  let status: CheckStatus = "pass";
  if (meanDiff > 3 || ms.over10Pct > 5 || ms.over5Pct > 20) status = "fail";
  else if (ms.over5Pct > 1 || meanDiff > 1.5) status = "warn";
  if (ms.jumpMeters >= 50 && status === "pass") status = "warn";

  const details = [
    `逐米核对 ${ms.checkedMeters} 米（全程 ${ms.totalMeters} 米），记录坡度范围 ${round(gradeMin, 1)}% 至 ${round(gradeMax, 1)}%`,
    SMOOTHING_NOTE,
    ...segDetails.map((s) => `问题段：${s}`),
  ];
  if (ms.jumpMeters > 0) {
    details.push(
      `坡度突变 ${ms.jumpMeters} 米（记录坡度 5 米内跳变≥10 个百分点而海拔推算基本不动）`,
    );
  }
  if (status !== "pass" && segDetails.length === 0 && ms.worstAtKm !== null) {
    details.push(
      `最差一米：第 ${ms.worstAtKm.toFixed(3)} km 处，记录与推算坡度差 ${ms.worstDiff} 个百分点`,
    );
  }

  const evidence = `逐米核对 ${ms.checkedMeters} 米：记录坡度与海拔推算平均差 ${meanDiff} 个百分点；差>5 共 ${ms.over5Meters} 米（${ms.over5Pct}%），差>10 共 ${ms.over10Meters} 米（${ms.over10Pct}%）${ms.worstAtKm !== null ? `；最差在第 ${ms.worstAtKm.toFixed(3)} km 处差 ${ms.worstDiff} 个百分点` : ""}`;
  return {
    id: "slope",
    title: "坡度逻辑（逐米）",
    status,
    evidence,
    details,
    problems:
      status === "pass"
        ? []
        : [evidence, ...segDetails.map((s) => `问题段：${s}`)],
    gate: status !== "pass",
  };
}
// ------------------------------------------- derived grade + missed checks
//
// v3 (2026-12-12), after the Spain sample (no grade field, two ±32%
// altitude cliffs, Estimated/GPX provenance, synthetic-looking data)
// sailed through with only "no grade field": a file without recorded
// grade no longer ends the slope checks. Altitude + distance still
// define a grade, so the per-metre derived grade (±15 m smoothing,
// 20 m baseline) is mapped back onto the record samples and the
// speed/grade/power and cross-consistency checks run on it, labelled
// as derived wherever they report. Files WITH recorded grade keep the
// exact original caliber — nothing below changes their slope verdict.

type GradeSource = "recorded" | "derived" | "none";

function effectiveGradeSamples(
  samples: Sample[],
  meter: MeterAnalysis | null,
): { samples: Sample[]; source: GradeSource } {
  if (samples.some((s) => s.grade !== null)) {
    return { samples, source: "recorded" };
  }
  if (!meter) return { samples, source: "none" };
  const mapped = samples.map((s) =>
    s.distance === null
      ? s
      : { ...s, grade: derivedGradeAt(meter, s.distance) },
  );
  return mapped.some((s) => s.grade !== null)
    ? { samples: mapped, source: "derived" }
    : { samples, source: "none" };
}

const DERIVED_GRADE_NOTE =
  "无记录坡度（record 里没有 grade 字段），以下为海拔推算坡度（逐米重采样，海拔 ±15 米滑动平均去噪、20 米基线），不是记录值";

function meterInPause(meter: MeterAnalysis, meterAbs: number): boolean {
  return meter.pauseRanges.some(
    (r) => meterAbs > r.startM && meterAbs < r.endM,
  );
}

// Sustained grade extremes over a fixed window, on the raw (unsmoothed)
// per-metre altitude: a 100 m window is long enough that barometric
// noise cannot fake 15%, and smoothing would only spread a real cliff
// over more metres and understate it. Windows touching a pause range
// are skipped (pause wander is not riding data).
function sustainedGradeExtremes(
  meter: MeterAnalysis,
  windowM: number,
): { max: number; min: number } | null {
  let max: number | null = null;
  let min: number | null = null;
  for (let i = 0; i + windowM < meter.count; i++) {
    const a = meter.altitude[i];
    const b = meter.altitude[i + windowM];
    if (a === null || a === undefined || b === null || b === undefined) continue;
    const startAbs = meter.startMeter + i;
    if (
      meter.pauseRanges.some(
        (r) => startAbs < r.endM && startAbs + windowM > r.startM,
      )
    ) {
      continue;
    }
    const grade = ((b - a) / windowM) * 100;
    if (max === null || grade > max) max = grade;
    if (min === null || grade < min) min = grade;
  }
  return max === null || min === null ? null : { max, min };
}

interface AltitudeCliff {
  startM: number;
  endM: number;
  startAlt: number;
  endAlt: number;
  // Most extreme 100 m-window average grade inside the segment (signed).
  peakWindowGrade: number;
  avgSpeedKmh: number | null;
  avgPower: number | null;
}

// Altitude cliffs: clusters of 100 m windows whose average grade is
// beyond ±15%. The reported segment is the true extrema pair inside
// the cluster (lowest-then-highest for an uphill cliff, reverse for
// downhill), so the km range and altitude numbers are the cliff
// itself, not an arbitrary window that happened to peak.
function findAltitudeCliffs(meter: MeterAnalysis): AltitudeCliff[] {
  const windowM = 100;
  const hot: { i: number; grade: number }[] = [];
  for (let i = 0; i + windowM < meter.count; i++) {
    const a = meter.altitude[i];
    const b = meter.altitude[i + windowM];
    if (a === null || a === undefined || b === null || b === undefined) continue;
    const startAbs = meter.startMeter + i;
    if (
      meter.pauseRanges.some(
        (r) => startAbs < r.endM && startAbs + windowM > r.startM,
      )
    ) {
      continue;
    }
    const grade = b - a; // per 100 m, numerically the % grade
    if (Math.abs(grade) > 15) hot.push({ i, grade });
  }
  const cliffs: AltitudeCliff[] = [];
  let cluster: { i: number; grade: number }[] = [];
  const flush = () => {
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    cluster = [];
    if (!first || !last) return;
    const uphill = first.grade > 0;
    const lo = first.i;
    const hi = Math.min(meter.count - 1, last.i + windowM);
    // Extrema pair in riding order.
    let anchorIdx = lo;
    let anchorVal = meter.altitude[lo] ?? 0;
    let bestA = lo;
    let bestB = lo;
    let bestDiff = 0;
    for (let i = lo; i <= hi; i++) {
      const v = meter.altitude[i];
      if (v === null || v === undefined) continue;
      if (uphill ? v < anchorVal : v > anchorVal) {
        anchorVal = v;
        anchorIdx = i;
      }
      const diff = Math.abs(v - anchorVal);
      if (diff > bestDiff) {
        bestDiff = diff;
        bestA = anchorIdx;
        bestB = i;
      }
    }
    if (bestB <= bestA || bestDiff === 0) return;
    const speeds: number[] = [];
    const powers: number[] = [];
    for (let i = bestA; i <= bestB; i++) {
      const spd = meter.speedKmh[i];
      if (spd !== null && spd !== undefined) speeds.push(spd);
      const pwr = meter.power[i];
      if (pwr !== null && pwr !== undefined) powers.push(pwr);
    }
    const peak = clusterPeak(first, last, meter, windowM, uphill);
    cliffs.push({
      startM: meter.startMeter + bestA,
      endM: meter.startMeter + bestB,
      startAlt: meter.altitude[bestA] ?? 0,
      endAlt: meter.altitude[bestB] ?? 0,
      peakWindowGrade: peak,
      avgSpeedKmh: speeds.length ? round(mean(speeds) ?? 0, 1) : null,
      avgPower: powers.length ? Math.round(mean(powers) ?? 0) : null,
    });
  };
  // Peak window grade is recomputed from the cluster span so flush()
  // does not need the cluster array after clearing it.
  function clusterPeak(
    first: { i: number; grade: number },
    last: { i: number; grade: number },
    m: MeterAnalysis,
    w: number,
    uphill: boolean,
  ): number {
    let peak = first.grade;
    for (let i = first.i; i <= last.i; i++) {
      const a = m.altitude[i];
      const b = m.altitude[i + w];
      if (a === null || a === undefined || b === null || b === undefined) continue;
      const g = b - a;
      if (uphill ? g > peak : g < peak) peak = g;
    }
    return peak;
  }
  for (const h of hot) {
    const last = cluster[cluster.length - 1];
    if (
      last &&
      (Math.sign(h.grade) !== Math.sign(last.grade) || h.i > last.i + windowM)
    ) {
      flush();
    }
    cluster.push(h);
  }
  flush();
  return cliffs;
}

function cliffText(c: AltitudeCliff): string {
  const spanM = c.endM - c.startM;
  const delta = c.endAlt - c.startAlt;
  const segGrade = spanM > 0 ? (delta / spanM) * 100 : 0;
  const uphill = delta > 0;
  return (
    `第 ${fmtKmM(c.startM)}–${fmtKmM(c.endM)} 海拔 ${round(c.startAlt, 1)}→${round(c.endAlt, 1)} 米` +
    `（${spanM} 米内${uphill ? "升" : "降"} ${round(Math.abs(delta), 1)} 米，段平均坡度 ${segGrade > 0 ? "+" : ""}${round(segGrade, 1)}%；` +
    `100 米窗口平均坡度最极端 ${c.peakWindowGrade > 0 ? "+" : ""}${round(c.peakWindowGrade, 1)}%）` +
    (c.avgSpeedKmh !== null
      ? `，当时平均速度约 ${c.avgSpeedKmh} km/h${c.avgPower !== null ? `、平均功率约 ${c.avgPower} W` : ""}`
      : "") +
    (uphill
      ? Math.abs(c.peakWindowGrade) >= 25 || (c.avgSpeedKmh ?? 0) >= 18
        ? "——真有这种坡，这个速度/功率根本上不去，判断为海拔毛刺"
        : "——100 米持续这种坡度在公路上极少见，需确认是真陡坡还是海拔毛刺"
      : Math.abs(c.peakWindowGrade) >= 25
        ? "——公路上没有这种持续陡降，判断为海拔毛刺"
        : "——100 米持续这种陡降在公路上极少见，需确认是真陡坡还是海拔毛刺")
  );
}

function checkAltitudeCliffs(meter: MeterAnalysis | null): CheckItem {
  const title = "海拔悬崖/持续坡度";
  if (!meter || !meter.altitude.some((v) => v !== null)) {
    return {
      id: "altitude-cliff",
      title,
      status: "pass",
      evidence: "无海拔/距离数据，无法核对持续坡度（坡度项已另行警告）",
      details: [],
      problems: [],
      gate: false,
    };
  }
  const cliffs = findAltitudeCliffs(meter);
  const sustained = [100, 500, 1000]
    .map((w) => {
      const ex = sustainedGradeExtremes(meter, w);
      return ex
        ? `${w} 米窗口最陡上坡 ${round(ex.max, 1)}%、最陡下坡 ${round(ex.min, 1)}%`
        : null;
    })
    .filter((v): v is string => v !== null);
  const details = [
    "口径：逐米原始海拔（不平滑，平滑会把悬崖摊薄）算固定窗口平均坡度，暂停段已排除；100 米窗口绝对值 >15% 报警并定位，段范围取段内海拔极值对。",
    ...sustained.map((s) => `持续坡度极值：${s}`),
  ];
  if (cliffs.length === 0) {
    return {
      id: "altitude-cliff",
      title,
      status: "pass",
      evidence: `没有 100 米窗口平均坡度超过 ±15% 的海拔悬崖${sustained[0] ? `（${sustained[0]}）` : ""}`,
      details,
      problems: [],
      gate: false,
    };
  }
  const problems = cliffs
    .slice(0, 8)
    .map((c) => `海拔悬崖：${cliffText(c)}。只标注、不改海拔`);
  if (cliffs.length > 8) {
    problems.push(`另有 ${cliffs.length - 8} 段海拔悬崖未逐段列出`);
  }
  return {
    id: "altitude-cliff",
    title,
    status: "warn",
    evidence: `100 米窗口平均坡度绝对值 >15% 共 ${cliffs.length} 段：${cliffs.map((c) => `第 ${fmtKmM(c.startM)} 处 ${c.peakWindowGrade > 0 ? "+" : ""}${round(c.peakWindowGrade, 1)}%`).join("，")}`,
    details,
    problems,
    // A located cliff is a clear problem segment: hold for confirmation.
    gate: true,
  };
}

// Session/lap total_ascent vs the ascent the altitude trace itself
// supports (per-metre ±15 m smoothed altitude, 3 m hysteresis). The
// hysteresis filters micro-undulation, so the derived number normally
// sits below a head unit's; only a large gap warns, and the summary is
// never rewritten from here.
function checkAscentCrossCheck(
  meter: MeterAnalysis | null,
  session: FitMessage | null,
  laps: FitMessage[],
): CheckItem {
  const title = "爬升交叉核对";
  const sessionAscent = session ? fieldNum(session, 22) : null;
  const lapAscents = laps
    .map((lap) => fieldNum(lap, 21))
    .filter((v): v is number => v !== null);
  const lapAscent =
    lapAscents.length > 0 && lapAscents.length === laps.length
      ? lapAscents.reduce((a, b) => a + b, 0)
      : null;
  const recorded = sessionAscent ?? lapAscent;
  if (!meter || recorded === null || !meter.smoothAltitude.some((v) => v !== null)) {
    return {
      id: "ascent",
      title,
      status: "pass",
      evidence:
        recorded === null
          ? "文件没有 session/lap total_ascent 汇总，爬升无从交叉核对"
          : "无海拔轨迹，爬升无从交叉核对",
      details: [],
      problems: [],
      gate: false,
    };
  }
  let derived = 0;
  let anchor: number | null = null;
  for (let i = 0; i < meter.count; i++) {
    if (meterInPause(meter, meter.startMeter + i)) {
      anchor = null;
      continue;
    }
    const v = meter.smoothAltitude[i];
    if (v === null || v === undefined) continue;
    if (anchor === null) {
      anchor = v;
      continue;
    }
    if (v - anchor >= 3) {
      derived += v - anchor;
      anchor = v;
    } else if (anchor - v >= 3) {
      anchor = v;
    }
  }
  const derivedM = Math.round(derived);
  const diff = Math.abs(recorded - derivedM);
  const pct = recorded > 0 ? (diff / recorded) * 100 : 0;
  const caliber =
    "推算口径：逐米海拔 ±15 米滑动平均平滑 + 3 米迟滞（升降不满 3 米的微起伏不计，暂停段排除），所以推算通常低于码表口径，偏差 >10% 且 >50 米才警告；只警告、不擅自改 total_ascent 汇总。";
  const details = [
    caliber,
    ...(sessionAscent !== null && lapAscent !== null
      ? [`session total_ascent ${sessionAscent} 米，圈 total_ascent 合计 ${lapAscent} 米`]
      : []),
  ];
  const evidence = `${sessionAscent !== null ? "session" : "圈合计"}爬升 ${recorded} 米 vs 海拔推算爬升 ${derivedM} 米（平滑+3米迟滞），差 ${diff} 米（${round(pct, 1)}%）`;
  if (diff > 50 && pct > 10) {
    return {
      id: "ascent",
      title,
      status: "warn",
      evidence,
      details,
      problems: [
        `${evidence}，${recorded > derivedM ? "汇总爬升明显虚高" : "汇总爬升明显偏低"}（海拔毛刺/悬崖会把汇总撑高，见海拔悬崖项）。只警告、不改汇总`,
      ],
      gate: false,
    };
  }
  return { id: "ascent", title, status: "pass", evidence, details, problems: [], gate: false };
}

// Provenance traces beyond SIM, scanned on the CORRECTED bytes so the
// report says what is still in the file the user would upload:
// Estimated/GPX/simulation wording in descriptor / sport name /
// session profile name / any other string field, GPX_* developer
// fields, the gps_metadata message count, and batch unnamed generic
// course_point messages. Annotate only — these strings and messages
// are the file's provenance; the space flags them and leaves the
// bytes alone rather than erasing source evidence.
const TRACE_WORD =
  /estimat|gpx|simulation|simulated|simulator|synthetic|generated|\bvirtual\b/i;

function checkProvenanceTraces(corrected: ParsedFit): CheckItem {
  const title = "生成/估算痕迹";
  const textTraces: string[] = [];
  const seen = new Set<string>();
  for (const s of stringFields(corrected)) {
    if (s.globalNum === 206) continue; // developer fields reported below
    const value = s.value.trim();
    if (!value || !TRACE_WORD.test(value)) continue;
    const line = `${fieldLabel(s.globalNum, s.field.num)}="${value}"`;
    if (seen.has(line)) continue;
    seen.add(line);
    textTraces.push(line);
  }
  const devNames = corrected.messages
    .filter((m) => m.globalNum === 206)
    .map((m) => fieldStr(m, 3))
    .filter((v): v is string => v !== null && v.trim() !== "");
  const devTraces = devNames.filter((n) => TRACE_WORD.test(n));
  const devOther = devNames.filter((n) => !TRACE_WORD.test(n));
  const gpsMetadataCount = corrected.messages.filter(
    (m) => m.globalNum === 160,
  ).length;
  const coursePoints = corrected.messages.filter((m) => m.globalNum === 32);
  const recordCount = corrected.messages.filter((m) => m.globalNum === 20).length;
  const unnamedGenericCoursePoints = coursePoints.filter((m) => {
    const name = fieldStr(m, 6)?.trim() ?? "";
    return fieldNum(m, 5) === 0 && name === "";
  }).length;
  const namedCoursePoints = coursePoints.filter(
    (m) => (fieldStr(m, 6)?.trim() ?? "") !== "",
  ).length;
  const coursePointShare =
    recordCount > 0 ? (unnamedGenericCoursePoints / recordCount) * 100 : 0;
  const coursePointBatch =
    unnamedGenericCoursePoints > 50 ||
    (unnamedGenericCoursePoints >= 20 && coursePointShare >= 10);
  const coursePointText =
    `course_point 共 ${coursePoints.length} 条，其中无名称 generic ${unnamedGenericCoursePoints} 条` +
    `（占 ${recordCount} 条 record 的 ${round(coursePointShare, 1)}%）、有名称 ${namedCoursePoints} 条`;
  const details: string[] = [
    "扫描范围（当前文件）：device_info.descriptor、sport.name、session.sport_profile_name 等全部字符串字段里的 Estimated/estimate/GPX/simulation/synthetic/generated/virtual 字样，field_description 开发者字段名，gps_metadata 消息数，以及 course_point 条数/类型/名称。无名称 generic course_point >50 条，或至少 20 条且占 record ≥10%，按成批路线轨迹点警告并待确认；少量有名称导航点只记录。",
  ];
  if (coursePoints.length > 0) details.push(coursePointText);
  if (devOther.length > 0) {
    details.push(
      `其他开发者字段 ${devOther.length} 个（${devOther.join("、")}），不像 GPX/估算来源，只记录`,
    );
  }
  if (gpsMetadataCount > 0 && textTraces.length === 0 && devTraces.length === 0) {
    details.push(
      `gps_metadata 消息 ${gpsMetadataCount} 条：部分真机也会写这类消息，单独出现不算生成痕迹，只记录`,
    );
  }
  const problems: string[] = [];
  for (const line of textTraces) {
    problems.push(line);
  }
  if (devTraces.length > 0) {
    problems.push(
      `GPX/估算开发者字段（field_description）：${devTraces.join("、")}`,
    );
  }
  if (coursePointBatch) {
    problems.push(
      `${coursePointText}：无名称 generic 路点成批出现，像把路线轨迹点换成 course_point 塞回活动文件，不是少量导航提示。只标注、不删除来源信息`,
    );
  }
  if (problems.length > 0 && gpsMetadataCount > 0) {
    problems.push(
      `gps_metadata 消息 ${gpsMetadataCount} 条，与上面的生成/路线痕迹同时出现`,
    );
  }
  if (problems.length === 0) {
    return {
      id: "provenance",
      title,
      status: "pass",
      evidence: `当前文件没扫到 Estimated/GPX/simulation 等生成痕迹，也没有成批无名称 generic course_point${coursePoints.length > 0 ? `（${coursePointText}）` : ""}${gpsMetadataCount > 0 ? `（gps_metadata ${gpsMetadataCount} 条，单独出现只记录）` : ""}`,
      details,
      problems: [],
      gate: false,
    };
  }
  return {
    id: "provenance",
    title,
    status: "warn",
    evidence: `当前文件有生成/估算痕迹：${[...textTraces, ...(devTraces.length ? [`开发者字段 ${devTraces.join("、")}`] : []), ...(coursePointBatch ? [coursePointText] : []), ...(gpsMetadataCount > 0 ? [`gps_metadata ${gpsMetadataCount} 条`] : [])].join("；")}。只标注、不清理`,
    details,
    problems,
    // A batch of unnamed generic course points is a clear provenance
    // problem and must hold a new record for confirmation. Read-only
    // refresh of stock records never changes their stored queue.
    gate: coursePointBatch,
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? null)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

// Synthetic/estimated-data features, hints only: each one alone has an
// innocent explanation, so a single hit stays in the details and only
// two or more together raise a warning. Never a fail, never a gate.
function checkSyntheticFeatures(
  samples: Sample[],
  summary: FitSummary,
): CheckItem {
  const title = "合成/估算特征";
  const hits: { label: string; text: string }[] = [];
  const details: string[] = [];

  // 1. Power-zero and cadence-zero sample sets exactly identical.
  const both = samples.filter((s) => s.power !== null && s.cadence !== null);
  const powerZero = both.filter((s) => s.power === 0).length;
  const cadenceZero = both.filter((s) => s.cadence === 0).length;
  const zeroMismatch = both.filter(
    (s) => (s.power === 0) !== (s.cadence === 0),
  ).length;
  if (both.length >= 1800) {
    details.push(
      `功率为 0 ${powerZero} 个采样点、踏频为 0 ${cadenceZero} 个，两组不一致的采样点 ${zeroMismatch} 个`,
    );
    if (powerZero >= 60 && zeroMismatch === 0) {
      hits.push({
        label: "功率0与踏频0完全重合",
        text: `功率为 0 与踏频为 0 的采样点集合完全重合（各 ${powerZero} 个，${both.length} 个采样点里一个不多一个不少；真功率计下坡轻踩、起脚瞬间都会有踏频非零功率为 0 的点）`,
      });
    }
  }

  // 2. Pedalling cadence median implausibly high for a whole ride.
  const pedalling = samples
    .map((s) => s.cadence)
    .filter((v): v is number => v !== null && v > 0);
  const cadMedian = median(pedalling);
  const cad100 = pedalling.filter((v) => v >= 100).length;
  if (pedalling.length >= 1800 && cadMedian !== null) {
    details.push(
      `踩踏踏频中位数 ${round(cadMedian, 1)} rpm，≥100 rpm 共 ${cad100} 秒（踩踏共 ${pedalling.length} 秒）`,
    );
    // 2026-12-13 report hint only (never a hit by itself): median at
    // or above 95, or a third-plus of pedalling time at 100+ rpm.
    if (cadMedian >= 95 || cad100 / pedalling.length >= 0.35) {
      details.push(
        `提示：踩踏踏频偏高——中位数 ${round(cadMedian, 1)} rpm，≥100 rpm 共 ${cad100} 秒（占踩踏时间 ${round((cad100 / pedalling.length) * 100, 1)}%）。只提示、不单独改变判定`,
      );
    }
    if (cadMedian >= 98) {
      hits.push({
        label: "踏频中位数异常高",
        text: `踩踏踏频中位数 ${round(cadMedian, 1)} rpm、≥100 rpm 共 ${cad100} 秒（踩踏 ${pedalling.length} 秒的一半以上时间在 98 rpm 以上，含爬坡）`,
      });
    }
  }

  // 3. Long activity with zero pause of any kind.
  const gaps = samples.filter((s, i) => {
    const prev = samples[i - 1];
    return i > 0 && prev !== undefined && s.t - prev.t > 10;
  }).length;
  if (summary.elapsedSec !== null && summary.timerSec !== null) {
    details.push(
      `总用时 ${fmtDuration(summary.elapsedSec)}、计时 ${fmtDuration(summary.timerSec)}，记录间断（>10 秒）${gaps} 处`,
    );
    if (
      summary.elapsedSec >= 7200 &&
      Math.abs(summary.elapsedSec - summary.timerSec) <= 2 &&
      gaps === 0
    ) {
      hits.push({
        label: "长时零暂停",
        text: `全程 ${fmtDuration(summary.elapsedSec)} 零暂停：计时=总用时、没有一处记录间断（红绿灯、补水、停表一次都没有）`,
      });
    }
  }

  // 4. Heart rate never moves more than 2 bpm in a second, for hours.
  let hrPairs = 0;
  let maxHrStep = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t !== 1) continue;
    if (a.hr === null || b.hr === null || a.hr === 0 || b.hr === 0) continue;
    hrPairs++;
    maxHrStep = Math.max(maxHrStep, Math.abs(b.hr - a.hr));
  }
  // 2026-12-13 channel-clamping traces, report hints only: an HR
  // channel that never moves more than 3 bpm across 10,000+ seconds,
  // and how often cadence jumps more than 30 rpm in one second.
  let cadPairs = 0;
  let cadJump30 = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t !== 1) continue;
    if (a.cadence === null || b.cadence === null) continue;
    cadPairs++;
    if (Math.abs(b.cadence - a.cadence) > 30) cadJump30++;
  }
  if (cadPairs > 0) {
    details.push(
      `踏频单秒变化：${cadPairs} 个 1 秒间隔里 |Δ踏频| >30 rpm 共 ${cadJump30} 处`,
    );
  }
  if (hrPairs >= 1800) {
    details.push(
      `心率逐秒变化：${hrPairs} 个 1 秒间隔里最大变化 ${maxHrStep} bpm` +
        (hrPairs > 10000 && maxHrStep <= 3
          ? "；提示：间隔数 >10,000 且最大变化 ≤3 bpm，疑似生成时对心率通道限幅（真心率带几小时里总会有几处 4–5 bpm 跳动）。只提示、不单独改变判定"
          : ""),
    );
    if (maxHrStep <= 2) {
      hits.push({
        label: "心率异常平滑",
        text: `心率异常平滑：${hrPairs} 个 1 秒间隔里最大只变 ${maxHrStep} bpm（真心率带几小时里总会有几处 3–5 bpm 的秒级跳动）`,
      });
    }
  }

  if (hits.length >= 2) {
    return {
      id: "synthetic",
      title,
      status: "warn",
      evidence: `合成/估算特征命中 ${hits.length} 项（${hits.map((h) => h.label).join("、")}）：单看每项都不离谱，凑在一起像估算生成的数据。只提示、不判不通过、不触发坡度门`,
      details,
      problems: hits.map((h) => h.text),
      gate: false,
    };
  }
  return {
    id: "synthetic",
    title,
    status: "pass",
    evidence:
      hits.length === 1
        ? `合成/估算特征只命中 1 项（${hits[0]?.label ?? ""}），单项有正常解释，只作详情记录`
        : "没命中合成/估算特征（功率/踏频零值重合、踏频中位数、长时零暂停、心率平滑度都查过）",
    details: hits.length === 1 ? [...details, hits[0]?.text ?? ""] : details,
    problems: [],
    gate: false,
  };
}

function checkSpeedSlopePower(
  samples: Sample[],
  summary: FitSummary,
  gradeSource: GradeSource = "recorded",
): CheckItem {
  const details: string[] =
    gradeSource === "derived"
      ? [`坡度口径：${DERIVED_GRADE_NOTE}；分档均速、上坡零功率、陡坡高速都按推算坡度算。推算坡度只作检查证据，不据此生成修复写回。`]
      : [];
  const problems: string[] = [];
  let gate = false;
  let status: CheckStatus = "pass";
  const addProblem = (text: string, gates: boolean) => {
    details.push(text);
    problems.push(text);
    if (gates) gate = true;
  };
  const moving = samples.filter((s) => s.speed !== null && s.grade !== null && s.speed > 0.5);

  const uphill = moving.filter((s) => (s.grade ?? 0) >= 4);
  const steep = moving.filter((s) => (s.grade ?? 0) >= 8);
  const flat = moving.filter((s) => Math.abs(s.grade ?? 0) < 1);
  const downhill = moving.filter((s) => (s.grade ?? 0) <= -3);
  const kmh = (arr: Sample[]) => {
    const m = mean(arr.map((s) => (s.speed ?? 0) * 3.6));
    return m === null ? null : round(m, 1);
  };
  const upKmh = kmh(uphill);
  const steepKmh = kmh(steep);
  const flatKmh = kmh(flat);
  const downKmh = kmh(downhill);

  if (upKmh !== null) {
    details.push(
      `平均速度：上坡（≥4%）${upKmh} km/h（${uphill.length} 点）${flatKmh !== null ? `，平路 ${flatKmh} km/h` : ""}${downKmh !== null ? `，下坡（≤-3%）${downKmh} km/h` : ""}${steepKmh !== null ? `，陡坡（≥8%）${steepKmh} km/h` : ""}`,
    );
  }

  // Uphill speed physically implausible / decoupled from grade.
  const steepFast = moving.filter((s) => (s.grade ?? 0) >= 5 && (s.speed ?? 0) * 3.6 > 30);
  if (upKmh !== null && uphill.length >= 30) {
    if (upKmh > 30) {
      status = "fail";
      addProblem(`上坡（≥4%）平均速度 ${upKmh} km/h，陡坡不降速，速度与坡度系统性脱钩`, true);
    } else if (flatKmh !== null && upKmh >= flatKmh) {
      status = "fail";
      addProblem(`上坡平均速度 ${upKmh} km/h 不低于平路 ${flatKmh} km/h，速度与坡度脱钩`, true);
    } else if (flatKmh !== null && upKmh > flatKmh - 3) {
      status = worst(status, "warn");
      addProblem(`上坡平均速度 ${upKmh} km/h 只比平路 ${flatKmh} km/h 慢不到 3 km/h，降速不明显`, true);
    }
  }
  if (steepFast.length >= 30) {
    status = "fail";
    // Locate the longest sustained stretch.
    let bestStart = steepFast[0];
    let bestLen = 0;
    let runStart = steepFast[0];
    let runLen = 1;
    for (let i = 1; i < steepFast.length; i++) {
      const prev = steepFast[i - 1];
      const cur = steepFast[i];
      if (prev && cur && cur.t - prev.t <= 3) {
        runLen++;
      } else {
        if (runLen > bestLen) {
          bestLen = runLen;
          bestStart = runStart;
        }
        runStart = cur;
        runLen = 1;
      }
    }
    if (runLen > bestLen) {
      bestLen = runLen;
      bestStart = runStart;
    }
    const t0 = samples[0]?.t ?? 0;
    addProblem(
      `坡度≥5% 却速度>30 km/h 的采样点 ${steepFast.length} 个${bestStart ? `，最长一段从开始后 ${fmtClock(bestStart.t - t0)}${bestStart.distance !== null ? `、第 ${fmtKmM(bestStart.distance)} 处` : ""} 起持续约 ${bestLen} 秒` : ""}`,
      true,
    );
  } else if (steepFast.length > 0) {
    details.push(`坡度≥5% 且速度>30 km/h 的采样点 ${steepFast.length} 个（少量，可能是坡度噪声）`);
  }

  // Uphill zero power, graded — with the slope-gate caliber fixed
  // 2026-12-12: points the repair classification calls true coasting
  // (cadence 0, speed dropping, or no valid power either side) are
  // EXCLUDED from the gate. Only non-coast zero-power points can hold
  // a record: a sustained segment (>=10 s), or many medium gaps
  // totalling a high share. Scattered short non-coast gaps only warn.
  const powerGaps = findPowerGaps(samples);
  if (powerGaps.zeroCount > 0) {
    const segSource =
      powerGaps.gateCount > 0 ? powerGaps.gateSegments : powerGaps.zeroSegments;
    const segText = segSource
      .slice(0, 5)
      .map((seg) => describeSegment(samples, seg))
      .join("；");
    const coastNote =
      powerGaps.coastZeroCount > 0
        ? `另有 ${powerGaps.coastZeroCount} 个上坡零功率点判定为真滑行（踏频为 0 且速度在掉、或前后没有有效功率，与修复计划同一口径），不计入坡度门；`
        : "";
    const summaryText =
      `上坡（≥2%）非真滑行零功率：${powerGaps.gateCount} 个采样点` +
      `（上坡零功率共 ${powerGaps.zeroCount} 个），` +
      `占上坡采样 ${round(powerGaps.gatePct, 2)}%，最长连续 ${powerGaps.gateLongestSec} 秒。` +
      coastNote +
      `拦门槛只算非真滑行点：最长连续≥10秒，或占比≥2%且非真滑行零功率点≥30个、最长连续≥5秒，才停待确认；散点短缺口只提示不拦` +
      (segText
        ? `。${powerGaps.gateCount > 0 ? "非真滑行问题段" : "真滑行段"}：${segText}`
        : "");
    const gates =
      powerGaps.gateLongestSec >= 10 ||
      (powerGaps.gatePct >= 2 &&
        powerGaps.gateCount >= 30 &&
        powerGaps.gateLongestSec >= 5);
    if (gates) {
      status =
        powerGaps.gatePct >= 10 || powerGaps.gateLongestSec >= 60
          ? "fail"
          : worst(status, "warn");
      addProblem(summaryText, true);
    } else if (powerGaps.gateCount > 30 || powerGaps.gateLongestSec >= 5) {
      status = worst(status, "warn");
      addProblem(`${summaryText}。散点短缺口，只提示、不触发坡度门`, false);
    } else {
      details.push(
        powerGaps.coastZeroCount > 0
          ? gradeSource === "derived"
            ? `${summaryText}。真滑行点不拦人；推算坡度只作检查证据，这类零功率点不生成修复项`
            : `${summaryText}。真滑行点不拦人，修复计划里列了为什么不自动补功率，并给了中置信可选插值（默认不勾选）`
          : summaryText,
      );
    }
  }

  // Absurd average speed / near-constant speed.
  const speeds = samples
    .map((s) => s.speed)
    .filter((v): v is number => v !== null && v > 0.5)
    .map((v) => v * 3.6);
  const speedMean = mean(speeds);
  let cv: number | null = null;
  if (speedMean !== null && speeds.length > 10) {
    const variance = mean(speeds.map((v) => (v - speedMean) ** 2)) ?? 0;
    cv = Math.sqrt(variance) / speedMean;
  }
  const avgKmh = summary.avgSpeedKmh;
  if (avgKmh !== null) {
    if (avgKmh > 50) {
      status = "fail";
      addProblem(`全程均速 ${avgKmh} km/h，离谱`, false);
    } else if (avgKmh > 42 && cv !== null && cv < 0.1) {
      status = "fail";
      addProblem(`全程均速 ${avgKmh} km/h 且速度几乎恒定（变异系数 ${round(cv, 3)}），近定速巡航不合常理`, false);
    } else if (avgKmh > 42) {
      status = worst(status, "warn");
      addProblem(`全程均速 ${avgKmh} km/h，明显偏高`, false);
    }
  }

  const caliber = gradeSource === "derived" ? "（海拔推算坡度）" : "";
  const evidence =
    caliber +
    (upKmh !== null
      ? `上坡均速 ${upKmh} km/h${flatKmh !== null ? ` / 平路 ${flatKmh} km/h` : ""}${avgKmh !== null ? `；全程均速 ${avgKmh} km/h` : ""}`
      : avgKmh !== null
        ? `全程均速 ${avgKmh} km/h${flatKmh !== null ? `，平路均速 ${flatKmh} km/h` : ""}；无≥4%上坡采样，未做上坡降速核对`
        : "速度/坡度采样不足");
  if (moving.length < 30 && status === "pass") {
    status = "warn";
    addProblem(
      `带${gradeSource === "derived" ? "推算" : ""}坡度的移动采样点只有 ${moving.length} 个，速度-坡度核对不充分`,
      true,
    );
  }
  return { id: "speed-slope", title: "速度-坡度-功率", status, evidence, details, problems, gate };
}

function checkHeartRate(samples: Sample[], summary: FitSummary): CheckItem {
  const details: string[] = [];
  let status: CheckStatus = "pass";
  const withHr = samples.filter((s) => s.hr !== null && s.hr > 0);
  if (withHr.length === 0) {
    return {
      id: "hr",
      title: "心率",
      status: "warn",
      evidence: "记录里没有心率数据",
      details: [],
      problems: ["记录里没有心率数据"],
      gate: false,
    };
  }

  let jumps = 0;
  let worstJump = 0;
  let restartSame = 0;
  const t0 = samples[0]?.t ?? 0;
  const jumpExamples: string[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || a.hr === null || b.hr === null || a.hr === 0 || b.hr === 0) continue;
    const dt = b.t - a.t;
    const dhr = Math.abs(b.hr - a.hr);
    if (dt >= 1 && dt <= 2 && dhr >= 20) {
      jumps++;
      if (dhr > worstJump) worstJump = dhr;
      if (jumpExamples.length < 3) {
        jumpExamples.push(
          `开始后 ${fmtClock(b.t - t0)}${b.distance !== null ? `、第 ${fmtKmM(b.distance)} 处` : ""}：${a.hr}→${b.hr} bpm（${dt} 秒跳 ${dhr}）`,
        );
      }
    }
    if (dt > 120 && a.hr === b.hr) restartSame++;
  }
  if (jumps > 0) {
    status = worst(status, "warn");
    details.push(`心率 1–2 秒跳变 ≥20 bpm 共 ${jumps} 处，最大跳 ${worstJump} bpm`, ...jumpExamples);
  }
  if (restartSame > 0) {
    status = worst(status, "warn");
    details.push(`停表长休息（>2 分钟）后心率与停前完全相同 ${restartSame} 处，像是数据被拼接`);
  }

  const maxHr = summary.maxHr;
  if (maxHr !== null && maxHr > 190) {
    status = worst(status, "warn");
    details.push(
      maxHr > 198
        ? `最高心率 ${maxHr} bpm，远超 190 上限，很可疑`
        : `最高心率 ${maxHr} bpm，略超 190 上限`,
    );
  }

  const highPowerLowHr = samples.filter(
    (s) => (s.power ?? 0) >= 250 && s.hr !== null && s.hr > 0 && s.hr < 110,
  );
  if (highPowerLowHr.length > 60) {
    status = worst(status, "warn");
    details.push(
      `功率 ≥250W 但心率 <110 bpm 的采样点 ${highPowerLowHr.length} 个，高功率低心率成段出现`,
    );
  }

  return {
    id: "hr",
    title: "心率",
    status,
    evidence: `平均 ${summary.avgHr ?? "—"} bpm，最高 ${maxHr ?? "—"} bpm；跳变 ${jumps} 处`,
    details,
    problems: status === "pass" ? [] : [...details],
    gate: false,
  };
}

// Segment starts: activity start, first sample after a >10 s record gap,
// and first sample at/after a timer restart event (stop -> start). The
// timer-event boundary matters when the device kept recording during the
// pause: record gaps alone would miss an instant-peak restart.
function segmentStartIndices(samples: Sample[], parsed?: ParsedFit): number[] {
  const starts = new Set<number>([0]);
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (a && b && b.t - a.t > 10) starts.add(i);
  }
  if (parsed) {
    let stopped = false;
    for (const msg of parsed.messages) {
      if (msg.globalNum !== 21 || msg.timestamp === null) continue;
      if (fieldNum(msg, 0) !== 0) continue;
      const eventType = fieldNum(msg, 1);
      if (eventType === 1 || eventType === 4) stopped = true;
      else if (eventType === 0 && stopped) {
        stopped = false;
        const idx = samples.findIndex((s) => s.t >= (msg.timestamp ?? 0));
        if (idx > 0) starts.add(idx);
      }
    }
  }
  return [...starts].sort((a, b) => a - b);
}

function checkStartStop(samples: Sample[], parsed?: ParsedFit): CheckItem {
  const details: string[] = [];
  let status: CheckStatus = "pass";
  if (samples.length === 0) {
    return {
      id: "start-stop",
      title: "起步与停表",
      status: "warn",
      evidence: "没有逐秒记录",
      details,
      problems: ["没有逐秒记录，无法核对起步与停表"],
      gate: false,
    };
  }
  const t0 = samples[0]?.t ?? 0;

  // Split into segments by record gaps and timer restart events.
  const starts = segmentStartIndices(samples, parsed);
  const segments: Sample[][] = starts.map((start, i) =>
    samples.slice(start, starts[i + 1] ?? samples.length),
  );

  // Pause-segment problems: non-zero channels / distance creep while the
  // timer was stopped, and HR frozen through the pause.
  if (parsed) {
    for (const p of findPauses(parsed, samples)) {
      if (p.nonZeroCount > 0 || p.creepM > 20) {
        status = worst(status, "warn");
        details.push(
          `暂停段${pauseSegmentText(samples, p)}：停表期间速度/功率/踏频应归零、距离应冻结`,
        );
      }
      if (p.hrFrozenValue !== null) {
        status = worst(status, "warn");
        details.push(
          `暂停段${pauseSegmentText(samples, p)}：心率冻结不变，休息时应平滑下降、重启后回升`,
        );
      }
    }
  }

  segments.forEach((seg, segIdx) => {
    const first = seg[0];
    if (!first || first.speed === null) return;
    const firstKmh = first.speed * 3.6;
    // Biggest speed jump within the first 5 seconds of the segment.
    let maxJump = 0;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1];
      const b = seg[i];
      if (!a || !b || a.speed === null || b.speed === null) continue;
      if (b.t - first.t > 5) break;
      if (b.t - a.t <= 2) maxJump = Math.max(maxJump, b.speed - a.speed);
    }
    const label =
      segIdx === 0
        ? "起步"
        : `停表重启（开始后 ${fmtClock(first.t - t0)}）`;
    if (first.speed > 9) {
      status = "fail";
      details.push(
        `${label}第一采样点速度已达 ${round(firstKmh, 1)} km/h，瞬间满速，没有渐加速过程`,
      );
    } else if (maxJump > 6) {
      status = "fail";
      details.push(
        `${label}后 5 秒内速度瞬间跳升 ${round(maxJump * 3.6, 1)} km/h，不是渐加速`,
      );
    } else if (first.speed > 6) {
      status = worst(status, "warn");
      details.push(`${label}第一采样点速度 ${round(firstKmh, 1)} km/h，起步偏快`);
    }
  });

  const lastSample = samples[samples.length - 1];
  if (lastSample && lastSample.speed !== null && lastSample.speed > 8) {
    status = worst(status, "warn");
    details.push(
      `结尾在 ${round(lastSample.speed * 3.6, 1)} km/h 高速中截断，没有减速收尾`,
    );
  }

  const firstSpeed = samples[0]?.speed;
  return {
    id: "start-stop",
    title: "起步与停表",
    status,
    evidence: `${segments.length} 段（停表 ${segments.length - 1} 次）；起步速度 ${firstSpeed !== null && firstSpeed !== undefined ? `${round(firstSpeed * 3.6, 1)} km/h` : "未知"}；结尾速度 ${lastSample?.speed !== null && lastSample?.speed !== undefined ? `${round(lastSample.speed * 3.6, 1)} km/h` : "未知"}`,
    details,
    problems: status === "pass" ? [] : [...details],
    gate: false,
  };
}

interface TimerStopInterval {
  startT: number;
  endT: number;
}

interface StationarySegment {
  samples: Sample[];
  first: Sample;
  last: Sample;
  intervalSec: number;
  event: TimerStopInterval | null;
}

function timerStopIntervals(parsed: ParsedFit): TimerStopInterval[] {
  const intervals: TimerStopInterval[] = [];
  let stopT: number | null = null;
  for (const msg of parsed.messages) {
    if (msg.globalNum !== 21 || msg.timestamp === null) continue;
    if (fieldNum(msg, 0) !== 0) continue; // timer events only
    const eventType = fieldNum(msg, 1);
    if (eventType === 1 || eventType === 4) {
      if (stopT === null) stopT = msg.timestamp;
    } else if (eventType === 0 && stopT !== null) {
      if (msg.timestamp > stopT) {
        intervals.push({ startT: stopT, endT: msg.timestamp });
      }
      stopT = null;
    }
  }
  return intervals;
}

// Interior stationary segments only: speed below 0.5 km/h, distance
// frozen within a metre, and at least ten seconds between the first
// and last sample. Boundary stops are excluded because waiting before
// departure or after finishing is not a mid-ride pause-accounting
// problem. A timer interval aligns when both boundaries are within
// three seconds of the sampled stop.
function findStationarySegments(
  samples: Sample[],
  parsed: ParsedFit,
): StationarySegment[] {
  const runs: Sample[][] = [];
  let current: Sample[] = [];
  const flush = () => {
    if (current.length > 0) runs.push(current);
    current = [];
  };
  for (const sample of samples) {
    const stationary =
      sample.speed !== null && sample.speed * 3.6 < 0.5;
    if (!stationary) {
      flush();
      continue;
    }
    const previous = current[current.length - 1];
    if (previous && sample.t - previous.t > 2) flush();
    current.push(sample);
  }
  flush();
  const events = timerStopIntervals(parsed);
  const firstSample = samples[0];
  const lastSample = samples[samples.length - 1];
  return runs.flatMap((run) => {
    const first = run[0];
    const last = run[run.length - 1];
    if (!first || !last || first === firstSample || last === lastSample) {
      return [];
    }
    const intervalSec = last.t - first.t;
    if (intervalSec < 10) return [];
    const distances = run
      .map((s) => s.distance)
      .filter((v): v is number => v !== null);
    if (
      distances.length > 0 &&
      Math.max(...distances) - Math.min(...distances) > 1
    ) {
      return [];
    }
    const event =
      events.find(
        (e) =>
          Math.abs(e.startT - first.t) <= 3 &&
          Math.abs(e.endT - last.t) <= 3,
      ) ?? null;
    return [{ samples: run, first, last, intervalSec, event }];
  });
}

function stationarySegmentText(
  samples: Sample[],
  segment: StationarySegment,
): string {
  const t0 = samples[0]?.t ?? segment.first.t;
  const where =
    segment.first.distance !== null
      ? `第 ${fmtKmM(segment.first.distance)} 处`
      : "距离未知处";
  return (
    `${where}静止约 ${segment.intervalSec + 1} 秒` +
    `（开始后 ${fmtClock(segment.first.t - t0)}，${segment.samples.length} 个采样点、` +
    `首末间隔 ${segment.intervalSec} 秒，速度 <0.5 km/h 且距离冻结）`
  );
}

function checkPauseEventReconciliation(
  samples: Sample[],
  parsed: ParsedFit,
  session: FitMessage | null,
): CheckItem {
  const title = "停顿与 timer event 对账";
  const segments = findStationarySegments(samples, parsed);
  const events = timerStopIntervals(parsed);
  const elapsedRaw = session ? fieldNum(session, 7) : null;
  const timerRaw = session ? fieldNum(session, 8) : null;
  const movingRaw = session ? fieldNum(session, 59) : null;
  const elapsedSec = elapsedRaw === null ? null : Math.round(elapsedRaw / 1000);
  const timerSec = timerRaw === null ? null : Math.round(timerRaw / 1000);
  const movingSec = movingRaw === null ? null : Math.round(movingRaw / 1000);
  const eventSec = events.reduce((acc, e) => acc + (e.endT - e.startT), 0);
  const unaligned = segments.filter((s) => s.event === null);
  const aligned = segments.filter((s) => s.event !== null);
  const unalignedSec = unaligned.reduce((acc, s) => acc + s.intervalSec, 0);
  const details = [
    "口径：只看活动中段速度 <0.5 km/h、距离冻结（范围 ≤1 米）、首末至少 10 秒的静止段；timer stop/start 两端都在 3 秒内才算对齐。全部静止段都没有 event 可以是未开自动暂停，只记录；有的有、有的没有才警告。只标注、不改 event。",
    ...segments.map(
      (s) =>
        `${stationarySegmentText(samples, s)}：${s.event ? `有对齐的 timer stop/start（event 间隔 ${s.event.endT - s.event.startT} 秒）` : "没有对齐的 timer stop/start"}`,
    ),
    elapsedSec !== null && timerSec !== null
      ? `时间对账：elapsed ${elapsedSec} 秒 - timer ${timerSec} 秒 = ${elapsedSec - timerSec} 秒；timer stop/start event 合计 ${eventSec} 秒（${events.length} 段：${events.length ? events.map((e) => `${e.endT - e.startT} 秒`).join(" + ") : "无"}）`
      : "时间对账：session 缺 elapsed/timer，无法核对 elapsed-timer",
    timerSec !== null && movingSec !== null
      ? `时间对账：timer ${timerSec} 秒 - moving ${movingSec} 秒 = ${timerSec - movingSec} 秒；无 event 静止段首末间隔合计 ${unalignedSec} 秒（${unaligned.length} 段：${unaligned.length ? unaligned.map((s) => `${s.intervalSec} 秒`).join(" + ") : "无"}）。moving 的低速口径各设备可不同，这里只展示对账，不单独据此报警`
      : "时间对账：session 缺 timer/total_moving_time，无法核对 timer-moving",
  ];
  if (segments.length === 0) {
    return {
      id: "pause-events",
      title,
      status: "pass",
      evidence: "活动中段没有至少 10 秒、距离冻结的静止段",
      details,
      problems: [],
      gate: false,
    };
  }
  if (aligned.length > 0 && unaligned.length > 0) {
    const problems = unaligned.map(
      (s) =>
        `停顿口径不一致：${stationarySegmentText(samples, s)}没有 timer stop/start event；同文件另有 ${aligned.length} 段静止有对齐 event。只标注、不改 event`,
    );
    return {
      id: "pause-events",
      title,
      status: "warn",
      evidence: `${segments.length} 段中段静止：${aligned.length} 段有 timer event、${unaligned.length} 段没有，口径不一致`,
      details,
      problems,
      gate: false,
    };
  }
  return {
    id: "pause-events",
    title,
    status: "pass",
    evidence:
      aligned.length === segments.length
        ? `${segments.length} 段中段静止都有对齐的 timer stop/start event`
        : `${segments.length} 段中段静止都没有 timer event，口径一致（可为未开自动暂停）`,
    details,
    problems: [],
    gate: false,
  };
}

function checkPauseHeartRateRecovery(
  samples: Sample[],
  parsed: ParsedFit,
): CheckItem {
  const title = "停顿心率回落";
  const segments = findStationarySegments(samples, parsed);
  const details = [
    "口径：活动中段静止段从首个有效心率看到静止结束（最长看首分钟）；1 分钟内回落 >35 bpm 警告。只标注、不改心率。",
  ];
  const problems: string[] = [];
  let measured = 0;
  for (const segment of segments) {
    const withHr = segment.samples.filter(
      (s) => s.hr !== null && s.hr > 0,
    );
    const first = withHr[0];
    if (!first || first.hr === null) continue;
    const withinMinute = withHr.filter((s) => s.t <= first.t + 60);
    const last = withinMinute[withinMinute.length - 1];
    if (!last || last.hr === null || last.t <= first.t) continue;
    measured++;
    const drop = first.hr - last.hr;
    const line =
      `${stationarySegmentText(samples, segment)}：心率 ${first.hr}→${last.hr} bpm` +
      `（${last.t - first.t} 秒内${drop >= 0 ? `回落 ${drop}` : `上升 ${Math.abs(drop)}`} bpm）`;
    details.push(line);
    if (drop > 35) {
      problems.push(`${line}，回落过快。只标注、不改心率`);
    }
  }
  if (problems.length > 0) {
    return {
      id: "pause-hr-recovery",
      title,
      status: "warn",
      evidence: `${problems.length} 段静止心率在 1 分钟内回落超过 35 bpm`,
      details,
      problems,
      gate: false,
    };
  }
  return {
    id: "pause-hr-recovery",
    title,
    status: "pass",
    evidence:
      measured > 0
        ? `${measured} 段中段静止的心率回落都没有超过 35 bpm/分钟`
        : "没有可核对心率回落的中段静止段",
    details,
    problems: [],
    gate: false,
  };
}


// ------------------------------------------------- 2026-12-13 misses
// Seven items an independent review of the 113.29 km coastal sample
// found that the space did not report. All annotate-only: none of them
// auto-repairs anything or creates a repair-plan item. REPAIR_PLAN_VERSION
// deliberately stays 5 (user rule 2026-12-13): stored stock reports are
// NOT read-only refreshed into these checks; they take effect only on a
// new upload or a user-initiated recheck/repair, and no existing record's
// status, schedule, or handover state moves because of this change.

// 1. One-second speed jumps. Distance in generated files is often the
// integral of speed, so consistency checks pass while the speed channel
// itself accelerates at 4+ m/s² again and again.
function checkSpeedSecondJumps(samples: Sample[]): CheckItem {
  const title = "速度单秒跳变";
  let pairs = 0;
  let over5 = 0;
  let over8 = 0;
  let over10 = 0;
  let max: { delta: number; from: number; to: number; distance: number | null } | null =
    null;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t !== 1) continue;
    if (a.speed === null || b.speed === null) continue;
    pairs++;
    const from = a.speed * 3.6;
    const to = b.speed * 3.6;
    const delta = to - from;
    const abs = Math.abs(delta);
    if (abs > 5) over5++;
    if (abs > 8) over8++;
    if (abs > 10) over10++;
    if (!max || abs > Math.abs(max.delta)) {
      max = { delta, from, to, distance: b.distance };
    }
  }
  const maxText = max
    ? `最大一秒 ${max.delta > 0 ? "+" : ""}${round(max.delta, 1).toFixed(1)} km/h` +
      `（${round(max.from, 1).toFixed(1)}→${round(max.to, 1).toFixed(1)} km/h` +
      `${max.distance !== null ? `，第 ${fmtKmM(max.distance)} 处` : "，距离未知处"}）`
    : "没有可核对的相邻 1 秒速度采样";
  const details = [
    "口径：相邻 1 秒采样（时间戳正好差 1 秒、两点都有速度）的 |Δ速度|；>10 km/h/s 达到 5 处，或最大值 ≥15 km/h/s，警告。正常骑行单秒加减速很少超过 5 km/h，反复出现两位数跳变不像真实速度通道。只标注、不改速度、不生成修复项。",
    `${pairs} 个 1 秒间隔：|Δ速度| >5 km/h 共 ${over5} 处、>8 km/h 共 ${over8} 处、>10 km/h 共 ${over10} 处；${maxText}`,
  ];
  if (over10 >= 5 || (max !== null && Math.abs(max.delta) >= 15)) {
    return {
      id: "speed-second-jumps",
      title,
      status: "warn",
      evidence: `速度单秒跳变 >10 km/h 共 ${over10} 处（>5 共 ${over5} 处），${maxText}`,
      details,
      problems: [
        `速度单秒跳变过猛：>5 km/h/s ${over5} 处、>8 ${over8} 处、>10 ${over10} 处，${maxText}。只标注、不改速度`,
      ],
      gate: false,
    };
  }
  return {
    id: "speed-second-jumps",
    title,
    status: "pass",
    evidence:
      pairs > 0
        ? `速度单秒跳变 >10 km/h 共 ${over10} 处、最大值未到 15 km/h/s（三档处数与最大值位置见详情）`
        : "没有相邻 1 秒速度采样，无法核对单秒跳变",
    details,
    problems: [],
    gate: false,
  };
}

// 2. Heart-rate rebound after a long stop. The pause-recovery check only
// looks at falling too fast; a generated curve can also climb straight
// back to the pre-stop level within a minute of restarting.
function checkRestartHeartRateRise(
  samples: Sample[],
  parsed: ParsedFit,
): CheckItem {
  const title = "重启心率回升";
  const segments = findStationarySegments(samples, parsed).filter(
    (s) => s.intervalSec >= 60,
  );
  const details = [
    "口径：活动中段至少 60 秒的静止段（速度 <0.5 km/h、距离冻结）；停前心率 = 静止前最后一个有效心率，重启时心率 = 静止段最后一个有效心率，重启后 30/60 秒取该时刻（3 秒内）的采样。重启后 60 秒升幅 ≥20 bpm，或 60 秒内涨回停前水平，警告；静止末尾从最低点到重启时已上涨 ≥8 bpm 在详情提示。只标注、不改心率、不生成修复项。",
  ];
  const problems: string[] = [];
  let measured = 0;
  for (const segment of segments) {
    const withHr = segment.samples.filter((s) => s.hr !== null && s.hr > 0);
    const lastHr = withHr[withHr.length - 1];
    if (!lastHr || lastHr.hr === null) continue;
    const firstIdx = samples.indexOf(segment.first);
    let preHr: number | null = null;
    for (let i = firstIdx - 1; i >= 0; i--) {
      const hr = samples[i]?.hr;
      if (hr !== null && hr !== undefined && hr > 0) {
        preHr = hr;
        break;
      }
    }
    const minHr = Math.min(...withHr.map((s) => s.hr ?? Infinity));
    const restartHr = lastHr.hr;
    const restartT = segment.last.t;
    const atOffset = (sec: number): number | null => {
      const target = restartT + sec;
      let best: Sample | null = null;
      for (const s of samples) {
        if (s.t < target - 3) continue;
        if (s.t > target + 3) break;
        if (s.hr === null || s.hr <= 0) continue;
        if (!best || Math.abs(s.t - target) < Math.abs(best.t - target)) best = s;
      }
      return best?.hr ?? null;
    };
    const hr30 = atOffset(30);
    const hr60 = atOffset(60);
    const within60 = samples
      .filter((s) => s.t > restartT && s.t <= restartT + 60)
      .map((s) => s.hr)
      .filter((v): v is number => v !== null && v > 0);
    const maxWithin60 = within60.length > 0 ? Math.max(...within60) : null;
    measured++;
    const rise60 = hr60 === null ? null : hr60 - restartHr;
    const tailRise = restartHr - minHr;
    const line =
      `${stationarySegmentText(samples, segment)}：停前心率 ${preHr ?? "未知"}、` +
      `静止最低 ${minHr}、重启时 ${restartHr}` +
      `、重启后 30 秒 ${hr30 ?? "无采样"}、60 秒 ${hr60 ?? "无采样"} bpm` +
      (rise60 !== null ? `（60 秒升幅 ${rise60 >= 0 ? "+" : ""}${rise60} bpm）` : "") +
      (tailRise >= 8
        ? `；提示：还没重启，心率已从静止最低点 ${minHr} 自己涨回 ${restartHr}（+${tailRise} bpm）`
        : "");
    details.push(line);
    const tooFast = rise60 !== null && rise60 >= 20;
    const backToPre =
      preHr !== null && maxWithin60 !== null && maxWithin60 >= preHr;
    if (tooFast || backToPre) {
      problems.push(
        `${line}，${tooFast ? "重启后 60 秒升幅 ≥20 bpm" : ""}` +
          `${tooFast && backToPre ? "，且" : ""}` +
          `${backToPre ? `60 秒内已涨回停前水平（最高 ${maxWithin60} ≥ 停前 ${preHr} bpm）` : ""}` +
          "，回升过快。只标注、不改心率",
      );
    }
  }
  if (problems.length > 0) {
    return {
      id: "restart-hr-rise",
      title,
      status: "warn",
      evidence: `${problems.length} 段长静止重启后心率回升过快（60 秒升幅 ≥20 bpm 或涨回停前水平）`,
      details,
      problems,
      gate: false,
    };
  }
  return {
    id: "restart-hr-rise",
    title,
    status: "pass",
    evidence:
      measured > 0
        ? `${measured} 段至少 60 秒静止的重启心率回升都在合理范围（逐段数字见详情）`
        : "没有至少 60 秒、可核对心率的中段静止段",
    details,
    problems: [],
    gate: false,
  };
}

// 3. Records written while the timer was stopped. A real computer
// normally writes no records between timer stop and start; hundreds of
// 1 Hz records with position/altitude/distance frozen identical is a
// generation trace, even when the stop itself aligns with the events.
function checkTimerStopRecords(
  samples: Sample[],
  parsed: ParsedFit,
): CheckItem {
  const title = "停表记录形态";
  const intervals = timerStopIntervals(parsed);
  const details = [
    "口径：timer stop/start 区间内（含两端）的 record 条数；≥120 条逐秒记录且位置（散布 ≤5 米）/海拔（范围 ≤1 米）/距离（范围 ≤1 米）基本冻结，警告。真实码表停表一般不产生记录，就算产生 GPS 也会有漂移。只标注、不删记录、不生成修复项。",
  ];
  if (intervals.length === 0) {
    return {
      id: "timer-stop-records",
      title,
      status: "pass",
      evidence: "没有 timer stop/start event，无停表区间可核对记录形态",
      details,
      problems: [],
      gate: false,
    };
  }
  const problems: string[] = [];
  for (const interval of intervals) {
    const inside = samples.filter(
      (s) => s.t >= interval.startT && s.t <= interval.endT,
    );
    const duration = interval.endT - interval.startT;
    const range = (values: (number | null)[]): number | null => {
      const present = values.filter((v): v is number => v !== null);
      return present.length > 0 ? Math.max(...present) - Math.min(...present) : null;
    };
    const distRange = range(inside.map((s) => s.distance));
    const altRange = range(inside.map((s) => s.altitude));
    const positioned = inside.filter((s) => s.lat !== null && s.lon !== null);
    const anchor = positioned[0];
    const posSpread =
      anchor && positioned.length > 0
        ? Math.max(...positioned.map((s) => haversineM(anchor, s) ?? 0))
        : null;
    const where =
      inside[0]?.distance !== null && inside[0]?.distance !== undefined
        ? `第 ${fmtKmM(inside[0].distance)} 处`
        : "距离未知处";
    const frozenText =
      `距离范围 ${distRange === null ? "无数据" : `${round(distRange, 2)} 米`}、` +
      `海拔范围 ${altRange === null ? "无数据" : `${round(altRange, 2)} 米`}、` +
      `位置散布 ${posSpread === null ? "无 GPS" : `${round(posSpread, 1)} 米`}`;
    const line = `${where}停表 ${duration} 秒，区间内 record ${inside.length} 条；${frozenText}`;
    details.push(line);
    const frozen =
      (distRange === null || distRange <= 1) &&
      (altRange === null || altRange <= 1) &&
      (posSpread === null || posSpread <= 5) &&
      (distRange !== null || posSpread !== null);
    if (inside.length >= 120 && frozen) {
      problems.push(
        `${line}：停表期间还在逐秒记录且位置/海拔/距离基本冻结，不像真实码表停表。只标注、不删记录`,
      );
    }
  }
  if (problems.length > 0) {
    return {
      id: "timer-stop-records",
      title,
      status: "warn",
      evidence: `${problems.length} 段停表区间内有 ≥120 条冻结的逐秒记录（条数与冻结情况见详情）`,
      details,
      problems,
      gate: false,
    };
  }
  return {
    id: "timer-stop-records",
    title,
    status: "pass",
    evidence: `${intervals.length} 段停表区间的记录形态正常（记录很少，或位置/海拔/距离没有整段冻结；逐段见详情）`,
    details,
    problems: [],
    gate: false,
  };
}

// 4. Sensor/device completeness, report-only. Field numbers and device
// types per the @garmin/fitsdk profile: device_info (23) f0 device_index,
// f1 device_type, f3 serial_number, f25 source_type (1 ANT+, 3 BLE,
// 5 local); ANT+ types 120 heartRate / 11 bikePower / 121 bikeSpeedCadence
// / 122 bikeCadence; BLE types 1/2/3/5; local 10 = wrist HR. Record (20)
// f13 temperature, f31 gps_accuracy; file_id (0) f3 serial_number.
function checkSensorDeviceCompleteness(
  samples: Sample[],
  parsed: ParsedFit,
): CheckItem {
  const title = "传感器与设备完整性（报告提示）";
  const deviceInfos = parsed.messages.filter((m) => m.globalNum === 23);
  const sensors = deviceInfos.filter((m) => isSensorDeviceInfo(m));
  const kinds = new Set<string>();
  let unclassified = 0;
  for (const sensor of sensors) {
    const type = fieldNum(sensor, 1);
    const source = fieldNum(sensor, 25);
    let kind: string | null = null;
    if (source === 3) {
      kind =
        type === 1 ? "hr" : type === 2 ? "power" : type === 3 || type === 5 ? "cadence" : null;
    } else if (source === 5) {
      kind = type === 10 ? "hr" : null;
    } else {
      // ANT+ (source 1), plain ANT, or source missing: ANT+ type numbers.
      kind =
        type === 120 ? "hr" : type === 11 ? "power" : type === 121 || type === 122 ? "cadence" : null;
    }
    if (kind) kinds.add(kind);
    else unclassified++;
  }
  const channels: { kind: string; label: string; sensor: string; present: boolean }[] = [
    {
      kind: "hr",
      label: "心率",
      sensor: "心率带",
      present: samples.some((s) => s.hr !== null && s.hr > 0),
    },
    {
      kind: "power",
      label: "功率",
      sensor: "功率计",
      present: samples.some((s) => s.power !== null && s.power > 0),
    },
    {
      kind: "cadence",
      label: "踏频",
      sensor: "踏频传感器",
      present: samples.some((s) => s.cadence !== null && s.cadence > 0),
    },
  ];
  const missing = channels.filter((c) => c.present && !kinds.has(c.kind));
  const fileId = parsed.messages.find((m) => m.globalNum === 0) ?? null;
  const hasSerial =
    (fileId !== null && fieldNum(fileId, 3) !== null) ||
    deviceInfos.some((m) => fieldNum(m, 3) !== null);
  const records = parsed.messages.filter((m) => m.globalNum === 20);
  const hasTemperature = records.some((m) => fieldNum(m, 13) !== null);
  const hasGpsAccuracy = records.some((m) => fieldNum(m, 31) !== null);
  const details = [
    "口径：按原始文件的 device_info 核对（device_index 0 是码表本身，其余是配对传感器；类型按 source_type 区分 ANT+/BLE/机身）。有数据通道却没有对应传感器只在报告提示，不改变判定、不拦截交付、不生成修复项——有些设备确实不写全。",
    `device_info 共 ${deviceInfos.length} 条（传感器 ${sensors.length} 条${unclassified > 0 ? `，其中 ${unclassified} 条类型无法识别` : ""}）`,
    ...channels.map((c) =>
      !c.present
        ? `${c.label}：无数据`
        : kinds.has(c.kind)
          ? `${c.label}：有数据，有对应传感器 device_info（${c.sensor}）`
          : `${c.label}：有数据，但没有${c.sensor} device_info${unclassified > 0 ? "（无法识别类型的传感器里可能有它）" : ""}`,
    ),
    `序列号：${hasSerial ? "有" : "无"}（file_id / device_info serial_number）；温度：${hasTemperature ? "有" : "无"}（record temperature）；gps_accuracy：${hasGpsAccuracy ? "有" : "无"}`,
  ];
  return {
    id: "sensor-device-completeness",
    title,
    status: "pass",
    evidence:
      missing.length > 0
        ? `报告提示（不改变判定）：有${missing.map((c) => c.label).join("/")}数据，但缺${missing.map((c) => c.sensor).join("/")} device_info；序列号${hasSerial ? "有" : "无"}、温度${hasTemperature ? "有" : "无"}、gps_accuracy ${hasGpsAccuracy ? "有" : "无"}`
        : `传感器与数据通道对得上；序列号${hasSerial ? "有" : "无"}、温度${hasTemperature ? "有" : "无"}、gps_accuracy ${hasGpsAccuracy ? "有" : "无"}`,
    details,
    problems: [],
    notices:
      missing.length > 0
        ? [
            `有${missing.map((c) => c.label).join("/")}数据，但 device_info 里没有${missing.map((c) => c.sensor).join("/")}；序列号${hasSerial ? "有" : "无"}、温度${hasTemperature ? "有" : "无"}、gps_accuracy ${hasGpsAccuracy ? "有" : "无"}。只提示、不改变判定`,
          ]
        : [],
    gate: false,
  };
}

// ------------------------------------------------------ realism checks v5
//
// These checks identify patterns that deserve review; they do not invent a
// replacement physiology, sensor, or speed trace. The first three can warn
// (so a new upload stops for confirmation and auto-handover cannot bypass
// them). Constant altitude and near-limit grade are report notices only:
// status stays pass, the verdict does not move, and no repair item is made.

function sampleLocation(samples: Sample[], sample: Sample): string {
  const t0 = samples[0]?.t ?? sample.t;
  return `${sample.distance !== null ? `第 ${fmtKmM(sample.distance)} 处` : "距离未知处"}（开始后 ${fmtClock(sample.t - t0)}）`;
}

function checkStartHeartRateRise(samples: Sample[]): CheckItem {
  const title = "起步心率爬升";
  const first = samples[0];
  const valid = samples.filter((s) => s.hr !== null && s.hr > 0);
  if (!first || valid.length === 0) {
    return {
      id: "start-hr-rise",
      title,
      status: "pass",
      evidence: "没有可核对起步爬升的心率采样（心率完整性已另行检查）",
      details: [],
      problems: [],
      gate: false,
    };
  }
  const baseline = valid.find((s) => s.t - first.t <= 10) ?? null;
  if (!baseline || baseline.hr === null) {
    return {
      id: "start-hr-rise",
      title,
      status: "pass",
      evidence: "活动开始后 10 秒内没有有效心率，无法建立起步基线",
      details: [],
      problems: [],
      gate: false,
    };
  }
  const nearestAt = (sec: number): Sample | null =>
    valid
      .filter((s) => Math.abs(s.t - (first.t + sec)) <= 5)
      .sort(
        (a, b) =>
          Math.abs(a.t - (first.t + sec)) - Math.abs(b.t - (first.t + sec)),
      )[0] ?? null;
  const at30 = nearestAt(30);
  const at60 = nearestAt(60);
  const at300 = nearestAt(300);
  const rise60 =
    at60?.hr !== null && at60?.hr !== undefined
      ? at60.hr - baseline.hr
      : null;
  const rise300 =
    at300?.hr !== null && at300?.hr !== undefined
      ? at300.hr - baseline.hr
      : null;
  const pointText = (label: string, sample: Sample | null, rise: number | null) =>
    sample?.hr !== null && sample?.hr !== undefined
      ? `${label} ${sample.hr} bpm${rise === null ? "" : `（较起步 ${rise >= 0 ? "+" : ""}${rise}）`}，${sampleLocation(samples, sample)}`
      : `${label}无有效心率`;
  const evidence =
    `起步首个有效心率 ${baseline.hr} bpm，${sampleLocation(samples, baseline)}；` +
    `${pointText("60 秒", at60, rise60)}；${pointText("5 分钟", at300, rise300)}`;
  const details = [
    "口径：以活动开始后 10 秒内首个有效心率为基线，取开始后 60 秒和 5 分钟 ±5 秒内最近采样；60 秒爬升 >50 bpm 警告，或 60 秒已爬升 ≥40 bpm 且 5 分钟爬升 ≥90 bpm 警告。只标注、不改心率。",
    ...(at30?.hr !== null && at30?.hr !== undefined
      ? [
          `30 秒心率 ${at30.hr} bpm（较起步 ${at30.hr - baseline.hr >= 0 ? "+" : ""}${at30.hr - baseline.hr}），${sampleLocation(samples, at30)}`,
        ]
      : []),
  ];
  const warn =
    (rise60 !== null && rise60 > 50) ||
    (rise60 !== null && rise60 >= 40 && rise300 !== null && rise300 >= 90);
  return {
    id: "start-hr-rise",
    title,
    status: warn ? "warn" : "pass",
    evidence,
    details,
    problems: warn
      ? [
          `起步心率爬升过快：${evidence}。没有独立心率真值，只警告标注、不平滑或改写心率曲线`,
        ]
      : [],
    gate: false,
  };
}

interface SwitchTransition {
  before: Sample;
  after: Sample;
  from: number;
  to: number;
  magnitude: number;
  direction: "rise" | "drop";
}

function strongestTransition(
  transitions: SwitchTransition[],
  direction: SwitchTransition["direction"],
): SwitchTransition | null {
  return (
    transitions
      .filter((t) => t.direction === direction)
      .sort((a, b) => b.magnitude - a.magnitude)[0] ?? null
  );
}

function transitionText(
  samples: Sample[],
  transition: SwitchTransition | null,
  unit: string,
): string | null {
  if (!transition) return null;
  return `${sampleLocation(samples, transition.after)} ${transition.from}→${transition.to} ${unit}（1 秒）`;
}

function checkCadencePowerSwitches(samples: Sample[]): CheckItem {
  const title = "踏频/功率单秒开关跳变";
  const cadence: SwitchTransition[] = [];
  const power: SwitchTransition[] = [];
  let coupled = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t !== 1) continue;
    let cadenceSwitch = false;
    if (a.cadence !== null && b.cadence !== null) {
      if (a.cadence === 0 && b.cadence >= 100) {
        cadence.push({
          before: a,
          after: b,
          from: a.cadence,
          to: b.cadence,
          magnitude: b.cadence,
          direction: "rise",
        });
        cadenceSwitch = true;
      } else if (b.cadence === 0 && a.cadence >= 100) {
        cadence.push({
          before: a,
          after: b,
          from: a.cadence,
          to: b.cadence,
          magnitude: a.cadence,
          direction: "drop",
        });
        cadenceSwitch = true;
      }
    }
    let powerSwitch150 = false;
    if (a.power !== null && b.power !== null) {
      if (a.power === 0 && b.power >= 150) powerSwitch150 = true;
      if (b.power === 0 && a.power >= 150) powerSwitch150 = true;
      if (a.power === 0 && b.power >= 180) {
        power.push({
          before: a,
          after: b,
          from: a.power,
          to: b.power,
          magnitude: b.power,
          direction: "rise",
        });
      } else if (b.power === 0 && a.power >= 180) {
        power.push({
          before: a,
          after: b,
          from: a.power,
          to: b.power,
          magnitude: a.power,
          direction: "drop",
        });
      }
    }
    if (cadenceSwitch && powerSwitch150) coupled++;
  }
  const cadenceRises = cadence.filter((t) => t.direction === "rise").length;
  const cadenceDrops = cadence.length - cadenceRises;
  const powerRises = power.filter((t) => t.direction === "rise").length;
  const powerDrops = power.length - powerRises;
  const extremeCadence = cadence.filter((t) => t.magnitude >= 110).length;
  const cadenceExamples = [
    transitionText(samples, strongestTransition(cadence, "rise"), "rpm"),
    transitionText(samples, strongestTransition(cadence, "drop"), "rpm"),
  ].filter((v): v is string => v !== null);
  const powerExamples = [
    transitionText(samples, strongestTransition(power, "rise"), "W"),
    transitionText(samples, strongestTransition(power, "drop"), "W"),
  ].filter((v): v is string => v !== null);
  const cadenceLine =
    `踏频 1 秒内 0↔≥100 rpm 共 ${cadence.length} 处` +
    `（0→高转速 ${cadenceRises} 处、高转速→0 ${cadenceDrops} 处；其中 ≥110 rpm ${extremeCadence} 处）` +
    (cadenceExamples.length ? `，最典型：${cadenceExamples.join("；")}` : "");
  const powerLine =
    `功率 1 秒内 0↔≥180 W 共 ${power.length} 处` +
    `（0→高功率 ${powerRises} 处、高功率→0 ${powerDrops} 处；与踏频开关同秒且功率零边界跳变 ≥150 W 共 ${coupled} 处）` +
    (powerExamples.length ? `，最典型：${powerExamples.join("；")}` : "");
  const warn = cadence.length >= 30 || extremeCadence >= 5 || coupled >= 10;
  const details = [
    "口径：只看相邻采样正好相隔 1 秒、且一端为 0 的开关式跳变；踏频 0↔≥100 rpm 达到 30 处、≥110 rpm 达到 5 处，或踏频开关与 ≥150 W 功率零边界跳变同秒达到 10 处才警告。普通冲刺中非零功率快速上升不计入，功率单项也不单独报警，只作旁证。只标注、不补传感器过渡。",
    cadenceLine,
    powerLine,
  ];
  return {
    id: "cadence-power-switches",
    title,
    status: warn ? "warn" : "pass",
    evidence: `${cadenceLine}；${powerLine}`,
    details,
    problems: warn
      ? [
          `踏频开关式跳变成批出现：${cadenceLine}。没有传感器原始采样真值，只警告标注、不编造过渡`,
          ...(power.length > 0
            ? [`功率零边界跳变旁证：${powerLine}`]
            : []),
        ]
      : [],
    gate: false,
  };
}

interface SpeedSequence {
  speeds: number[];
  indices: number[];
}

interface StopStartCandidate {
  stop: Sample;
  kind: string;
  deceleration: SpeedSequence;
  acceleration: SpeedSequence;
}

function movingSequenceBefore(
  samples: Sample[],
  boundaryIdx: number,
): SpeedSequence | null {
  const speeds: number[] = [];
  const indices: number[] = [];
  let nextT: number | null = null;
  for (
    let i = boundaryIdx - 1;
    i >= 0 && boundaryIdx - i <= 240 && speeds.length < 3;
    i--
  ) {
    const sample = samples[i];
    if (!sample || sample.speed === null) return null;
    const kmh = sample.speed * 3.6;
    if (kmh < 0.5) continue;
    if (nextT !== null && nextT - sample.t > 2) return null;
    speeds.unshift(kmh);
    indices.unshift(i);
    nextT = sample.t;
  }
  return speeds.length === 3 ? { speeds, indices } : null;
}

function movingSequenceAfter(
  samples: Sample[],
  boundaryIdx: number,
): SpeedSequence | null {
  const speeds: number[] = [];
  const indices: number[] = [];
  let previousT: number | null = null;
  for (
    let i = boundaryIdx;
    i < samples.length && i - boundaryIdx <= 240 && speeds.length < 3;
    i++
  ) {
    const sample = samples[i];
    if (!sample || sample.speed === null) return null;
    const kmh = sample.speed * 3.6;
    if (kmh < 0.5) continue;
    if (previousT !== null && sample.t - previousT > 2) return null;
    speeds.push(kmh);
    indices.push(i);
    previousT = sample.t;
  }
  return speeds.length === 3 ? { speeds, indices } : null;
}

function stopStartCandidate(
  samples: Sample[],
  stop: Sample,
  kind: string,
  beforeBoundary: number,
  afterBoundary: number,
): StopStartCandidate | null {
  const deceleration = movingSequenceBefore(samples, beforeBoundary);
  const acceleration = movingSequenceAfter(samples, afterBoundary);
  if (!deceleration || !acceleration) return null;
  const [d0 = 0, d1 = 0, d2 = 0] = deceleration.speeds;
  const [a0 = 0, a1 = 0, a2 = 0] = acceleration.speeds;
  if (
    d0 < 8 ||
    d2 > 6 ||
    !(d0 > d1 && d1 > d2) ||
    a0 > 3 ||
    a2 < 5 ||
    !(a0 < a1 && a1 < a2)
  ) {
    return null;
  }
  return { stop, kind, deceleration, acceleration };
}

function findStopStartCandidates(samples: Sample[]): StopStartCandidate[] {
  const byKey = new Map<string, StopStartCandidate>();
  const add = (candidate: StopStartCandidate | null) => {
    if (!candidate) return;
    const key = `${candidate.deceleration.indices.join(",")}|${candidate.acceleration.indices.join(",")}`;
    if (!byKey.has(key)) byKey.set(key, candidate);
  };
  let i = 0;
  while (i < samples.length) {
    const sample = samples[i];
    if (!sample || sample.speed === null || sample.speed * 3.6 >= 0.5) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < samples.length) {
      const current = samples[j];
      const next = samples[j + 1];
      if (
        !current ||
        !next ||
        next.speed === null ||
        next.speed * 3.6 >= 0.5 ||
        next.t - current.t > 2
      ) {
        break;
      }
      j++;
    }
    const first = samples[i];
    const last = samples[j];
    if (
      first &&
      last &&
      i > 0 &&
      j < samples.length - 1 &&
      (last.t - first.t >= 2 || j - i + 1 >= 3)
    ) {
      add(
        stopStartCandidate(
          samples,
          first,
          `停顿 ${last.t - first.t} 秒`,
          i,
          j + 1,
        ),
      );
    }
    i = j + 1;
  }
  // A timer pause may leave no records at all. The same three moving
  // samples either side of a >5 s record gap are therefore a candidate;
  // sequence-index de-duplication prevents double-counting a recorded stop.
  for (let idx = 1; idx < samples.length; idx++) {
    const before = samples[idx - 1];
    const after = samples[idx];
    if (!before || !after || after.t - before.t <= 5) continue;
    add(
      stopStartCandidate(
        samples,
        before,
        `停表/记录间隔 ${after.t - before.t} 秒`,
        idx,
        idx,
      ),
    );
  }
  return [...byKey.values()].sort((a, b) => a.stop.t - b.stop.t);
}

function sequencesNearlyIdentical(a: number[], b: number[]): boolean {
  return a.every((value, i) => Math.abs(value - (b[i] ?? Infinity)) <= 0.3);
}

function meanSequence(sequences: number[][]): number[] {
  return [0, 1, 2].map(
    (i) => mean(sequences.map((s) => s[i] ?? 0)) ?? 0,
  );
}

function sequenceText(speeds: number[]): string {
  return speeds.map((v) => round(v, 1).toFixed(1)).join("→");
}

function checkStopStartTemplate(samples: Sample[]): CheckItem {
  const title = "停启序列模板重复";
  const candidates = findStopStartCandidates(samples);
  const visited = new Set<number>();
  const groups: StopStartCandidate[][] = [];
  for (let i = 0; i < candidates.length; i++) {
    if (visited.has(i)) continue;
    const group: StopStartCandidate[] = [];
    const queue = [i];
    visited.add(i);
    while (queue.length > 0) {
      const idx = queue.shift();
      if (idx === undefined) continue;
      const candidate = candidates[idx];
      if (!candidate) continue;
      group.push(candidate);
      candidates.forEach((other, otherIdx) => {
        if (
          !visited.has(otherIdx) &&
          sequencesNearlyIdentical(
            candidate.deceleration.speeds,
            other.deceleration.speeds,
          ) &&
          sequencesNearlyIdentical(
            candidate.acceleration.speeds,
            other.acceleration.speeds,
          )
        ) {
          visited.add(otherIdx);
          queue.push(otherIdx);
        }
      });
    }
    if (group.length >= 3) {
      groups.push(group.sort((a, b) => a.stop.t - b.stop.t));
    }
  }
  const details = [
    "口径：活动中段记录到的停顿和 >5 秒停表/记录间隔都取停前最后 3 个移动采样与重启后前 3 个移动采样；至少 3 处减速、起步两组序列逐点差都 ≤0.3 km/h 才警告。只标注、不给速度序列添加人为变化。",
    ...candidates.map(
      (c) =>
        `${sampleLocation(samples, c.stop)}（${c.kind}）：减速 ${sequenceText(c.deceleration.speeds)}→0，起步 ${sequenceText(c.acceleration.speeds)} km/h`,
    ),
  ];
  if (groups.length === 0) {
    return {
      id: "stop-start-template",
      title,
      status: "pass",
      evidence:
        candidates.length > 0
          ? `核对 ${candidates.length} 处停启，没有至少 3 处减速与起步序列同时几乎逐字相同`
          : "没有可核对减速/起步序列的中段停顿或停表重启",
      details,
      problems: [],
      gate: false,
    };
  }
  const problems = groups.map((group) => {
    const deceleration = meanSequence(group.map((c) => c.deceleration.speeds));
    const acceleration = meanSequence(group.map((c) => c.acceleration.speeds));
    const spreads = [0, 1, 2].flatMap((i) => [
      Math.max(...group.map((c) => c.deceleration.speeds[i] ?? 0)) -
        Math.min(...group.map((c) => c.deceleration.speeds[i] ?? 0)),
      Math.max(...group.map((c) => c.acceleration.speeds[i] ?? 0)) -
        Math.min(...group.map((c) => c.acceleration.speeds[i] ?? 0)),
    ]);
    return (
      `${group.length} 处停启共用几乎同一套速度序列：` +
      `${group.map((c) => sampleLocation(samples, c.stop)).join("、")}；` +
      `减速约 ${sequenceText(deceleration)}→0 km/h，起步约 ${sequenceText(acceleration)} km/h，` +
      `六个对应点的最大组内差 ${round(Math.max(...spreads), 2)} km/h。` +
      "没有真实停启过程可参照，只警告标注、不改速度"
    );
  });
  return {
    id: "stop-start-template",
    title,
    status: "warn",
    evidence: problems.join("；"),
    details,
    problems,
    gate: false,
  };
}

function checkConstantAltitude(samples: Sample[]): CheckItem {
  const title = "海拔恒定段（报告提示）";
  const notices: string[] = [];
  let i = 0;
  while (i < samples.length) {
    const first = samples[i];
    if (!first || first.altitude === null) {
      i++;
      continue;
    }
    const altitudeKey = Math.round(first.altitude * 1000);
    let j = i;
    while (j + 1 < samples.length) {
      const current = samples[j];
      const next = samples[j + 1];
      if (
        !current ||
        !next ||
        next.altitude === null ||
        Math.round(next.altitude * 1000) !== altitudeKey ||
        next.t - current.t > 2
      ) {
        break;
      }
      j++;
    }
    const last = samples[j];
    if (last) {
      const segment = samples.slice(i, j + 1);
      const duration = last.t - first.t;
      const distance =
        first.distance !== null && last.distance !== null
          ? last.distance - first.distance
          : null;
      const moving = segment.filter(
        (s) => s.speed !== null && s.speed * 3.6 >= 3,
      ).length;
      if (
        duration >= 45 &&
        distance !== null &&
        distance >= 400 &&
        moving / segment.length >= 0.9
      ) {
        const zeroGrade = segment.filter((s) => s.grade === 0);
        const zeroFirst = zeroGrade[0];
        const zeroLast = zeroGrade[zeroGrade.length - 1];
        notices.push(
          `第 ${fmtKmM(first.distance ?? 0)}–${fmtKmM(last.distance ?? 0)} ` +
            `海拔恒定 ${round(first.altitude, 1).toFixed(1)} m，持续 ${duration} 秒、` +
            `${Math.round(distance)} 米，移动采样 ${moving}/${segment.length}` +
            (zeroGrade.length >= 10 && zeroFirst && zeroLast
              ? `；其中记录坡度恒定 0 共 ${zeroGrade.length} 个采样点（第 ${fmtKmM(zeroFirst.distance ?? 0)}–${fmtKmM(zeroLast.distance ?? 0)}）`
              : "") +
            "。海拔是受保护地图字段，只提示、不改海拔、不生成修复项",
        );
      }
    }
    i = j + 1;
  }
  return {
    id: "constant-altitude",
    title,
    status: "pass",
    evidence:
      notices.length > 0
        ? `报告提示（不改变判定、不拦截交付）：移动中海拔长时间完全不变共 ${notices.length} 段`
        : "没有移动中至少 45 秒且至少 400 米的海拔完全恒定段",
    details: [
      "口径：相邻采样间隔 ≤2 秒、海拔逐点完全相同、持续 ≥45 秒、距离 ≥400 米，且至少 90% 采样速度 ≥3 km/h。只在报告提示，不改变判定、不拦截交付、不生成修复项。",
    ],
    problems: [],
    notices,
    gate: false,
  };
}

function checkCriticalGrade(meter: MeterAnalysis | null): CheckItem {
  const title = "陡坡临界（报告提示）";
  if (!meter || !meter.altitude.some((v) => v !== null)) {
    return {
      id: "critical-grade",
      title,
      status: "pass",
      evidence: "无海拔/距离数据，无法核对 100 米窗口临界坡度",
      details: [],
      problems: [],
      notices: [],
      gate: false,
    };
  }
  // 2026-12-13: the coastal sample's 14.04% 100 m window at 51.37 km
  // slipped past the old independent-critical-segment logic. Every
  // cluster of 100 m windows at |grade| >= 13.5% is now locatable in
  // the details (clusters peaking over 15% are located here but warned
  // only by the altitude-cliff check, never twice), and the 50 m
  // window extremes are always reported. Report-only throughout.
  const windowGrade = (i: number, windowM: number): number | null => {
    const a = meter.altitude[i];
    const b = meter.altitude[i + windowM];
    if (a === null || a === undefined || b === null || b === undefined) {
      return null;
    }
    const startAbs = meter.startMeter + i;
    if (
      meter.pauseRanges.some(
        (r) => startAbs < r.endM && startAbs + windowM > r.startM,
      )
    ) {
      return null;
    }
    return ((b - a) / windowM) * 100;
  };
  const windowM = 100;
  const hot: { i: number; grade: number }[] = [];
  for (let i = 0; i + windowM < meter.count; i++) {
    const grade = windowGrade(i, windowM);
    if (grade !== null && Math.abs(grade) >= 13.5) hot.push({ i, grade });
  }
  const clusters: { i: number; grade: number }[][] = [];
  for (const window of hot) {
    const cluster = clusters[clusters.length - 1];
    const last = cluster?.[cluster.length - 1];
    if (
      !cluster ||
      !last ||
      Math.sign(window.grade) !== Math.sign(last.grade) ||
      window.i > last.i + windowM
    ) {
      clusters.push([window]);
    } else {
      cluster.push(window);
    }
  }
  const peakOf = (cluster: { i: number; grade: number }[]) =>
    [...cluster].sort((a, b) => Math.abs(b.grade) - Math.abs(a.grade))[0] ??
    cluster[0];
  const peakText = (cluster: { i: number; grade: number }[]) => {
    const peak = peakOf(cluster);
    const startM = meter.startMeter + (peak?.i ?? 0);
    const grade = peak?.grade ?? 0;
    return (
      `第 ${fmtKmM(startM)}–${fmtKmM(startM + windowM)} 的 100 米窗口平均坡度 ` +
      `${grade > 0 ? "+" : ""}${round(grade, 2).toFixed(2)}%`
    );
  };
  const critical = clusters.filter(
    (cluster) => Math.max(...cluster.map((w) => Math.abs(w.grade))) <= 15,
  );
  const notices = critical
    .slice(0, 8)
    .map(
      (cluster) =>
        `${peakText(cluster)}，在 13.5–15% 临界区。只提示、不拦截；超过 15% 仍按海拔悬崖警告`,
    );
  let max50: { i: number; grade: number } | null = null;
  let min50: { i: number; grade: number } | null = null;
  for (let i = 0; i + 50 < meter.count; i++) {
    const grade = windowGrade(i, 50);
    if (grade === null) continue;
    if (!max50 || grade > max50.grade) max50 = { i, grade };
    if (!min50 || grade < min50.grade) min50 = { i, grade };
  }
  const extreme50 = (
    label: string,
    w: { i: number; grade: number } | null,
  ) =>
    w
      ? `50 米窗口${label}坡度 ${w.grade > 0 ? "+" : ""}${round(w.grade, 1).toFixed(1)}%（第 ${fmtKmM(meter.startMeter + w.i)}–${fmtKmM(meter.startMeter + w.i + 50)}）`
      : `50 米窗口${label}坡度无数据`;
  return {
    id: "critical-grade",
    title,
    status: "pass",
    evidence:
      notices.length > 0
        ? `报告提示（不改变判定、不拦截交付）：100 米窗口平均坡度绝对值在 13.5–15% 的临界段共 ${critical.length} 段`
        : "没有 100 米窗口平均坡度绝对值在 13.5–15% 的临界段（超过 15% 见海拔悬崖项，≥13.5% 窗口定位与 50 米窗口极值见详情）",
    details: [
      "口径：与海拔悬崖相同，使用逐米原始海拔的窗口并排除暂停段；相邻同方向 100 米窗口合并成段，整段峰值在 13.5–15% 才作临界提示，峰值 >15% 的段只由海拔悬崖项警告、此处只定位不重复报警。50 米窗口极值只报告、不改变判定。",
      ...(clusters.length > 0
        ? clusters
            .slice(0, 8)
            .map(
              (cluster) =>
                `≥13.5% 窗口定位：${peakText(cluster)}` +
                (Math.max(...cluster.map((w) => Math.abs(w.grade))) > 15
                  ? "（已由海拔悬崖项警告，此处不重复报警）"
                  : "（临界区，只提示）"),
            )
        : ["≥13.5% 窗口定位：没有 100 米窗口平均坡度绝对值达到 13.5%"]),
      `${extreme50("最大", max50)}；${extreme50("最小", min50)}`,
    ],
    problems: [],
    notices,
    gate: false,
  };
}

function checkCadencePower(samples: Sample[]): CheckItem {
  const details: string[] = [];
  let status: CheckStatus = "pass";
  const cadences = samples.map((s) => s.cadence).filter((v): v is number => v !== null);
  const powers = samples.map((s) => s.power).filter((v): v is number => v !== null);
  const cadenceAllZero = cadences.length > 0 && cadences.every((v) => v === 0);
  const noCadence = cadences.length === 0;
  const noPower = powers.length === 0;
  const powerAllZero = powers.length > 0 && powers.every((v) => v === 0);

  if ((cadenceAllZero || noCadence) && (noPower || powerAllZero)) {
    status = "fail";
    details.push("踏频全程为 0（或缺失）且没有有效功率数据，两样关键数据都缺");
  } else {
    if (cadenceAllZero) {
      status = worst(status, "warn");
      details.push("踏频全程为 0");
    }
    if (noCadence) {
      status = worst(status, "warn");
      details.push("没有踏频字段");
    }
    if (noPower) {
      status = worst(status, "warn");
      details.push("没有功率字段");
    }
    if (powerAllZero) {
      status = worst(status, "warn");
      details.push("功率全程为 0");
    }
  }

  const ghostPedal = samples.filter(
    (s) => s.cadence === 0 && (s.speed ?? 0) > 5 && (s.power ?? 0) > 50,
  );
  if (ghostPedal.length > 60) {
    status = worst(status, "warn");
    details.push(`踏频为 0 却有功率输出的采样点 ${ghostPedal.length} 个，数据自相矛盾`);
  }

  const avgCad = mean(cadences.filter((v) => v > 0));
  const avgPow = mean(powers);
  return {
    id: "cadence-power",
    title: "踏频与功率完整性",
    status,
    evidence: `踏频${noCadence ? "缺失" : cadenceAllZero ? "全程 0" : `平均 ${avgCad !== null ? Math.round(avgCad) : "—"} rpm`}；功率${noPower ? "缺失" : powerAllZero ? "全程 0" : `平均 ${avgPow !== null ? Math.round(avgPow) : "—"} W`}`,
    details,
    problems: status === "pass" ? [] : [...details],
    gate: false,
  };
}

// Cross-consistency matrix: fields that each look fine alone but contradict
// each other. Pairs: grade-altitude (per-metre, summarised here),
// speed-distance-time, power-grade-speed (physics magnitude estimate),
// cadence-power, heart-rate-power (with ~20 s HR lag), GPS displacement vs
// recorded speed. Physics estimate assumes rider+bike ~70 kg, Crr 0.004,
// CdA 0.32, air density 1.225 — magnitude only, wind/drafting unknown, so
// it can warn but never gate or auto-repair.
function physicsPowerW(speedMs: number, gradePct: number): number {
  const mass = 70;
  const g = 9.81;
  const theta = Math.atan(gradePct / 100);
  const gravity = mass * g * speedMs * Math.sin(theta);
  const rolling = 0.004 * mass * g * speedMs * Math.cos(theta);
  const aero = 0.5 * 1.225 * 0.32 * speedMs ** 3;
  return gravity + rolling + aero;
}

export function countHrJumps(samples: Sample[]): number {
  let jumps = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || a.hr === null || b.hr === null || a.hr === 0 || b.hr === 0)
      continue;
    const dt = b.t - a.t;
    if (dt >= 1 && dt <= 2 && Math.abs(b.hr - a.hr) >= 20) jumps++;
  }
  return jumps;
}

function checkCrossConsistency(
  samples: Sample[],
  meter: MeterAnalysis | null,
  gradeSource: GradeSource = "recorded",
): CheckItem {
  const details: string[] = [];
  const problems: string[] = [];
  let status: CheckStatus = "pass";
  const t0 = samples[0]?.t ?? 0;
  const loc = (s: Sample) =>
    s.distance !== null ? `第 ${fmtKmM(s.distance)} 处` : `开始后 ${fmtClock(s.t - t0)}`;

  // 1. Grade vs altitude (per-metre summary).
  if (!meter) {
    details.push("坡度-海拔：无逐米数据（缺坡度/海拔/距离字段），未核对");
  }
  if (meter) {
    details.push(
      gradeSource === "derived"
        ? "坡度-海拔：无记录坡度，坡度本身由海拔推算（同源），无法再独立互核；下面功率-坡度-速度等按推算坡度算"
        : `坡度-海拔：逐米平均差 ${meter.summary.meanAbsDiff ?? "—"} 个百分点，差>5 共 ${meter.summary.over5Meters} 米`,
    );
    for (const d of meter.summary.driftSegments) {
      details.push(
        `海拔漂移段：第 ${d.startKm.toFixed(3)}–${d.endKm.toFixed(3)} km 海拔单调漂移 ${d.driftM} 米但记录坡度近 0，判断为 GPS/气压漂移，只标注、不把漂移修进坡度`,
      );
    }
    if (meter.summary.pauseMeters > 0) {
      details.push(
        `停表暂停段共 ${meter.summary.pauseMeters} 米（暂停期间 GPS 漂移距离），已排除在逐米核对与修复之外`,
      );
    }
  }

  // 2. Speed vs distance/time.
  let speedDistBad = 0;
  let speedDistChecked = 0;
  let speedDistExample: Sample | null = null;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || a.distance === null || b.distance === null || b.speed === null)
      continue;
    const dt = b.t - a.t;
    if (dt < 1 || dt > 5) continue;
    speedDistChecked++;
    const implied = (b.distance - a.distance) / dt;
    if (Math.abs(implied - b.speed) > 2 && b.speed > 1) {
      speedDistBad++;
      if (!speedDistExample) speedDistExample = b;
    }
  }
  if (speedDistChecked > 0) {
    const pct = (speedDistBad / speedDistChecked) * 100;
    details.push(
      `速度-距离-时间：距离增量推算速度与记录速度差>2 m/s 共 ${speedDistBad} 处（${round(pct, 1)}%）`,
    );
    if (pct > 5) {
      status = worst(status, "warn");
      problems.push(
        `速度与距离/时间互相矛盾：${speedDistBad} 处差>2 m/s（占 ${round(pct, 1)}%）${speedDistExample ? `，如${loc(speedDistExample)}` : ""}`,
      );
    }
  }

  // 3. Power vs grade/speed physics magnitude.
  let underpowered = 0;
  let overpowered = 0;
  let physicsChecked = 0;
  let underExample: { s: Sample; est: number } | null = null;
  for (const s of samples) {
    if (s.power === null || s.speed === null || s.grade === null) continue;
    if (s.speed < 2) continue;
    const est = physicsPowerW(s.speed, s.grade);
    physicsChecked++;
    if (s.grade >= 3 && est > 150 && s.power < est * 0.35) {
      underpowered++;
      if (!underExample) underExample = { s, est };
    }
    if (s.grade <= 0 && s.power > Math.max(est * 3, est + 250) && s.power > 300) {
      overpowered++;
    }
  }
  if (physicsChecked === 0) {
    details.push("功率-坡度-速度：缺功率或坡度字段，未核对");
  }
  if (physicsChecked > 0) {
    details.push(
      `功率-坡度-速度（物理估算，人+车约70kg，只看量级${gradeSource === "derived" ? "；坡度为海拔推算" : ""}）：上坡功率远低于克服重力所需 ${underpowered} 点，平路/下坡功率远高于估算 ${overpowered} 点`,
    );
    if (underpowered >= 60) {
      status = worst(status, "warn");
      problems.push(
        `上坡功率与物理估算矛盾：${underpowered} 个采样点坡度≥3% 却功率不到估算所需 35%${underExample ? `，如${loc(underExample.s)}坡度 ${round(underExample.s.grade ?? 0, 1)}%、速度 ${round((underExample.s.speed ?? 0) * 3.6, 1)} km/h、记录功率 ${underExample.s.power}W、估算约 ${Math.round(underExample.est)}W` : ""}（顺风/跟车可部分解释，只标注不自动修）`,
      );
    }
    if (overpowered >= 60) {
      status = worst(status, "warn");
      problems.push(
        `平路/下坡功率与物理估算矛盾：${overpowered} 个采样点功率远超估算量级（逆风可部分解释，只标注不自动修）`,
      );
    }
  }

  // 4. Cadence vs power.
  const ghostPedal = samples.filter(
    (s) => s.cadence === 0 && (s.power ?? 0) > 50 && (s.speed ?? 0) > 2,
  );
  const pedalNoPower = samples.filter(
    (s) =>
      (s.cadence ?? 0) >= 60 &&
      s.power === 0 &&
      (s.speed ?? 0) > 2 &&
      (s.grade ?? 0) >= 1,
  );
  details.push(
    `踏频-功率：踏频 0 却有功率 ${ghostPedal.length} 点；上坡踏频≥60 却功率 0 共 ${pedalNoPower.length} 点`,
  );
  if (ghostPedal.length > 60) {
    status = worst(status, "warn");
    problems.push(
      `踏频与功率矛盾：${ghostPedal.length} 个采样点踏频为 0 却输出功率${ghostPedal[0] ? `，如${loc(ghostPedal[0])}` : ""}`,
    );
  }

  // 5. Heart rate vs power with ~20 s lag.
  const byT = new Map<number, Sample>();
  for (const s of samples) byT.set(s.t, s);
  const hrHigh: number[] = [];
  const hrLow: number[] = [];
  for (const s of samples) {
    if (s.power === null) continue;
    const lagged = byT.get(s.t + 20);
    if (!lagged || lagged.hr === null || lagged.hr === 0) continue;
    if (s.power >= 250) hrHigh.push(lagged.hr);
    else if (s.power <= 100 && (s.speed ?? 0) > 2) hrLow.push(lagged.hr);
  }
  if (hrHigh.length >= 60 && hrLow.length >= 60) {
    const meanHigh = mean(hrHigh) ?? 0;
    const meanLow = mean(hrLow) ?? 0;
    details.push(
      `心率-功率（心率滞后约20秒）：高功率段（≥250W）后心率平均 ${round(meanHigh, 0)} bpm，低功率段（≤100W）${round(meanLow, 0)} bpm`,
    );
    if (meanHigh < meanLow + 5) {
      status = worst(status, "warn");
      problems.push(
        `心率与功率矛盾：高功率段心率（${round(meanHigh, 0)} bpm）没有明显高于低功率段（${round(meanLow, 0)} bpm），考虑滞后后仍对不上`,
      );
    }
  }

  // 6. Restart power jump.
  let restartPowerJump = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t <= 10) continue;
    if ((b.power ?? 0) > 300 && (b.speed ?? 99) < 3) restartPowerJump++;
  }
  if (restartPowerJump > 0) {
    details.push(
      `停表重启功率跳变 ${restartPowerJump} 处（重启第一点速度还低、功率已 >300W），只标注`,
    );
  }

  return {
    id: "cross",
    title: "交叉一致性矩阵",
    status,
    evidence:
      problems.length > 0
        ? problems[0] ?? ""
        : "坡度-海拔、速度-距离-时间、功率-坡度-速度、踏频-功率、心率-功率（滞后20秒）互相不矛盾",
    details,
    problems,
    gate: false,
  };
}

function checkConsistency(
  samples: Sample[],
  session: FitMessage | null,
  laps: FitMessage[],
  summary: FitSummary,
): CheckItem {
  const details: string[] = [];
  const problems: string[] = [];
  let status: CheckStatus = "pass";

  // Lap totals vs session totals.
  if (session && laps.length > 0) {
    const sessionDist = fieldNum(session, 9);
    const lapDistSum = laps.reduce((acc, lap) => acc + (fieldNum(lap, 9) ?? 0), 0);
    if (sessionDist !== null && sessionDist > 0 && lapDistSum > 0) {
      const diffPct = (Math.abs(lapDistSum - sessionDist) / sessionDist) * 100;
      details.push(
        `圈距离合计 ${(lapDistSum / 100000).toFixed(2)} km vs 总距离 ${(sessionDist / 100000).toFixed(2)} km，差 ${round(diffPct, 2)}%`,
      );
      if (diffPct > 10) status = "fail";
      else if (diffPct > 2) status = worst(status, "warn");
      if (diffPct > 2)
        problems.push(`圈距离合计与总距离差 ${round(diffPct, 2)}%，对不上`);
    }
    const sessionTimer = fieldNum(session, 8);
    const lapTimerSum = laps.reduce((acc, lap) => acc + (fieldNum(lap, 8) ?? 0), 0);
    if (sessionTimer !== null && sessionTimer > 0 && lapTimerSum > 0) {
      const diffPct = (Math.abs(lapTimerSum - sessionTimer) / sessionTimer) * 100;
      details.push(
        `圈计时合计 ${fmtDuration(lapTimerSum / 1000)} vs 总计时 ${fmtDuration(sessionTimer / 1000)}，差 ${round(diffPct, 2)}%`,
      );
      if (diffPct > 10) status = "fail";
      else if (diffPct > 2) status = worst(status, "warn");
      if (diffPct > 2)
        problems.push(`圈计时合计与总计时差 ${round(diffPct, 2)}%，对不上`);
    }
  }

  // Average speed recomputation.
  if (summary.distanceKm !== null && summary.timerSec && summary.avgSpeedKmh !== null) {
    const recomputed = (summary.distanceKm / summary.timerSec) * 3600;
    const diff = Math.abs(recomputed - summary.avgSpeedKmh);
    details.push(
      `均速复核：距离/计时 = ${round(recomputed, 1)} km/h，文件记录 ${summary.avgSpeedKmh} km/h`,
    );
    if (diff > 2) {
      status = worst(status, "warn");
      problems.push(
        `均速复核对不上：距离/计时 = ${round(recomputed, 1)} km/h，文件记录 ${summary.avgSpeedKmh} km/h`,
      );
    }
  }

  // Time monotonicity.
  let nonMonotonic = 0;
  let duplicates = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b) continue;
    if (b.t < a.t) nonMonotonic++;
    else if (b.t === a.t) duplicates++;
  }
  if (nonMonotonic > 0) {
    status = nonMonotonic > 10 ? "fail" : worst(status, "warn");
    details.push(`时间倒退 ${nonMonotonic} 处，时间不单调`);
    problems.push(`时间倒退 ${nonMonotonic} 处，时间不单调`);
  } else {
    details.push(`时间单调递增${duplicates > 0 ? `（同一秒重复采样 ${duplicates} 处）` : ""}`);
  }

  // GPS displacement speed vs recorded speed.
  let gpsCompared = 0;
  let gpsDiff = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.speed === null) continue;
    const dt = b.t - a.t;
    if (dt < 1 || dt > 5) continue;
    const dist = haversineM(a, b);
    if (dist === null) continue;
    gpsCompared++;
    if (Math.abs(dist / dt - b.speed) > 1) gpsDiff++;
  }
  if (gpsCompared > 0) {
    const pct = (gpsDiff / gpsCompared) * 100;
    details.push(
      `GPS 位移速度与记录速度差 >1 m/s 共 ${gpsDiff} 处（占可比对 ${gpsCompared} 处的 ${round(pct, 1)}%）`,
    );
    if (pct > 25) {
      status = worst(status, "warn");
      problems.push(
        `GPS 位移速度与记录速度差 >1 m/s 占 ${round(pct, 1)}%，两套速度对不上`,
      );
    }
  } else {
    details.push("无 GPS 坐标，未做位移速度核对");
  }

  return {
    id: "consistency",
    title: "总量与一致性",
    status,
    evidence:
      details.length > 0
        ? (details[0] ?? "")
        : "无 session/lap 汇总可核对",
    details: details.slice(1),
    problems,
    gate: false,
  };
}

// ------------------------------------------------------------- repairs
//
// Only safe, deterministic fixes: short uphill zero-power gaps interpolated
// between valid neighbours, short grade spikes replaced by the altitude-
// derived grade, and single-point heart-rate spikes interpolated. Anything
// that would require inventing data (instant full-speed starts, all-zero
// cadence, missing power, long gaps, true coasting) is reported as
// unfixable instead of being faked.

function describeSegment(samples: Sample[], seg: Sample[]): string {
  const first = seg[0];
  const last = seg[seg.length - 1];
  if (!first || !last) return "";
  const t0 = samples[0]?.t ?? 0;
  const km =
    first.distance !== null && last.distance !== null
      ? `第 ${fmtKmM(first.distance)}–${fmtKmM(last.distance)}`
      : "距离未知段";
  const avgGrade = mean(
    seg.map((s) => s.grade).filter((v): v is number => v !== null),
  );
  const avgSpeed = mean(
    seg.map((s) => s.speed).filter((v): v is number => v !== null),
  );
  return (
    `${km}（开始后 ${fmtClock(first.t - t0)}，持续 ${last.t - first.t + 1} 秒` +
    `${avgGrade !== null ? `，平均坡度 ${round(avgGrade, 1)}%` : ""}` +
    `${avgSpeed !== null ? `，速度 ${round(avgSpeed * 3.6, 1)} km/h` : ""}）`
  );
}

interface PowerGapRun {
  run: Sample[];
  before: Sample;
  after: Sample;
}

// A zero-power run the repair logic will NOT auto-fill (true coasting,
// >15 s long gap, or wild power jump across the gap). Kept with its
// neighbours so the plan can offer a medium-confidence opt-in fill when
// the run is bounded by valid power on both sides.
interface ClassifiedPowerRun {
  run: Sample[];
  before: Sample | null;
  after: Sample | null;
  bounded: boolean;
}

interface PowerGapInfo {
  zeroCount: number;
  uphillCount: number;
  zeroPct: number;
  longestZeroSec: number;
  zeroSegments: Sample[][];
  // Slope-gate caliber (2026-12-12): true-coasting points are excluded,
  // using exactly the repair classification below. The gate thresholds
  // only ever see these non-coast zero-power uphill points — a point
  // the repair logic calls genuine coasting must not hold the record.
  gateCount: number;
  gatePct: number;
  gateLongestSec: number;
  gateSegments: Sample[][];
  // Uphill zero-power points inside true-coasting runs (excluded above).
  coastZeroCount: number;
  fixable: PowerGapRun[];
  fixableCount: number;
  // 6–15 s bounded gaps: plausible interpolation, medium confidence,
  // only repaired when the user opts in.
  mediumFixable: PowerGapRun[];
  mediumCount: number;
  longCount: number;
  longRuns: number;
  longSegments: Sample[][];
  longClassified: ClassifiedPowerRun[];
  coastCount: number;
  coastClassified: ClassifiedPowerRun[];
  unstableCount: number;
  unstableClassified: ClassifiedPowerRun[];
}

function findPowerGaps(samples: Sample[]): PowerGapInfo {
  const uphill = samples.filter(
    (s) => (s.grade ?? -99) >= 2 && (s.speed ?? 0) > 0.5 && s.power !== null,
  );
  const zero = samples.filter(
    (s) => (s.grade ?? -99) >= 2 && s.power === 0 && (s.speed ?? 0) > 2,
  );
  // Contiguous zero-power uphill segments (for position reporting).
  const zeroSegments: Sample[][] = [];
  let current: Sample[] = [];
  let prevIdx = -2;
  samples.forEach((s, i) => {
    const isZero = (s.grade ?? -99) >= 2 && s.power === 0 && (s.speed ?? 0) > 2;
    if (isZero) {
      const last = current[current.length - 1];
      if (last && (i - prevIdx > 1 || s.t - last.t > 2)) {
        zeroSegments.push(current);
        current = [];
      }
      current.push(s);
      prevIdx = i;
    }
  });
  if (current.length) zeroSegments.push(current);
  const segDuration = (seg: Sample[]) => {
    const f = seg[0];
    const l = seg[seg.length - 1];
    return f && l ? l.t - f.t + 1 : 0;
  };
  const sortedSegments = [...zeroSegments].sort(
    (a, b) => segDuration(b) - segDuration(a),
  );

  // Runs of power === 0 (any grade) classified for repair.
  const fixable: PowerGapRun[] = [];
  const mediumFixable: PowerGapRun[] = [];
  let longCount = 0;
  let longRuns = 0;
  const longSegments: Sample[][] = [];
  const longClassified: ClassifiedPowerRun[] = [];
  let coastCount = 0;
  const coastClassified: ClassifiedPowerRun[] = [];
  let unstableCount = 0;
  const unstableClassified: ClassifiedPowerRun[] = [];
  let i = 0;
  while (i < samples.length) {
    const s = samples[i];
    if (!s || s.power !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < samples.length) {
      const cur = samples[j];
      const next = samples[j + 1];
      if (!cur || !next || next.power !== 0 || next.t - cur.t > 2) break;
      j++;
    }
    const run = samples.slice(i, j + 1);
    const before = samples[i - 1];
    const after = samples[j + 1];
    const grades = run
      .map((x) => x.grade)
      .filter((v): v is number => v !== null);
    const meanGrade = mean(grades);
    const speeds = run
      .map((x) => x.speed)
      .filter((v): v is number => v !== null);
    const meanSpeed = mean(speeds);
    const uphillRun =
      meanGrade !== null &&
      meanGrade >= 2 &&
      grades.filter((g) => g >= 2).length * 2 >= grades.length &&
      meanSpeed !== null &&
      meanSpeed > 2;
    if (uphillRun) {
      const first = run[0];
      const last = run[run.length - 1];
      const duration = first && last ? last.t - first.t + 1 : run.length;
      const bounded =
        before !== undefined &&
        after !== undefined &&
        first !== undefined &&
        last !== undefined &&
        before.power !== null &&
        before.power > 0 &&
        after.power !== null &&
        after.power > 0 &&
        first.t - before.t <= 2 &&
        after.t - last.t <= 2;
      if (duration > 15) {
        longCount += run.length;
        longRuns++;
        longSegments.push(run);
        longClassified.push({
          run,
          before: before ?? null,
          after: after ?? null,
          bounded,
        });
      } else if (!bounded) {
        coastCount += run.length;
        coastClassified.push({
          run,
          before: before ?? null,
          after: after ?? null,
          bounded,
        });
      } else {
        const cadences = run
          .map((x) => x.cadence)
          .filter((v): v is number => v !== null);
        const cadenceOk =
          cadences.length > 0 &&
          cadences.filter((c) => c > 0).length * 2 >= cadences.length;
        const beforeSpeed = before.speed ?? 0;
        const minSpeed = speeds.length ? Math.min(...speeds) : 0;
        const lastSpeed = last?.speed ?? 0;
        const speedStable =
          beforeSpeed > 0 &&
          minSpeed >= beforeSpeed * 0.85 &&
          lastSpeed >= beforeSpeed - 1;
        // Boundary: if power either side of the gap differs wildly, a
        // linear bridge would invent a ramp that never happened.
        const pBefore = before.power ?? 0;
        const pAfter = after.power ?? 0;
        const unstable =
          Math.abs(pAfter - pBefore) > 250 &&
          Math.max(pBefore, pAfter) > 4 * Math.max(1, Math.min(pBefore, pAfter));
        if (unstable) {
          unstableCount += run.length;
          unstableClassified.push({ run, before, after, bounded });
        } else if (
          cadenceOk ||
          (cadences.length === 0 && speedStable)
        ) {
          // Cadence present and mostly 0 means not pedalling: filling
          // power there would invent ghost pedalling, even if speed is
          // momentarily stable (momentum). Speed stability only counts
          // as evidence when there is no cadence channel at all.
          // <=5 s: high confidence. 6–15 s: medium confidence, opt-in only.
          if (duration <= 5) fixable.push({ run, before, after });
          else mediumFixable.push({ run, before, after });
        } else {
          // Cadence 0 and speed dropping: true coasting, do not invent
          // power automatically. The plan still offers a medium opt-in
          // fill for bounded runs, and these points never count toward
          // the slope gate.
          coastCount += run.length;
          coastClassified.push({ run, before, after, bounded });
        }
      }
    }
    i = j + 1;
  }

  // Slope-gate caliber: exclude every point inside a true-coasting run
  // (the same classification the repair plan uses). What remains is the
  // only zero-power evidence allowed to hold a record for confirmation.
  const coastPointSet = new Set<Sample>();
  for (const c of coastClassified) for (const s of c.run) coastPointSet.add(s);
  const gateZero = zero.filter((s) => !coastPointSet.has(s));
  const gateSegments: Sample[][] = [];
  {
    let cur: Sample[] = [];
    let prevGateIdx = -2;
    samples.forEach((s, idx) => {
      const isGateZero =
        (s.grade ?? -99) >= 2 &&
        s.power === 0 &&
        (s.speed ?? 0) > 2 &&
        !coastPointSet.has(s);
      if (isGateZero) {
        const last = cur[cur.length - 1];
        if (last && (idx - prevGateIdx > 1 || s.t - last.t > 2)) {
          gateSegments.push(cur);
          cur = [];
        }
        cur.push(s);
        prevGateIdx = idx;
      }
    });
    if (cur.length) gateSegments.push(cur);
    gateSegments.sort((a, b) => segDuration(b) - segDuration(a));
  }

  return {
    zeroCount: zero.length,
    uphillCount: uphill.length,
    zeroPct: uphill.length > 0 ? (zero.length / uphill.length) * 100 : 0,
    longestZeroSec: sortedSegments.length
      ? segDuration(sortedSegments[0] ?? [])
      : 0,
    zeroSegments: sortedSegments,
    gateCount: gateZero.length,
    gatePct: uphill.length > 0 ? (gateZero.length / uphill.length) * 100 : 0,
    gateLongestSec: gateSegments.length
      ? segDuration(gateSegments[0] ?? [])
      : 0,
    gateSegments,
    coastZeroCount: zero.length - gateZero.length,
    fixable,
    fixableCount: fixable.reduce((acc, g) => acc + g.run.length, 0),
    mediumFixable,
    mediumCount: mediumFixable.reduce((acc, g) => acc + g.run.length, 0),
    longCount,
    longRuns,
    longSegments,
    longClassified,
    coastCount,
    coastClassified,
    unstableCount,
    unstableClassified,
  };
}

interface GradeSpikeInfo {
  fixable: { sample: Sample; derived: number }[];
  // Systematic disagreement (>15%): not auto-repaired, but kept so the
  // plan can offer a medium opt-in rewrite to the altitude-derived
  // grade when the user decides altitude is the trustworthy channel.
  optionalBad: { sample: Sample; derived: number }[];
  badCount: number;
  badMeters: number;
  longCount: number;
  systematic: boolean;
  validCount: number;
  segmentTexts: string[];
}

// Meter-based grade repair candidates: every record sample whose recorded
// grade disagrees with the per-metre altitude-derived grade at its own
// distance by >5 pp. Logic: grade is by definition altitude change over
// distance, so where the two disagree the recorded grade cannot describe
// the road the altitude trace rode; rewriting it with the smoothed
// altitude-derived value restores that identity. Samples whose grade
// already agrees with altitude are never touched. If disagreement covers
// >15% of checked metres it is systematic — then we cannot tell whether
// grade or altitude is the wrong channel, so nothing is auto-rewritten.
function findGradeSpikes(
  samples: Sample[],
  meter: MeterAnalysis | null,
): GradeSpikeInfo {
  if (!meter || meter.summary.checkedMeters === 0) {
    return {
      fixable: [],
      optionalBad: [],
      badCount: 0,
      badMeters: 0,
      longCount: 0,
      systematic: false,
      validCount: 0,
      segmentTexts: [],
    };
  }
  const bad: { sample: Sample; derived: number }[] = [];
  let validCount = 0;
  // Only sustained disagreement (>=8 bad metres in one segment) is a
  // repair candidate. A 1–3 m disagreement at a sharp grade transition is
  // the derived grade lagging the recorded step (smoothing window), not a
  // recorded-grade error; rewriting it would make the grade worse.
  const sustained = meter.badSegments.filter((seg) => seg.badMeters >= 8);
  const inSustained = (distanceM: number) => {
    const idx = Math.round(distanceM) - meter.startMeter;
    return sustained.some((seg) => idx >= seg.startIdx - 2 && idx <= seg.endIdx + 2);
  };
  for (const s of samples) {
    if (s.grade === null || s.distance === null) continue;
    // Never write GPS altitude drift or pause wander into grade.
    if (meter.driftRanges.some((r) => (s.distance ?? 0) >= r.startM && (s.distance ?? 0) <= r.endM))
      continue;
    if (meter.pauseRanges.some((r) => (s.distance ?? 0) > r.startM && (s.distance ?? 0) < r.endM))
      continue;
    const derived = derivedGradeAt(meter, s.distance);
    if (derived === null || Math.abs(derived) > 30) continue;
    validCount++;
    if (Math.abs(s.grade - derived) > 5 && inSustained(s.distance))
      bad.push({ sample: s, derived });
  }
  const systematic = meter.summary.over5Pct > 15;
  const segmentTexts = [...sustained]
    .sort((a, b) => b.badMeters - a.badMeters)
    .slice(0, 8)
    .map((seg) => meterSegmentText(meter, seg));
  return {
    fixable: systematic ? [] : bad,
    optionalBad: systematic ? bad : [],
    badCount: bad.length,
    badMeters: meter.summary.over5Meters,
    longCount: systematic ? bad.length : 0,
    systematic,
    validCount,
    segmentTexts,
  };
}
interface HrSpikeInfo {
  fixable: { sample: Sample; replacement: number }[];
  restartSame: number;
}

function findHrSpikes(samples: Sample[]): HrSpikeInfo {
  const fixable: { sample: Sample; replacement: number }[] = [];
  let restartSame = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || a.hr === null || b.hr === null || a.hr === 0 || b.hr === 0)
      continue;
    if (b.t - a.t > 120 && a.hr === b.hr) restartSame++;
  }
  for (let i = 1; i < samples.length - 1; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const next = samples[i + 1];
    if (
      !prev ||
      !cur ||
      !next ||
      prev.hr === null ||
      cur.hr === null ||
      next.hr === null ||
      prev.hr === 0 ||
      cur.hr === 0 ||
      next.hr === 0
    )
      continue;
    if (cur.t - prev.t < 1 || cur.t - prev.t > 2) continue;
    if (next.t - cur.t < 1 || next.t - cur.t > 2) continue;
    if (
      Math.abs(cur.hr - prev.hr) >= 20 &&
      Math.abs(cur.hr - next.hr) >= 20 &&
      Math.abs(next.hr - prev.hr) <= 10
    ) {
      fixable.push({
        sample: cur,
        replacement: Math.round((prev.hr + next.hr) / 2),
      });
    }
  }
  return { fixable, restartSame };
}

// ------------------------------------------------------- pause segments
//
// Pauses come from timer stop/start events when present, otherwise from
// >10 s gaps between records. Three repair classes:
//  1. HR frozen through a pause / identical after restart -> reconstruct a
//     bounded physiological curve between the measured anchors (medium
//     confidence: reconstruction, not measurement).
//  2. Speed/power/cadence non-zero or distance creeping during a pause ->
//     zero them and freeze/shift distance (high confidence: timer stopped
//     means not riding, by definition).
//  3. Instant peak speed at start/restart -> smooth into a gradual ramp
//     at ~0.8 m/s^2, distance deficit caught up over the next minute so
//     total distance is unchanged (medium confidence).

interface PauseInfo {
  startT: number;
  endT: number;
  before: Sample | null;
  after: Sample | null;
  inside: Sample[];
  creepM: number;
  nonZeroCount: number;
  hrFrozenValue: number | null;
}

function findPauses(parsed: ParsedFit, samples: Sample[]): PauseInfo[] {
  const intervals: { startT: number; endT: number }[] = [];
  let stopT: number | null = null;
  for (const msg of parsed.messages) {
    if (msg.globalNum !== 21 || msg.timestamp === null) continue;
    const event = fieldNum(msg, 0);
    const eventType = fieldNum(msg, 1);
    if (event !== 0) continue; // timer events only
    if (eventType === 1 || eventType === 4) {
      if (stopT === null) stopT = msg.timestamp;
    } else if (eventType === 0 && stopT !== null) {
      if (msg.timestamp - stopT > 10)
        intervals.push({ startT: stopT, endT: msg.timestamp });
      stopT = null;
    }
  }
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || b.t - a.t <= 10) continue;
    if (intervals.some((p) => a.t >= p.startT - 2 && b.t <= p.endT + 2))
      continue;
    intervals.push({ startT: a.t, endT: b.t });
  }
  intervals.sort((x, y) => x.startT - y.startT);

  return intervals.map(({ startT, endT }) => {
    const before =
      [...samples].reverse().find((s) => s.t <= startT) ?? null;
    const after = samples.find((s) => s.t >= endT) ?? null;
    const inside = samples.filter((s) => s.t > startT && s.t < endT);
    const creepM =
      before?.distance !== null && before?.distance !== undefined &&
      after?.distance !== null && after?.distance !== undefined
        ? Math.max(0, after.distance - before.distance)
        : 0;
    const nonZeroCount = inside.filter(
      (s) =>
        (s.speed ?? 0) > 0.5 || (s.power ?? 0) > 0 || (s.cadence ?? 0) > 0,
    ).length;
    // HR frozen: inside records all same HR, or restart HR identical to
    // pre-pause HR after a long pause.
    let hrFrozenValue: number | null = null;
    const insideHrs = inside
      .map((s) => s.hr)
      .filter((v): v is number => v !== null && v > 0);
    if (
      insideHrs.length >= 3 &&
      insideHrs.every((v) => v === insideHrs[0])
    ) {
      hrFrozenValue = insideHrs[0] ?? null;
    } else if (
      endT - startT >= 60 &&
      before?.hr !== null && before?.hr !== undefined && before.hr > 0 &&
      after?.hr === before.hr
    ) {
      hrFrozenValue = before.hr;
    }
    return { startT, endT, before, after, inside, creepM, nonZeroCount, hrFrozenValue };
  });
}

interface StartJump {
  segStartIdx: number;
  first: Sample;
  firstSpeedKmh: number;
  peakSpeedKmh: number;
  maxAccel: number;
  isRestart: boolean;
}

function findStartJumps(samples: Sample[], parsed?: ParsedFit): StartJump[] {
  const jumps: StartJump[] = [];
  const starts = segmentStartIndices(samples, parsed);
  for (let si = 0; si < starts.length; si++) {
    const segStart = starts[si] ?? 0;
    const segEnd = starts[si + 1] ?? samples.length;
    const seg = samples.slice(segStart, segEnd);
    const first = seg[0];
    if (first && first.speed !== null && seg.length >= 3) {
      let peak = first.speed;
      let maxAccel = 0;
      let jump2s = 0;
      for (let k = 1; k < seg.length; k++) {
        const a = seg[k - 1];
        const b = seg[k];
        if (!a || !b || a.speed === null || b.speed === null) continue;
        if (b.t - first.t > 5) break;
        peak = Math.max(peak, b.speed);
        const dt = Math.max(1, b.t - a.t);
        maxAccel = Math.max(maxAccel, (b.speed - a.speed) / dt);
        if (b.t - first.t <= 2) jump2s = Math.max(jump2s, b.speed - first.speed);
      }
      if (first.speed > 6 || jump2s > 5) {
        jumps.push({
          segStartIdx: segStart,
          first,
          firstSpeedKmh: round(first.speed * 3.6, 1),
          peakSpeedKmh: round(peak * 3.6, 1),
          maxAccel: round(Math.max(maxAccel, first.speed), 1),
          isRestart: segStart > 0,
        });
      }
    }
  }
  return jumps;
}

function pauseSegmentText(samples: Sample[], p: PauseInfo): string {
  const t0 = samples[0]?.t ?? 0;
  const km =
    p.before?.distance !== null && p.before?.distance !== undefined
      ? `第 ${fmtKmM(p.before.distance)} 处`
      : "距离未知处";
  return `${km}（开始后 ${fmtClock(p.startT - t0)} 停表，暂停 ${fmtDuration(p.endT - p.startT)}${p.hrFrozenValue !== null ? `，心率冻结在 ${p.hrFrozenValue} bpm` : ""}${p.nonZeroCount > 0 ? `，暂停内 ${p.nonZeroCount} 个采样点速度/功率/踏频未归零` : ""}${p.creepM > 1 ? `，距离漂移累加 ${round(p.creepM, 0)} 米` : ""}）`;
}

function sampleSegmentTexts(samples: Sample[], runs: Sample[][], limit = 5): string[] {
  return runs.slice(0, limit).map((seg) => describeSegment(samples, seg));
}

function buildRepairPlan(
  samples: Sample[],
  checks: CheckItem[],
  meter: MeterAnalysis | null,
  parsed: ParsedFit,
): RepairPlanItem[] {
  const fixableItems: RepairPlanItem[] = [];
  const unfixableItems: RepairPlanItem[] = [];
  const gaps = findPowerGaps(samples);
  const grade = findGradeSpikes(samples, meter);
  const hr = findHrSpikes(samples);

  if (gaps.fixableCount > 0) {
    fixableItems.push({
      id: "power-gap",
      title: "上坡功率短缺口",
      count: gaps.fixableCount,
      fixable: true,
      description:
        `逻辑依据：上坡（≥2%）还在以 >7.2 km/h 前进、踏频>0 或速度没掉，说明人一直在踩，功率为 0 只能是传感器短暂掉线，不是真滑行。` +
        `修法：${gaps.fixable.length} 段共 ${gaps.fixableCount} 个采样点（每段≤5秒、前后都有有效功率且两侧功率不突变），用前后实测功率线性插值——补出的值必然落在前后邻点之间，与当时坡度/速度下实测的功率同量级，不会补出平路大功率；并重算 session/lap 平均与最大功率。`,
      meterSegments: sampleSegmentTexts(
        samples,
        gaps.fixable.map((g) => g.run),
      ),
      confidence: "high",
      defaultSelected: true,
    });
  }
  if (grade.fixable.length > 0) {
    fixableItems.push({
      id: "grade-spike",
      title: "坡度与海拔对不上（逐米）",
      count: grade.fixable.length,
      fixable: true,
      description:
        `逻辑依据：坡度的定义就是海拔变化÷距离。逐米核对发现 ${grade.badMeters} 米的记录坡度与海拔推算差>5 个百分点，这样的坡度描述的不是海拔轨迹走过的路。` +
        `修法：把对应 ${grade.fixable.length} 个采样点的 grade 改为该米的海拔推算值（${SMOOTHING_NOTE}）与海拔一致的坡度一个都不动；修后校验坡度积分爬升与海拔推算爬升的偏差：偏差变大或超过海拔爬升 2% 就自动回滚，不凭空增减爬升。`,
      meterSegments: grade.segmentTexts,
      confidence:
        meter && meter.summary.over5Pct > 5 ? "medium" : "high",
      defaultSelected: !(meter && meter.summary.over5Pct > 5),
    });
  }
  if (hr.fixable.length > 0) {
    fixableItems.push({
      id: "hr-spike",
      title: "心率单点跳变尖峰",
      count: hr.fixable.length,
      fixable: true,
      description:
        `逻辑依据：心率是生理量，1 秒跳≥20 bpm 又立刻跳回、前后两点却只差≤10 bpm，只能是单点采样毛刺。` +
        `修法：${hr.fixable.length} 处用前后心率平均插值，修复后每秒变化≤约 5 bpm，符合生理变化率。`,
      meterSegments: hr.fixable.slice(0, 5).map((p) =>
        p.sample.distance !== null
          ? `第 ${fmtKmM(p.sample.distance)} 处：${p.sample.hr} → ${p.replacement} bpm`
          : `心率 ${p.sample.hr} → ${p.replacement} bpm`,
      ),
      confidence: "high",
      defaultSelected: true,
    });
  }

  if (gaps.mediumCount > 0) {
    fixableItems.push({
      id: "power-gap-medium",
      title: "上坡功率较长缺口（中置信）",
      count: gaps.mediumCount,
      fixable: true,
      description:
        `逻辑依据：与短缺口同理（上坡在踩、踏频>0 或速度没掉），但缺口 6–15 秒，插值跨度较长，真实功率可能有起伏，置信度中等，默认不勾选。` +
        `修法：${gaps.mediumFixable.length} 段共 ${gaps.mediumCount} 个采样点用前后实测功率线性插值，补值限定在前后邻点之间；你勾选后才修。`,
      meterSegments: sampleSegmentTexts(
        samples,
        gaps.mediumFixable.map((g) => g.run),
      ),
      confidence: "medium",
      defaultSelected: false,
    });
  }

  const pauses = findPauses(parsed, samples);
  const pauseZeroPauses = pauses.filter(
    (p) => p.nonZeroCount > 0 || p.creepM > 20,
  );
  if (pauseZeroPauses.length > 0) {
    const totalCreep = pauseZeroPauses.reduce((acc, p) => acc + p.creepM, 0);
    const totalNonZero = pauseZeroPauses.reduce(
      (acc, p) => acc + p.nonZeroCount,
      0,
    );
    fixableItems.push({
      id: "pause-zero",
      title: "暂停段速度/功率/踏频归零、距离冻结",
      count: Math.max(totalNonZero, pauseZeroPauses.length),
      fixable: true,
      description:
        `逻辑依据：计时已停表就是没在骑，暂停内速度/功率/踏频非零、距离继续累加只能是 GPS 漂移或传感器残留。` +
        `修法：暂停内 ${totalNonZero} 个采样点的速度/功率/踏频置 0，距离冻结在停表点；暂停漂移的约 ${round(totalCreep, 0)} 米不从总距离里扣，而是摊到后续骑行段的速度里微调补偿（峰值上调不超过约 1 km/h、渐入渐出），补偿段末距离回到原轨迹，总距离、总时长、总行程均速保持不变。补偿不了（后续骑行太短或微调会超限）就不自动修，降级为等你确认；你手动确认后才按原逻辑扣减总距离并重算均速。`,
      meterSegments: pauseZeroPauses
        .slice(0, 8)
        .map((p) => pauseSegmentText(samples, p)),
      confidence: "high",
      defaultSelected: true,
    });
  }
  const pauseHrPauses = pauses.filter((p) => p.hrFrozenValue !== null);
  if (pauseHrPauses.length > 0) {
    fixableItems.push({
      id: "pause-hr",
      title: "暂停中心率冻结重构（中置信）",
      count: pauseHrPauses.length,
      fixable: true,
      description:
        `逻辑依据：停表休息时心率应从停前值平滑下降、趋向静息方向，重启后平滑回升，不可能冻结不变或与停前一模一样。` +
        `修法：用有界平滑曲线连接停前与重启后两个实测锚点（暂停中段下探、两端平滑衔接，不超出锚点范围太多）。这是按生理曲线重构、不是实测数据，置信度中等，默认不勾选，你勾选后才修。`,
      meterSegments: pauseHrPauses
        .slice(0, 8)
        .map((p) => pauseSegmentText(samples, p)),
      confidence: "medium",
      defaultSelected: false,
    });
  }
  const startJumps = findStartJumps(samples, parsed);
  if (startJumps.length > 0) {
    const firstJump = startJumps[0];
    const tableLines: string[] = [];
    if (firstJump) {
      const seg = samples.slice(firstJump.segStartIdx, firstJump.segStartIdx + 8);
      const accel = 0.8;
      seg.forEach((s, k) => {
        if (s.speed === null || !firstJump.first) return;
        const tSec = s.t - firstJump.first.t;
        const ramp = Math.min(s.speed, accel * (tSec + 1));
        tableLines.push(
          `${firstJump.isRestart ? "重启" : "起步"}后第 ${tSec} 秒（第 ${s.distance !== null ? fmtKmM(s.distance) : "?"}）：速度 ${round(s.speed * 3.6, 1)} → ${round(ramp * 3.6, 1)} km/h`,
        );
        void k;
      });
    }
    fixableItems.push({
      id: "start-ramp",
      title: "起步/重启瞬间峰值速度平滑（中置信）",
      count: startJumps.length,
      fixable: true,
      description:
        `逻辑依据：骑行起步加速度约 0.5–1.0 m/s² 量级，第一采样点就高速或 1–2 秒跳到峰值不符合渐加速。` +
        `修法：按 0.8 m/s² 把起步段速度平滑成渐加速曲线，功率同步平滑（不再瞬间峰值后骤降）；起步段少走的距离摊到后续骑行段的速度里微调补偿（峰值上调不超过约 1 km/h），总距离、总时长、总行程均速保持不变。置信度中等，默认不勾选。`,
      meterSegments: [
        ...startJumps.slice(0, 5).map((j) => {
          const t0 = samples[0]?.t ?? 0;
          return `${j.isRestart ? "停表重启" : "起步"}（开始后 ${fmtClock(j.first.t - t0)}${j.first.distance !== null ? `、第 ${fmtKmM(j.first.distance)} 处` : ""}）：第一采样点 ${j.firstSpeedKmh} km/h，5 秒内峰值 ${j.peakSpeedKmh} km/h，加速率约 ${j.maxAccel} m/s²`;
        }),
        ...tableLines,
      ],
      confidence: "medium",
      defaultSelected: false,
    });
  }

  // Annotate-only power items each state WHY they are not auto-filled,
  // and — when the run is bounded by valid power on both sides — gain a
  // medium-confidence opt-in fill below, so a held/warned record always
  // offers the user a tickable repair instead of a dead end. The opt-in
  // is never default-selected and never auto-applied.
  const boundedRuns = (list: ClassifiedPowerRun[]) =>
    list.filter((c) => c.bounded && c.before !== null && c.after !== null);
  const boundedCount = (list: ClassifiedPowerRun[]) =>
    boundedRuns(list).reduce((acc, c) => acc + c.run.length, 0);

  if (gaps.longCount > 0) {
    const optCount = boundedCount(gaps.longClassified);
    unfixableItems.push({
      id: "power-gap-long",
      title: "上坡功率长缺口（只标注）",
      count: gaps.longCount,
      fixable: false,
      description:
        `${gaps.longRuns} 段共 ${gaps.longCount} 个采样点连续>15秒为 0。为什么不自动补：缺口太长，线性插值等于编造一整段不存在的功率曲线，所以默认只标注不补` +
        (optCount > 0
          ? `；其中 ${optCount} 个采样点前后都有有效功率，你若确定是传感器掉线，可勾选下面的中置信可选插值自己决定补不补。`
          : `；这些段前后没有有效功率可作插值锚点，连可选插值都做不了。`),
      meterSegments: sampleSegmentTexts(samples, gaps.longSegments),
      confidence: "low",
      defaultSelected: false,
    });
    if (optCount > 0) {
      fixableItems.push({
        id: "power-gap-long-fill",
        title: "仍要插值补长缺口功率（中置信可选）",
        count: optCount,
        fixable: true,
        description:
          `可选修复，默认不勾选：把前后都有有效功率的长缺口 ${optCount} 个采样点用两侧实测功率线性插值（补值限定在两侧之间）。` +
          `风险：缺口>15秒，真实功率起伏无从知道，补出的是一条平滑直线，可能与当时实际出力差很多；只有你确定这段是功率计掉线、不是真停踩时才勾。`,
        meterSegments: sampleSegmentTexts(
          samples,
          boundedRuns(gaps.longClassified).map((c) => c.run),
        ),
        confidence: "medium",
        defaultSelected: false,
      });
    }
  }
  if (gaps.coastCount > 0) {
    const optCount = boundedCount(gaps.coastClassified);
    unfixableItems.push({
      id: "power-coast",
      title: "上坡零功率（判定真滑行，只标注）",
      count: gaps.coastCount,
      fixable: false,
      description:
        `${gaps.coastClassified.length} 段共 ${gaps.coastCount} 个采样点踏频为 0 且速度在掉、或前后没有有效功率。为什么不自动补：这符合真滑行的物理逻辑（没踩、靠惯性滑、速度被坡度吃掉），补功率等于编造一段没踩过的出力，所以默认只标注；` +
        `这些点也不计入坡度门，不会因为真滑行拦你确认` +
        (optCount > 0
          ? `。其中 ${optCount} 个采样点前后都有有效功率，你若确定其实是功率计掉线，可勾选下面的中置信可选插值自己决定补不补。`
          : `。这些段前后没有有效功率可作插值锚点，连可选插值都做不了。`),
      meterSegments: sampleSegmentTexts(
        samples,
        gaps.coastClassified.map((c) => c.run),
        8,
      ),
      confidence: "low",
      defaultSelected: false,
    });
    if (optCount > 0) {
      fixableItems.push({
        id: "power-coast-fill",
        title: "仍要插值补功率（真滑行段，中置信可选）",
        count: optCount,
        fixable: true,
        description:
          `可选修复，默认不勾选：把判定真滑行、但前后都有有效功率的 ${optCount} 个采样点用两侧实测功率线性插值（补值限定在两侧之间），并重算 session/lap 平均与最大功率。` +
          `风险：这些段踏频为 0、速度在掉，证据指向真没踩；补上功率会让文件看起来像一直在踩，平均功率也会被抬高。只有你确定这段其实是功率计掉线时才勾，不勾就保持原样、只标注。`,
        meterSegments: sampleSegmentTexts(
          samples,
          boundedRuns(gaps.coastClassified).map((c) => c.run),
          8,
        ),
        confidence: "medium",
        defaultSelected: false,
      });
    }
  }
  if (gaps.unstableCount > 0) {
    const optCount = boundedCount(gaps.unstableClassified);
    unfixableItems.push({
      id: "power-gap-unstable",
      title: "功率缺口前后突变（只标注）",
      count: gaps.unstableCount,
      fixable: false,
      description:
        `${gaps.unstableCount} 个采样点缺口两侧功率差>250W 且倍数>4 倍。为什么不自动补：线性插值会编造一段不存在的功率爬坡/骤降，所以默认只标注` +
        (optCount > 0
          ? `；你若接受这条插值爬坡，可勾选下面的中置信可选插值自己决定。`
          : `。`),
      meterSegments: sampleSegmentTexts(
        samples,
        gaps.unstableClassified.map((c) => c.run),
      ),
      confidence: "low",
      defaultSelected: false,
    });
    if (optCount > 0) {
      fixableItems.push({
        id: "power-gap-unstable-fill",
        title: "仍要插值补突变缺口功率（中置信可选）",
        count: optCount,
        fixable: true,
        description:
          `可选修复，默认不勾选：把两侧功率突变的缺口 ${optCount} 个采样点线性插值（补值限定在两侧之间）。` +
          `风险：两侧差>250W，插出的爬坡大概率不是当时真实出力；只有你确定缺口是掉线且接受平滑过渡时才勾。`,
        meterSegments: sampleSegmentTexts(
          samples,
          boundedRuns(gaps.unstableClassified).map((c) => c.run),
        ),
        confidence: "medium",
        defaultSelected: false,
      });
    }
  }
  if (grade.longCount > 0) {
    unfixableItems.push({
      id: "grade-long",
      title: "坡度系统性对不上（只标注）",
      count: grade.longCount,
      fixable: false,
      description:
        `${grade.badMeters} 米（占逐米核对 ${meter?.summary.over5Pct ?? 0}%）坡度与海拔推算差>5个百分点，超过 15% 是系统性问题。为什么不自动改：无法判断坡度与海拔哪边为准，自动改可能把对的那边改错，所以默认只标注问题段` +
        (grade.optionalBad.length > 0
          ? `；你若确定以海拔为准，可勾选下面的中置信可选修复，把 ${grade.optionalBad.length} 个采样点坡度改成海拔推算值。`
          : `。`),
      meterSegments: grade.segmentTexts,
      confidence: "low",
      defaultSelected: false,
    });
    if (grade.optionalBad.length > 0) {
      fixableItems.push({
        id: "grade-long-fill",
        title: "仍要以海拔推算改坡度（中置信可选）",
        count: grade.optionalBad.length,
        fixable: true,
        description:
          `可选修复，默认不勾选：把与海拔推算差>5个百分点的 ${grade.optionalBad.length} 个采样点 grade 改为该米海拔推算值。` +
          `风险：这是系统性对不上（>${15}%），若其实是海拔通道错了，这一步会把坡度改错；修后仍做坡度积分爬升校验，偏差变大自动回滚。只有你确定海拔可信时才勾。`,
        meterSegments: grade.segmentTexts,
        confidence: "medium",
        defaultSelected: false,
      });
    }
  }
  if (hr.restartSame > 0 && pauseHrPauses.length === 0) {
    unfixableItems.push({
      id: "hr-restart",
      title: "停表后心率与停前完全相同",
      count: hr.restartSame,
      fixable: false,
      description: `${hr.restartSame} 处长休息后心率与停前一模一样。为什么不修：没有停表段锚点可重构曲线，真实心率无从知道，补任何数值都是编造，只标注，也没有可选修复。`,
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  const startStop = checks.find((c) => c.id === "start-stop");
  if (startStop && startStop.status === "fail" && startJumps.length === 0) {
    unfixableItems.push({
      id: "start-full-speed",
      title: "起步/重启瞬间满速",
      count: startStop.problems.length,
      fixable: false,
      description: `${startStop.problems.join("；")}。为什么不修：这类起步问题没有可平滑的采样段，硬改速度等于编造起步过程，只标注，也没有可选修复。`,
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  const cadences = samples.map((s) => s.cadence).filter((v): v is number => v !== null);
  if (cadences.length === 0 || cadences.every((v) => v === 0)) {
    unfixableItems.push({
      id: "cadence-zero",
      title: cadences.length === 0 ? "没有踏频字段" : "踏频全程为 0",
      count: 1,
      fixable: false,
      description: "为什么不修：没有真实踏频来源，凭空补踏频等于编造，只标注，也没有可选修复。",
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  const powers = samples.map((s) => s.power).filter((v): v is number => v !== null);
  if (powers.length === 0 || powers.every((v) => v === 0)) {
    unfixableItems.push({
      id: "no-power",
      title: powers.length === 0 ? "没有功率字段" : "功率全程为 0",
      count: 1,
      fixable: false,
      description: "为什么不修：没有有效功率来源，凭空补功率等于编造，只标注，也没有可选修复。",
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  if (samples.every((s) => s.grade === null)) {
    unfixableItems.push({
      id: "no-grade",
      title: "没有坡度字段",
      count: 1,
      fixable: false,
      description:
        "为什么不修：记录里没有 grade 字段，检查已改用海拔推算坡度继续（海拔悬崖、速度-坡度-功率、交叉一致性都查了）；把推算值写回 grade 等于把推算冒充记录，只标注，也没有可选修复。",
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  // v3 annotate-only items, mirrored from the checks so the repair
  // status line counts them too. None of these is ever auto-repaired:
  // altitude is protected map data, summaries are not rewritten from a
  // cross-check, provenance traces are flagged not cleaned, and
  // synthetic features are hints, not errors with a known true value.
  const annotateChecks: {
    checkId: string;
    id: string;
    title: string;
    why: string;
  }[] = [
    {
      checkId: "altitude-cliff",
      id: "altitude-cliff",
      title: "海拔悬崖/坡度毛刺（只标注）",
      why: "为什么不修：海拔是受保护地图数据，空间绝不改海拔；要修得回源文件（GPX/生成端）处理海拔毛刺后重新上传。",
    },
    {
      checkId: "ascent",
      id: "ascent-mismatch",
      title: "爬升汇总与海拔推算对不上（只标注）",
      why: "为什么不修：推算口径（平滑+3米迟滞）本身会滤掉微起伏，拿它去改 total_ascent 是用一种口径冒充另一种；先看海拔悬崖是不是元凶，只警告。",
    },
    {
      checkId: "provenance",
      id: "provenance-traces",
      title: "生成/估算痕迹（只标注）",
      why: "为什么不修：这些字符串、开发者字段、gps_metadata 和成批 course_point 是文件的来源信息；空间不提供删除来源痕迹的清理，只逐项标注让你知道文件里有什么。",
    },
    {
      checkId: "pause-events",
      id: "pause-events",
      title: "停顿与 timer event 不对齐（只标注）",
      why: "为什么不修：无法从文件本身证明当时自动暂停设置和真实停表边界，补删 event 会改写计时口径，只逐段对账标注。",
    },
    {
      checkId: "pause-hr-recovery",
      id: "pause-hr-recovery",
      title: "停顿心率回落过快（只标注）",
      why: "为什么不修：没有独立心率真值，改慢回落曲线等于编造生理数据，只标注段位置和起止心率。",
    },
    {
      checkId: "start-hr-rise",
      id: "start-hr-rise",
      title: "起步心率爬升过快（只标注）",
      why: "为什么不修：没有独立心率真值，平滑起步曲线等于编造生理数据；空间只警告并定位，不提供心率改写。",
    },
    {
      checkId: "cadence-power-switches",
      id: "cadence-power-switches",
      title: "踏频/功率单秒开关跳变（只标注）",
      why: "为什么不修：没有传感器原始采样真值，补踏频/功率过渡等于编造传感器数据；空间只警告并定位，不提供过渡平滑。",
    },
    {
      checkId: "stop-start-template",
      id: "stop-start-template",
      title: "停启序列模板重复（只标注）",
      why: "为什么不修：没有真实停启过程可参照，给速度序列添加小幅变化等于编造运动数据；空间只警告并定位，不提供去模板化改写。",
    },
    {
      checkId: "synthetic",
      id: "synthetic-features",
      title: "合成/估算特征提示（只标注）",
      why: "为什么不修：这是多项特征凑在一起的提示，不是定位到某段的错误，没有已知真值可修；不判不通过、不触发坡度门。",
    },
  ];
  for (const a of annotateChecks) {
    const check = checks.find((c) => c.id === a.checkId);
    if (!check || check.status === "pass" || check.problems.length === 0) {
      continue;
    }
    unfixableItems.push({
      id: a.id,
      title: a.title,
      count: check.problems.length,
      fixable: false,
      description: `${check.problems.join("；")}。${a.why}`,
      meterSegments: [],
      confidence: "low",
      defaultSelected: false,
    });
  }
  // Every repair-plan item states the hard rule in the UI copy.
  return [...fixableItems, ...unfixableItems].map((item) => ({
    ...item,
    description:
      item.description +
      "硬规则：不修改 GPS 轨迹——position_lat/position_long 与海拔原样保留，修复只改速度/功率/心率/踏频/坡度等非地图字段，修后逐点比对 GPS 序列。",
  }));
}
export interface DowngradedRepair {
  id: string;
  title: string;
  reason: string;
}

export interface RepairResult {
  bytes: Uint8Array;
  applied: AppliedRepair[];
  rolledBack: string[];
  // Items NOT applied because average-speed preservation could not be
  // achieved logically (compensation infeasible): they stay in the
  // repair plan for the user to confirm manually.
  downgraded: DowngradedRepair[];
  // Numeric evidence: average speed / distance / timer before -> after.
  avgEvidence: string;
  avgSpeedBeforeKmh: number | null;
  avgSpeedAfterKmh: number | null;
  distanceBeforeKm: number | null;
  distanceAfterKm: number | null;
  timerSec: number | null;
  report: FitReport;
}

// Automatic repair is deliberately an allowlist, not merely a
// confidence filter. A future or mislabelled medium/opt-in item can
// never slip in because its title or confidence changed: only these
// deterministic categories may run without the user's checkbox, and
// only when the current plan also marks them high + default-selected.
const HIGH_CONFIDENCE_AUTO_REPAIR_IDS = new Set([
  "power-gap",
  "grade-spike",
  "hr-spike",
  "pause-zero",
]);

export function selectHighConfidenceAutoRepairIds(
  plan: RepairPlanItem[],
): string[] {
  return plan
    .filter(
      (item) =>
        item.fixable &&
        item.confidence === "high" &&
        item.defaultSelected &&
        HIGH_CONFIDENCE_AUTO_REPAIR_IDS.has(item.id) &&
        !item.title.includes("中置信"),
    )
    .map((item) => item.id);
}

export interface ApplyRepairsOptions {
  // Upload-time automatic mode. The requested ids are intersected
  // again with selectHighConfidenceAutoRepairIds() on the freshly
  // rebuilt plan inside applyRepairs, so callers cannot smuggle a
  // medium opt-in (for example power-coast-fill) into auto-repair.
  automaticHighConfidenceOnly?: boolean;
  // User rule (2026-12-12): total average speed must not change. Speed
  // repairs only fix the abnormal segment; the distance that segment
  // loses is recovered by micro-adjusting speeds in a subsequent
  // riding segment, keeping total distance / timer / average speed
  // identical. If compensation is infeasible or would create a new
  // anomaly, the item is downgraded (not applied) instead.
  preserveAvgSpeed?: boolean;
  // Manual repair only: the user explicitly ticked the item, so if
  // compensation is infeasible the legacy distance-reducing repair may
  // proceed (with the average-speed change stated in the description).
  allowDistanceChangeFallback?: boolean;
  onDistanceFallback?: () => void;
}

// Quality score for before/after comparison of one repair item: lower is
// better. A repair item is kept only if the full re-check (including the
// per-metre slope check) does not get worse; otherwise it is rolled back
// and reported, so a repair can never introduce a new problem.
function reportScore(report: FitReport): number {
  const verdictPenalty =
    report.verdict === "fail" ? 1_000_000 : report.verdict === "warn" ? 100_000 : 0;
  const gatePenalty = report.slopeGate ? 50_000 : 0;
  const over5 = report.meterSummary?.over5Meters ?? 0;
  const fixable = report.repairPlan
    .filter((i) => i.fixable)
    .reduce((acc, i) => acc + i.count, 0);
  return (
    verdictPenalty +
    gatePenalty +
    over5 +
    fixable * 10 +
    report.metrics.hrJumpCount * 50 +
    report.metrics.pauseNonZeroCount * 10 +
    report.metrics.startJumpCount * 500
  );
}

// Ascent implied by integrating a grade channel metre by metre, vs the
// ascent of the smoothed altitude trace. After a grade repair the two must
// agree at least as well as before — the repair must not invent or erase
// climbing.
function gradeIntegralAscent(meter: MeterAnalysis, useDerived: boolean): number {
  let ascent = 0;
  for (let i = 0; i < meter.count; i++) {
    const g = useDerived ? meter.derivedGrade[i] : meter.recordedGrade[i];
    if (g !== null && g !== undefined && g > 0) ascent += g / 100;
  }
  return ascent;
}

// Plan a subsequent-segment speed compensation: recover `amountM`
// metres lost by fixing an abnormal segment by adding a smooth,
// tapered speed bump (sin^2 window, zero at both ends so no accel
// jump) to moving samples after `fromT` (and before `untilT`). The
// bump integral equals amountM exactly, so cumulative distance returns
// to the original trajectory at the window end and total distance /
// timer / average speed are unchanged. Infeasible when there is not
// enough subsequent riding, or the required bump would exceed a
// reasonable micro-adjustment (<=0.28 m/s ≈ 1 km/h, and never pushing
// a steep segment over 30 km/h).
interface CompensationPlan {
  deltaBySample: Map<Sample, number>;
  recoveredBeforeBySample: Map<Sample, number>;
  windowStartT: number;
  windowEndT: number;
  windowSec: number;
  maxDeltaKmh: number;
  startKm: number | null;
  endKm: number | null;
  sampleCount: number;
}

function planSpeedCompensation(
  samples: Sample[],
  fromT: number,
  untilT: number,
  amountM: number,
  minWindowSec = 60,
): { plan: CompensationPlan } | { error: string } {
  if (amountM <= 0.01) {
    return {
      plan: {
        deltaBySample: new Map(),
        recoveredBeforeBySample: new Map(),
        windowStartT: fromT,
        windowEndT: fromT,
        windowSec: 0,
        maxDeltaKmh: 0,
        startKm: null,
        endKm: null,
        sampleCount: 0,
      },
    };
  }
  const maxDeltaMs = 0.28;
  const maxWindowSec = 1800;
  const candidatesAll = samples.filter(
    (s) =>
      s.t >= fromT &&
      s.t < untilT &&
      s.speed !== null &&
      s.distance !== null &&
      s.speed > 0.5,
  );
  if (candidatesAll.length < 20) {
    return {
      error: `异常段之后可补偿的骑行采样只有 ${candidatesAll.length} 个，不够把 ${round(amountM, 0)} 米摊到后续速度里`,
    };
  }
  const dtMap = new Map<Sample, number>();
  samples.forEach((s, i) => {
    const next = samples[i + 1];
    dtMap.set(s, next ? Math.min(10, Math.max(1, next.t - s.t)) : 1);
  });
  const dtOf = (s: Sample): number => dtMap.get(s) ?? 1;
  // Try growing windows until the peak bump is a micro-adjustment.
  let windowSec = minWindowSec;
  for (;;) {
    const windowEndT = Math.min(untilT, fromT + windowSec);
    const cands = candidatesAll.filter((s) => s.t < windowEndT);
    const movingSec = cands.reduce((acc, s) => acc + dtOf(s), 0);
    if (cands.length >= 20 && movingSec >= 30) {
      const weights = cands.map((s) => {
        const frac = Math.min(1, Math.max(0, (s.t - fromT) / windowSec));
        const w = Math.sin(Math.PI * frac) ** 2;
        // Never push a steep segment across the 30 km/h steep-fast line.
        if ((s.grade ?? 0) >= 5 && (s.speed ?? 0) > 7.5) return 0;
        return w;
      });
      const denom = cands.reduce(
        (acc, s, i) => acc + (weights[i] ?? 0) * dtOf(s),
        0,
      );
      if (denom > 0) {
        const deltas = weights.map((w) => (amountM * w) / denom);
        const maxDelta = Math.max(...deltas);
        const meanSpeed =
          cands.reduce((acc, s) => acc + (s.speed ?? 0), 0) / cands.length;
        const cap = Math.min(maxDeltaMs, Math.max(0.12, meanSpeed * 0.08));
        if (maxDelta <= cap) {
          const deltaBySample = new Map<Sample, number>();
          const recoveredBeforeBySample = new Map<Sample, number>();
          let recovered = 0;
          cands.forEach((s, i) => {
            recoveredBeforeBySample.set(s, recovered);
            const d = deltas[i] ?? 0;
            if (d > 0.0005) deltaBySample.set(s, d);
            recovered += d * dtOf(s);
          });
          const first = cands[0];
          const last = cands[cands.length - 1];
          return {
            plan: {
              deltaBySample,
              recoveredBeforeBySample,
              windowStartT: fromT,
              windowEndT,
              windowSec,
              maxDeltaKmh: round(maxDelta * 3.6, 2),
              startKm:
                first?.distance !== null && first?.distance !== undefined
                  ? round(first.distance / 1000, 3)
                  : null,
              endKm:
                last?.distance !== null && last?.distance !== undefined
                  ? round(last.distance / 1000, 3)
                  : null,
              sampleCount: deltaBySample.size,
            },
          };
        }
      }
    }
    if (windowSec >= maxWindowSec || fromT + windowSec >= untilT) {
      return {
        error: `要回收 ${round(amountM, 0)} 米，后续骑行段即使摊满 ${Math.min(maxWindowSec, Math.max(0, untilT - fromT))} 秒，速度微调峰值仍超过合理范围（>${round(maxDeltaMs * 3.6, 1)} km/h 或超过该段均速 8%），硬补会制造新的速度异常`,
      };
    }
    windowSec = Math.min(maxWindowSec, windowSec * 2);
  }
}

function compensationText(plan: CompensationPlan, amountM: number): string {
  if (plan.windowSec === 0 || amountM <= 0.01)
    return "距离损失可忽略，无需速度补偿";
  const where =
    plan.startKm !== null && plan.endKm !== null
      ? `第 ${plan.startKm}–${plan.endKm} km`
      : "后续骑行段";
  return `少走的 ${round(amountM, 0)} 米在随后 ${where}（${plan.windowSec} 秒、${plan.sampleCount} 个采样点）用速度微调补偿：每点速度平滑上调、峰值仅 +${plan.maxDeltaKmh} km/h（两端渐入渐出，不制造加速度跳变），补偿段末距离回到原轨迹`;
}

export function applyRepairs(
  bytes: Uint8Array,
  selectedIds?: string[],
  options: ApplyRepairsOptions = {},
): RepairResult {
  const parsed0 = parseFit(bytes);
  const samples0 = extractSamples(parsed0);
  const meter0 = buildMeterAnalysis(samples0);
  const plan0 = buildRepairPlan(samples0, [], meter0, parsed0);
  const requestedIds =
    selectedIds ??
    (options.automaticHighConfidenceOnly
      ? selectHighConfidenceAutoRepairIds(plan0)
      : plan0.filter((p) => p.fixable && p.defaultSelected).map((p) => p.id));
  const selected = new Set(
    options.automaticHighConfidenceOnly
      ? requestedIds.filter((id) =>
          selectHighConfidenceAutoRepairIds(plan0).includes(id),
        )
      : requestedIds,
  );
  if (selected.size === 0 && options.automaticHighConfidenceOnly) {
    const report = analyzeFit(bytes).report;
    return {
      bytes: new Uint8Array(bytes),
      applied: [],
      rolledBack: [],
      downgraded: [],
      avgEvidence: "高置信自动修复没有符合白名单的项目，文件保持原样；中置信可选修复必须等用户勾选。",
      avgSpeedBeforeKmh: report.summary.avgSpeedKmh,
      avgSpeedAfterKmh: report.summary.avgSpeedKmh,
      distanceBeforeKm: report.summary.distanceKm,
      distanceAfterKm: report.summary.distanceKm,
      timerSec: report.summary.timerSec,
      report,
    };
  }
  if (selected.size === 0) {
    throw new Error("没有勾选任何修复项，请至少勾选一项再修复");
  }
  const anyFixable = plan0.some((p) => p.fixable && selected.has(p.id));
  if (!anyFixable) {
    throw new Error("勾选的项目里没有可自动修复的问题（其余已标注为只标注不修）");
  }

  let current = new Uint8Array(bytes);
  let currentReport = analyzeFit(current).report;
  const beforeSummary = currentReport.summary;
  const applied: AppliedRepair[] = [];
  const rolledBack: string[] = [];
  const downgraded: DowngradedRepair[] = [];
  const pushDowngraded = (item: DowngradedRepair) => {
    if (!downgraded.some((d) => d.id === item.id)) downgraded.push(item);
  };
  const pushRolledBack = (msg: string) => {
    if (!rolledBack.includes(msg)) rolledBack.push(msg);
  };

  // Apply one repair category, re-run the full check suite (including
  // per-metre), and keep it only if nothing got worse.
  const tryItem = (
    title: string,
    mutate: (draft: Uint8Array, parsed: ParsedFit, samples: Sample[]) => AppliedRepair | null,
    extraCheck?: (before: FitReport, after: FitReport, draft: Uint8Array) => string | null,
  ) => {
    const draft = new Uint8Array(current);
    const parsed = parseFit(draft);
    const samples = extractSamples(parsed);
    const result = mutate(draft, parsed, samples);
    if (!result) return;
    recomputeCrcs(draft, parsed);
    const { report, corrected } = analyzeFit(draft);
    if (!corrected || report.parseError) {
      pushRolledBack(`${title}：修复后重新解析校验失败，已回滚该项`);
      return;
    }
    const integrity = report.checks.find((c) => c.id === "integrity");
    if (integrity && integrity.status === "fail") {
      pushRolledBack(`${title}：修复后完整性校验失败，已回滚该项`);
      return;
    }
    // GPS hard gate: compare against the file as it was before this item
    // (not just before the SIM fix inside analyzeFit). Any coordinate or
    // altitude change rolls the whole item back.
    const gpsGate = compareGpsIntegrity(current, corrected);
    if (gpsGate.status !== "pass") {
      pushRolledBack(
        `${title}：GPS 轨迹硬校验不通过（${gpsGate.evidence}），已回滚该项，轨迹未被改动`,
      );
      return;
    }
    const extraProblem = extraCheck
      ? extraCheck(currentReport, report, corrected)
      : null;
    if (extraProblem) {
      pushRolledBack(`${title}：${extraProblem}，已回滚该项`);
      return;
    }
    // Average-speed preservation hard guard (auto-repair mode): an
    // item that moves total distance or timer would move the average
    // speed, which the user forbade. Roll it back; it stays in the
    // plan for manual confirm.
    if (
      options.preserveAvgSpeed &&
      !options.allowDistanceChangeFallback
    ) {
      const distBefore = currentReport.summary.distanceKm;
      const distAfter = report.summary.distanceKm;
      const timerBefore = currentReport.summary.timerSec;
      const timerAfter = report.summary.timerSec;
      if (
        (distBefore !== null &&
          distAfter !== null &&
          Math.abs(distAfter - distBefore) > 0.011) ||
        (timerBefore !== null &&
          timerAfter !== null &&
          timerAfter !== timerBefore)
      ) {
        pushRolledBack(
          `${title}：会改变总距离/计时从而改变总行程均速（距离 ${distBefore} → ${distAfter} km），按均速不变规则已回滚该项，降级为等你确认`,
        );
        return;
      }
    }
    if (reportScore(report) > reportScore(currentReport)) {
      pushRolledBack(
        `${title}：修后全量复检（含逐米坡度）比修前变差，已回滚该项`,
      );
      return;
    }
    currentReport = withGpsIntegrityCheck(report, current, corrected);
    current = corrected;
    const existing = applied.find((a) => a.id === result.id);
    if (existing) {
      existing.count += result.count;
      existing.description += `（迭代一轮追加：${result.description}）`;
    } else {
      applied.push(result);
    }
  };

  const runRound = () => {
    // 1) Grade first (altitude is the source of truth).
    if (selected.has("grade-spike") || selected.has("grade-long-fill")) {
      const optionalGrade = selected.has("grade-long-fill");
      tryItem(
        optionalGrade
          ? "仍要以海拔推算改坡度（中置信可选）"
          : "坡度与海拔对不上（逐米）",
        (draft, _parsed, samples) => {
          const meter = buildMeterAnalysis(samples);
          const fresh = findGradeSpikes(samples, meter);
          const targets = optionalGrade ? fresh.optionalBad : fresh.fixable;
          if (targets.length === 0) return null;
          let written = 0;
          for (const p of targets) {
            const value = Math.max(-30, Math.min(30, p.derived));
            if (writeFieldValue(draft, p.sample.msg, 9, Math.round(value * 100)))
              written++;
          }
          return {
            id: optionalGrade ? "grade-long-fill" : "grade-spike",
            title: optionalGrade
              ? "仍要以海拔推算改坡度（中置信可选）"
              : "坡度与海拔对不上（逐米）",
            count: written,
            description: `${written} 个采样点的 grade 改为该米海拔推算值（${fresh.badMeters} 米差>5 个百分点的问题段，见修复计划的米级清单）。`,
          };
        },
        (_before, _after, draft) => {
          // Integral-ascent guard (2% rule): the corrected grade integral
          // must not invent or erase climbing relative to the altitude
          // trace. The reference is the altitude-derived integral, not
          // the original grade integral — the original contains the fake
          // climbing being removed, so comparing against it would roll
          // back every genuine fix. Roll back if the deviation from the
          // altitude integral grows, or ends beyond 2% of it when it
          // started within 2%.
          if (!meter0) return null;
          const afterMeter = buildMeterAnalysis(
            extractSamples(parseFit(draft)),
          );
          if (!afterMeter) return "修后无法逐米复检";
          const altitudeIntegral = gradeIntegralAscent(meter0, true);
          const beforeIntegral = gradeIntegralAscent(meter0, false);
          const afterIntegral = gradeIntegralAscent(afterMeter, false);
          const beforeDev = Math.abs(beforeIntegral - altitudeIntegral);
          const afterDev = Math.abs(afterIntegral - altitudeIntegral);
          const tolerance = Math.max(2, altitudeIntegral * 0.02);
          if (afterDev > beforeDev + tolerance || (beforeDev <= tolerance && afterDev > tolerance)) {
            return `修正后逐米坡度积分爬升 ${round(afterIntegral, 0)} 米与海拔推算爬升 ${round(altitudeIntegral, 0)} 米相差 ${round(afterDev, 0)} 米（修前差 ${round(beforeDev, 0)} 米，超过 2% 容忍），报警`;
          }
          return null;
        },
      );
    }

    // 2) Pause zeroing + distance freeze, with subsequent-segment
    // speed compensation so total distance / timer / average speed
    // stay identical (user rule 2026-12-12). Only when compensation
    // is infeasible does auto mode downgrade the item to manual
    // confirm; manual mode (user ticked it) may fall back to the
    // legacy distance-reducing repair with the change stated.
    if (selected.has("pause-zero")) {
      tryItem("暂停段归零/距离冻结", (draft, parsed, samples) => {
        const allPauses = findPauses(parsed, samples);
        const pauses = allPauses.filter(
          (p) => p.nonZeroCount > 0 || p.creepM > 20,
        );
        if (pauses.length === 0) return null;
        // Plan compensation per pause first; nothing is written if
        // auto mode cannot compensate every pause.
        interface PausePlan {
          pause: PauseInfo;
          plan: CompensationPlan | null;
          error: string | null;
        }
        const plans: PausePlan[] = pauses.map((pause) => {
          const nextPause = allPauses.find((q) => q.startT > pause.startT);
          const untilT = nextPause ? nextPause.startT : Number.MAX_SAFE_INTEGER;
          const planned = planSpeedCompensation(
            samples,
            pause.endT,
            untilT,
            pause.creepM,
          );
          return "plan" in planned
            ? { pause, plan: planned.plan, error: null }
            : { pause, plan: null, error: planned.error };
        });
        const infeasible = plans.filter((x) => x.plan === null);
        const compensated = infeasible.length === 0;
        if (!compensated && !options.allowDistanceChangeFallback) {
          pushDowngraded({
            id: "pause-zero",
            title: "暂停段速度/功率/踏频归零、距离冻结",
            reason: `未自动修复，降级为等你确认：${infeasible.map((x) => x.error).join("；")}。总行程均速不变是硬规则，补偿不了就不自动改速度；你手动勾选确认后可按原逻辑修复（总距离会减少、均速会相应变化，修复说明会明示数字）。`,
          });
          return null;
        }
        if (!compensated) options.onDistanceFallback?.();
        let zeroed = 0;
        let totalCreep = 0;
        // Net distance offset for a sample: creep removed by pauses
        // before it, minus compensation already recovered before it.
        const offsetFor = (s: Sample): number => {
          let offset = 0;
          for (const { pause, plan } of plans) {
            if (s.t < pause.endT) continue;
            if (!compensated || !plan) {
              offset += pause.creepM;
            } else if (s.t >= plan.windowEndT) {
              offset += 0; // fully recovered
            } else {
              offset +=
                pause.creepM - (plan.recoveredBeforeBySample.get(s) ?? 0);
            }
          }
          return offset;
        };
        for (const { pause: p } of plans) {
          totalCreep += p.creepM;
          for (const s of p.inside) {
            let touched = false;
            if ((s.speed ?? 0) > 0) {
              writeFieldValue(draft, s.msg, 6, 0);
              writeFieldValue(draft, s.msg, 73, 0);
              touched = true;
            }
            if ((s.power ?? 0) > 0) {
              writeFieldValue(draft, s.msg, 7, 0);
              touched = true;
            }
            if ((s.cadence ?? 0) > 0) {
              writeFieldValue(draft, s.msg, 4, 0);
              touched = true;
            }
            if (touched) zeroed++;
            if (
              p.before?.distance !== null && p.before?.distance !== undefined &&
              s.distance !== null
            ) {
              // Freeze at the stop point, net of earlier pauses.
              const frozen =
                p.before.distance -
                plans
                  .filter((x) => x.pause.endT <= p.startT)
                  .reduce(
                    (acc, x) =>
                      acc + (compensated ? 0 : x.pause.creepM),
                    0,
                  );
              writeFieldValue(draft, s.msg, 5, Math.round(frozen * 100));
            }
          }
        }
        // Subsequent samples: distance net of offset, speed plus the
        // compensation bump (compensated mode only).
        let shifted = 0;
        let speedBumped = 0;
        const insidePause = (s: Sample) =>
          plans.some(({ pause }) => s.t > pause.startT && s.t < pause.endT);
        for (const s of samples) {
          if (insidePause(s)) continue;
          if (s.distance !== null) {
            const offset = offsetFor(s);
            if (Math.abs(offset) > 0.01) {
              if (
                writeFieldValue(
                  draft,
                  s.msg,
                  5,
                  Math.round(Math.max(0, s.distance - offset) * 100),
                )
              )
                shifted++;
            }
          }
          if (compensated && s.speed !== null) {
            let delta = 0;
            for (const { plan } of plans) {
              if (plan) delta += plan.deltaBySample.get(s) ?? 0;
            }
            if (delta > 0.0005) {
              writeFieldValue(
                draft,
                s.msg,
                6,
                Math.round((s.speed + delta) * 1000),
              );
              writeFieldValue(
                draft,
                s.msg,
                73,
                Math.round((s.speed + delta) * 1000),
              );
              speedBumped++;
            }
          }
        }
        let summaryFields = 0;
        if (!compensated) {
          // Legacy fallback (manual confirm only): session/lap
          // distance + avg speed recompute for the reduced distance.
          const session = parsed.messages.find((m) => m.globalNum === 18);
          if (session && totalCreep > 0) {
            const distRaw = fieldNum(session, 9);
            const timerRaw = fieldNum(session, 8);
            if (distRaw !== null) {
              const newDistM = Math.max(0, distRaw / 100 - totalCreep);
              if (writeFieldValue(draft, session, 9, Math.round(newDistM * 100)))
                summaryFields++;
              if (timerRaw !== null && timerRaw > 0) {
                const avgMs = newDistM / (timerRaw / 1000);
                if (writeFieldValue(draft, session, 14, Math.round(avgMs * 1000)))
                  summaryFields++;
                if (writeFieldValue(draft, session, 124, Math.round(avgMs * 1000)))
                  summaryFields++;
              }
            }
          }
          for (const lap of parsed.messages.filter((m) => m.globalNum === 19)) {
            const lapDistRaw = fieldNum(lap, 9);
            if (lapDistRaw === null || lap.timestamp === null) continue;
            const lapStart = fieldNum(lap, 2) ?? 0;
            const lapCreep = pauses
              .filter(
                (p) => p.startT >= lapStart && p.endT <= (lap.timestamp ?? 0),
              )
              .reduce((acc, p) => acc + p.creepM, 0);
            if (lapCreep > 0) {
              const newLapDistM = Math.max(0, lapDistRaw / 100 - lapCreep);
              if (
                writeFieldValue(draft, lap, 9, Math.round(newLapDistM * 100))
              )
                summaryFields++;
            }
          }
        }
        const compTexts = compensated
          ? plans
              .filter((x) => x.plan && x.pause.creepM > 0.01)
              .map((x) =>
                compensationText(x.plan as CompensationPlan, x.pause.creepM),
              )
              .join("；")
          : "";
        return {
          id: "pause-zero",
          title: "暂停段速度/功率/踏频归零、距离冻结",
          count: Math.max(zeroed, pauses.length),
          description: compensated
            ? `${pauses.length} 段暂停：${zeroed} 个采样点速度/功率/踏频置 0，暂停内距离冻结在停表点；${compTexts || "暂停漂移距离可忽略"}（共微调 ${speedBumped} 个后续采样点速度、${shifted} 个距离点）。总距离、总时长、总行程均速保持不变。`
            : `${pauses.length} 段暂停：${zeroed} 个采样点速度/功率/踏频置 0，距离冻结并整体平移 ${shifted} 个采样点。后续速度补偿不可行（${infeasible.map((x) => x.error).join("；")}），你手动确认后按原逻辑修复：总距离减少 ${round(totalCreep, 0)} 米，均速随之重算（${summaryFields} 个汇总字段）。`,
        };
      });
    }

    // 3) Start/restart ramp smoothing.
    if (selected.has("start-ramp")) {
      tryItem("起步/重启瞬间峰值平滑", (draft, parsed, samples) => {
        const jumps = findStartJumps(samples, parsed);
        if (jumps.length === 0) return null;
        const accel = 0.8;
        let written = 0;
        let compBumped = 0;
        const compTexts: string[] = [];
        const segStarts = segmentStartIndices(samples, parsed);
        for (const jump of jumps) {
          const segEnd =
            segStarts.find((x) => x > jump.segStartIdx) ?? samples.length;
          const seg = samples.slice(jump.segStartIdx, segEnd);
          const t0 = jump.first.t;
          // Position of sample k integrates speeds of samples before k, so
          // its distance offset is the deficit accumulated before k (the
          // first sample keeps its recorded distance: no backwards jump).
          let deficitBefore = 0;
          let deficit = 0;
          const rampSamples: { s: Sample; newSpeed: number; cumDeficit: number }[] = [];
          for (let k = 0; k < seg.length; k++) {
            const s = seg[k];
            if (!s || s.speed === null) continue;
            const tSec = s.t - t0;
            if (tSec > 30) break;
            const cap = accel * (tSec + 1);
            if (s.speed <= cap) break;
            const dt = Math.max(1, (seg[k + 1]?.t ?? s.t + 1) - s.t);
            rampSamples.push({ s, newSpeed: cap, cumDeficit: deficitBefore });
            deficitBefore += (s.speed - cap) * dt;
            deficit = deficitBefore;
          }
          if (rampSamples.length === 0) continue;
          const rampEndT = rampSamples[rampSamples.length - 1]?.s.t ?? t0;
          const endPower =
            seg.find((s) => s.t > rampEndT && s.power !== null)?.power ?? null;
          for (const { s, newSpeed, cumDeficit } of rampSamples) {
            writeFieldValue(draft, s.msg, 6, Math.round(newSpeed * 1000));
            writeFieldValue(draft, s.msg, 73, Math.round(newSpeed * 1000));
            if (s.distance !== null) {
              writeFieldValue(
                draft,
                s.msg,
                5,
                Math.round(Math.max(0, s.distance - cumDeficit) * 100),
              );
            }
            if (s.power !== null && endPower !== null && s.power > endPower) {
              const frac = Math.min(1, (s.t - t0 + 1) / Math.max(1, rampEndT - t0 + 1));
              const smoothed = Math.round(
                endPower * (0.3 + 0.7 * frac) +
                  Math.min(s.power, endPower) * 0,
              );
              writeFieldValue(draft, s.msg, 7, Math.max(0, smoothed));
            }
            written++;
          }
          // Recover the distance deficit by micro-adjusting speeds in
          // the subsequent riding segment (user rule: total average
          // speed unchanged), so distance returns to the original
          // trajectory and speed/distance stay consistent.
          const segEndT = seg[seg.length - 1]?.t ?? rampEndT;
          const planned = planSpeedCompensation(
            samples,
            rampEndT + 1,
            segEndT + 1,
            deficit,
          );
          if ("plan" in planned) {
            const plan = planned.plan;
            for (const s of seg) {
              if (s.t <= rampEndT) continue;
              if (s.distance !== null) {
                const recovered =
                  s.t >= plan.windowEndT
                    ? deficit
                    : (plan.recoveredBeforeBySample.get(s) ?? 0);
                const offset = deficit - recovered;
                if (offset > 0.01) {
                  writeFieldValue(
                    draft,
                    s.msg,
                    5,
                    Math.round(Math.max(0, s.distance - offset) * 100),
                  );
                }
              }
              const delta = plan.deltaBySample.get(s) ?? 0;
              if (delta > 0.0005 && s.speed !== null) {
                writeFieldValue(
                  draft,
                  s.msg,
                  6,
                  Math.round((s.speed + delta) * 1000),
                );
                writeFieldValue(
                  draft,
                  s.msg,
                  73,
                  Math.round((s.speed + delta) * 1000),
                );
                compBumped++;
              }
            }
            compTexts.push(compensationText(plan, deficit));
          } else {
            options.onDistanceFallback?.();
            // No subsequent segment to compensate in: distance stays
            // reduced by the deficit and the description says so.
            for (const s of seg) {
              if (s.t <= rampEndT || s.distance === null) continue;
              writeFieldValue(
                draft,
                s.msg,
                5,
                Math.round(Math.max(0, s.distance - deficit) * 100),
              );
            }
            compTexts.push(
              `少走的 ${round(deficit, 0)} 米无法在后续速度中补偿（${planned.error}），总距离相应减少、均速随之重算`,
            );
          }
        }
        if (written === 0) return null;
        return {
          id: "start-ramp",
          title: "起步/重启瞬间峰值速度平滑",
          count: jumps.length,
          description: `${jumps.length} 段起步/重启按 0.8 m/s² 平滑成渐加速（改 ${written} 个采样点速度，功率同步平滑）；${compTexts.join("；")}（共微调 ${compBumped} 个后续采样点速度）。补偿成功时总距离、总时长、总行程均速保持不变。`,
        };
      });
    }

    // 4) Power gaps (high + user-selected medium, including the opt-in
    // fills for annotate-only coast/long/unstable runs).
    const powerIds = [
      "power-gap",
      "power-gap-medium",
      "power-coast-fill",
      "power-gap-long-fill",
      "power-gap-unstable-fill",
    ].filter((id) => selected.has(id));
    if (powerIds.length > 0) {
      tryItem("上坡功率缺口", (draft, parsed, samples) => {
        const fresh = findPowerGaps(samples);
        const boundedAsGaps = (
          list: ClassifiedPowerRun[],
        ): PowerGapRun[] =>
          list
            .filter((c) => c.bounded && c.before !== null && c.after !== null)
            .map((c) => ({
              run: c.run,
              before: c.before as Sample,
              after: c.after as Sample,
            }));
        const gapList = [
          ...(selected.has("power-gap") ? fresh.fixable : []),
          ...(selected.has("power-gap-medium") ? fresh.mediumFixable : []),
          ...(selected.has("power-coast-fill")
            ? boundedAsGaps(fresh.coastClassified)
            : []),
          ...(selected.has("power-gap-long-fill")
            ? boundedAsGaps(fresh.longClassified)
            : []),
          ...(selected.has("power-gap-unstable-fill")
            ? boundedAsGaps(fresh.unstableClassified)
            : []),
        ];
        if (gapList.length === 0) return null;
        const observedMax = Math.max(0, ...samples.map((s) => s.power ?? 0));
        const newPower = new Map<Sample, number>();
        let written = 0;
        for (const gap of gapList) {
          const beforePower = gap.before.power ?? 0;
          const afterPower = gap.after.power ?? 0;
          const lo = Math.min(beforePower, afterPower);
          const hi = Math.max(beforePower, afterPower);
          const span = gap.after.t - gap.before.t;
          for (const s of gap.run) {
            const frac = span > 0 ? (s.t - gap.before.t) / span : 0.5;
            const value = Math.min(
              observedMax,
              Math.max(
                lo,
                Math.min(
                  hi,
                  Math.round(beforePower + (afterPower - beforePower) * frac),
                ),
              ),
            );
            if (writeFieldValue(draft, s.msg, 7, value)) {
              written++;
              newPower.set(s, value);
            }
          }
        }
        const powerOf = (s: Sample) => newPower.get(s) ?? s.power;
        const allPowers = samples
          .map(powerOf)
          .filter((v): v is number => v !== null);
        let summaryFields = 0;
        const session = parsed.messages.find((m) => m.globalNum === 18) ?? null;
        if (session && allPowers.length > 0) {
          if (writeFieldValue(draft, session, 20, Math.round(mean(allPowers) ?? 0)))
            summaryFields++;
          if (writeFieldValue(draft, session, 21, Math.max(...allPowers)))
            summaryFields++;
        }
        const laps = parsed.messages.filter((m) => m.globalNum === 19);
        let prevEnd: number | null = null;
        for (const lap of laps) {
          const start = fieldNum(lap, 2) ?? prevEnd;
          const end = lap.timestamp;
          const lapPowers = samples
            .filter(
              (s) =>
                (start === null || s.t >= start) && (end === null || s.t <= end),
            )
            .map(powerOf)
            .filter((v): v is number => v !== null);
          if (lapPowers.length > 0) {
            if (writeFieldValue(draft, lap, 19, Math.round(mean(lapPowers) ?? 0)))
              summaryFields++;
            if (writeFieldValue(draft, lap, 20, Math.max(...lapPowers)))
              summaryFields++;
          }
          if (end !== null) prevEnd = end;
        }
        return {
          id:
            powerIds.length === 1
              ? (powerIds[0] ?? "power-gap")
              : "power-gap",
          title:
            powerIds.length === 1 && powerIds[0] === "power-coast-fill"
              ? "仍要插值补功率（真滑行段，中置信可选）"
              : powerIds.length === 1 &&
                  powerIds[0] === "power-gap-long-fill"
                ? "仍要插值补长缺口功率（中置信可选）"
                : powerIds.length === 1 &&
                    powerIds[0] === "power-gap-unstable-fill"
                  ? "仍要插值补突变缺口功率（中置信可选）"
                  : "上坡功率缺口",
          count: written,
          description: `插值补齐 ${gapList.length} 段共 ${written} 个采样点（补值限定在前后实测功率之间），重算了 session/lap 平均与最大功率（${summaryFields} 个汇总字段）。`,
        };
      });
    }

    // 5) HR spikes + summary recompute.
    if (selected.has("hr-spike")) {
      tryItem("心率单点跳变尖峰", (draft, parsed, samples) => {
        const fresh = findHrSpikes(samples);
        if (fresh.fixable.length === 0) return null;
        const newHr = new Map<Sample, number>();
        let written = 0;
        for (const p of fresh.fixable) {
          if (writeFieldValue(draft, p.sample.msg, 3, p.replacement)) {
            written++;
            newHr.set(p.sample, p.replacement);
          }
        }
        const hrOf = (s: Sample) => newHr.get(s) ?? s.hr;
        const allHr = samples
          .map(hrOf)
          .filter((v): v is number => v !== null && v > 0);
        let summaryFields = 0;
        const session = parsed.messages.find((m) => m.globalNum === 18) ?? null;
        if (session && allHr.length > 0) {
          if (writeFieldValue(draft, session, 16, Math.round(mean(allHr) ?? 0)))
            summaryFields++;
          if (writeFieldValue(draft, session, 17, Math.max(...allHr)))
            summaryFields++;
        }
        for (const lap of parsed.messages.filter((m) => m.globalNum === 19)) {
          const start = fieldNum(lap, 2);
          const end = lap.timestamp;
          const lapHr = samples
            .filter(
              (s) =>
                (start === null || s.t >= start) && (end === null || s.t <= end),
            )
            .map(hrOf)
            .filter((v): v is number => v !== null && v > 0);
          if (lapHr.length > 0) {
            if (writeFieldValue(draft, lap, 15, Math.round(mean(lapHr) ?? 0)))
              summaryFields++;
            if (writeFieldValue(draft, lap, 16, Math.max(...lapHr)))
              summaryFields++;
          }
        }
        return {
          id: "hr-spike",
          title: "心率单点跳变尖峰",
          count: written,
          description: `${written} 处单点心率用前后平均插值修复（修复后每秒变化≤约 5 bpm），重算 session/lap 平均与最大心率（${summaryFields} 个汇总字段）。`,
        };
      });
    }

    // 6) Pause HR reconstruction (medium, only when selected).
    if (selected.has("pause-hr")) {
      tryItem("暂停中心率冻结重构", (draft, parsed, samples) => {
        const pauses = findPauses(parsed, samples).filter(
          (p) => p.hrFrozenValue !== null && p.before?.hr && p.after,
        );
        if (pauses.length === 0) return null;
        let written = 0;
        for (const p of pauses) {
          const beforeHr = p.before?.hr ?? p.hrFrozenValue ?? 0;
          // Post anchor: first sample after restart whose HR differs from
          // the frozen value (real measurement resumes).
          const postAnchor =
            samples.find(
              (s) =>
                s.t >= p.endT &&
                s.hr !== null &&
                s.hr > 0 &&
                s.hr !== p.hrFrozenValue,
            ) ?? p.after;
          const afterHr = postAnchor?.hr ?? beforeHr;
          const tStart = p.before?.t ?? p.startT;
          const tEnd = postAnchor?.t ?? p.endT;
          const dip =
            p.endT - p.startT >= 120
              ? Math.min(25, Math.max(0, Math.min(beforeHr, afterHr) - 75))
              : 0;
          const targets = [
            ...p.inside,
            ...samples.filter(
              (s) => s.t >= p.endT && s.t < tEnd && s.hr === p.hrFrozenValue,
            ),
          ];
          for (const s of targets) {
            if (s.hr === null) continue;
            const frac =
              tEnd > tStart
                ? Math.min(1, Math.max(0, (s.t - tStart) / (tEnd - tStart)))
                : 0.5;
            const smooth = frac * frac * (3 - 2 * frac);
            const value = Math.round(
              beforeHr +
                (afterHr - beforeHr) * smooth -
                dip * Math.sin(Math.PI * frac),
            );
            const clamped = Math.max(
              60,
              Math.min(Math.max(beforeHr, afterHr), value),
            );
            if (writeFieldValue(draft, s.msg, 3, clamped)) written++;
          }
        }
        if (written === 0) return null;
        return {
          id: "pause-hr",
          title: "暂停中心率冻结重构",
          count: pauses.length,
          description: `${pauses.length} 段暂停心率按生理曲线重构（停前锚点平滑下降、重启后回升到实测值，改 ${written} 个采样点；这是重构不是实测）。`,
        };
      });
    }
  };

  runRound();
  // Iterate once if repairs introduced new fixable problems of selected kinds.
  const planAfter = currentReport.repairPlan;
  const newFixable = planAfter.some(
    (p) =>
      p.fixable &&
      selected.has(p.id) &&
      !applied.some((a) => a.id === p.id),
  );
  if (newFixable && applied.length > 0) {
    runRound();
  }

  const avgEvidenceOf = (after: FitSummary): string =>
    `均速守恒校验：修前均速 ${beforeSummary.avgSpeedKmh ?? "未知"} km/h（总距离 ${beforeSummary.distanceKm ?? "未知"} km / 计时 ${beforeSummary.timerSec ?? "未知"} 秒）→ 修后均速 ${after.avgSpeedKmh ?? "未知"} km/h（总距离 ${after.distanceKm ?? "未知"} km / 计时 ${after.timerSec ?? "未知"} 秒）` +
    (beforeSummary.avgSpeedKmh !== null &&
    after.avgSpeedKmh !== null &&
    beforeSummary.avgSpeedKmh === after.avgSpeedKmh &&
    beforeSummary.distanceKm === after.distanceKm &&
    beforeSummary.timerSec === after.timerSec
      ? "，总距离、总时长、总行程均速均未改变。"
      : "。");

  if (applied.length === 0) {
    // Auto mode: everything downgraded/rolled back is a normal
    // outcome, not an error — the file stays as checked and the
    // items wait for manual confirm.
    if (options.preserveAvgSpeed && !options.allowDistanceChangeFallback) {
      return {
        bytes: new Uint8Array(bytes),
        applied,
        rolledBack,
        downgraded,
        avgEvidence: avgEvidenceOf(beforeSummary),
        avgSpeedBeforeKmh: beforeSummary.avgSpeedKmh,
        avgSpeedAfterKmh: beforeSummary.avgSpeedKmh,
        distanceBeforeKm: beforeSummary.distanceKm,
        distanceAfterKm: beforeSummary.distanceKm,
        timerSec: beforeSummary.timerSec,
        report: currentReport,
      };
    }
    throw new Error(
      rolledBack.length > 0
        ? `修复复检未通过，已全部回滚：${rolledBack.join("；")}`
        : downgraded.length > 0
          ? downgraded.map((d) => d.reason).join("；")
          : "勾选的项目没有可修复的内容（可能已修好或前置条件不满足）",
    );
  }

  // Final summary recompute: session/lap avg+max HR/power/cadence/speed
  // must describe the repaired sample stream, not the pre-repair one
  // (e.g. pause zeroing and start-ramp change max power/speed).
  {
    const draft = new Uint8Array(current);
    const parsed = parseFit(draft);
    const samples = extractSamples(parsed);
    const origParsed = parseFit(new Uint8Array(bytes));
    const origSession = origParsed.messages.find((m) => m.globalNum === 18);
    const origSessionDist = origSession ? fieldNum(origSession, 9) : null;
    const origLapDists = origParsed.messages
      .filter((m) => m.globalNum === 19)
      .map((m) => fieldNum(m, 9));
    const writeSummary = (
      msg: FitMessage,
      subset: Sample[],
      fields: { avgHr: number; maxHr: number; avgCad: number; maxCad: number; avgPow: number; maxPow: number; avgSpeed?: number; maxSpeed?: number; enhAvgSpeed?: number; enhMaxSpeed?: number },
      origDistRaw: number | null = null,
    ) => {
      const hrs = subset.map((s) => s.hr).filter((v): v is number => v !== null && v > 0);
      const cads = subset.map((s) => s.cadence).filter((v): v is number => v !== null && v > 0);
      const pows = subset.map((s) => s.power).filter((v): v is number => v !== null);
      const speeds = subset.map((s) => s.speed).filter((v): v is number => v !== null);
      if (hrs.length) {
        writeFieldValue(draft, msg, fields.avgHr, Math.round(mean(hrs) ?? 0));
        writeFieldValue(draft, msg, fields.maxHr, Math.max(...hrs));
      }
      if (cads.length) {
        writeFieldValue(draft, msg, fields.avgCad, Math.round(mean(cads) ?? 0));
        writeFieldValue(draft, msg, fields.maxCad, Math.max(...cads));
      }
      if (pows.length) {
        writeFieldValue(draft, msg, fields.avgPow, Math.round(mean(pows) ?? 0));
        writeFieldValue(draft, msg, fields.maxPow, Math.max(...pows));
      }
      if (speeds.length && fields.maxSpeed !== undefined) {
        writeFieldValue(draft, msg, fields.maxSpeed, Math.round(Math.max(...speeds) * 1000));
        if (fields.enhMaxSpeed !== undefined)
          writeFieldValue(draft, msg, fields.enhMaxSpeed, Math.round(Math.max(...speeds) * 1000));
      }
      // Avg speed from distance/timer when both exist (device
      // convention) — but only rewritten when the distance actually
      // changed. When total distance is preserved (speed compensation
      // recovered it), the original avg_speed field stays byte-for-
      // byte, so the total average speed cannot drift by rounding.
      const distRaw = fieldNum(msg, 9);
      const timerRaw = fieldNum(msg, 8);
      if (
        distRaw !== null &&
        distRaw !== origDistRaw &&
        timerRaw !== null &&
        timerRaw > 0 &&
        fields.avgSpeed !== undefined
      ) {
        const avgMs = distRaw / 100 / (timerRaw / 1000);
        writeFieldValue(draft, msg, fields.avgSpeed, Math.round(avgMs * 1000));
        if (fields.enhAvgSpeed !== undefined)
          writeFieldValue(draft, msg, fields.enhAvgSpeed, Math.round(avgMs * 1000));
      }
    };
    const session = parsed.messages.find((m) => m.globalNum === 18);
    if (session) {
      writeSummary(
        session,
        samples,
        {
          avgHr: 16, maxHr: 17, avgCad: 18, maxCad: 19, avgPow: 20, maxPow: 21,
          avgSpeed: 14, maxSpeed: 15, enhAvgSpeed: 124, enhMaxSpeed: 125,
        },
        origSessionDist,
      );
    }
    let prevEnd: number | null = null;
    let lapIdx = 0;
    for (const lap of parsed.messages.filter((m) => m.globalNum === 19)) {
      const start = fieldNum(lap, 2) ?? prevEnd;
      const end = lap.timestamp;
      const subset = samples.filter(
        (s) => (start === null || s.t >= start) && (end === null || s.t <= end),
      );
      if (subset.length) {
        writeSummary(
          lap,
          subset,
          {
            avgHr: 15, maxHr: 16, avgCad: 17, maxCad: 18, avgPow: 19, maxPow: 20,
            avgSpeed: 13, maxSpeed: 14,
          },
          origLapDists[lapIdx] ?? null,
        );
      }
      lapIdx++;
      if (end !== null) prevEnd = end;
    }
    recomputeCrcs(draft, parsed);
    const { report, corrected } = analyzeFit(draft);
    if (
      corrected &&
      !report.parseError &&
      compareGpsIntegrity(current, corrected).status === "pass"
    ) {
      currentReport = withGpsIntegrityCheck(report, current, corrected);
      current = corrected;
    }
  }
  const gradeApplied = applied.find((a) => a.id === "grade-spike");
  if (gradeApplied && meter0) {
    const afterMeter = buildMeterAnalysis(extractSamples(parseFit(current)));
    if (afterMeter) {
      const beforeIntegral = gradeIntegralAscent(meter0, false);
      const afterIntegral = gradeIntegralAscent(afterMeter, false);
      const altitudeIntegral = gradeIntegralAscent(meter0, true);
      const beforeDev = Math.abs(beforeIntegral - altitudeIntegral);
      const afterDev = Math.abs(afterIntegral - altitudeIntegral);
      const verdict =
        afterDev < beforeDev - 1
          ? `与海拔推算的偏差从 ${round(beforeDev, 0)} 米缩小到 ${round(afterDev, 0)} 米，更吻合`
          : afterDev <= beforeDev + 1
            ? `积分爬升基本未变，与海拔推算仍差 ${round(afterDev, 0)} 米（偏差没有变大，说明修复没有凭空增减爬升；剩余偏差来自全程坡度与平滑海拔的口径差，不是这几处修复造成的）`
            : `与海拔推算的偏差从 ${round(beforeDev, 0)} 米变为 ${round(afterDev, 0)} 米，在容忍范围内`;
      gradeApplied.description +=
        `坡度积分爬升校验：修前 ${round(beforeIntegral, 0)} 米、修后 ${round(afterIntegral, 0)} 米（去掉的正是假爬升 ${round(Math.abs(afterIntegral - beforeIntegral), 0)} 米），海拔推算爬升 ${round(altitudeIntegral, 0)} 米，${verdict}。`;
    }
  }
  // Cumulative GPS hard gate against the pre-repair file.
  currentReport = withGpsIntegrityCheck(currentReport, bytes, current);
  const afterSummary = currentReport.summary;
  // Final average-speed preservation guard (auto mode): if anything
  // still moved total distance / timer / average speed, discard the
  // whole repair rather than ship a changed average.
  if (
    options.preserveAvgSpeed &&
    !options.allowDistanceChangeFallback &&
    ((beforeSummary.distanceKm !== null &&
      afterSummary.distanceKm !== null &&
      Math.abs(afterSummary.distanceKm - beforeSummary.distanceKm) > 0.011) ||
      (beforeSummary.timerSec !== null &&
        afterSummary.timerSec !== null &&
        afterSummary.timerSec !== beforeSummary.timerSec) ||
      (beforeSummary.avgSpeedKmh !== null &&
        afterSummary.avgSpeedKmh !== null &&
        beforeSummary.avgSpeedKmh !== afterSummary.avgSpeedKmh))
  ) {
    return {
      bytes: new Uint8Array(bytes),
      applied: [],
      rolledBack: [
        ...rolledBack,
        `均速守恒校验未通过（${avgEvidenceOf(afterSummary)}），自动修复已全部放弃，文件保持检查后原样，相关项降级为等你确认`,
      ],
      downgraded,
      avgEvidence: avgEvidenceOf(beforeSummary),
      avgSpeedBeforeKmh: beforeSummary.avgSpeedKmh,
      avgSpeedAfterKmh: beforeSummary.avgSpeedKmh,
      distanceBeforeKm: beforeSummary.distanceKm,
      distanceAfterKm: beforeSummary.distanceKm,
      timerSec: beforeSummary.timerSec,
      report: analyzeFit(new Uint8Array(bytes)).report,
    };
  }
  return {
    bytes: current,
    applied,
    rolledBack,
    downgraded,
    avgEvidence: avgEvidenceOf(afterSummary),
    avgSpeedBeforeKmh: beforeSummary.avgSpeedKmh,
    avgSpeedAfterKmh: afterSummary.avgSpeedKmh,
    distanceBeforeKm: beforeSummary.distanceKm,
    distanceAfterKm: afterSummary.distanceKm,
    timerSec: afterSummary.timerSec,
    report: currentReport,
  };
}

// ------------------------------------------------- repair before/after view

export interface RepairSegmentChange {
  field: "power" | "hr" | "grade" | "speed" | "cadence";
  label: string;
  unit: string;
  before: (number | null)[];
  after: (number | null)[];
}

export interface RepairSegment {
  startKm: number | null;
  endKm: number | null;
  startElapsedSec: number;
  durationSec: number;
  pointCount: number;
  changes: RepairSegmentChange[];
}

export interface RepairSeriesPoint {
  km: number | null;
  elapsedSec: number;
  speedKmh: number | null;
  power: number | null;
  hr: number | null;
  grade: number | null;
  repaired: boolean;
  // Pre-repair values, only set on repaired points where they differ.
  powerBefore: number | null;
  hrBefore: number | null;
  gradeBefore: number | null;
  speedBefore: number | null;
}

export interface RepairDetail {
  beforeSummary: FitSummary;
  afterSummary: FitSummary;
  segments: RepairSegment[];
  series: RepairSeriesPoint[];
  changedPointCount: number;
}

type RepairField = "power" | "hr" | "grade" | "speed" | "cadence";
const REPAIR_FIELDS: {
  field: RepairField;
  label: string;
  unit: string;
  get: (s: Sample) => number | null;
  threshold: number;
  digits: number;
}[] = [
  { field: "power", label: "功率", unit: "W", get: (s) => s.power, threshold: 0.5, digits: 0 },
  { field: "hr", label: "心率", unit: "bpm", get: (s) => s.hr, threshold: 0.5, digits: 0 },
  { field: "grade", label: "坡度", unit: "%", get: (s) => s.grade, threshold: 0.005, digits: 1 },
  { field: "speed", label: "速度", unit: "km/h", get: (s) => (s.speed === null ? null : s.speed * 3.6), threshold: 0.05, digits: 1 },
  { field: "cadence", label: "踏频", unit: "rpm", get: (s) => s.cadence, threshold: 0.5, digits: 0 },
];

// Diff the previous version against the current one sample by sample so the
// user can see exactly what the repair changed: summary before/after, each
// repaired segment with original -> new values, and a downsampled series
// (every repaired point kept) for charting.
export function buildRepairDetail(
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
): RepairDetail {
  const beforeSamples = extractSamples(parseFit(beforeBytes));
  const afterSamples = extractSamples(parseFit(afterBytes));
  const beforeSummary = analyzeFit(beforeBytes).report.summary;
  const afterSummary = analyzeFit(afterBytes).report.summary;
  // Session averages are integers, which hides small repair effects (15
  // interpolated points move avg power by ~0.1 W). For the before/after
  // view, recompute averages from the sample stream at 0.1 precision.
  const refineAverages = (summary: FitSummary, samples: Sample[]) => {
    const powers = samples
      .map((s) => s.power)
      .filter((v): v is number => v !== null);
    if (powers.length) summary.avgPower = round(mean(powers) ?? 0, 2);
    const hrs = samples
      .map((s) => s.hr)
      .filter((v): v is number => v !== null && v > 0);
    if (hrs.length) summary.avgHr = round(mean(hrs) ?? 0, 1);
    const cadences = samples
      .map((s) => s.cadence)
      .filter((v): v is number => v !== null && v > 0);
    if (cadences.length) summary.avgCadence = round(mean(cadences) ?? 0, 1);
  };
  refineAverages(beforeSummary, beforeSamples);
  refineAverages(afterSummary, afterSamples);

  const beforeByT = new Map<number, Sample>();
  for (const s of beforeSamples) beforeByT.set(s.t, s);
  const t0 = afterSamples[0]?.t ?? 0;

  interface DiffPoint {
    idx: number;
    after: Sample;
    before: Sample;
    changed: RepairField[];
  }
  const diffs: DiffPoint[] = [];
  afterSamples.forEach((after, idx) => {
    const before =
      beforeSamples[idx]?.t === after.t
        ? beforeSamples[idx]
        : beforeByT.get(after.t);
    if (!before) return;
    const changed = REPAIR_FIELDS.filter(({ get, threshold }) => {
      const a = get(before);
      const b = get(after);
      if (a === null || b === null) return a !== b;
      return Math.abs(a - b) > threshold;
    }).map((f) => f.field);
    if (changed.length > 0) diffs.push({ idx, after, before, changed });
  });

  // Group contiguous changed points into segments.
  const segments: RepairSegment[] = [];
  let group: DiffPoint[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) {
      group = [];
      return;
    }
    const changes: RepairSegmentChange[] = [];
    for (const { field, label, unit, get, digits } of REPAIR_FIELDS) {
      if (!group.some((d) => d.changed.includes(field))) continue;
      const fmt = (v: number | null) =>
        v === null ? null : round(v, digits);
      changes.push({
        field,
        label,
        unit,
        before: group.map((d) => fmt(get(d.before))),
        after: group.map((d) => fmt(get(d.after))),
      });
    }
    segments.push({
      startKm:
        first.after.distance !== null
          ? round(first.after.distance / 1000, 2)
          : null,
      endKm:
        last.after.distance !== null
          ? round(last.after.distance / 1000, 2)
          : null,
      startElapsedSec: first.after.t - t0,
      durationSec: last.after.t - first.after.t + 1,
      pointCount: group.length,
      changes,
    });
    group = [];
  };
  for (const d of diffs) {
    const prev = group[group.length - 1];
    if (prev && d.idx - prev.idx > 1) flush();
    group.push(d);
  }
  flush();

  // Downsample to ~600 points but always keep repaired points (and their
  // immediate neighbours, so the fix is visible in context).
  const repairedIdx = new Set(diffs.map((d) => d.idx));
  const keep = new Set<number>();
  const stride = Math.max(1, Math.floor(afterSamples.length / 600));
  afterSamples.forEach((_, idx) => {
    if (idx % stride === 0) keep.add(idx);
  });
  if (afterSamples.length > 0) keep.add(afterSamples.length - 1);
  for (const idx of repairedIdx) {
    keep.add(idx);
    if (idx > 0) keep.add(idx - 1);
    if (idx < afterSamples.length - 1) keep.add(idx + 1);
  }
  const diffByIdx = new Map(diffs.map((d) => [d.idx, d]));
  const series: RepairSeriesPoint[] = [...keep]
    .sort((a, b) => a - b)
    .flatMap((idx) => {
      const s = afterSamples[idx];
      if (!s) return [];
      const diff = diffByIdx.get(idx);
      return [
        {
          km: s.distance !== null ? round(s.distance / 1000, 3) : null,
          elapsedSec: s.t - t0,
          speedKmh: s.speed !== null ? round(s.speed * 3.6, 1) : null,
          power: s.power,
          hr: s.hr !== null && s.hr > 0 ? s.hr : null,
          grade: s.grade !== null ? round(s.grade, 1) : null,
          repaired: diff !== undefined,
          powerBefore:
            diff && diff.changed.includes("power") ? diff.before.power : null,
          hrBefore: diff && diff.changed.includes("hr") ? diff.before.hr : null,
          gradeBefore:
            diff && diff.changed.includes("grade") && diff.before.grade !== null
              ? round(diff.before.grade, 1)
              : null,
          speedBefore:
            diff && diff.changed.includes("speed") && diff.before.speed !== null
              ? round(diff.before.speed * 3.6, 1)
              : null,
        },
      ];
    });

  return {
    beforeSummary,
    afterSummary,
    segments,
    series,
    changedPointCount: diffs.length,
  };
}

// ------------------------------------------------------- track detail view

import { displaySamples } from "./trackPresentation";

export interface TrackPoint {
  /** Index into the full record stream (the point is a real sample). */
  i: number;
  elapsedSec: number;
  km: number | null;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  power: number | null;
  hr: number | null;
  grade: number | null;
  altitude: number | null;
  cadence: number | null;
  repaired: boolean;
  secondIndex: number;
  secondCount: number;
  gpsSegmentId: number | null;
  recordedGrade: number | null;
  repairedFields: RepairField[];
}

// Two read-only comparisons. Never feed these values to checks, gates or repairs.
function samplingEvidence(samples: Sample[]) {
  const adjacent = { count:0, different:0 };
  const firstPerSecond = { count:0, different:0 };
  const compare = (a: Sample | undefined, b: Sample, out: typeof adjacent) => {
    if (!a || b.speed === null) return;
    const dt = b.t-a.t;
    if (dt < 1 || dt > 5) return;
    const dist = haversineM(a,b);
    if (dist === null) return;
    out.count++;
    if (Math.abs(dist/dt-b.speed)>1) out.different++;
  };
  let seconds = 0, extra = 0, moving = 0;
  let first: Sample | undefined;
  const runs = new Map<number,{start:number; count:number}>();
  for (let i=0;i<samples.length;) {
    const start = i;
    const point = samples[i]!;
    compare(samples[i-1],point,adjacent);
    compare(first,point,firstPerSecond);
    first = point;
    let moved = false;
    while (++i < samples.length && samples[i]!.t === point.t) {
      if ((haversineM(point,samples[i]!) ?? 0)>0) moved = true;
    }
    if (i-start<2) continue;
    seconds++;
    extra += i-start-1;
    if (moved) moving++;
    const run = {start,count:i-start};
    for (let k=start;k<i;k++) runs.set(k,run);
  }
  return {runs, diagnostic: seconds ? {seconds,extra,moving,adjacent,firstPerSecond} : null};
}

export interface TrackDetail {
  duplicateSeconds: ReturnType<typeof samplingEvidence>["diagnostic"];
  capped: boolean;
  coverageLimited: boolean;
  gradeSource: GradeSource;
  hasGps: boolean;
  gpsPointCount: number;
  totalPoints: number;
  /** Points actually shipped after downsampling (all real samples). */
  shownPoints: number;
  downsampled: boolean;
  repairedPointCount: number;
  bounds: {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
  } | null;
  points: TrackPoint[];
}

const TRACK_MAX_POINTS = 1500;

function validLatLon(s: Sample): { lat: number; lon: number } | null {
  if (s.lat === null || s.lon === null) return null;
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return null;
  if (Math.abs(s.lat) > 90 || Math.abs(s.lon) > 180) return null;
  if (s.lat === 0 && s.lon === 0) return null;
  return { lat: s.lat, lon: s.lon };
}

// Series for the detail view: GPS track + speed/power/HR/grade/altitude.
// Large activities are downsampled by extrema and stride targeting
// TRACK_MAX_POINTS shipped points, but every shipped point is a real
// record sample (never interpolated), repaired points and their neighbours
// are always kept, and the readout therefore always shows true sample
// values. Implausible channel values (invalid-value sentinels and the
// like) become null so the chart breaks instead of spiking.
export function buildTrackDetail(
  bytes: Uint8Array,
  previousBytes: Uint8Array | null,
  evidence?: MeterSummary | null,
): TrackDetail {
  const parsed = parseFit(bytes);
  const samples = extractSamples(parsed);
  const effective = effectiveGradeSamples(samples,
    samples.some(s => s.grade !== null) ? null : buildMeterAnalysis(samples));
  const repairedIdx = new Map<number, RepairField[]>();
  if (previousBytes) {
    try {
      const before = extractSamples(parseFit(previousBytes));
      const beforeByT = new Map<number, Sample>();
      for (const s of before) beforeByT.set(s.t, s);
      samples.forEach((after, idx) => {
        const prev =
          before[idx]?.t === after.t ? before[idx] : beforeByT.get(after.t);
        if (!prev) return;
        const changed = REPAIR_FIELDS.filter(({ get, threshold }) => {
          const a = get(prev);
          const b = get(after);
          if (a === null || b === null) return a !== b;
          return Math.abs(a - b) > threshold;
        });
        if (changed.length) repairedIdx.set(idx, changed.map(c => c.field));
      });
    } catch {
      // A previous version that no longer parses just means no repair
      // markers; the track itself is unaffected.
    }
  }

  const timerTimes = parsed.messages.flatMap(m =>
    m.globalNum === 21 && m.timestamp !== null && fieldNum(m, 0) === 0 &&
    [0,1,4].includes(fieldNum(m, 1) ?? -1) ? [m.timestamp] : []);
  const { runs, diagnostic } = samplingEvidence(samples);
  const { keep, segments, capped } = displaySamples(effective.samples,
    samples.map(s => !!validLatLon(s)), repairedIdx.keys(), timerTimes, TRACK_MAX_POINTS, evidence);

  const t0 = samples[0]?.t ?? 0;
  let gpsPointCount = 0;
  let bounds: TrackDetail["bounds"] = null;
  for (const s of samples) {
    const ll = validLatLon(s);
    if (!ll) continue;
    gpsPointCount++;
    if (!bounds) {
      bounds = { minLat: ll.lat, maxLat: ll.lat, minLon: ll.lon, maxLon: ll.lon };
    } else {
      bounds.minLat = Math.min(bounds.minLat, ll.lat);
      bounds.maxLat = Math.max(bounds.maxLat, ll.lat);
      bounds.minLon = Math.min(bounds.minLon, ll.lon);
      bounds.maxLon = Math.max(bounds.maxLon, ll.lon);
    }
  }

  const sane = (
    v: number | null,
    lo: number,
    hi: number,
    digits: number,
  ): number | null =>
    v === null || !Number.isFinite(v) || v < lo || v > hi
      ? null
      : round(v, digits);

  const points: TrackPoint[] = [...keep]
    .sort((a, b) => a - b)
    .flatMap((idx) => {
      const s = samples[idx];
      if (!s) return [];
      const ll = validLatLon(s);
      return [
        {
          i: idx,
          elapsedSec: s.t - t0,
          km: s.distance !== null ? round(s.distance / 1000, 3) : null,
          lat: ll ? round(ll.lat, 6) : null,
          lon: ll ? round(ll.lon, 6) : null,
          speedKmh: sane(s.speed === null ? null : s.speed * 3.6, 0, 120, 1),
          power: sane(s.power, 0, 2500, 0),
          hr: sane(s.hr !== null && s.hr > 0 ? s.hr : null, 20, 240, 0),
          recordedGrade: sane(s.grade, -60, 60, 1),
          grade: sane(effective.samples[idx]?.grade ?? null, -60, 60, 1),
          secondIndex: idx - (runs.get(idx)?.start ?? idx) + 1,
          secondCount: runs.get(idx)?.count ?? 1,
          gpsSegmentId: segments[idx] ?? null,
          repairedFields: repairedIdx.get(idx) ?? [],
          altitude: sane(s.altitude, -500, 9000, 1),
          cadence: sane(s.cadence, 0, 250, 0),
          repaired: repairedIdx.has(idx),
        },
      ];
    });

  return {
    duplicateSeconds: diagnostic,
    capped,
    coverageLimited: evidence?.totalMeters === METER_MAX &&
      Math.floor(samples.reduce((max,p)=>Math.max(max,p.distance ?? 0),0)) -
        Math.ceil(samples.find(p=>p.distance !== null)?.distance ?? 0) + 1 > METER_MAX,
    gradeSource: effective.source,
    hasGps: gpsPointCount >= 2,
    gpsPointCount,
    totalPoints: samples.length,
    shownPoints: points.length,
    downsampled: points.length < samples.length,
    repairedPointCount: repairedIdx.size,
    bounds,
    points,
  };
}

export { fmtDuration };
