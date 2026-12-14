// Upload progress is tracked by a task ID, never by filename: two FIT
// files from different folders can legitimately have the same name and
// finish with different outcomes.

export interface UploadJob {
  id: string;
  name: string;
  state: "uploading" | "done" | "error";
  message?: string;
  recordId?: number;
}

export function createUploadJobs(
  names: string[],
  nextId: () => string,
): UploadJob[] {
  return names.map((name) => ({
    id: nextId(),
    name,
    state: "uploading" as const,
  }));
}

export function updateUploadJob(
  jobs: UploadJob[],
  id: string,
  update: Partial<Omit<UploadJob, "id" | "name">>,
): UploadJob[] {
  return jobs.map((job) => (job.id === id ? { ...job, ...update } : job));
}
