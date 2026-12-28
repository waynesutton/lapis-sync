// Mirrors REDACTION_RULES and CHAT_RULES in device/lapis_common.py. The Lapis filters
// everything before upload; this covers a Lapis with older scripts and data stored
// before a rule existed. Change both files together, then run scripts/redact.test.mjs.
// These match the end of a name, so "token" also covers access_token and refreshToken.
const WORDS =
  "tokens?|secrets?|pass(?:words?|wd|phrases?|codes?)|" +
  "(?:api|secret|private|access|deploy|signing|encryption|master|license|role)[_-]?keys?";

export const MASK = "[REDACTED]";

type Rule = { rx: RegExp; to: (...groups: string[]) => string };
const hide = (rx: RegExp): Rule => ({ rx, to: () => MASK });
const afterWord = (rx: RegExp): Rule => ({ rx, to: (_all, word) => `${word} ${MASK}` });
// Each captures (before)(quote)(value).
const assignment = (rx: RegExp): Rule => ({
  rx,
  to: (all, before, quote, value) =>
    value === MASK || value.startsWith("$") || value.includes("process.env") ? all : before + quote + MASK + quote,
});

// Safe on files too: each needs a known key format or a name that says "secret".
const RULES: Rule[] = [
  hide(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|(?![\s\S]))/g),
  afterWord(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi),
  afterWord(/\b(Authorization["']?\s*[:=]\s*["']?Basic)\s+[A-Za-z0-9+/=]{8,}/gi),
  hide(/\bsk-[A-Za-z0-9_-]{16,}/g),
  hide(/\blps_[A-Za-z0-9_-]{8,}/g),
  hide(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g),
  hide(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g),
  hide(/\b(?:[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{20,})/g),
  hide(/\bsk_[a-f0-9]{40,}/g),
  hide(/\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}/g),
  hide(/\b(?:xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-[0-9]-[A-Za-z0-9-]{20,})/g),
  hide(/\b(?:hooks\.slack\.com\/[a-z]+\/[A-Za-z0-9_/-]{20,}|discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]{20,})/g),
  hide(/\b(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|1\/\/0[A-Za-z0-9_-]{30,})/g),
  hide(/\b(?:ntn_[A-Za-z0-9]{30,}|secret_[A-Za-z0-9]{40,})/g),
  hide(
    new RegExp(
      "\\b(?:glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{40,}|" +
        "dop_v1_[a-f0-9]{40,}|SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|" +
        "pplx-[A-Za-z0-9]{40,}|r8_[A-Za-z0-9]{30,}|fc-[a-f0-9]{32}|tvly-[A-Za-z0-9-]{20,}|lin_api_[A-Za-z0-9]{30,}|" +
        "figd_[A-Za-z0-9_-]{30,}|shpat_[a-f0-9]{32})",
      "g",
    ),
  ),
  hide(/\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}/g),
  hide(/\b(?:prod|dev|preview|project):[a-z0-9-]+(?::[a-z0-9-]+)?\|[A-Za-z0-9+/=_-]{20,}/g),
  hide(/\bmcp_(?:at|rt|sk|ac|dc)_[A-Za-z0-9_-]{16,}/g),
  hide(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g),
  assignment(/(:\/\/[^\s/:@"'`]{0,100}:)()((?!(?:password|passwd|pass|pwd|secret)@)[^\s/@"'`{}<>$*%]{3,200})(?=@)/gi),
  // Order matters: quoted, inline, then line start.
  assignment(new RegExp(`((?:${WORDS})["']?\\s*(?::|=|:=|=>)\\s*)(["'\`])([^"'\`\\n]{4,})\\2`, "gi")),
  assignment(new RegExp(`((?:${WORDS})=)()((?=[^\\s&"'\`]*\\d)[^\\s&"'\`#,;]{6,})`, "gi")),
  assignment(new RegExp(`^([ \\t]*(?:export[ \\t]+)?[A-Za-z0-9_.-]*(?:${WORDS})\\s*[:=]\\s*)()((?=[^\\s"'\`]*\\d)[^\\s"'\`#,;]{8,})`, "gim")),
  assignment(
    new RegExp(
      "^([ \\t]*(?:export[ \\t]+)?(?![A-Z0-9_]*PUBLIC)[A-Z][A-Z0-9_]*" +
        "(?:_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|_PASS|_PWD|_PSK|_PIN|_AUTH|COOKIE|CREDENTIALS?|" +
        "WEBHOOK|WEBHOOK_URL|_DSN)=)([\"']?)((?!\\S*(?:\\.\\.\\.|[Yy]our|YOUR|paste|example|changeme|xxx))[^\\s\"'`#,;$(<\\[{/~.][^\\s\"'`#;(]{5,})\\2",
      "gm",
    ),
  ),
];

const SPOKEN: Rule[] = [
  assignment(
    /(\b(?:passwords?|passwd|passcodes?|passphrases?|pin(?:[ -](?:code|number))?)(?:\s+(?:is|was|to)\s*:?|\s*[:=])\s*)(["'`]?)((?=[^\s"'`]*[0-9])[^\s"'`,;]{4,})\2/gi,
  ),
  assignment(
    /(\b(?:api[ _-]?keys?|access[ _-]?keys?|secret(?:[ _-]?key)?|tokens?)(?:\s+(?:is|was|to)\s*:?|\s*[:=])\s*)(["'`]?)((?=[^\s"'`]*[0-9])[^\s"'`,;]{8,})\2/gi,
  ),
];

// A long random string with no label. Commit hashes, UUIDs, Convex IDs, links and paths survive.
const RANDOM = hide(
  /(?<![A-Za-z0-9_/+=.:@#%&?-])(?=(?:[A-Za-z_-]*[0-9]){3})(?=(?:[a-z0-9_-]*[A-Z]){3})(?=(?:[A-Z0-9_-]*[a-z]){3})(?=[A-Za-z0-9_-]*[A-Za-z0-9]{16})[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_/+=.-])/g,
);

const run = (text: string, rules: Rule[]) => rules.reduce((t, { rx, to }) => t.replace(rx, to), text);

/** Replace known keys, tokens and named passwords with [REDACTED]. */
export function redactSecrets(text: string): string {
  return run(text, RULES);
}

/** For chats, titles, replies and task messages: also hides spoken passwords and long random strings. */
export function redactChat(text: string): string {
  return run(text, [...RULES, ...SPOKEN, RANDOM]);
}

/** True when text the owner typed holds a key or password. Leaves out the random-string guess, so an ID never blocks a message. */
export function holdsSecret(text: string): boolean {
  return run(text, [...RULES, ...SPOKEN]) !== text;
}

// Same names as SECRET_KEY in device/backup.py, which drops them before upload.
const SECRET_KEY =
  /(api[_-]?key|apikey|^key$|[_-]key$|secret|token|password|passwd|cookie|credential|private|^auth$|authorization|session[_-]?id|^agent$|agent[_-]?id|wifi[_-]?(psk|pass)|^psk$)/i;

/** Filters a settings snapshot from a Lapis with older scripts. Adds the path of each hidden value to `fields`. */
export function redactJson(value: unknown, fields: string[], path = ""): unknown {
  if (typeof value === "string") {
    const out = redactSecrets(value);
    if (out !== value) fields.push(path || "$");
    return out;
  }
  if (Array.isArray(value)) return value.map((v, i) => redactJson(v, fields, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const at = path ? `${path}.${k}` : k;
      const empty = v === null || v === "" || v === MASK || (typeof v === "object" && Object.keys(v).length === 0);
      // The scripts keep numbers and switches, and our own snapshot of agent notes sits under "agent".
      if (SECRET_KEY.test(k) && !empty && typeof v !== "boolean" && typeof v !== "number" && at !== "agent") {
        fields.push(at);
        return [k, MASK];
      }
      return [k, redactJson(v, fields, at)];
    }),
  );
}
