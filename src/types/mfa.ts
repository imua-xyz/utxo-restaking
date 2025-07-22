/**
 * MFA related type definitions for CubeSigner integration
 */

export interface MfaRequestInfo {
  id: string; // MFA request ID
  receipt?: any; // Approval receipt
  approved: boolean; // Whether approved
  error?: string; // Error message if any
}

export interface MfaConfig {
  timeoutMs: number; // MFA approval timeout in milliseconds
  pollingIntervalMs: number; // Polling interval in milliseconds
  maxRetries: number; // Maximum retry attempts
}

export interface MfaApprovalResult {
  success: boolean;
  data?: any;
  error?: string;
  mfaId?: string;
}

export enum MfaStatus {
  PENDING = "pending",
  APPROVED = "approved",
  REJECTED = "rejected",
  EXPIRED = "expired",
  TIMEOUT = "timeout",
  ERROR = "error",
  BROADCAST_FAILED = "broadcast_failed",
  BROADCAST_SUCCESS = "broadcast_success",
}

export interface MfaPollResult {
  status: MfaStatus;
  receipt?: any;
  error?: string;
}
