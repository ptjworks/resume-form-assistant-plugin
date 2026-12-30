// Matrix contract only. The caller rechecks current PR, authorization, default
// workflow bytes, attempts, evidence and supersession before requesting a retry.
const macName = "build (macos-15, macos-arm64, aarch64-apple-darwin)";
const windowsName = "build (windows-latest, windows-x64, x86_64-pc-windows-msvc)";

const positive = value => Number.isSafeInteger(value) && value > 0;
const labelled = (job, label) =>
  Array.isArray(job?.labels) && job.labels.length === 1 && job.labels[0] === label;

function completedWindows(job) {
  // Hosted runner group_id is sometimes 0 or null even after successful execution.
  return labelled(job, "windows-latest") && job.conclusion === "success" &&
    positive(job.runner_id) && typeof job.runner_name === "string" && job.runner_name.trim() !== "" &&
    Array.isArray(job.steps) && job.steps.length > 0 &&
    job.steps.every(step => step?.status === "completed" && step.conclusion === "success");
}

export async function eligibleMetrics({ run, jobs, attempt, workflowIdentical }) {
  if (workflowIdentical !== true || run?.name !== "Metrics Acceptance Packages" ||
      run.path !== ".github/workflows/metrics-acceptance.yml" || run.event !== "pull_request" ||
      run.status !== "completed" || run.conclusion !== "failure" ||
      ![1, 2].includes(run.run_attempt) || !positive(attempt) || attempt > run.run_attempt ||
      !Array.isArray(jobs) || jobs.length !== 2 ||
      jobs.some(job => !positive(job?.id) || job.status !== "completed" ||
        job.run_id !== run.id || job.head_sha !== run.head_sha)) return false;

  const mac = jobs.find(job => job.name === macName);
  const win = jobs.find(job => job.name === windowsName);
  if (!mac || !win || mac.id === win.id || mac.run_attempt !== attempt ||
      !positive(win.run_attempt) || win.run_attempt > attempt || !completedWindows(win)) return false;
  if (!labelled(mac, "macos-15") || mac.conclusion !== "cancelled" ||
      !Array.isArray(mac.steps) || mac.steps.length !== 0 ||
      mac.runner_id !== 0 || mac.runner_name !== "" ||
      mac.runner_group_id !== 0 || mac.runner_group_name !== "") return false;

  // The pinned matrix has no needs edge. A skipped sibling is not proof of a
  // Windows pass. Never nominate a prior Mac ID or any release/upload job.
  return { mac, other: [win] };
}
