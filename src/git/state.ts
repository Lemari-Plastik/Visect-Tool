import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CommitEvaluationRecord, VisectSessionState } from '../types.js';

export function getVisectGitStateDir(gitDir: string): string {
  return join(gitDir, 'visect');
}

export function getStateFilePath(gitDir: string): string {
  return join(getVisectGitStateDir(gitDir), 'state.json');
}

export function writeSessionState(gitDir: string, state: VisectSessionState): string {
  const statePath = getStateFilePath(gitDir);
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return statePath;
}

export function readSessionState(gitDir: string): VisectSessionState | null {
  const statePath = getStateFilePath(gitDir);
  if (!existsSync(statePath)) {
    return null;
  }
  try {
    const content = readFileSync(statePath, 'utf8');
    return JSON.parse(content) as VisectSessionState;
  } catch {
    return null;
  }
}

export function updateSessionState(
  gitDir: string,
  patch: Partial<VisectSessionState>,
): VisectSessionState | null {
  const current = readSessionState(gitDir);
  if (!current) {
    return null;
  }
  const updated: VisectSessionState = { ...current, ...patch };
  writeSessionState(gitDir, updated);
  return updated;
}

export function clearSessionState(gitDir: string): void {
  const statePath = getStateFilePath(gitDir);
  if (existsSync(statePath)) {
    rmSync(statePath, { force: true });
  }
}

export function appendCommitRecord(logFile: string, record: CommitEvaluationRecord): void {
  mkdirSync(dirname(logFile), { recursive: true });
  appendFileSync(logFile, `${JSON.stringify(record)}\n`, 'utf8');
}

export function readCommitRecords(logFile: string): CommitEvaluationRecord[] {
  if (!existsSync(logFile)) {
    return [];
  }
  const content = readFileSync(logFile, 'utf8');
  const records: CommitEvaluationRecord[] = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as CommitEvaluationRecord);
    } catch {
      // Skip corrupted lines
    }
  }
  return records;
}
