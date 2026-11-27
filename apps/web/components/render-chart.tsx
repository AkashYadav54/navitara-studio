'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function RenderChart({ days, label = 'Completed renders' }: { days: { day: string; count: number }[]; label?: string }) {
  return <div className="render-chart min-w-0" aria-label={label + ' per day'}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={days} accessibilityLayer margin={{ top: 8, right: 10, bottom: 4, left: -22 }}>
        <CartesianGrid vertical={false} stroke="var(--line)" />
        <XAxis dataKey="day" tickFormatter={(day: string) => String(Number(day.slice(-2)))} tick={{ fill: 'var(--muted)' }} tickLine={false} />
        <YAxis allowDecimals={false} tick={{ fill: 'var(--muted)' }} tickLine={false} axisLine={false} />
        <Tooltip cursor={{ fill: 'var(--line)', opacity: 0.4 }} contentStyle={{ background: 'var(--panel)', border: '1px solid var(--line)' }} formatter={(count: number) => [count, label]} />
        <Bar dataKey="count" fill="var(--accent)" radius={[5, 5, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
