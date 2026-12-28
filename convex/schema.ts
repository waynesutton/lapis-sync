import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { filesEveryValidator, syncEveryValidator } from "./lib/schedule";

export const runKind = v.union(
  v.literal("chats"),
  v.literal("settings"),
  v.literal("files"),
  v.literal("connectors"),
  v.literal("tasks"),
  v.literal("full"),
);

export const runStatus = v.union(
  v.literal("running"),
  v.literal("ok"),
  v.literal("error"),
);

export const fileKind = v.union(
  v.literal("workspace"),
  v.literal("artifact"),
  v.literal("output"),
  v.literal("config"),
  v.literal("export"),
);

export const snapshotKind = v.union(
  v.literal("settings"),
  v.literal("system"),
  v.literal("scheduler"),
  v.literal("connectors"),
  v.literal("browser"),
  v.literal("inventory"),
);

export const provider = v.union(
  v.literal("google"),
  v.literal("github"),
  v.literal("notion"),
);

// One latest reading per device. The SSD contributes to the shared data volume.
export const storageReading = v.object({
  reportedAt: v.number(),
  totalBytes: v.number(),
  usedBytes: v.number(),
  availableBytes: v.number(),
  ssdBytes: v.optional(v.number()),
});

export default defineSchema({
  // Existing password accounts keep their email in the username component.
  users: defineTable({ googleEmail: v.optional(v.string()) }).index("by_google_email", ["googleEmail"]),

  // Lives only inside a sign-up transaction; never committed. See convex/access.ts.
  signupTickets: defineTable({ email: v.string() }).index("by_email", ["email"]),

  devices: defineTable({
    name: v.string(),
    slug: v.string(),
    platform: v.optional(v.string()),
    tokenHash: v.string(),
    tokenPrefix: v.string(),
    lastSeenAt: v.optional(v.number()),
    storage: v.optional(storageReading),
    refreshRequestedAt: v.optional(v.number()),
    lastSyncAt: v.optional(v.number()),
    cursor: v.optional(v.number()),
    status: v.union(v.literal("never"), v.literal("ok"), v.literal("error")),
    lastError: v.optional(v.string()),
    // Which backup reported lastError. A good file backup must not hide a failed chat sync.
    errorKind: v.optional(runKind),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
    // How often the Lapis scheduled task should run. Unset means 30 minutes.
    syncEvery: v.optional(syncEveryValidator),
    // Nightly file and settings backup. The Lapis asks before each run, so changes need no reinstall.
    filesOff: v.optional(v.boolean()),
    filesEvery: v.optional(filesEveryValidator),
    filesCheckedAt: v.optional(v.number()),
    // When the Lapis last sent its full scheduled task list.
    tasksReportedAt: v.optional(v.number()),
    // Fixed-window rate limit for device HTTP calls.
    rateWindowStart: v.optional(v.number()),
    rateCount: v.optional(v.number()),
    // When the last stale-sync reminder fired for this device. Cleared on sync.
    lastStaleAlertAt: v.optional(v.number()),
    // When the "files haven't backed up" reminder fired. One per gap.
    lastFilesAlertAt: v.optional(v.number()),
    // The owner opened restores until this time. Outside it the device token can't read the backup.
    restoreUntil: v.optional(v.number()),
  })
    .index("by_slug", ["slug"])
    .index("by_tokenHash", ["tokenHash"]),

  ingestBatches: defineTable({
    deviceId: v.id("devices"),
    batchId: v.string(),
    endpoint: v.string(),
    createdAt: v.number(),
    result: v.any(),
  }).index("by_device_batch", ["deviceId", "endpoint", "batchId"]),

  runs: defineTable({
    deviceId: v.id("devices"),
    kind: runKind,
    status: runStatus,
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    sessions: v.optional(v.number()),
    messages: v.optional(v.number()),
    files: v.optional(v.number()),
    bytes: v.optional(v.number()),
    skippedCount: v.optional(v.number()),
    // Capped list so one huge manifest can't blow the document size limit.
    skipped: v.optional(
      v.array(v.object({ path: v.string(), reason: v.string() })),
    ),
    // Saved, but in a format the key filter can't open, such as a PDF.
    unchecked: v.optional(
      v.array(v.object({ path: v.string(), reason: v.string() })),
    ),
    error: v.optional(v.string()),
    batchIds: v.array(v.string()),
  })
    .index("by_started", ["startedAt"])
    .index("by_kind_started", ["kind", "startedAt"])
    .index("by_device_started", ["deviceId", "startedAt"])
    .index("by_device_kind_status", ["deviceId", "kind", "status", "startedAt"]),

  sessions: defineTable({
    deviceId: v.id("devices"),
    externalId: v.string(),
    title: v.optional(v.string()),
    cwd: v.optional(v.string()),
    workspace: v.optional(v.string()),
    archived: v.boolean(),
    messageCount: v.number(),
    lastMessageAt: v.optional(v.number()),
    sourceCreatedAt: v.number(),
    sourceUpdatedAt: v.number(),
    importedAt: v.number(),
  })
    .index("by_device_external", ["deviceId", "externalId"])
    .index("by_updated", ["sourceUpdatedAt"])
    .index("by_archived_updated", ["archived", "sourceUpdatedAt"])
    .index("by_device_archived_updated", ["deviceId", "archived", "sourceUpdatedAt"])
    .index("by_device_updated", ["deviceId", "sourceUpdatedAt"])
    .index("by_device_workspace", ["deviceId", "workspace"])
    .searchIndex("search_title", {
      searchField: "title",
      filterFields: ["deviceId", "archived"],
    }),

  messages: defineTable({
    deviceId: v.id("devices"),
    sessionId: v.id("sessions"),
    externalSessionId: v.string(),
    externalMessageId: v.optional(v.string()),
    seq: v.number(),
    role: v.union(v.literal("user"), v.literal("assistant")),
    text: v.string(),
    truncated: v.optional(v.boolean()),
    sourceCreatedAt: v.number(),
    importedAt: v.number(),
    contentHash: v.string(),
  })
    .index("by_session_seq", ["sessionId", "seq"])
    .index("by_device_source", ["deviceId", "sourceCreatedAt"])
    .searchIndex("search_text", {
      searchField: "text",
      filterFields: ["deviceId", "role"],
    }),

  files: defineTable({
    deviceId: v.id("devices"),
    workspace: v.optional(v.string()),
    path: v.string(),
    name: v.string(),
    mime: v.optional(v.string()),
    size: v.number(),
    sha256: v.string(),
    storageId: v.id("_storage"),
    kind: fileKind,
    capturedAt: v.number(),
  })
    .index("by_device_path", ["deviceId", "path"])
    .index("by_device_sha", ["deviceId", "sha256"])
    .index("by_device_workspace_path", ["deviceId", "workspace", "path"])
    .index("by_captured", ["capturedAt"])
    .index("by_device_captured", ["deviceId", "capturedAt"])
    .searchIndex("search_path", {
      searchField: "path",
      filterFields: ["deviceId", "kind"],
    }),

  // Files and chats the owner deleted from the backup. Uploads skip them.
  deletions: defineTable({
    deviceId: v.id("devices"),
    kind: v.union(v.literal("file"), v.literal("chat")),
    // A file's path, or the Lapis's own id for a chat.
    key: v.string(),
    chatStartedAt: v.optional(v.number()),
    deletedAt: v.number(),
  }).index("by_device_kind_key", ["deviceId", "kind", "key"]),

  deviceSnapshots: defineTable({
    deviceId: v.id("devices"),
    kind: snapshotKind,
    schemaVersion: v.number(),
    capturedAt: v.number(),
    data: v.any(),
    redactedFields: v.array(v.string()),
    sha256: v.string(),
  }).index("by_device_kind_time", ["deviceId", "kind", "capturedAt"]),

  connectors: defineTable({
    deviceId: v.id("devices"),
    provider: provider,
    connected: v.boolean(),
    accountLabel: v.optional(v.string()),
    services: v.array(v.string()),
    status: v.optional(v.string()),
    lastCheckedAt: v.number(),
  }).index("by_device_provider", ["deviceId", "provider"]),

  scheduledTasks: defineTable({
    deviceId: v.id("devices"),
    externalId: v.string(),
    name: v.string(),
    schedule: v.string(),
    tz: v.optional(v.string()),
    enabled: v.boolean(),
    message: v.string(),
    updatedAt: v.number(),
  }).index("by_device_external", ["deviceId", "externalId"]),

  // Changes to Lapis scheduled tasks queued from the site. Only the Lapis
  // agent can touch its scheduler, so the device applies these on its next
  // sync (or when asked in a chat) and reports each result back.
  taskCommands: defineTable({
    deviceId: v.id("devices"),
    op: v.union(v.literal("create"), v.literal("update"), v.literal("pause"), v.literal("resume"), v.literal("delete")),
    externalId: v.optional(v.string()),
    name: v.optional(v.string()),
    schedule: v.optional(v.string()),
    message: v.optional(v.string()),
    notify: v.optional(v.boolean()),
    tz: v.optional(v.string()),
    status: v.union(v.literal("pending"), v.literal("applied"), v.literal("failed"), v.literal("canceled")),
    error: v.optional(v.string()),
    createdAt: v.number(),
    doneAt: v.optional(v.number()),
  })
    .index("by_device_created", ["deviceId", "createdAt"])
    .index("by_device_status", ["deviceId", "status", "createdAt"]),

  // Prompts typed on the site for the Lapis agent to run. The device picks
  // them up on its next check and sends the answer back.
  devicePrompts: defineTable({
    deviceId: v.id("devices"),
    text: v.string(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("failed"), v.literal("canceled")),
    reply: v.optional(v.string()),
    createdAt: v.number(),
    doneAt: v.optional(v.number()),
    // Set on a weekly summary request: the Monday of that week, "YYYY-MM-DD".
    weekKey: v.optional(v.string()),
  })
    .index("by_device_created", ["deviceId", "createdAt"])
    .index("by_device_status", ["deviceId", "status", "createdAt"])
    .index("by_device_week", ["deviceId", "weekKey", "createdAt"]),

  // End dates for AI agent tokens that have one. The MCP component keeps the tokens
  // themselves and has no expiry for them. See convex/agentTokens.ts.
  agentTokenExpiry: defineTable({
    userId: v.id("users"),
    connectionId: v.string(),
    expiresAt: v.number(),
  })
    .index("by_connection", ["connectionId"])
    .index("by_user", ["userId"]),

  // Deployment-wide sync reminder and failure alert preferences.
  alertSettings: defineTable({
    enabled: v.boolean(),
    staleDays: v.number(),
    onSyncFail: v.boolean(),
    // Optional Lapis app confirmation ("Sync completed.") after scheduled syncs. Off by default.
    confirmSyncComplete: v.optional(v.boolean()),
    emailTo: v.optional(v.string()),
    webhookUrl: v.optional(v.string()),
    updatedAt: v.number(),
  }),

  // In-app alert log and delivery status for stale reminders and sync errors.
  alerts: defineTable({
    deviceId: v.optional(v.id("devices")),
    deviceName: v.string(),
    kind: v.union(v.literal("stale"), v.literal("sync_failed"), v.literal("test")),
    // Which backup the alert is about. Unset on alerts from before file reminders.
    backup: v.optional(runKind),
    title: v.string(),
    detail: v.string(),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
    dismissedAt: v.optional(v.number()),
    delivery: v.optional(v.string()),
    deliveryError: v.optional(v.string()),
  })
    .index("by_created", ["createdAt"])
    .index("by_device_created", ["deviceId", "createdAt"]),
});
