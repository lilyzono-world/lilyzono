export interface CleanupCoreExports {}

export const CleanupJsonOp = {} as const;

export type CleanupJsonOpCode = (typeof CleanupJsonOp)[keyof typeof CleanupJsonOp];

export interface CleanupJsonContract {}
