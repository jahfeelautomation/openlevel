import { type WorkflowRunnerDeps, resumeDueRuns } from './workflow-runner'

/**
 * Keep continuing due runs (see resumeDueRuns) until the returned function is
 * called. Starts right away, so runs that came due while the server was down
 * continue on restart. Each sweep is scheduled after the last one ends, so a slow
 * one never overlaps the next. A failed sweep is logged and tried again.
 */
export function startWorkflowSweeper(deps: WorkflowRunnerDeps, intervalMs = 5000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const sweep = async () => {
    try {
      await resumeDueRuns(deps)
    } catch (err) {
      console.error('workflow sweep failed', err)
    }
    if (!stopped) timer = setTimeout(() => void sweep(), intervalMs)
  }
  void sweep()

  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
