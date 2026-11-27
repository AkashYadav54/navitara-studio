type TimedScene = { id: string; duration: number };

export function planShortVariants<T extends TimedScene>(scenes: T[]) {
  const variants: { label: string; scenes: T[]; duration: number }[] = [];
  const used = new Set<string>();
  for (const limit of [15, 30, 60]) {
    let best: { key: string; start: number; end: number; duration: number } | undefined;
    for (let start = 0; start < scenes.length; start++) {
      let duration = 0;
      for (let end = start; end < scenes.length && end < start + 40; end++) {
        duration += scenes[end].duration;
        if (duration > limit) break;
        const key = start + ':' + end;
        if (!used.has(key) && (!best || duration > best.duration)) best = { key, start, end, duration };
      }
    }
    if (best) {
      used.add(best.key);
      variants.push({ label: limit + 's', scenes: scenes.slice(best.start, best.end + 1), duration: best.duration });
    }
  }
  return variants;
}
