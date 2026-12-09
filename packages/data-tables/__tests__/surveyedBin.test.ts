import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SURVEYED_BIN_HEADER_BYTES,
  SURVEYED_SLICE_ENCODING,
  createSurveyedBitset,
  setEventSurveyed,
  isEventSurveyed,
  countSurveyedEvents,
  encodeSurveyedBin,
  parseSurveyedBinHeader,
  parseSurveyedBinDirectory,
  getSubjectSliceRanges,
  decodeSurveyedSlice,
  decodeSurveyedMaskFromBuffer,
} from "../lib/surveyedBin.js";

describe("surveyed.bin (SSSV) codec", () => {
  it("round-trips dense, sparse, all-ones, and all-zeros slices", () => {
    const E = 2000; // 250 bytes dense

    // SPUL: dense (~50% surveyed -> DENSE_BITSET)
    const spul = createSurveyedBitset(E);
    for (let e = 0; e < E; e += 2) setEventSurveyed(spul, e);

    // RARE: 5 events -> SPARSE_EVENT_IDS (20 bytes < 250 bytes)
    const rare = createSurveyedBitset(E);
    for (const e of [3, 42, 501, 1024, 1999]) setEventSurveyed(rare, e);

    // EVERYWHERE: all E events -> ALL_ONES (0 bytes payload)
    const everywhere = createSurveyedBitset(E);
    for (let e = 0; e < E; e++) setEventSurveyed(everywhere, e);

    // NOWHERE: 0 events -> ALL_ZEROS (0 bytes payload)
    const nowhere = createSurveyedBitset(E);

    const bin = encodeSurveyedBin({
      eventCount: E,
      subjects: {
        SPUL: spul,
        RARE: rare,
        EVERYWHERE: everywhere,
        NOWHERE: nowhere,
      },
    });

    const header = parseSurveyedBinHeader(bin.subarray(0, SURVEYED_BIN_HEADER_BYTES));
    assert.equal(header.eventCount, E);
    assert.equal(header.subjectCount, 4);
    assert.equal(header.hasAnySubject, true);

    // Simulate partial range read: fetch ONLY header + directory
    const index = parseSurveyedBinDirectory(
      bin.subarray(0, SURVEYED_BIN_HEADER_BYTES + header.directoryLength)
    );
    assert.deepEqual(index.subjectOrder, ["EVERYWHERE", "NOWHERE", "RARE", "SPUL"]);
    assert.equal(
      index.subjects.get("SPUL")?.encoding,
      SURVEYED_SLICE_ENCODING.DENSE_BITSET
    );
    assert.equal(
      index.subjects.get("RARE")?.encoding,
      SURVEYED_SLICE_ENCODING.SPARSE_EVENT_IDS
    );
    assert.equal(index.subjects.get("RARE")?.length, 20);
    assert.equal(
      index.subjects.get("EVERYWHERE")?.encoding,
      SURVEYED_SLICE_ENCODING.ALL_ONES
    );
    assert.equal(index.subjects.get("EVERYWHERE")?.length, 0);
    assert.equal(
      index.subjects.get("NOWHERE")?.encoding,
      SURVEYED_SLICE_ENCODING.ALL_ZEROS
    );
    assert.equal(index.subjects.get("NOWHERE")?.length, 0);

    // Single subject decode
    const decSpul = decodeSurveyedMaskFromBuffer(bin, ["SPUL"]);
    assert.equal(countSurveyedEvents(decSpul.mask, E), 1000);
    assert.equal(isEventSurveyed(decSpul.mask, 0), true);
    assert.equal(isEventSurveyed(decSpul.mask, 1), false);

    const decRare = decodeSurveyedMaskFromBuffer(bin, ["RARE"]);
    assert.equal(countSurveyedEvents(decRare.mask, E), 5);
    assert.equal(isEventSurveyed(decRare.mask, 42), true);
    assert.equal(isEventSurveyed(decRare.mask, 43), false);

    // Multi-subject OR (SPUL | RARE): event 3 and 1999 are odd so added to 1000 even events;
    // 501 is odd; 42 and 1024 are even -> 1000 + 3 = 1003
    const decMulti = decodeSurveyedMaskFromBuffer(bin, ["SPUL", "RARE"]);
    assert.equal(countSurveyedEvents(decMulti.mask, E), 1003);
    assert.equal(isEventSurveyed(decMulti.mask, 3), true);
    assert.equal(isEventSurveyed(decMulti.mask, 501), true);
    assert.equal(isEventSurveyed(decMulti.mask, 1999), true);
    assert.equal(isEventSurveyed(decMulti.mask, 5), false);

    // _any_subject (subjects === null) -> EVERYWHERE makes all E events surveyed
    const decAny = decodeSurveyedMaskFromBuffer(bin, null);
    assert.equal(countSurveyedEvents(decAny.mask, E), E);
  });

  it("handles non-byte-aligned event counts and explicit _any_subject override", () => {
    const E = 13; // 2 bytes, 5 trailing bits in last byte
    const s1 = createSurveyedBitset(E);
    setEventSurveyed(s1, 0);
    setEventSurveyed(s1, 12);

    // Explicit _any_subject includes event 7 (e.g. zero-sentinel event where no subject row existed)
    const any = createSurveyedBitset(E);
    setEventSurveyed(any, 0);
    setEventSurveyed(any, 7);
    setEventSurveyed(any, 12);

    const bin = encodeSurveyedBin({
      eventCount: E,
      subjects: new Map([["S1", s1]]),
      anySubject: any,
    });

    const decAny = decodeSurveyedMaskFromBuffer(bin, null);
    assert.equal(countSurveyedEvents(decAny.mask, E), 3);
    assert.equal(isEventSurveyed(decAny.mask, 7), true);
    assert.equal(isEventSurveyed(decAny.mask, 12), true);
    // Out-of-range trailing bit 13 must be 0
    assert.equal(isEventSurveyed(decAny.mask, 13), false);

    // Unknown subject yields empty mask
    const decUnknown = decodeSurveyedMaskFromBuffer(bin, ["DOES_NOT_EXIST"]);
    assert.equal(countSurveyedEvents(decUnknown.mask, E), 0);
  });

  it("handles empty / zero-subject and zero-event tables cleanly", () => {
    const emptySubjects = encodeSurveyedBin({ eventCount: 10, subjects: {} });
    const index = parseSurveyedBinDirectory(emptySubjects);
    assert.equal(index.header.subjectCount, 0);
    assert.equal(index.header.hasAnySubject, false);
    assert.deepEqual(getSubjectSliceRanges(index, null), []);

    const zeroEvents = encodeSurveyedBin({
      eventCount: 0,
      subjects: { SPUL: new Uint8Array(0) },
    });
    const dec = decodeSurveyedMaskFromBuffer(zeroEvents, ["SPUL"]);
    assert.equal(dec.eventCount, 0);
    assert.equal(dec.mask.length, 0);
  });

  it("supports range-reading individual slices via getSubjectSliceRanges + decodeSurveyedSlice", () => {
    const E = 100;
    const a = createSurveyedBitset(E);
    const b = createSurveyedBitset(E);
    setEventSurveyed(a, 10);
    setEventSurveyed(b, 90);
    const bin = encodeSurveyedBin({ eventCount: E, subjects: { A: a, B: b } });

    const header = parseSurveyedBinHeader(bin.subarray(0, SURVEYED_BIN_HEADER_BYTES));
    const index = parseSurveyedBinDirectory(
      bin.subarray(0, SURVEYED_BIN_HEADER_BYTES + header.directoryLength)
    );
    const ranges = getSubjectSliceRanges(index, ["A", "B", "A"]); // duplicates deduplicated
    assert.equal(ranges.length, 2);

    const combined = createSurveyedBitset(E);
    for (const r of ranges) {
      const chunk = bin.subarray(r.offset, r.offset + r.length);
      decodeSurveyedSlice(chunk, r.encoding, E, combined);
    }
    assert.equal(countSurveyedEvents(combined, E), 2);
    assert.equal(isEventSurveyed(combined, 10), true);
    assert.equal(isEventSurveyed(combined, 90), true);
  });

  it("rejects corrupt magic, unsupported versions, and truncated headers", () => {
    assert.throws(() => parseSurveyedBinHeader(new Uint8Array(10)), /too short/);
    const badMagic = new Uint8Array(32);
    badMagic.set([65, 66, 67, 68], 0);
    assert.throws(() => parseSurveyedBinHeader(badMagic), /Invalid surveyed\.bin magic/);

    const badVer = encodeSurveyedBin({ eventCount: 8, subjects: {} });
    badVer[4] = 99;
    assert.throws(() => parseSurveyedBinHeader(badVer), /Unsupported surveyed\.bin version/);
  });
});
