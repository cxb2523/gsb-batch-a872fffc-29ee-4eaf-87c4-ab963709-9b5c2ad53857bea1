import type { Item } from '@sakkan/shared';

export class DisconnectedError extends Error {
  static readonly text = '無法連上 Sakkan';
  constructor() {
    super(DisconnectedError.text);
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly conflictId?: string,
    readonly latest?: Item[],
  ) {
    super(message);
  }
}
