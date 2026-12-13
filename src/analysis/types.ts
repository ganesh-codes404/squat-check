// Shared types for the analysis pipeline. All coordinates are in source-video pixels.

export type PointSource = 'observed' | 'estimated' | 'derived' | 'proxy';

export interface TrackedPoint {
  x: number;
  y: number;
  /** observed = model was confident in this frame; estimated = low confidence or gap-filled */
  source: PointSource;
}

export type JointName = 'shoulder' | 'hip' | 'knee' | 'ankle' | 'heel' | 'toe' | 'ear';
export const JOINTS: JointName[] = ['shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ear'];

/** MediaPipe landmark indices: [left, right] */
export const LANDMARK_INDEX: Record<JointName, [number, number]> = {
  ear: [7, 8],
  shoulder: [11, 12],
  hip: [23, 24],
  knee: [25, 26],
  ankle: [27, 28],
  heel: [29, 30],
  toe: [31, 32],
};

export interface BarPoint {
  x: number;
  y: number;
  r: number;
  /** detected = circle found in this frame; interpolated = filled across a short gap */
  source: 'detected' | 'interpolated';
  coverage: number;
  /** end of the bar sleeve beyond the plate, when found (shows which way the bar points: the camera angle) */
  hub?: { x: number; y: number } | null;
}

export interface RawFrame {
  t: number;
  /** 33 landmarks × [x, y, z, visibility], normalized 0..1, or null when no person found */
  lm: Float32Array | null;
  bar: { x: number; y: number; r: number; coverage: number; hub?: { x: number; y: number } | null } | null;
}

export interface FrameOut {
  i: number;
  t: number;
  points: Partial<Record<JointName, TrackedPoint>>;
  midfoot: TrackedPoint | null;
  bar: BarPoint | null;
}

export interface Rep {
  index: number; // 1-based
  start: number;
  bottom: number;
  end: number;
  complete: boolean;
  /** the hips were seen going down to the bottom and back up from it (not cut off by the video) */
  bottomConfirmed: boolean;
  depthThighLengths: number;
}

export interface MetricInput {
  name: string;
  source: PointSource | 'detected' | 'interpolated';
}

export interface Metric {
  value: number | null;
  unit: string;
  frame: number | null;
  time: number | null;
  uncertainty: number;
  inputs: MetricInput[];
  note?: string;
  reason?: string; // why value is null
  extra?: Record<string, number | string>;
}

export interface QualityReport {
  fatal: string | null;
  warnings: string[];
  poseCoverage: number;
  barCoverage: number;
  sideViewRatio: number | null;
  floorTiltDeg: number | null;
  side: 'left' | 'right' | null;
  facing: 1 | -1;
  thighPx: number | null;
  footPx: number | null;
  delegate: string;
  analysisFps: number;
}

export interface AnalysisResult {
  video: { name: string; width: number; height: number; duration: number };
  frames: FrameOut[];
  reps: Rep[];
  metrics: Record<number, Record<string, Metric>>; // rep index -> metric name -> metric
  quality: QualityReport;
  timings: Record<string, number>;
}
