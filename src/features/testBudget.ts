// A bounded, per-Node-process budget. Admission uses the server-verified user ID.
export function createTestBudget({
  maxRuns = 10,
  windowMs = 60000,
  maxConcurrent = 6,
  maxUsers = 12000,
} = {}) {
  const windows = new Map<string, { start: number; count: number }>();
  const running = new Set<string>();
  return function reserve(owner: string, now = Date.now()) {
    if (running.has(owner))
      return { error: "Your previous test is still running. Wait for the results." } as const;
    if (running.size >= maxConcurrent)
      return { error: "The tester is busy. Try again in a moment." } as const;
    // Windows retain insertion order and expire without an interval or a full scan.
    for (const [id, group] of windows) {
      if (now - group.start < windowMs) break;
      windows.delete(id);
    }
    const current = windows.get(owner);
    if (!current && windows.size >= maxUsers)
      return { error: "The tester is busy. Try again shortly." } as const;
    if (current && current.count >= maxRuns)
      return { error: "Test limit reached. Try again in one minute." } as const;
    if (current) current.count++;
    else windows.set(owner, { start: now, count: 1 });
    running.add(owner);
    let finished = false;
    return {
      release() {
        if (!finished) running.delete(owner);
        finished = true;
      },
    } as const;
  };
}
