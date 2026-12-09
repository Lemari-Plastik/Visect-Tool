export const EXIT_CODES = {
  CULPRIT_FOUND: 0,
  RUNTIME_ERROR: 1,
  INVALID_ARGS_OR_DIRTY: 2,
  INCONCLUSIVE_OR_RANGE: 3,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export const GIT_BISECT_EXIT = {
  GOOD: 0,
  BAD: 1,
  SKIP: 125,
} as const;

export type EvaluationMode = 'structural' | 'visual';

export type BisectStatus = 'culprit_found' | 'range_found' | 'inconclusive';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type SkipReason =
  | 'install_failed'
  | 'install_timeout'
  | 'setup_failed'
  | 'setup_timeout'
  | 'server_failed'
  | 'server_timeout'
  | 'unstable'
  | 'port_busy';

export type CommitOutcome = 'good' | 'bad' | 'skip';

export interface ViewportConfig {
  width: number;
  height: number;
}

export interface MockRouteSpec {
  pattern: string;
  body?: string;
  filePath?: string;
  status?: number;
  contentType?: string;
}

export interface StructuralRule {
  raw: string;
  kind: 'visible' | 'hidden' | 'exists' | 'not_exists' | 'boundingBox' | 'css' | 'text';
  property?: string;
  operator?: '==' | '!=' | '>=' | '<=' | '>' | '<' | '~=';
  expected?: string | number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementInspection {
  url: string;
  selector: string;
  exists: boolean;
  visible: boolean;
  boundingBox: BoundingBox | null;
  computedStyles: Record<string, string>;
  textContent: string | null;
  screenshotPath: string | null;
  screenshotBase64?: string;
  environment: EnvironmentInfo;
}

export interface EnvironmentInfo {
  playwright: string;
  chromium?: string;
  node: string;
  os: string;
}

export interface CommitMetadata {
  hash: string;
  shortHash?: string;
  author: string;
  date?: string;
  message: string;
  changedFiles: string[];
}

export interface SkippedCommit {
  hash: string;
  reason: SkipReason | string;
  detail?: string;
}

export interface CommitEvaluationRecord {
  hash: string;
  phase: 'precheck_good' | 'precheck_bad' | 'bisect' | 'verify_parent' | 'verify_culprit';
  outcome: CommitOutcome;
  reason?: string;
  skipReason?: SkipReason;
  attempts: number;
  retriesUsed: number;
  hadDisagreement: boolean;
  diffRatio?: number;
  selfDiffRatio?: number;
  assertionDetails?: string[];
  screenshotPath?: string;
  diffImagePath?: string;
  durationMs: number;
  timestamp: string;
}

export interface BisectEvidence {
  mode: EvaluationMode;
  diffRatio?: number;
  effectiveThreshold?: number;
  noiseFloor?: number;
  assertion?: string;
  assertionDetails?: string[];
  goodScreenshotPath: string | null;
  badScreenshotPath: string | null;
  diffImagePath: string | null;
  reportHtmlPath?: string | null;
  goodScreenshotBase64?: string;
  badScreenshotBase64?: string;
  diffImageBase64?: string;
}

export interface BisectRange {
  firstBad: string[];
  lastGood: string | null;
  skipped: SkippedCommit[];
}

export interface BisectStats {
  commitsTested: number;
  commitsSkipped: number;
  retriesUsed: number;
  durationMs: number;
}

export interface BisectResult {
  status: BisectStatus;
  confidence: ConfidenceLevel;
  reason?: string;
  culprit: CommitMetadata | null;
  range: BisectRange | null;
  evidence: BisectEvidence;
  stats: BisectStats;
  environment: EnvironmentInfo;
  commitLog?: CommitEvaluationRecord[];
}

export interface BisectOptions {
  repoPath: string;
  goodCommit: string;
  badCommit: string;
  url: string;
  selector: string;
  devCommand: string;
  setupCommand?: string;
  cwd?: string;
  lockfile?: string;
  installCommand?: string;
  envFile?: string;
  mode?: EvaluationMode;
  assert?: string;
  threshold?: number;
  safetyFactor?: number;
  baselineCaptures?: number;
  retries?: number;
  mask?: string[];
  mockRoutes?: MockRouteSpec[];
  harPath?: string;
  viewport?: ViewportConfig;
  serverTimeoutMs?: number;
  installTimeoutMs?: number;
  setupTimeoutMs?: number;
  waitMs?: number;
  waitForSelector?: string;
  autoPort?: boolean;
  includeImages?: boolean;
  noHtmlReport?: boolean;
  outputDir?: string;
  json?: boolean;
  noInteractive?: boolean;
  verbose?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

export interface ProgressEvent {
  phase:
    | 'init'
    | 'precheck_good'
    | 'precheck_bad'
    | 'bisect'
    | 'verify'
    | 'report'
    | 'cleanup'
    | 'done';
  message: string;
  completed?: number;
  total?: number;
  commit?: string;
}

export interface VisectSessionState {
  version: 1;
  repoPath: string;
  gitDir: string;
  originalRef: string;
  originalBranch: string | null;
  originalHead: string;
  bisectActive: boolean;
  activeServerPid: number | null;
  activeServerPort: number | null;
  runDir: string;
  logFile: string;
  startedAt: string;
  goodCommit: string;
  badCommit: string;
  lastLockfileHash: string | null;
  baselinePath: string | null;
  noiseFloor: number | null;
  effectiveThreshold: number | null;
  options: Omit<BisectOptions, 'signal' | 'onProgress'>;
}

export interface ResetResult {
  repoPath: string;
  restoredBranch: string | null;
  restoredRef: string | null;
  bisectReset: boolean;
  killedPids: number[];
  hadStateFile: boolean;
  message: string;
}
