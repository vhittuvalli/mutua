/** Round tick values from 0 to at least `max`, in about `count` steps. */
export function ticksTo(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}

/** Round dates (unix seconds) inside a range: days for short ranges, starts of months for long ones. */
export function timeTicks(from: number, to: number, count = 6): { time: number; label: string }[] {
  const days = (to - from) / 86_400;
  const out: { time: number; label: string }[] = [];
  const add = (d: Date, options: Intl.DateTimeFormatOptions) => {
    const time = d.getTime() / 1000;
    if (time >= from) out.push({ time, label: d.toLocaleDateString("en-US", options) });
  };
  const d = new Date(from * 1000);
  d.setHours(0, 0, 0, 0);
  if (days < 60) {
    const step = Math.max(1, Math.ceil(days / count));
    d.setDate(d.getDate() + 1);
    for (; d.getTime() / 1000 <= to; d.setDate(d.getDate() + step)) add(d, { month: "short", day: "numeric" });
  } else {
    const step = [1, 2, 3, 6, 12].find((m) => days / 30 / m <= count + 0.5) ?? Math.ceil(days / 360 / count) * 12;
    // Steps line up with January, so every new year is labelled.
    d.setDate(1);
    d.setMonth(Math.floor(d.getMonth() / step) * step);
    for (; d.getTime() / 1000 <= to; d.setMonth(d.getMonth() + step)) {
      add(d, d.getMonth() === 0 ? { year: "numeric" } : { month: "short" });
    }
  }
  return out;
}
