import {
  SURVEYED_BIN_HEADER_BYTES,
  SurveyedBinIndex,
  SurveyedSliceRange,
  V2Filter,
  createSurveyedBitset,
  decodeSurveyedSlice,
  getSubjectSliceRanges,
  parseSurveyedBinDirectory,
  parseSurveyedBinHeader,
} from "@seasketch/data-tables";

/** Initial prefix read size — covers header + directory in 1 GET for <= ~1,800 subjects. */
const INITIAL_DIRECTORY_FETCH_BYTES = 64 * 1024;
/** Merge adjacent subject slice byte ranges within this gap into one R2 range GET. */
const SLICE_COALESCE_GAP_BYTES = 16 * 1024;
/** Max cached parsed `surveyed.bin` directories in a warm Worker isolate. */
const MAX_INDEX_CACHE_ENTRIES = 100;

interface CachedSurveyedIndex {
  etag: string;
  byteLength: number;
  index: SurveyedBinIndex;
}

const surveyedIndexCache = new Map<string, CachedSurveyedIndex>();

export function resetSurveyedReaderCache(): void {
  surveyedIndexCache.clear();
}

export interface SurveyedRangeStore {
  stat(key: string): Promise<{ byteLength: number; etag: string } | null>;
  getRange(key: string, offset: number, length: number): Promise<Uint8Array>;
}

export function r2SurveyedStore(bucket: R2Bucket): SurveyedRangeStore {
  return {
    async stat(key) {
      const head = await bucket.head(key);
      if (!head) return null;
      return {
        byteLength: head.size,
        etag: head.httpEtag || head.etag || key,
      };
    },
    async getRange(key, offset, length) {
      if (length <= 0) return new Uint8Array(0);
      const obj = await bucket.get(key, { range: { offset, length } });
      if (!obj) {
        throw new Error(
          `Range request to R2 for ${key} [${offset}, ${offset + length}) returned no body`,
        );
      }
      return new Uint8Array(await obj.arrayBuffer());
    },
  };
}

export function bufferSurveyedStore(
  bytes: Uint8Array,
  etag = "mem",
): SurveyedRangeStore {
  return {
    async stat() {
      return { byteLength: bytes.byteLength, etag };
    },
    async getRange(_key, offset, length) {
      if (length <= 0) return new Uint8Array(0);
      return bytes.subarray(offset, Math.min(offset + length, bytes.byteLength));
    },
  };
}

/**
 * Loads and caches the parsed `surveyed.bin` header + subject directory.
 * Uses a single 64 KB prefix range GET on cold cache, falling back to a second
 * range GET only if the directory exceeds 64 KB.
 */
export async function loadSurveyedBinIndex(
  store: SurveyedRangeStore,
  key: string,
): Promise<CachedSurveyedIndex | null> {
  const stat = await store.stat(key);
  if (!stat) return null;

  const cached = surveyedIndexCache.get(key);
  if (cached && cached.etag === stat.etag) {
    return cached;
  }

  const initialLen = Math.min(stat.byteLength, INITIAL_DIRECTORY_FETCH_BYTES);
  const initialBytes = await store.getRange(key, 0, initialLen);
  const header = parseSurveyedBinHeader(initialBytes);
  const neededDirEnd = SURVEYED_BIN_HEADER_BYTES + header.directoryLength;

  let dirBytes: Uint8Array;
  if (initialBytes.byteLength >= neededDirEnd) {
    dirBytes = initialBytes;
  } else {
    const rest = await store.getRange(
      key,
      initialBytes.byteLength,
      neededDirEnd - initialBytes.byteLength,
    );
    dirBytes = new Uint8Array(neededDirEnd);
    dirBytes.set(initialBytes, 0);
    dirBytes.set(rest, initialBytes.byteLength);
  }

  const index = parseSurveyedBinDirectory(dirBytes);
  const entry: CachedSurveyedIndex = {
    etag: stat.etag,
    byteLength: stat.byteLength,
    index,
  };
  if (surveyedIndexCache.size >= MAX_INDEX_CACHE_ENTRIES) {
    const oldest = surveyedIndexCache.keys().next().value;
    if (oldest !== undefined) surveyedIndexCache.delete(oldest);
  }
  surveyedIndexCache.set(key, entry);
  return entry;
}

/**
 * Resolves which subject names from `index.subjectOrder` satisfy all
 * `v.<subjectColumn>` filters.
 *
 * Returns `null` when no subject filter constrains the subject set (meaning
 * the `_any_subject` slice should be used — e.g. unfiltered "All fish").
 */
export function resolveTargetSubjectsForFilters(
  index: SurveyedBinIndex,
  subjectFilters: V2Filter[],
): string[] | null {
  if (subjectFilters.length === 0) {
    return null;
  }

  // Fast path: single `eq` or `in` filter (the 99% map query case).
  if (subjectFilters.length === 1) {
    const f = subjectFilters[0];
    if (f.op === "eq") {
      return f.value !== undefined ? [f.value] : [];
    }
    if (f.op === "in") {
      return f.values ? [...f.values] : [];
    }
    if (f.op === "notNull") {
      return null;
    }
    if (f.op === "isNull") {
      return [];
    }
  }

  // General case: evaluate all subject filters against `index.subjectOrder`.
  let candidates: string[] = index.subjectOrder;
  for (const f of subjectFilters) {
    switch (f.op) {
      case "eq":
        candidates = candidates.filter((s) => s === f.value);
        break;
      case "neq":
        candidates = candidates.filter((s) => s !== f.value);
        break;
      case "in": {
        const set = new Set(f.values ?? []);
        candidates = candidates.filter((s) => set.has(s));
        break;
      }
      case "notIn": {
        const set = new Set(f.values ?? []);
        candidates = candidates.filter((s) => !set.has(s));
        break;
      }
      case "gt":
        candidates = candidates.filter(
          (s) => f.value !== undefined && s > f.value,
        );
        break;
      case "gte":
        candidates = candidates.filter(
          (s) => f.value !== undefined && s >= f.value,
        );
        break;
      case "lt":
        candidates = candidates.filter(
          (s) => f.value !== undefined && s < f.value,
        );
        break;
      case "lte":
        candidates = candidates.filter(
          (s) => f.value !== undefined && s <= f.value,
        );
        break;
      case "notNull":
        // Every subject key in the directory is non-null.
        break;
      case "isNull":
        candidates = [];
        break;
    }
  }
  return candidates;
}

interface CoalescedRange {
  start: number;
  end: number;
  slices: SurveyedSliceRange[];
}

/** Groups nearby non-empty byte ranges so multi-species queries minimize R2 round trips. */
export function coalesceSliceRanges(
  ranges: SurveyedSliceRange[],
  maxGapBytes = SLICE_COALESCE_GAP_BYTES,
): CoalescedRange[] {
  const nonEmpty = ranges
    .filter((r) => r.length > 0)
    .sort((a, b) => a.offset - b.offset);
  const runs: CoalescedRange[] = [];
  for (const slice of nonEmpty) {
    const sliceEnd = slice.offset + slice.length;
    const prev = runs[runs.length - 1];
    if (prev && slice.offset <= prev.end + maxGapBytes) {
      if (sliceEnd > prev.end) prev.end = sliceEnd;
      prev.slices.push(slice);
    } else {
      runs.push({
        start: slice.offset,
        end: sliceEnd,
        slices: [slice],
      });
    }
  }
  return runs;
}

export interface LoadedSurveyedMask {
  eventCount: number;
  mask: Uint8Array;
  etag: string;
  rangesFetched: number;
  bytesFetched: number;
}

/**
 * Range-reads only the required slice(s) from `v2/{rev}/surveyed.bin` and
 * returns the combined bitwise-OR surveyed bitset over `0..eventCount-1`.
 *
 * - Unfiltered queries (`subjectFilters = []`) fetch only the `_any_subject` slice.
 * - Single/multi-subject queries fetch only the requested subjects' slices
 *   (0 bytes fetched for `ALL_ONES` / `ALL_ZEROS` slices!).
 */
export async function loadSurveyedMaskV2(options: {
  store: SurveyedRangeStore;
  key: string;
  subjectFilters: V2Filter[];
}): Promise<LoadedSurveyedMask | null> {
  const { store, key, subjectFilters } = options;
  const loaded = await loadSurveyedBinIndex(store, key);
  if (!loaded) return null;

  const { index, etag } = loaded;
  const eventCount = index.header.eventCount;
  const mask = createSurveyedBitset(eventCount);

  const targetSubjects = resolveTargetSubjectsForFilters(index, subjectFilters);
  const ranges = getSubjectSliceRanges(index, targetSubjects);

  // Decode zero-byte slices (`ALL_ONES` / `ALL_ZEROS`) immediately with zero R2 I/O.
  const emptyBytes = new Uint8Array(0);
  let hasAllOnes = false;
  for (const r of ranges) {
    if (r.length === 0) {
      decodeSurveyedSlice(emptyBytes, r.encoding, eventCount, mask);
      if (r.encoding === 2) {
        hasAllOnes = true;
      }
    }
  }

  // If ANY selected slice is ALL_ONES, the bitwise OR is already 100% ones —
  // skip fetching remaining slices completely!
  if (hasAllOnes) {
    return {
      eventCount,
      mask,
      etag,
      rangesFetched: 0,
      bytesFetched: 0,
    };
  }

  const coalesced = coalesceSliceRanges(ranges);
  let bytesFetched = 0;

  await Promise.all(
    coalesced.map(async (run) => {
      const length = run.end - run.start;
      bytesFetched += length;
      const chunk = await store.getRange(key, run.start, length);
      for (const slice of run.slices) {
        const relStart = slice.offset - run.start;
        const sliceBytes = chunk.subarray(relStart, relStart + slice.length);
        decodeSurveyedSlice(sliceBytes, slice.encoding, eventCount, mask);
      }
    }),
  );

  return {
    eventCount,
    mask,
    etag,
    rangesFetched: coalesced.length,
    bytesFetched,
  };
}
