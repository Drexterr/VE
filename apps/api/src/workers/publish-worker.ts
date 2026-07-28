import { Worker } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { config } from "../config/index.js";
import { getInstagramConnection } from "../repositories/instagram_connections.js";
import { getPublishJob, markPublishJob } from "../repositories/publish_jobs.js";
import { createInstagramClient, type ContainerStatus } from "../services/publish/instagram-client.js";

// ADR-007's pattern: independent process, horizontally scalable against the `publish` queue.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
connection.on("error", (err) => console.error("[redis:publish-worker]", err.message));

const POLL_INTERVAL_MS = 3000;
// SRD §9: container processing is typically fast for a short Reel, but this is a real external
// dependency with no documented upper bound — cap the poll loop so a stuck container fails
// explicitly instead of holding a worker slot forever.
const MAX_POLLS = 60;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const worker = new Worker(
  "publish",
  async (job) => {
    const { publish_job_id } = job.data as { publish_job_id: string };
    const publishJob = await getPublishJob(publish_job_id);
    if (!publishJob) throw new Error(`publish job not found: ${publish_job_id}`);
    if (!publishJob.ig_container_id) throw new Error(`publish job ${publish_job_id} has no container id`);

    const connection = await getInstagramConnection(publishJob.user_id);
    if (!connection) throw new Error(`no instagram connection for user ${publishJob.user_id}`);

    const client = createInstagramClient();

    try {
      await markPublishJob(publish_job_id, { status: "processing" });

      let status: ContainerStatus = "IN_PROGRESS";
      for (let i = 0; i < MAX_POLLS && status === "IN_PROGRESS"; i++) {
        if (i > 0) await sleep(POLL_INTERVAL_MS);
        status = await client.getContainerStatus(publishJob.ig_container_id, connection.access_token);
      }

      if (status === "ERROR") throw new Error("Instagram reported the container failed processing");
      if (status === "IN_PROGRESS") throw new Error(`container still processing after ${MAX_POLLS} polls — giving up`);

      const { igMediaId } = await client.publishContainer({
        igBusinessAccountId: connection.ig_business_account_id,
        containerId: publishJob.ig_container_id,
        pageAccessToken: connection.access_token,
      });

      await markPublishJob(publish_job_id, { status: "published", ig_media_id: igMediaId });
      console.log(`[publish-worker] ${publish_job_id} published as ${igMediaId}`);
    } catch (err) {
      await markPublishJob(publish_job_id, { status: "failed", error_msg: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },
  { connection },
);

worker.on("failed", (job, err) => {
  console.error(`publish job ${job?.id} failed:`, err);
});

console.log("publish worker started");
