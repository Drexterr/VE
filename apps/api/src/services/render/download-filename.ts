import type { RenderJobRow } from "../../repositories/render_jobs.js";

/** Export polish: "Project Name-final-2026-07-28.mp4" instead of a bare UUID storage key. */
export function buildDownloadFilename(projectName: string, job: Pick<RenderJobRow, "export_settings" | "created_at">): string {
  const isPreview =
    typeof job.export_settings === "object" && job.export_settings !== null && (job.export_settings as { preview?: boolean }).preview === true;
  const quality = isPreview ? "preview" : "final";
  const date = new Date(job.created_at).toISOString().slice(0, 10);
  return `${projectName}-${quality}-${date}.mp4`;
}
