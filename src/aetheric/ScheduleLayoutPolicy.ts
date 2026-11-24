export interface ScheduleLayoutInterval {
  id: string;
  startMin: number;
  endMin: number;
}

export interface ScheduleLayoutPlacement {
  colIndex: number;
  colCount: number;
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
