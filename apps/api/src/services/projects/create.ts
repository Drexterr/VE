import type { EDL } from "@reels/edl-schema";
import { commitEDLVersion } from "../../repositories/edl.js";
import { createProject, type ProjectRow } from "../../repositories/projects.js";

// A project's timeline needs a video and caption track to exist before any add_clip_to_timeline
// / add_text_overlay operation can target one (see @reels/edl-schema's applyOperation, which
// throws InvalidOperationError on an unknown track_id). Establishing that starting layout is a
// one-time initialization, not an editing decision — it doesn't go through performOperation's
// tool-call validation like every subsequent change does (ADR-001/010).
export const DEFAULT_VIDEO_TRACK_ID = "video-1";
export const DEFAULT_CAPTION_TRACK_ID = "caption-1";

export async function createProjectWithDefaultTimeline(userId: string, name: string): Promise<ProjectRow> {
  const project = await createProject(userId, name);

  const edl: EDL = {
    version: 0,
    tracks: [
      { id: DEFAULT_VIDEO_TRACK_ID, kind: "video", clips: [] },
      { id: DEFAULT_CAPTION_TRACK_ID, kind: "caption", clips: [] },
    ],
    export: { aspect_ratio: "9:16" },
  };

  const version = await commitEDLVersion({ projectId: project.id, edl, actor: "user", tool: "init_project", args: {} });
  return { ...project, current_edl_version_id: version.id };
}
