import { describe, expect, test } from "bun:test";
import { createUploadJobs, updateUploadJob } from "./uploadJobs";

describe("same-name upload jobs", () => {
  test("one success and one failure stay independent", () => {
    let next = 0;
    let jobs = createUploadJobs(
      ["ride.fit", "ride.fit"],
      () => `job-${++next}`,
    );
    jobs = updateUploadJob(jobs, "job-1", {
      state: "done",
      message: "检查通过",
      recordId: 41,
    });
    expect(jobs[1]?.state).toBe("uploading");
    jobs = updateUploadJob(jobs, "job-2", {
      state: "error",
      message: "文件无法解析",
    });
    expect(jobs).toEqual([
      {
        id: "job-1",
        name: "ride.fit",
        state: "done",
        message: "检查通过",
        recordId: 41,
      },
      {
        id: "job-2",
        name: "ride.fit",
        state: "error",
        message: "文件无法解析",
      },
    ]);
  });
});
