export type TrainerizeMessageSetup = {
  receiverPath: string;
  eventType: "msg.received";
  headerName: "TR-SecretKey";
  groupId: string | null;
  keyConfigured: boolean;
  keyId: string | null;
  issuedAt: string | null;
  lastAuthenticatedAt: string | null;
  lastReceivedAt: string | null;
  lastProcessedAt: string | null;
  state: "awaiting_key" | "awaiting_first_event" | "processing" | "receiving" | "received_excluded" | "needs_review";
  counts: { queued: number; processed: number; ignored: number; review: number; failed: number };
  historicalCoverage: string;
  workerIntervalMinutes: 5;
};

export type TrainerizeMessageItem = {
  id: string;
  clientId: string;
  clientName: string;
  ownerName: string;
  receivedAt: string;
  messageAt: string | null;
  text: string;
};

export type TrainerizeMessageInbox = {
  items: TrainerizeMessageItem[];
  nextCursor: string | null;
  coverage: string;
};

export type TrainerizeMessageWorkerResult = {
  status: "healthy" | "awaiting_setup" | "error";
  attempted: number;
  processed: number;
  ignored: number;
  review: number;
  failed: number;
};
