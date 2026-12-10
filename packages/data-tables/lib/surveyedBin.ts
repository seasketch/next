/**
 * Binary encoder and decoder for `v2/{rev}/surveyed.bin` (`SSSV` format).
 *
 * ## Purpose & Why This File Exists
 *
 * Ecological survey tables must distinguish between two very different cases when
 * a subject (e.g. a species) has no positive observation in a replicate event:
 *
 *   1. **Surveyed, saw 0**: the observer looked for this subject and found none.
 *      For `within = "sum"` (counts, density, % cover), this replicate contributes
 *      `0` to the across-replicate mean denominator.
 *   2. **Not surveyed / no data**: the observer did not look for this subject
 *      during that event (or the cell was explicitly `NULL` / nodata). This
 *      replicate must be excluded from the denominator.
 *
 * Storing every `(event, subject)` zero row in `observations.parquet` inflates
 * file size and query scan cost by 10x-100x on zero-populated tables. Instead,
 * `compileV2` strips zero rows from `observations.parquet` (storing only
 * non-zero observations) and records the exact `subject x event` surveyed matrix
 * here as one bit per `(subject, event_id)` pair.
 *
 * ## What It Contains
 *
 * - **Per-subject bitsets**: for each subject key (sorted by UTF-8 lexical
 *   order), a bit vector of length `eventCount` indexed by `event_id`
 *   (`0..eventCount-1` matching `events.parquet`). Bit `e = 1` means the subject
 *   was surveyed in event `e`; bit `e = 0` means not surveyed.
 * - **`_any_subject` bitset** (optional, stored in the fixed header): union of
 *   all valid surveyed events across the table, including `"zero"` sentinel
 *   events (e.g. `NO_ORG`) where a survey happened and nothing was seen. Used
 *   for unfiltered queries (no subject filter) or tables without a subject column.
 *
 * How `zeroPopulationMode` populates bits during `compileV2`:
 * - `"any_missing_subjects"` (presence-only tables): every valid event with at
 *   least one non-null measurement or `"zero"` sentinel sets bit `1` for all
 *   subjects (typically compressing to 0-byte `ALL_ONES` slices).
 * - `"filtered_subjects_only"` (zero-populated tables): only events with an
 *   explicit non-null row (`>0`, `<0`, or `=0`) for a subject set bit `1` for
 *   that subject; absent rows and explicit `NULL` rows stay `0` (unsurveyed).
 *   `"zero"` sentinels set `_any_subject = 1` without flipping absent subjects.
 *
 * ## How the Query Worker Uses It
 *
 * 1. Read the 32-byte header + directory once (cached in memory / Cache API).
 * 2. On an unfiltered query, fetch and decode only the `_any_subject` slice.
 * 3. On a subject-filtered query (`v.<subject>=in.(A,B)`), look up only the
 *    requested subjects in the directory, HTTP-range-fetch just their byte
 *    slices, and bitwise-OR them into one `eventCount`-bit mask (an event is
 *    surveyed if *any* selected subject was surveyed in it).
 * 4. Combine with `events.parquet` (filtered by `q.*` and `when.*`) and
 *    `observations.parquet`: surveyed events with no matching non-zero rows
 *    resolve to `0` (`within = "sum"`) or `noValue` (`within = "mean"`);
 *    unsurveyed events are excluded from the denominator.
 *
 * Each slice automatically selects the smallest of 4 encodings (`ALL_ONES`,
 * `ALL_ZEROS`, `SPARSE_EVENT_IDS`, or `DENSE_BITSET`) so both dense tables and
 * rare species stay tiny on R2 and fast to range-read.
 *
 * ## Storage Size & Growth Characteristics
 *
 * Let `N` = raw observation rows, `E` = distinct compiled events, and
 * `S` = distinct subjects.
 *
 * - **Independent of row count `N`**: multiple detail rows, length measurements,
 *   or repeated records within the same `(event, subject)` collapse to a single
 *   bit. Growing `N` while holding `E` and `S` fixed adds **0 bytes**.
 * - **Fixed header**: `32` bytes.
 * - **Directory** (cached once by the Worker): `S * (11 + avgSubjectNameUtf8Bytes)`
 *   bytes — roughly **25–35 bytes per subject** (`~3 KB` for 100 subjects,
 *   `~30 KB` for 1,000 subjects).
 * - **Per-subject slice payload**:
 *   - `ALL_ONES` / `ALL_ZEROS`: **`0` bytes** (used for every subject when all
 *     events are surveyed, e.g. `any_missing_subjects` mode).
 *   - `SPARSE_EVENT_IDS` (chosen when surveyed events `k < E / 32`, i.e. `< 3.1%`
 *     prevalence): **`4 * k` bytes** (`uint32` event IDs).
 *   - `DENSE_BITSET` (hard upper bound per subject, `k >= E / 32`):
 *     **`ceil(E / 8)` bytes** (1 bit per event).
 *
 * ### Concrete Size Estimates
 *
 * 1. **`any_missing_subjects` tables** (all subjects compress to `ALL_ONES`):
 *    Total file size is just `header + directory` (`~30 B * S`), regardless of
 *    `E` or `N` — e.g. `E = 100,000, S = 1,000` is **~30 KB total** (0-byte
 *    query range reads).
 * 2. **`filtered_subjects_only` tables** (upper bound assuming every subject
 *    is dense; real files are smaller whenever subjects are rare or universal):
 *    - `E = 5,000, S = 100` (typical local survey):
 *      directory `~3 KB`, slice `<= 625 B/subject`, total **`<= 66 KB`**.
 *    - `E = 25,000, S = 300` (large regional program, e.g. California kelp/benthic):
 *      directory `~9 KB`, slice `<= 3.1 KB/subject`, total **`<= 950 KB`**;
 *      a 1-subject query range-reads **`<= 3.1 KB`**.
 *    - `E = 100,000, S = 1,000` (multi-decade statewide dataset):
 *      directory `~30 KB`, slice `<= 12.5 KB/subject`, total **`<= 12.5 MB`** on R2;
 *      a 1-subject query range-reads **`<= 12.5 KB`** (10 subjects `<= 125 KB`).
 *    - `E = 1,000,000, S = 1,000` (extreme stress case):
 *      directory `~30 KB`, slice `<= 125 KB/subject`, total **`<= 125 MB`** on R2;
 *      a 1-subject query still range-reads only **`<= 125 KB`**.
 *
 * **Query-time Worker memory**: regardless of how many subjects `M` are selected,
 * all `M` slices are ORed into a single reusable `ceil(E / 8)`-byte bitset buffer
 * (`12.5 KB` for `E = 100,000`, `125 KB` for `E = 1,000,000`).
 *
 * ## Binary Layout (little-endian)
 *
 *   Header (32 bytes):
 *     [0..3]   Magic "SSSV"
 *     [4..5]   version: uint16 (1)
 *     [6..7]   flags: uint16 (bit 0 = has `_any_subject` slice)
 *     [8..11]  eventCount: uint32 (E)
 *     [12..15] subjectCount: uint32 (S)
 *     [16..19] directoryLength: uint32 (bytes starting at offset 32)
 *     [20..23] anySubjectOffset: uint32 (0 if absent)
 *     [24..27] anySubjectLength: uint32 (0 if absent)
 *     [28]     anySubjectEncoding: uint8
 *     [29..31] reserved (0)
 *
 *   Directory (at offset 32, length `directoryLength`, sorted by UTF-8 subject):
 *     For each subject 0..S-1:
 *       nameByteLen: uint16
 *       nameUtf8:    uint8[nameByteLen]
 *       encoding:    uint8  (0=DenseBitset, 1=SparseEventIds, 2=AllOnes, 3=AllZeros)
 *       dataOffset:  uint32 (absolute offset from start of file)
 *       dataLength:  uint32 (byte length of encoded slice)
 *
 *   Payload:
 *     `_any_subject` slice (if present) followed by subject slices in directory order.
 */

export const SURVEYED_BIN_MAGIC = "SSSV";
export const SURVEYED_BIN_VERSION = 1;
export const SURVEYED_BIN_HEADER_BYTES = 32;
export const SURVEYED_BIN_FLAG_HAS_ANY_SUBJECT = 1;

/**
 * Per-subject bitmask compression encoding stored in each `surveyed.bin` directory entry:
 * - `0` (`DENSE_BITSET`): `ceil(eventCount / 8)` raw bitset bytes (LSB = lower `event_id`).
 * - `1` (`SPARSE_EVENT_IDS`): sorted little-endian `uint32[]` of surveyed `event_id`s (chosen when strictly smaller than dense).
 * - `2` (`ALL_ONES`): 0-byte slice; every event `0..eventCount-1` was surveyed.
 * - `3` (`ALL_ZEROS`): 0-byte slice; no events were surveyed.
 */
export const SURVEYED_SLICE_ENCODING = {
  DENSE_BITSET: 0,
  SPARSE_EVENT_IDS: 1,
  ALL_ONES: 2,
  ALL_ZEROS: 3,
} as const;

export type SurveyedSliceEncoding = 0 | 1 | 2 | 3;

/** Parsed fixed 32-byte header from the start of `surveyed.bin`. */
export interface SurveyedBinHeader {
  version: number;
  /** Bitfield (`bit 0` = `hasAnySubject`). */
  flags: number;
  /** Whether the file includes an `_any_subject` fallback slice for unfiltered queries. */
  hasAnySubject: boolean;
  /** Total number of compiled events (`event_id`s are `0..eventCount-1`). */
  eventCount: number;
  /** Number of per-subject entries in the directory. */
  subjectCount: number;
  /** Byte length of the subject directory immediately following the 32-byte header. */
  directoryLength: number;
  /** Absolute byte offset of the `_any_subject` slice payload (`0` if absent). */
  anySubjectOffset: number;
  /** Byte length of the `_any_subject` slice payload (`0` for `ALL_ONES`/`ALL_ZEROS`/absent). */
  anySubjectLength: number;
  anySubjectEncoding: SurveyedSliceEncoding;
}

/** One subject's directory entry locating its encoded surveyed-event slice inside `surveyed.bin`. */
export interface SurveyedSubjectEntry {
  /** Raw subject key string (matching `subjectColumn` values). */
  subject: string;
  encoding: SurveyedSliceEncoding;
  /** Absolute byte offset from the start of `surveyed.bin`. */
  offset: number;
  /** Byte length to range-read (`0` for `ALL_ONES`/`ALL_ZEROS`). */
  length: number;
}

/** Parsed header + subject directory used by the query Worker to resolve HTTP byte ranges. */
export interface SurveyedBinIndex {
  header: SurveyedBinHeader;
  subjects: Map<string, SurveyedSubjectEntry>;
  /** Subject names in UTF-8 lexical directory order. */
  subjectOrder: string[];
}

/** Single byte range to fetch and decode from `surveyed.bin`. */
export interface SurveyedSliceRange {
  /** Subject key, or `null` when this range is the `_any_subject` slice. */
  subject: string | null;
  encoding: SurveyedSliceEncoding;
  /** Absolute byte offset from the start of `surveyed.bin`. */
  offset: number;
  /** Byte length (`0` when `encoding` is `ALL_ONES` or `ALL_ZEROS`, requiring no range fetch). */
  length: number;
}

/** Input passed to `encodeSurveyedBin` during `compileV2`. */
export interface EncodeSurveyedBinInput {
  /** Total number of compiled events in `events.parquet` (`0..eventCount-1`). */
  eventCount: number;
  /** Per-subject dense bitsets of length `ceil(eventCount / 8)`. */
  subjects: Map<string, Uint8Array> | Record<string, Uint8Array>;
  /**
   * Optional precomputed `_any_subject` bitset (for example when `"zero"` sentinel
   * events exist with no per-subject observations). When omitted and at least one
   * subject exists, the encoder computes the bitwise OR across all subjects.
   */
  anySubject?: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bitsetByteLength(eventCount: number): number {
  if (!Number.isInteger(eventCount) || eventCount < 0) {
    throw new RangeError(`Invalid eventCount: ${eventCount}`);
  }
  return Math.ceil(eventCount / 8);
}

export function createSurveyedBitset(eventCount: number): Uint8Array {
  return new Uint8Array(bitsetByteLength(eventCount));
}

export function setEventSurveyed(bitset: Uint8Array, eventId: number): void {
  const byteIndex = eventId >>> 3;
  if (byteIndex < 0 || byteIndex >= bitset.length) {
    throw new RangeError(`eventId ${eventId} out of bounds`);
  }
  bitset[byteIndex] |= 1 << (eventId & 7);
}

export function isEventSurveyed(bitset: Uint8Array, eventId: number): boolean {
  const byteIndex = eventId >>> 3;
  if (byteIndex < 0 || byteIndex >= bitset.length) return false;
  return (bitset[byteIndex] & (1 << (eventId & 7))) !== 0;
}

export function countSurveyedEvents(
  bitset: Uint8Array,
  eventCount: number
): number {
  if (eventCount <= 0) return 0;
  let total = 0;
  const fullBytes = eventCount >>> 3;
  for (let i = 0; i < fullBytes; i++) {
    total += popcount8(bitset[i]);
  }
  const remBits = eventCount & 7;
  if (remBits > 0 && fullBytes < bitset.length) {
    const mask = (1 << remBits) - 1;
    total += popcount8(bitset[fullBytes] & mask);
  }
  return total;
}

function popcount8(byte: number): number {
  let b = byte & 0xff;
  let c = 0;
  while (b) {
    b &= b - 1;
    c++;
  }
  return c;
}

function isValidEncoding(value: number): value is SurveyedSliceEncoding {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function encodeBitsetSlice(
  bitset: Uint8Array,
  eventCount: number
): { encoding: SurveyedSliceEncoding; bytes: Uint8Array } {
  const expectedBytes = bitsetByteLength(eventCount);
  if (bitset.length < expectedBytes) {
    throw new RangeError(
      `Bitset length ${bitset.length} is smaller than required ${expectedBytes} bytes for eventCount=${eventCount}`
    );
  }

  if (eventCount === 0) {
    return {
      encoding: SURVEYED_SLICE_ENCODING.ALL_ZEROS,
      bytes: new Uint8Array(0),
    };
  }

  const setCount = countSurveyedEvents(bitset, eventCount);
  if (setCount === 0) {
    return {
      encoding: SURVEYED_SLICE_ENCODING.ALL_ZEROS,
      bytes: new Uint8Array(0),
    };
  }
  if (setCount === eventCount) {
    return {
      encoding: SURVEYED_SLICE_ENCODING.ALL_ONES,
      bytes: new Uint8Array(0),
    };
  }

  // Use sparse uint32 event ID list when strictly smaller than dense bitset.
  if (setCount * 4 < expectedBytes) {
    const out = new Uint8Array(setCount * 4);
    const view = new DataView(out.buffer);
    let pos = 0;
    for (let e = 0; e < eventCount; e++) {
      if ((bitset[e >>> 3] & (1 << (e & 7))) !== 0) {
        view.setUint32(pos, e, true);
        pos += 4;
      }
    }
    return {
      encoding: SURVEYED_SLICE_ENCODING.SPARSE_EVENT_IDS,
      bytes: out,
    };
  }

  // Dense bitset (copy exact length with unused tail bits masked to 0).
  const out = new Uint8Array(expectedBytes);
  out.set(bitset.subarray(0, expectedBytes));
  const remBits = eventCount & 7;
  if (remBits > 0) {
    out[expectedBytes - 1] &= (1 << remBits) - 1;
  }
  return {
    encoding: SURVEYED_SLICE_ENCODING.DENSE_BITSET,
    bytes: out,
  };
}

export function encodeSurveyedBin(input: EncodeSurveyedBinInput): Uint8Array {
  const { eventCount } = input;
  const denseBytes = bitsetByteLength(eventCount);

  const subjectEntries: Array<[string, Uint8Array]> =
    input.subjects instanceof Map
      ? Array.from(input.subjects.entries())
      : Object.entries(input.subjects);

  // Sort deterministically by UTF-8 lexical order.
  subjectEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  let anyBitset: Uint8Array | null = null;
  if (input.anySubject) {
    anyBitset = input.anySubject;
  } else if (subjectEntries.length > 0) {
    anyBitset = new Uint8Array(denseBytes);
    for (let s = 0; s < subjectEntries.length; s++) {
      const bits = subjectEntries[s][1];
      for (let i = 0; i < denseBytes; i++) {
        anyBitset[i] |= bits[i];
      }
    }
  }

  const encodedAny = anyBitset
    ? encodeBitsetSlice(anyBitset, eventCount)
    : null;

  const encodedSubjects = subjectEntries.map(([subject, bitset]) => {
    const nameBytes = textEncoder.encode(subject);
    if (nameBytes.length > 0xffff) {
      throw new RangeError(`Subject name exceeds 65535 UTF-8 bytes: ${subject}`);
    }
    const slice = encodeBitsetSlice(bitset, eventCount);
    return { subject, nameBytes, slice };
  });

  let directoryLength = 0;
  for (const item of encodedSubjects) {
    // uint16 nameByteLen + nameUtf8 + uint8 encoding + uint32 offset + uint32 length
    directoryLength += 2 + item.nameBytes.length + 1 + 4 + 4;
  }

  let payloadCursor = SURVEYED_BIN_HEADER_BYTES + directoryLength;
  const anySubjectOffset = encodedAny ? payloadCursor : 0;
  const anySubjectLength = encodedAny ? encodedAny.bytes.length : 0;
  payloadCursor += anySubjectLength;

  const subjectOffsets: number[] = [];
  for (const item of encodedSubjects) {
    subjectOffsets.push(payloadCursor);
    payloadCursor += item.slice.bytes.length;
  }

  const totalBytes = payloadCursor;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // Write 32-byte header
  out[0] = SURVEYED_BIN_MAGIC.charCodeAt(0);
  out[1] = SURVEYED_BIN_MAGIC.charCodeAt(1);
  out[2] = SURVEYED_BIN_MAGIC.charCodeAt(2);
  out[3] = SURVEYED_BIN_MAGIC.charCodeAt(3);
  view.setUint16(4, SURVEYED_BIN_VERSION, true);
  view.setUint16(
    6,
    encodedAny ? SURVEYED_BIN_FLAG_HAS_ANY_SUBJECT : 0,
    true
  );
  view.setUint32(8, eventCount, true);
  view.setUint32(12, encodedSubjects.length, true);
  view.setUint32(16, directoryLength, true);
  view.setUint32(20, anySubjectOffset, true);
  view.setUint32(24, anySubjectLength, true);
  out[28] = encodedAny
    ? encodedAny.encoding
    : SURVEYED_SLICE_ENCODING.ALL_ZEROS;
  out[29] = 0;
  out[30] = 0;
  out[31] = 0;

  // Write directory
  let dirPos = SURVEYED_BIN_HEADER_BYTES;
  for (let i = 0; i < encodedSubjects.length; i++) {
    const item = encodedSubjects[i];
    view.setUint16(dirPos, item.nameBytes.length, true);
    dirPos += 2;
    out.set(item.nameBytes, dirPos);
    dirPos += item.nameBytes.length;
    out[dirPos] = item.slice.encoding;
    dirPos += 1;
    view.setUint32(dirPos, subjectOffsets[i], true);
    dirPos += 4;
    view.setUint32(dirPos, item.slice.bytes.length, true);
    dirPos += 4;
  }

  // Write payloads
  if (encodedAny && encodedAny.bytes.length > 0) {
    out.set(encodedAny.bytes, anySubjectOffset);
  }
  for (let i = 0; i < encodedSubjects.length; i++) {
    const sliceBytes = encodedSubjects[i].slice.bytes;
    if (sliceBytes.length > 0) {
      out.set(sliceBytes, subjectOffsets[i]);
    }
  }

  return out;
}

export function parseSurveyedBinHeader(bytes: Uint8Array): SurveyedBinHeader {
  if (bytes.byteLength < SURVEYED_BIN_HEADER_BYTES) {
    throw new Error(
      `surveyed.bin too short (${bytes.byteLength} bytes; need at least ${SURVEYED_BIN_HEADER_BYTES})`
    );
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== SURVEYED_BIN_MAGIC) {
    throw new Error(`Invalid surveyed.bin magic: "${magic}"`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== SURVEYED_BIN_VERSION) {
    throw new Error(`Unsupported surveyed.bin version: ${version}`);
  }
  const flags = view.getUint16(6, true);
  const eventCount = view.getUint32(8, true);
  const subjectCount = view.getUint32(12, true);
  const directoryLength = view.getUint32(16, true);
  const anySubjectOffset = view.getUint32(20, true);
  const anySubjectLength = view.getUint32(24, true);
  const rawAnyEncoding = bytes[28];
  if (!isValidEncoding(rawAnyEncoding)) {
    throw new Error(`Invalid anySubject encoding: ${rawAnyEncoding}`);
  }

  return {
    version,
    flags,
    hasAnySubject: (flags & SURVEYED_BIN_FLAG_HAS_ANY_SUBJECT) !== 0,
    eventCount,
    subjectCount,
    directoryLength,
    anySubjectOffset,
    anySubjectLength,
    anySubjectEncoding: rawAnyEncoding,
  };
}

export function parseSurveyedBinDirectory(
  headerAndDirectoryBytes: Uint8Array
): SurveyedBinIndex {
  const header = parseSurveyedBinHeader(headerAndDirectoryBytes);
  const requiredEnd = SURVEYED_BIN_HEADER_BYTES + header.directoryLength;
  if (headerAndDirectoryBytes.byteLength < requiredEnd) {
    throw new Error(
      `surveyed.bin directory truncated: got ${headerAndDirectoryBytes.byteLength} bytes, need ${requiredEnd}`
    );
  }

  const view = new DataView(
    headerAndDirectoryBytes.buffer,
    headerAndDirectoryBytes.byteOffset,
    headerAndDirectoryBytes.byteLength
  );
  const subjects = new Map<string, SurveyedSubjectEntry>();
  const subjectOrder: string[] = [];
  let pos = SURVEYED_BIN_HEADER_BYTES;

  for (let i = 0; i < header.subjectCount; i++) {
    if (pos + 2 > requiredEnd) {
      throw new Error(`Unexpected end of surveyed.bin directory at entry ${i}`);
    }
    const nameLen = view.getUint16(pos, true);
    pos += 2;
    if (pos + nameLen + 9 > requiredEnd) {
      throw new Error(`Truncated surveyed.bin directory entry ${i}`);
    }
    const subject = textDecoder.decode(
      headerAndDirectoryBytes.subarray(pos, pos + nameLen)
    );
    pos += nameLen;
    const rawEncoding = headerAndDirectoryBytes[pos];
    pos += 1;
    if (!isValidEncoding(rawEncoding)) {
      throw new Error(
        `Invalid encoding ${rawEncoding} for subject "${subject}"`
      );
    }
    const offset = view.getUint32(pos, true);
    pos += 4;
    const length = view.getUint32(pos, true);
    pos += 4;

    subjects.set(subject, {
      subject,
      encoding: rawEncoding,
      offset,
      length,
    });
    subjectOrder.push(subject);
  }

  return { header, subjects, subjectOrder };
}

/**
 * Decodes one slice into a dense bitset of length `ceil(eventCount / 8)`.
 * If `targetOrMask` is provided, the decoded bits are bitwise-ORed into it
 * in place and `targetOrMask` is returned (ideal for multi-species queries).
 */
export function decodeSurveyedSlice(
  sliceBytes: Uint8Array,
  encoding: SurveyedSliceEncoding,
  eventCount: number,
  targetOrMask?: Uint8Array
): Uint8Array {
  const denseBytes = bitsetByteLength(eventCount);
  const out = targetOrMask ?? new Uint8Array(denseBytes);
  if (out.length < denseBytes) {
    throw new RangeError(
      `targetOrMask too small (${out.length} bytes; need ${denseBytes})`
    );
  }
  if (eventCount === 0) return out;

  switch (encoding) {
    case SURVEYED_SLICE_ENCODING.ALL_ZEROS:
      return out;

    case SURVEYED_SLICE_ENCODING.ALL_ONES: {
      const fullBytes = eventCount >>> 3;
      for (let i = 0; i < fullBytes; i++) {
        out[i] = 0xff;
      }
      const remBits = eventCount & 7;
      if (remBits > 0) {
        out[fullBytes] |= (1 << remBits) - 1;
      }
      return out;
    }

    case SURVEYED_SLICE_ENCODING.DENSE_BITSET: {
      if (sliceBytes.byteLength < denseBytes) {
        throw new Error(
          `Dense surveyed slice truncated: got ${sliceBytes.byteLength} bytes, need ${denseBytes}`
        );
      }
      const fullBytes = eventCount >>> 3;
      for (let i = 0; i < fullBytes; i++) {
        out[i] |= sliceBytes[i];
      }
      const remBits = eventCount & 7;
      if (remBits > 0) {
        out[fullBytes] |= sliceBytes[fullBytes] & ((1 << remBits) - 1);
      }
      return out;
    }

    case SURVEYED_SLICE_ENCODING.SPARSE_EVENT_IDS: {
      if (sliceBytes.byteLength % 4 !== 0) {
        throw new Error(
          `Sparse surveyed slice length (${sliceBytes.byteLength}) is not a multiple of 4`
        );
      }
      const view = new DataView(
        sliceBytes.buffer,
        sliceBytes.byteOffset,
        sliceBytes.byteLength
      );
      for (let pos = 0; pos < sliceBytes.byteLength; pos += 4) {
        const eventId = view.getUint32(pos, true);
        if (eventId < eventCount) {
          out[eventId >>> 3] |= 1 << (eventId & 7);
        }
      }
      return out;
    }

    default:
      throw new Error(`Unknown surveyed slice encoding: ${encoding}`);
  }
}

/**
 * Resolves the byte ranges needed from `surveyed.bin` for a query:
 * - `subjects === null`: returns the single `_any_subject` slice (or empty if absent).
 * - `subjects`: returns slices for every matching subject present in the index.
 */
export function getSubjectSliceRanges(
  index: SurveyedBinIndex,
  subjects: string[] | null
): SurveyedSliceRange[] {
  if (subjects === null) {
    if (!index.header.hasAnySubject) return [];
    return [
      {
        subject: null,
        encoding: index.header.anySubjectEncoding,
        offset: index.header.anySubjectOffset,
        length: index.header.anySubjectLength,
      },
    ];
  }
  const ranges: SurveyedSliceRange[] = [];
  const seen = new Set<string>();
  for (const subject of subjects) {
    if (seen.has(subject)) continue;
    seen.add(subject);
    const entry = index.subjects.get(subject);
    if (entry) {
      ranges.push({
        subject: entry.subject,
        encoding: entry.encoding,
        offset: entry.offset,
        length: entry.length,
      });
    }
  }
  return ranges;
}

/**
 * Convenience decoder over an in-memory `surveyed.bin` buffer.
 * Returns the bitwise-OR surveyed mask for `subjects` (or `_any_subject` when `subjects === null`).
 */
export function decodeSurveyedMaskFromBuffer(
  fileBytes: Uint8Array,
  subjects: string[] | null
): { eventCount: number; mask: Uint8Array } {
  const index = parseSurveyedBinDirectory(fileBytes);
  const eventCount = index.header.eventCount;
  const mask = createSurveyedBitset(eventCount);
  const ranges = getSubjectSliceRanges(index, subjects);
  for (const range of ranges) {
    if (range.length > 0) {
      const sliceEnd = range.offset + range.length;
      if (sliceEnd > fileBytes.byteLength) {
        throw new Error(
          `surveyed.bin slice truncated: range [${range.offset}, ${sliceEnd}) exceeds ${fileBytes.byteLength} bytes`
        );
      }
    }
    const sliceBytes =
      range.length > 0
        ? fileBytes.subarray(range.offset, range.offset + range.length)
        : new Uint8Array(0);
    decodeSurveyedSlice(sliceBytes, range.encoding, eventCount, mask);
  }
  return { eventCount, mask };
}
