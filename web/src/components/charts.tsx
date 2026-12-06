"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { MemberRefund, Snapshot } from "@/lib/bots/engine";
import { date, pct, usd } from "@/lib/format";
import { ticksTo, timeTicks } from "@/lib/scale";

const HEIGHT = 260;
const PAD = { top: 16, right: 12, bottom: 28, left: 52 };
const axisText = "fill-muted text-[13px] tabular-nums";
const dollars = (units: bigint) => Number(units) / 1e6;

/** Draws at the box's real width, so text keeps its size on every screen. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

type Dot = { x: number; y: number; tip: ReactNode; said: string };

/**
 * The frame both charts share: a y axis from zero, and a tooltip that follows the nearest data
 * point, by pointer or with the arrow keys.
 */
function Plot({
  label,
  width,
  yTicks,
  yFormat,
  xTicks,
  dots,
  crosshair = false,
  children,
}: {
  label: string;
  width: number;
  yTicks: { y: number; value: number }[];
  yFormat: (v: number) => string;
  xTicks: { x: number; label: string }[];
  dots: Dot[];
  crosshair?: boolean;
  children: ReactNode;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const active = index === null ? undefined : dots[Math.min(index, dots.length - 1)];
  const bottom = HEIGHT - PAD.bottom;

  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const [px, py] = [e.clientX - box.left, e.clientY - box.top];
    const distance = (d: Dot) => (crosshair ? Math.abs(d.x - px) : Math.hypot(d.x - px, d.y - py));
    let best = 0;
    dots.forEach((d, i) => {
      if (distance(d) < distance(dots[best])) best = i;
    });
    setIndex(best);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setIndex(Math.max(0, Math.min(dots.length - 1, (index ?? dots.length - 1) + step)));
  };

  return (
    <>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={label}
        tabIndex={0}
        className="block touch-pan-y rounded-lg"
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={() => setIndex(null)}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && setIndex(dots.length - 1)}
        onBlur={() => setIndex(null)}
        onKeyDown={onKey}
      >
        {yTicks.map(({ y, value }) => (
          <g key={value}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y} y2={y} className="stroke-line" />
            <text x={PAD.left - 8} y={y} dy="0.32em" textAnchor="end" className={axisText}>
              {yFormat(value)}
            </text>
          </g>
        ))}
        {xTicks.map(({ x, label: text }) => (
          <text key={x} x={x} y={HEIGHT - 6} textAnchor="middle" className={axisText}>
            {text}
          </text>
        ))}
        {crosshair && active && <line x1={active.x} x2={active.x} y1={PAD.top} y2={bottom} className="stroke-control" />}
        {children}
        {active && <circle cx={active.x} cy={active.y} r={6} className="fill-ink stroke-card" strokeWidth={2} />}
      </svg>
      <span className="sr-only" aria-live="polite">
        {active?.said}
      </span>
      {active && (
        <div
          className="pointer-events-none absolute z-10 w-max max-w-60 rounded-lg border border-line bg-card px-3 py-2 text-sm shadow-lg"
          style={{
            top: active.y - 12,
            transform: "translateY(-100%)",
            ...(active.x < width / 2 ? { left: Math.max(0, active.x - 20) } : { right: Math.max(0, width - active.x - 20) }),
          }}
        >
          {active.tip}
        </div>
      )}
    </>
  );
}

function ChartTable({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="w-fit font-medium text-muted hover:text-ink">Show as a table</summary>
      <div className="mt-2 max-h-64 overflow-auto">
        <table className="w-full tabular-nums">
          <thead className="sticky top-0 bg-card text-left text-muted">
            <tr>
              {head.map((h, i) => (
                <th key={h} className={`py-1.5 font-medium ${i > 0 ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className="border-t border-line">
                {row.map((cell, i) => (
                  <td key={i} className={`py-1.5 ${i > 0 ? "text-right" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The pool's balance over time. It moves in steps: money only comes and goes in transactions. */
export function BalanceChart({ points }: { points: Snapshot[] }) {
  const [ref, width] = useWidth();
  const [from, to] = [points[0].time, points[points.length - 1].time];
  const values = ticksTo(Math.max(...points.map((p) => dollars(p.balance))));
  const bottom = HEIGHT - PAD.bottom;
  const x = (t: number) => PAD.left + ((t - from) / Math.max(1, to - from)) * (width - PAD.left - PAD.right);
  const y = (v: number) => bottom - (v / values[values.length - 1]) * (bottom - PAD.top);

  const line = points
    .map((p, i) => {
      const [px, py] = [x(p.time), y(dollars(p.balance))];
      return i === 0 ? `M${px},${py}` : `H${px}V${py}`;
    })
    .join("");
  return (
    <>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <Plot
            label={`Pool balance from ${date(from)} to ${date(to)}. Use the arrow keys to read values.`}
            width={width}
            crosshair
            yTicks={values.map((value) => ({ value, y: y(value) }))}
            yFormat={(v) => (values[values.length - 1] < 10_000 ? `$${v.toLocaleString("en-US")}` : `$${v / 1000}K`)}
            xTicks={timeTicks(from, to, width < 520 ? 4 : 7)
              .map((t) => ({ x: x(t.time), label: t.label }))
              .filter((t) => t.x > PAD.left + 16 && t.x < width - 24)}
            dots={points.map((p) => ({
              x: x(p.time),
              y: y(dollars(p.balance)),
              said: `${date(p.time)}: ${usd(p.balance)}`,
              tip: (
                <>
                  <strong className="block text-base">{usd(p.balance)}</strong>
                  <span className="text-muted">{date(p.time)}</span>
                </>
              ),
            }))}
          >
            <path d={`${line}V${bottom}H${x(from)}Z`} className="fill-chart" opacity={0.1} />
            <path d={line} fill="none" className="stroke-chart" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          </Plot>
        )}
      </div>
      <ChartTable head={["Date", "Pool balance"]} rows={[...points].reverse().map((p) => [date(p.time), usd(p.balance)])} />
    </>
  );
}

/** Share of their premiums each member got back, against their safety score. */
export function RefundChart({ members }: { members: MemberRefund[] }) {
  const [ref, width] = useWidth();
  const back = (m: MemberRefund) => (Number(m.refund) / Number(m.premiums)) * 100;
  const sorted = [...members].sort((a, b) => a.score - b.score);

  // Members with the same score get the same share back, so they share a dot.
  const groups = new Map<number, MemberRefund[]>();
  for (const m of sorted) groups.set(m.score, [...(groups.get(m.score) ?? []), m]);

  const values = ticksTo(Math.max(...members.map(back)));
  const lowest = Math.min(90, Math.floor(sorted[0].score / 1000) * 10);
  const bottom = HEIGHT - PAD.bottom;
  const x = (score: number) => PAD.left + 12 + ((score / 100 - lowest) / (100 - lowest)) * (width - PAD.left - PAD.right - 36);
  const y = (v: number) => bottom - (v / values[values.length - 1]) * (bottom - PAD.top);
  const step = 100 - lowest > 50 ? 20 : 10;

  const dots = [...groups].map(([score, who]) => {
    const you = who.some((m) => m.name === "You");
    const others = who.filter((m) => m.name !== "You").map((m) => m.name);
    const names = you ? ["You", ...others] : others;
    const title = names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} others` : names.join(", ");
    const share = `${back(who[0]).toFixed(1)}%`;
    return {
      you,
      x: x(score),
      y: y(back(who[0])),
      said: `${title}: safety score ${pct(score)}, ${share} of premiums back`,
      tip: (
        <>
          <strong className="block text-base">{share} back</strong>
          {who.length === 1 && (
            <span className="block">
              {usd(who[0].refund)} of {usd(who[0].premiums)} paid
            </span>
          )}
          <span className="block text-muted">
            {title}, safety score {pct(score)}
          </span>
        </>
      ),
    };
  });

  return (
    <>
      <div className="mb-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm text-muted">
        <span>Share of premiums refunded</span>
        {dots.some((d) => d.you) && (
          <span className="flex gap-4">
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-chart-you" /> You
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-chart" /> Other members
            </span>
          </span>
        )}
      </div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <Plot
            label="Share of premiums refunded against safety score, one dot per score. Use the arrow keys to read values."
            width={width}
            yTicks={values.map((value) => ({ value, y: y(value) }))}
            yFormat={(v) => `${v}%`}
            xTicks={Array.from({ length: Math.floor((100 - lowest) / step) + 1 }, (_, i) => 100 - i * step).map((s) => ({
              x: x(s * 100),
              label: `${s}%`,
            }))}
            dots={dots}
          >
            {[...dots]
              .sort((a, b) => Number(a.you) - Number(b.you))
              .map((d) => (
                <circle
                  key={d.x}
                  cx={d.x}
                  cy={d.y}
                  r={d.you ? 7 : 5}
                  className={`stroke-card ${d.you ? "fill-chart-you" : "fill-chart"}`}
                  strokeWidth={2}
                />
              ))}
          </Plot>
        )}
      </div>
      <p className="text-center text-sm text-muted">Safety score</p>
      <ChartTable
        head={["Member", "Score", "Paid in", "Refund"]}
        rows={[...sorted].reverse().map((m) => [m.name, pct(m.score), usd(m.premiums), usd(m.refund)])}
      />
    </>
  );
}
