import { describe, expect, test } from "bun:test";
import { uploadSuccessPlan } from "./uploadRules";

describe("upload success writeback", () => {
  const firstAt = new Date("2026-12-14T01:02:03.000Z");
  const later = new Date("2026-12-14T09:00:00.000Z");

  test("duplicate success preserves first time, link and notification count", () => {
    const plan = uploadSuccessPlan(
      {
        status: "uploaded",
        uploadedAt: firstAt,
        detailUrl: "https://example.invalid/first",
      },
      "https://example.invalid/replacement",
      later,
    );
    expect(plan.kind).toBe("duplicate");
    expect(plan.uploadedAt).toBe(firstAt);
    expect(plan.detailUrl).toBe("https://example.invalid/first");
    expect(plan.shouldUpdate).toBe(false);
    expect(plan.shouldNotify).toBe(false);
  });

  test("duplicate cannot add a link to an already completed import", () => {
    const plan = uploadSuccessPlan(
      { status: "uploaded", uploadedAt: firstAt, detailUrl: null },
      "https://example.invalid/first",
      later,
    );
    expect(plan.uploadedAt).toBe(firstAt);
    expect(plan.detailUrl).toBeNull();
    expect(plan.shouldUpdate).toBe(false);
    expect(plan.shouldNotify).toBe(false);
  });

  test("only an in-flight first success stamps and notifies", () => {
    expect(
      uploadSuccessPlan(
        { status: "uploading", uploadedAt: null, detailUrl: null },
        "https://example.invalid/new",
        later,
      ),
    ).toMatchObject({
      kind: "first",
      uploadedAt: later,
      shouldUpdate: true,
      shouldNotify: true,
    });
    expect(
      uploadSuccessPlan(
        { status: "pending_upload", uploadedAt: null, detailUrl: null },
        "https://example.invalid/new",
        later,
      ).kind,
    ).toBe("ignore");
  });
});
