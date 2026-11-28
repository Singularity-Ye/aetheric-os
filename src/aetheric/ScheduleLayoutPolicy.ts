export interface ScheduleLayoutInterval {
  id: string;
  startMin: number;
  endMin: number;
}

export interface ScheduleLayoutPlacement {
  colIndex: number;
  colCount: number;
}

export interface AdaptiveScheduleInterval extends ScheduleLayoutInterval {
  widthRatio?: number;
}

export interface AdaptiveSchedulePlacement extends ScheduleLayoutPlacement {
  leftFraction: number;
  widthFraction: number;
  explicitWidthRatio?: number;
}

function clampWidthRatio(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0.25, Math.round(value * 100) / 100));
}

/**
 * Compute calendar column placements for overlapping events on the same day.
 * Events that share an overlapping cluster divide the day column width evenly.
 */
export function computeOverlapColumnLayout(
  intervals: readonly ScheduleLayoutInterval[],
): Map<string, ScheduleLayoutPlacement> {
  const result = new Map<string, ScheduleLayoutPlacement>();
  if (intervals.length === 0) return result;

  const sorted = intervals
    .map(item => ({
      id: item.id,
      startMin: item.startMin,
      endMin: Math.max(item.endMin, item.startMin + 15),
    }))
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin || a.id.localeCompare(b.id));

  let cluster: Array<{ id: string; startMin: number; endMin: number; colIndex: number }> = [];
  let clusterMaxEnd = -1;
  let laneEnds: number[] = [];

  const flushCluster = (): void => {
    if (cluster.length === 0) return;
    const colCount = Math.max(1, laneEnds.length);
    for (const item of cluster) {
      result.set(item.id, { colIndex: item.colIndex, colCount });
    }
    cluster = [];
    laneEnds = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    if (cluster.length > 0 && item.startMin >= clusterMaxEnd) {
      flushCluster();
    }

    let assignedLane = -1;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (laneEnds[i] <= item.startMin) {
        assignedLane = i;
        laneEnds[i] = item.endMin;
        break;
      }
    }
    if (assignedLane === -1) {
      assignedLane = laneEnds.length;
      laneEnds.push(item.endMin);
    }

    cluster.push({ ...item, colIndex: assignedLane });
    clusterMaxEnd = Math.max(clusterMaxEnd, item.endMin);
  }

  flushCluster();
  return result;
}

/**
 * Compute adaptive fractional placements for day/week timeline cards.
 * - Overlapping clusters support weighted widths when any card specifies `widthRatio`
 *   (used by both Agent auto-layout and manual horizontal resize), and expand cards
 *   into unused adjacent right-hand lanes when no hard `widthRatio` constraint blocks them.
 * - Isolated cards (`colCount === 1`) honor explicit `widthRatio` when `allowSingleShrink` is enabled
 *   (e.g. Focused Day View), leaving free room to insert parallel cards.
 */
export function computeAdaptiveScheduleLayout(
  intervals: readonly AdaptiveScheduleInterval[],
  options: { allowSingleShrink?: boolean } = {},
): Map<string, AdaptiveSchedulePlacement> {
  const result = new Map<string, AdaptiveSchedulePlacement>();
  if (intervals.length === 0) return result;
  const allowSingleShrink = Boolean(options.allowSingleShrink);

  const sorted = intervals
    .map(item => ({
      id: item.id,
      startMin: item.startMin,
      endMin: Math.max(item.endMin, item.startMin + 15),
      widthRatio: clampWidthRatio(item.widthRatio),
    }))
    .sort((a, b) =>
      a.startMin - b.startMin
      || (b.widthRatio ?? 0) - (a.widthRatio ?? 0)
      || a.endMin - b.endMin
      || a.id.localeCompare(b.id),
    );

  let cluster: Array<{
    id: string;
    startMin: number;
    endMin: number;
    widthRatio?: number;
    colIndex: number;
  }> = [];
  let clusterMaxEnd = -1;
  let laneEnds: number[] = [];

  const flushCluster = (): void => {
    if (cluster.length === 0) return;
    const colCount = Math.max(1, laneEnds.length);

    if (colCount === 1) {
      for (const item of cluster) {
        const w = allowSingleShrink && item.widthRatio !== undefined ? item.widthRatio : 1;
        result.set(item.id, {
          colIndex: 0,
          colCount: 1,
          leftFraction: 0,
          widthFraction: w,
          explicitWidthRatio: item.widthRatio,
        });
      }
    } else {
      const hasExplicitWeights = cluster.some(item => item.widthRatio !== undefined && item.widthRatio < 1);
      const rawWeights = Array.from({ length: colCount }, (_, col) => {
        if (!hasExplicitWeights) return 1;
        const explicitInLane = cluster
          .filter(item => item.colIndex === col && item.widthRatio !== undefined)
          .map(item => item.widthRatio as number);
        return explicitInLane.length > 0 ? Math.max(...explicitInLane) : 1 / colCount;
      });
      const totalWeight = rawWeights.reduce((sum, w) => sum + w, 0) || colCount;
      const laneWidths = rawWeights.map(w => w / totalWeight);
      const laneLefts: number[] = [];
      let cursor = 0;
      for (const w of laneWidths) {
        laneLefts.push(cursor);
        cursor += w;
      }

      for (const item of cluster) {
        let spanWidth = laneWidths[item.colIndex];
        // Expand into contiguous empty right-hand lanes unless this item intentionally pinned a narrow width
        if (item.widthRatio === undefined) {
          for (let nextCol = item.colIndex + 1; nextCol < colCount; nextCol += 1) {
            const blocked = cluster.some(
              other => other.colIndex === nextCol && other.startMin < item.endMin && other.endMin > item.startMin,
            );
            if (blocked) break;
            spanWidth += laneWidths[nextCol];
          }
        }
        result.set(item.id, {
          colIndex: item.colIndex,
          colCount,
          leftFraction: laneLefts[item.colIndex],
          widthFraction: spanWidth,
          explicitWidthRatio: item.widthRatio,
        });
      }
    }

    cluster = [];
    laneEnds = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    if (cluster.length > 0 && item.startMin >= clusterMaxEnd) {
      flushCluster();
    }

    let assignedLane = -1;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (laneEnds[i] <= item.startMin) {
        assignedLane = i;
        laneEnds[i] = item.endMin;
        break;
      }
    }
    if (assignedLane === -1) {
      assignedLane = laneEnds.length;
      laneEnds.push(item.endMin);
    }

    cluster.push({ ...item, colIndex: assignedLane });
    clusterMaxEnd = Math.max(clusterMaxEnd, item.endMin);
  }

  flushCluster();
  return result;
}
