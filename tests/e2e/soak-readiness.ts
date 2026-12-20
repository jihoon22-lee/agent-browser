// Measure each round trip from the driver. The renderer may finish layout while
// the browser process is still unable to deliver a reply.
export async function waitForResponsiveFrames(
  nextFrame: () => Promise<void>,
  now = () => performance.now(),
) {
  const limit = 180_000;
  const start = now();
  let previous = start, quietSince = start, longest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Error("Browser did not become responsive within 180 seconds");
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout), limit);
  });
  try {
    for (;;) {
      await Promise.race([nextFrame(), deadline]);
      const end = now();
      if (end - start >= limit) throw timeout;
      const duration = end - previous;
      longest = Math.max(longest, duration);
      if (duration > 100) quietSince = end;
      if (end - quietSince >= 500) {
        return { elapsedMs: Math.round(end - start), longestFrameMs: Math.round(longest) };
      }
      previous = end;
    }
  } finally {
    clearTimeout(timer);
  }
}
