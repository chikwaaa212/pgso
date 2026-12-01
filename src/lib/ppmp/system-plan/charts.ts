"use client";

/**
 * Canvas charts for the PPMP workbook "Visual Summary" sheet.
 *
 * ExcelJS cannot write native Excel charts, so we draw a few clean, print-safe
 * PNG charts in the browser and embed them in the workbook. Everything is
 * derived from the same `SystemPlanResult` as the tables, so the pictures and
 * the numbers can never disagree.
 */

import type { SystemPlanItem, SystemPlanResult } from "./types";

export interface PlanChart {
  key: string;
  title: string;
  base64: string;
  width: number;
  height: number;
}

const WIDTH = 760;
const HEIGHT = 420;
const SCALE = 2;

const COLOR = {
  navy: "#1E3A5F",
  navyMid: "#2E5077",
  navySoft: "#E8EEF6",
  teal: "#0F766E",
  tealSoft: "#CCFBF1",
  blue: "#1D4ED8",
  blueSoft: "#DBEAFE",
  green: "#15803D",
  greenSoft: "#DCFCE7",
  amber: "#B45309",
  amberSoft: "#FEF3C7",
  red: "#B91C1C",
  redSoft: "#FEE2E2",
  slate: "#64748B",
  slateSoft: "#F1F5F9",
  ink: "#0F172A",
  white: "#FFFFFF",
  grid: "#E2E8F0",
  border: "#D8E0EA",
};

const QUADRANT_COLOR: Record<string, { fill: string; strong: string; soft: string }> = {
  Strategic: { fill: COLOR.redSoft, strong: COLOR.red, soft: "#FECACA" },
  Leverage: { fill: COLOR.blueSoft, strong: COLOR.blue, soft: "#BFDBFE" },
  Bottleneck: { fill: COLOR.amberSoft, strong: COLOR.amber, soft: "#FDE68A" },
  Routine: { fill: COLOR.slateSoft, strong: COLOR.slate, soft: "#E2E8F0" },
};

const CLASS_COLOR: Record<string, string> = {
  A: COLOR.green,
  B: COLOR.amber,
  C: COLOR.slate,
};

function moneyShort(cents: number): string {
  const pesos = Math.max(0, cents) / 100;
  if (pesos >= 1_000_000_000) return `₱${(pesos / 1_000_000_000).toFixed(1)}B`;
  if (pesos >= 1_000_000) return `₱${(pesos / 1_000_000).toFixed(1)}M`;
  if (pesos >= 1_000) return `₱${(pesos / 1_000).toFixed(1)}K`;
  return `₱${pesos.toFixed(0)}`;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1) {
    trimmed = trimmed.slice(0, -1);
    if (ctx.measureText(`${trimmed}…`).width <= maxWidth) return `${trimmed}…`;
  }
  return "…";
}

function beginChart(title: string, subtitle: string) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = COLOR.white;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = COLOR.navy;
  ctx.fillRect(0, 0, WIDTH, 6);
  ctx.strokeStyle = COLOR.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, WIDTH - 1, HEIGHT - 1);

  ctx.textBaseline = "top";
  ctx.fillStyle = COLOR.ink;
  ctx.font = "bold 19px Arial, Helvetica, sans-serif";
  ctx.fillText(title, 26, 22);
  ctx.fillStyle = COLOR.slate;
  ctx.font = "11px Arial, Helvetica, sans-serif";
  ctx.fillText(subtitle, 26, 49);

  ctx.strokeStyle = COLOR.navySoft;
  ctx.beginPath();
  ctx.moveTo(26, 72);
  ctx.lineTo(WIDTH - 26, 72);
  ctx.stroke();

  return { canvas, ctx };
}

function finishChart(canvas: HTMLCanvasElement): string {
  const dataUrl = canvas.toDataURL("image/png");
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

/* ------------------------------------------------------------------ */
/* Chart builders                                                      */
/* ------------------------------------------------------------------ */

function budgetByClass(result: SystemPlanResult): string | null {
  const chart = beginChart(
    "Planned budget by expense class",
    `FY ${result.options.targetYear} · ${result.officeLabel} · total ${moneyShort(
      result.totals.budgetCents
    )}`
  );
  if (!chart) return null;
  const { ctx } = chart;

  const entries: Array<[string, number, number]> = [
    ["Supplies", result.totals.byClass.supply.budgetCents, result.totals.byClass.supply.items],
    [
      "Semi-Expendable Property",
      result.totals.byClass.semi_expendable.budgetCents,
      result.totals.byClass.semi_expendable.items,
    ],
    [
      "Property, Plant & Equipment",
      result.totals.byClass.ppe.budgetCents,
      result.totals.byClass.ppe.items,
    ],
  ];
  const total = Math.max(1, entries.reduce((sum, [, value]) => sum + value, 0));
  const max = Math.max(1, ...entries.map(([, value]) => value));
  const colors = [COLOR.teal, COLOR.blue, COLOR.amber];

  const labelX = 26;
  const barX = 250;
  const barMax = WIDTH - barX - 150;
  const startY = 104;
  const rowHeight = 78;

  entries.forEach(([label, value, lines], index) => {
    const y = startY + index * rowHeight;
    const share = value / total;
    const barWidth = Math.max(2, (value / max) * barMax);
    const color = colors[index];

    ctx.textBaseline = "middle";
    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 12.5px Arial, Helvetica, sans-serif";
    ctx.fillText(fitText(ctx, label, 200), labelX, y + 4);
    ctx.fillStyle = COLOR.slate;
    ctx.font = "10px Arial, Helvetica, sans-serif";
    ctx.fillText(`${lines} plan line${lines === 1 ? "" : "s"}`, labelX, y + 24);

    ctx.fillStyle = COLOR.slateSoft;
    roundedRect(ctx, barX, y - 6, barMax, 26, 6);
    ctx.fill();

    ctx.fillStyle = color;
    roundedRect(ctx, barX, y - 6, barWidth, 26, 6);
    ctx.fill();

    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 12px Arial, Helvetica, sans-serif";
    ctx.fillText(moneyShort(value), barX + barMax + 12, y + 7);

    ctx.fillStyle = COLOR.slate;
    ctx.font = "10px Arial, Helvetica, sans-serif";
    ctx.fillText(percent(share), barX + barMax + 12, y + 26);
  });

  ctx.strokeStyle = COLOR.grid;
  ctx.beginPath();
  ctx.moveTo(26, HEIGHT - 56);
  ctx.lineTo(WIDTH - 26, HEIGHT - 56);
  ctx.stroke();

  ctx.textBaseline = "middle";
  ctx.fillStyle = COLOR.navy;
  ctx.font = "bold 11px Arial, Helvetica, sans-serif";
  ctx.fillText(`Total planned budget: ${moneyShort(total)}`, 26, HEIGHT - 34);
  ctx.fillStyle = COLOR.slate;
  ctx.font = "10px Arial, Helvetica, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(
    "Bars share one scale · longer bar = larger share of the budget",
    WIDTH - 26,
    HEIGHT - 34
  );
  ctx.textAlign = "left";

  return finishChart(chart.canvas);
}

function quarterAmount(item: SystemPlanItem, index: number): number {
  if (!item.totalCents || item.qtyBase <= 0) return 0;
  return Math.round((item.totalCents * (item.quarters[index] ?? 0)) / item.qtyBase);
}

function quarterlySchedule(result: SystemPlanResult): string | null {
  const quarterValue = [0, 0, 0, 0];
  const quarterQty = [0, 0, 0, 0];
  for (const item of result.items) {
    for (let q = 0; q < 4; q++) {
      quarterValue[q] += quarterAmount(item, q);
      quarterQty[q] += item.quarters[q] ?? 0;
    }
  }
  const total = Math.max(1, quarterValue.reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...quarterValue);

  const chart = beginChart(
    "Quarterly procurement schedule",
    `Planned amount per quarter · total ${moneyShort(total)}`
  );
  if (!chart) return null;
  const { ctx } = chart;

  const plotX = 76;
  const plotTop = 100;
  const plotBottom = HEIGHT - 66;
  const plotWidth = WIDTH - plotX - 42;
  const plotHeight = plotBottom - plotTop;
  const colors = [COLOR.teal, COLOR.blue, COLOR.amber, COLOR.navy];

  ctx.textBaseline = "middle";
  for (let step = 0; step <= 4; step++) {
    const y = plotBottom - (step / 4) * plotHeight;
    ctx.strokeStyle = step === 0 ? COLOR.slate : COLOR.grid;
    ctx.lineWidth = step === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(plotX + plotWidth, y);
    ctx.stroke();
    ctx.fillStyle = COLOR.slate;
    ctx.font = "9.5px Arial, Helvetica, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(moneyShort((max / 4) * step), plotX - 10, y);
  }
  ctx.textAlign = "left";

  const slot = plotWidth / 4;
  const barWidth = slot * 0.46;
  quarterValue.forEach((value, index) => {
    const height = Math.max(2, (value / max) * plotHeight);
    const x = plotX + slot * index + (slot - barWidth) / 2;
    const y = plotBottom - height;

    ctx.fillStyle = colors[index];
    roundedRect(ctx, x, y, barWidth, height, 7);
    ctx.fill();

    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 11.5px Arial, Helvetica, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(moneyShort(value), x + barWidth / 2, y - 12);

    ctx.fillStyle = COLOR.slate;
    ctx.font = "10px Arial, Helvetica, sans-serif";
    ctx.fillText(
      `${quarterQty[index].toLocaleString("en-PH", { maximumFractionDigits: 2 })} qty`,
      x + barWidth / 2,
      y - 28
    );

    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 11px Arial, Helvetica, sans-serif";
    ctx.fillText(`Q${index + 1}`, x + barWidth / 2, plotBottom + 18);
    ctx.fillStyle = COLOR.slate;
    ctx.font = "9.5px Arial, Helvetica, sans-serif";
    ctx.fillText(
      percent(value / total),
      x + barWidth / 2,
      plotBottom + 34
    );
    ctx.textAlign = "left";
  });

  return finishChart(chart.canvas);
}

function paretoChart(result: SystemPlanResult): string | null {
  const entries = [...result.analysis.paretoItems]
    .sort((a, b) => b.spendCents - a.spendCents)
    .slice(0, 10);
  const total = result.analysis.paretoItems.reduce((sum, entry) => sum + entry.spendCents, 0);
  const topShare =
    total > 0
      ? entries.reduce((sum, entry) => sum + entry.spendCents, 0) / total
      : 0;

  const chart = beginChart(
    "Pareto — the few items that drive spend",
    entries.length
      ? `Top ${entries.length} item(s) carry ${percent(topShare)} of planned spend`
      : "No priced plan lines yet"
  );
  if (!chart) return null;
  const { ctx } = chart;

  if (entries.length === 0) {
    ctx.textBaseline = "middle";
    ctx.fillStyle = COLOR.slate;
    ctx.font = "12px Arial, Helvetica, sans-serif";
    ctx.fillText("Enter unit costs to rank the plan by spend.", 26, HEIGHT / 2);
    return finishChart(chart.canvas);
  }

  const max = Math.max(1, ...entries.map((entry) => entry.spendCents));
  const labelX = 26;
  const chipSize = 17;
  const barX = 270;
  const barMax = WIDTH - barX - 132;
  const top = 92;
  const bottom = HEIGHT - 30;
  const rowHeight = Math.min(27, (bottom - top) / entries.length);
  const barHeight = Math.max(9, rowHeight - 9);

  entries.forEach((entry, index) => {
    const y = top + index * rowHeight + rowHeight / 2;
    const barWidth = Math.max(2, (entry.spendCents / max) * barMax);
    const color = CLASS_COLOR[entry.class] ?? COLOR.slate;

    ctx.fillStyle = color;
    roundedRect(ctx, labelX, y - chipSize / 2, chipSize, chipSize, 4);
    ctx.fill();
    ctx.fillStyle = COLOR.white;
    ctx.font = "bold 10px Arial, Helvetica, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(entry.class, labelX + chipSize / 2, y + 0.5);

    ctx.textAlign = "left";
    ctx.fillStyle = COLOR.ink;
    ctx.font = "10.5px Arial, Helvetica, sans-serif";
    ctx.fillText(
      fitText(ctx, entry.name, barX - labelX - chipSize - 16),
      labelX + chipSize + 8,
      y
    );

    ctx.fillStyle = COLOR.slateSoft;
    roundedRect(ctx, barX, y - barHeight / 2, barMax, barHeight, 4);
    ctx.fill();
    ctx.fillStyle = color;
    roundedRect(ctx, barX, y - barHeight / 2, barWidth, barHeight, 4);
    ctx.fill();

    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 10px Arial, Helvetica, sans-serif";
    ctx.fillText(moneyShort(entry.spendCents), barX + barMax + 9, y);
  });

  return finishChart(chart.canvas);
}

function kraljicPortfolio(result: SystemPlanResult): string | null {
  const chart = beginChart(
    "Kraljic portfolio — where the spend sits",
    "High spend → right · high supply risk → top · colour shows the buying strategy"
  );
  if (!chart) return null;
  const { ctx } = chart;

  const entries = result.analysis.kraljic;
  const total = Math.max(1, entries.reduce((sum, entry) => sum + entry.spendCents, 0));
  const groups: Record<string, { spend: number; lines: number; categories: number }> = {
    Strategic: { spend: 0, lines: 0, categories: 0 },
    Leverage: { spend: 0, lines: 0, categories: 0 },
    Bottleneck: { spend: 0, lines: 0, categories: 0 },
    Routine: { spend: 0, lines: 0, categories: 0 },
  };
  for (const entry of entries) {
    const group = groups[entry.quadrant];
    group.spend += entry.spendCents;
    group.lines += entry.lines;
    group.categories += 1;
  }

  const matrixX = 84;
  const matrixY = 96;
  const matrixW = WIDTH - matrixX - 34;
  const matrixH = HEIGHT - matrixY - 50;
  const gap = 10;
  const panelW = (matrixW - gap) / 2;
  const panelH = (matrixH - gap) / 2;

  const panels: Array<{
    quadrant: keyof typeof groups;
    x: number;
    y: number;
    guidance: string;
  }> = [
    { quadrant: "Bottleneck", x: matrixX, y: matrixY, guidance: "Secure supply · keep safety stock" },
    {
      quadrant: "Strategic",
      x: matrixX + panelW + gap,
      y: matrixY,
      guidance: "Compete early · qualify suppliers",
    },
    { quadrant: "Routine", x: matrixX, y: matrixY + panelH + gap, guidance: "Simplest mode · normal stock" },
    {
      quadrant: "Leverage",
      x: matrixX + panelW + gap,
      y: matrixY + panelH + gap,
      guidance: "Consolidate volume · negotiate price",
    },
  ];

  ctx.textBaseline = "middle";
  for (const panel of panels) {
    const tone = QUADRANT_COLOR[panel.quadrant];
    const group = groups[panel.quadrant];
    const share = group.spend / total;

    ctx.fillStyle = tone.fill;
    roundedRect(ctx, panel.x, panel.y, panelW, panelH, 8);
    ctx.fill();
    ctx.strokeStyle = tone.soft;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = tone.strong;
    ctx.font = "bold 13px Arial, Helvetica, sans-serif";
    ctx.fillText(panel.quadrant.toUpperCase(), panel.x + 14, panel.y + 22);

    ctx.fillStyle = COLOR.ink;
    ctx.font = "bold 18px Arial, Helvetica, sans-serif";
    ctx.fillText(moneyShort(group.spend), panel.x + 14, panel.y + 52);

    ctx.fillStyle = COLOR.slate;
    ctx.font = "10px Arial, Helvetica, sans-serif";
    ctx.fillText(
      `${percent(share)} of spend · ${group.categories} categor${group.categories === 1 ? "y" : "ies"} · ${group.lines} line${group.lines === 1 ? "" : "s"}`,
      panel.x + 14,
      panel.y + 78
    );

    ctx.fillStyle = tone.strong;
    ctx.font = "9.5px Arial, Helvetica, sans-serif";
    ctx.fillText(fitText(ctx, panel.guidance, panelW - 28), panel.x + 14, panel.y + panelH - 22);
  }

  // Axis hints outside the matrix.
  ctx.save();
  ctx.translate(34, matrixY + matrixH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = COLOR.slate;
  ctx.font = "bold 9px Arial, Helvetica, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("SUPPLY RISK", 0, 0);
  ctx.restore();

  ctx.fillStyle = COLOR.slate;
  ctx.font = "bold 9px Arial, Helvetica, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("PLANNED SPEND", matrixX + matrixW / 2, HEIGHT - 24);
  ctx.textAlign = "left";

  return finishChart(chart.canvas);
}

/** Build every chart for the workbook. Returns an empty list in non-DOM runs. */
export function buildSystemPlanCharts(result: SystemPlanResult): PlanChart[] {
  if (typeof document === "undefined") return [];
  const builders: Array<[string, string, () => string | null]> = [
    ["budget-by-class", "Budget by expense class", () => budgetByClass(result)],
    ["quarterly", "Quarterly schedule", () => quarterlySchedule(result)],
    ["pareto", "Pareto / ABC", () => paretoChart(result)],
    ["kraljic", "Kraljic portfolio", () => kraljicPortfolio(result)],
  ];
  const charts: PlanChart[] = [];
  for (const [key, title, build] of builders) {
    const base64 = build();
    if (base64) {
      charts.push({ key, title, base64, width: WIDTH, height: HEIGHT });
    }
  }
  return charts;
}
