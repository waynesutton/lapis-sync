/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as admin from "../admin.js";
import type * as agentTokens from "../agentTokens.js";
import type * as alerts from "../alerts.js";
import type * as auth from "../auth.js";
import type * as chats from "../chats.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as deletions from "../deletions.js";
import type * as device from "../device.js";
import type * as devices from "../devices.js";
import type * as digest from "../digest.js";
import type * as exportChats from "../exportChats.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as ingest from "../ingest.js";
import type * as lib_allowlist from "../lib/allowlist.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_google from "../lib/google.js";
import type * as lib_owner from "../lib/owner.js";
import type * as lib_redact from "../lib/redact.js";
import type * as lib_schedule from "../lib/schedule.js";
import type * as mcp from "../mcp.js";
import type * as mcpTools from "../mcpTools.js";
import type * as prompts from "../prompts.js";
import type * as runs from "../runs.js";
import type * as tasks from "../tasks.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  admin: typeof admin;
  agentTokens: typeof agentTokens;
  alerts: typeof alerts;
  auth: typeof auth;
  chats: typeof chats;
  crons: typeof crons;
  dashboard: typeof dashboard;
  deletions: typeof deletions;
  device: typeof device;
  devices: typeof devices;
  digest: typeof digest;
  exportChats: typeof exportChats;
  files: typeof files;
  http: typeof http;
  ingest: typeof ingest;
  "lib/allowlist": typeof lib_allowlist;
  "lib/crypto": typeof lib_crypto;
  "lib/google": typeof lib_google;
  "lib/owner": typeof lib_owner;
  "lib/redact": typeof lib_redact;
  "lib/schedule": typeof lib_schedule;
  mcp: typeof mcp;
  mcpTools: typeof mcpTools;
  prompts: typeof prompts;
  runs: typeof runs;
  tasks: typeof tasks;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
};
