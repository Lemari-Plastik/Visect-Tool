import { EXIT_CODES, type ExitCode } from '../types.js';

export class VisectError extends Error {
  public readonly exitCode: ExitCode;
  public readonly code: string;

  constructor(message: string, exitCode: ExitCode = EXIT_CODES.RUNTIME_ERROR, code = 'VISECT_ERROR') {
    super(message);
    this.name = 'VisectError';
    this.exitCode = exitCode;
    this.code = code;
  }
}

export class InvalidArgumentError extends VisectError {
  constructor(message: string) {
    super(message, EXIT_CODES.INVALID_ARGS_OR_DIRTY, 'INVALID_ARGUMENT');
    this.name = 'InvalidArgumentError';
  }
}

export class DirtyWorkingTreeError extends VisectError {
  constructor(message = 'Git working tree is dirty. Commit or stash your changes before running visect.') {
    super(message, EXIT_CODES.INVALID_ARGS_OR_DIRTY, 'DIRTY_WORKING_TREE');
    this.name = 'DirtyWorkingTreeError';
  }
}

export class PortBusyError extends VisectError {
  public readonly port: number;

  constructor(port: number) {
    super(
      `Port ${port} is already in use. Stop the process using port ${port} or use --auto-port to run on an ephemeral port.`,
      EXIT_CODES.RUNTIME_ERROR,
      'PORT_BUSY',
    );
    this.name = 'PortBusyError';
    this.port = port;
  }
}

export class AbortedError extends VisectError {
  constructor(message = 'Visect run was aborted.') {
    super(message, EXIT_CODES.RUNTIME_ERROR, 'ABORTED');
    this.name = 'AbortedError';
  }
}
