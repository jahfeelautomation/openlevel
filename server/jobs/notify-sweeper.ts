/** Runs the timed alert jobs now and then every minute. Each run waits for the last one to finish. */
export function startNotifySweeper(jobs: (() => Promise<void>)[], intervalMs = 60_000): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const sweep = async () => {
    for (const job of jobs) {
      try {
        await job()
      } catch (err) {
        console.error('A timed alert job failed; trying again on the next run:', err)
      }
    }
    if (!stopped) timer = setTimeout(sweep, intervalMs)
  }
  void sweep()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
