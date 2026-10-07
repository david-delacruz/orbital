/**
 * redactSecrets(): replace secret-looking values in cluster-sourced text (pod logs) with a fixed
 * placeholder before any model, fingerprint or evidence log sees them.
 *
 * Original to Orbital (not extracted from ai-craft/shield/pulse).
 *
 * Placeholder grammar: `[REDACTED:<kind>]`, kind in RedactionKind. Fixed text, no hash, so output
 * is stable across runs and never matches any rule (idempotent). Key names, header names and URL
 * scheme/user/host are kept so a reader still knows a value existed and where.
 *
 * Pure: no I/O, no observable shared state. Global regex constants are used through
 * String.prototype.replace (resets lastIndex) or, for the exec-driven scanners, have lastIndex reset
 * before and after every call.
 *
 * Availability: V8 regex engines overflow their backtrack stack on very long runs under unbounded
 * quantifiers (a ~6 MB single token used to throw RangeError). Therefore every quantifier that can
 * meet attacker-sized input is bounded, and the scanners that must see arbitrarily long runs (high
 * entropy tokens, key=value values, quoted strings) are hand-written index loops. Each rule is
 * linear: a key/run is only attempted from its first character (lookbehind on the same class) and
 * a skipped KEY never consumes its value and a skipped VALUE is consumed once (URL values are scanned
 * for credential query parameters in that one pass), so rescanning cannot go quadratic.
 *
 * Recall vs false positives: where a rule trades one for the other it only redacts when the value is
 * high-confidence secret-shaped (digit/symbol/camel-case, not a path, not a plain word), and says so
 * where it decides. Prose after a keyword colon ("token: expired") is evidence, not a secret.
 *
 * BEST-EFFORT DEFENCE IN DEPTH, NOT A GUARANTEE. This is a heuristic text scanner: it hides the
 * secret shapes it recognises and will miss others (for example multi-word passphrases after a bare
 * colon, secrets under unrelated key names, homoglyph-disguised keys, URL passwords over 128 chars).
 * It must never be the only control: keep secrets out of logs, keep RBAC read-only, and treat any
 * model-visible text as potentially sensitive. Known gaps are pinned as test.fails cases in the specs.
 *
 * Production line shape: pod logs are read with `timestamps: true`, so every line starts with an
 * RFC3339 timestamp. Multi-line rules (private keys, block scalars, a value on the next line) skip
 * that per-line prefix; the corpus specs run every case both bare and timestamp-prefixed.
 */

export type RedactionKind =
  | 'secret'
  | 'bearer'
  | 'basic'
  | 'jwt'
  | 'api-key'
  | 'private-key'
  | 'url-password'
  | 'high-entropy';

const placeholder = (kind: RedactionKind): string => `[REDACTED:${kind}]`;
const SECRET = placeholder('secret');

/**
 * True only when `s` IS exactly one placeholder. A prefix test is forgeable: `[REDACTED:secret]ab12...`
 * must not shield the suffix, so anything longer than the placeholder is still scanned (and collapsed).
 */
const PLACEHOLDER_EXACT = /^\[REDACTED:[a-z-]+\]$/;
const isPlaceholder = (s: string): boolean => PLACEHOLDER_EXACT.test(s);
const PLACEHOLDER_RE = '\\[REDACTED:[a-z-]+\\]';
const PLACEHOLDER_OPEN = '[REDACTED:';

// --- rule 1: private keys (index-based so a pile of BEGIN markers cannot go quadratic) --------
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
const PEM_END_AT_START = /^-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
// What a key body line can be: base64 (<= 76 chars), RFC 1421 headers, or blank.
const PEM_BODY_LINE = /^(?:[A-Za-z0-9+/=]{1,76}|(?:Proc-Type|DEK-Info):[^\r\n]{0,200}|)$/;
// Without an END marker the FIRST body line after a BEGIN must really look like key material, or the
// marker hides nothing but itself: `ua=-----BEGIN PRIVATE KEY-----` followed by `OOMKilled` / `ready` /
// `exit=137` must not erase that evidence. Key material is a full base64 line (>= 40), an RFC 1421 header,
// or a mixed-case line opening with a DER / OpenSSH prefix (`MII...`, `MHQ...`, `b3BlbnNzaC1rZXk...`).
// A block whose END is found is hidden whatever its body looks like.
const PEM_FIRST_BODY_LINE =
  /^(?:[A-Za-z0-9+/=]{40,76}|(?:Proc-Type|DEK-Info):[^\r\n]{0,200}|(?=[A-Za-z0-9+/=]*[a-z])(?=[A-Za-z0-9+/=]*[A-Z])(?:M[ICHGEF][A-Za-z0-9+/]|b3BlbnNzaC1rZXk)[A-Za-z0-9+/=]{9,72})$/;
const PEM_ESCAPED_BODY = /(?:\\[nr]|[A-Za-z0-9+/=]){1,16384}/y;
const MAX_PEM_LINES = 1000;
const MAX_PEM_LINE_CHARS = 300;
// `2026-10-07T10:00:00.123456789Z ` as prepended by the kubelet when `timestamps: true`.
const RFC3339_PREFIX = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}) /y;

/** Length of an RFC3339 line prefix (with its trailing space) at `pos`, 0 when there is none. */
function tsPrefixLength(text: string, pos: number): number {
  RFC3339_PREFIX.lastIndex = pos;
  const m = RFC3339_PREFIX.exec(text);
  RFC3339_PREFIX.lastIndex = 0;
  return m === null ? 0 : m[0].length;
}

/**
 * A BEGIN marker hides the marker plus the key material that visibly follows it: the rest of the
 * escaped one-line form, or the following lines that look like key body (optional timestamp prefix,
 * then base64 / RFC 1421 header / blank) up to and including a matching END line. The first line that
 * is not key material ends the span, so one crafted line ("ua=-----BEGIN PRIVATE KEY-----") cannot
 * blank the evidence after it.
 */
function redactPrivateKeys(text: string): string {
  if (!text.includes('PRIVATE KEY')) return text;
  let out = '';
  let cursor = 0;
  let lineEnd = -1; // cached end of the line holding the current BEGIN marker
  let noEndOnLine = -1; // line end for which no END marker exists after the last BEGIN tried
  PEM_BEGIN.lastIndex = 0;
  for (;;) {
    const begin = PEM_BEGIN.exec(text);
    if (begin === null) break;
    const markerEnd = begin.index + begin[0].length;
    if (lineEnd < markerEnd) {
      lineEnd = text.indexOf('\n', markerEnd);
      if (lineEnd === -1) lineEnd = text.length;
    }
    let spanEnd = markerEnd;
    // 1. complete block on one line (JSON-escaped newlines): hide through the END marker
    let endOnLine = false;
    if (noEndOnLine !== lineEnd) {
      const rest = text.slice(markerEnd, lineEnd);
      const end = PEM_END.exec(rest);
      if (end !== null) {
        spanEnd = markerEnd + end.index + end[0].length;
        endOnLine = true;
      } else {
        noEndOnLine = lineEnd;
      }
    }
    if (!endOnLine) {
      // 2. escaped one-line body without an END (truncated JSON string)
      if (text[markerEnd] === '\\' && (text[markerEnd + 1] === 'n' || text[markerEnd + 1] === 'r')) {
        PEM_ESCAPED_BODY.lastIndex = markerEnd;
        const body = PEM_ESCAPED_BODY.exec(text);
        PEM_ESCAPED_BODY.lastIndex = 0;
        if (body !== null) spanEnd = markerEnd + body[0].length;
      }
      // 3. following lines that look like key material
      if (spanEnd >= lineEnd - 1) spanEnd = walkPemLines(text, lineEnd, spanEnd);
    }
    out += text.slice(cursor, begin.index) + placeholder('private-key');
    cursor = spanEnd;
    PEM_BEGIN.lastIndex = spanEnd;
  }
  PEM_BEGIN.lastIndex = 0;
  return out + text.slice(cursor);
}

/** Consume key-material lines after the BEGIN line (`lineBreak` is its '\n'); returns the new span end. */
function walkPemLines(text: string, lineBreak: number, spanEnd: number): number {
  let end = spanEnd;
  let pos = lineBreak;
  let sawBody = false;
  let weakStart = false; // first body line is not recognisable key material: hidden only if an END follows
  for (let n = 0; n < MAX_PEM_LINES && pos < text.length; n++) {
    const lineStart = pos + 1;
    let lineStop = text.indexOf('\n', lineStart);
    if (lineStop === -1) lineStop = text.length;
    let contentEnd = lineStop;
    if (text[contentEnd - 1] === '\r') contentEnd--;
    const contentStart = Math.min(lineStart + tsPrefixLength(text, lineStart), contentEnd);
    if (contentEnd - contentStart > MAX_PEM_LINE_CHARS) break;
    const content = text.slice(contentStart, contentEnd);
    const endMarker = PEM_END_AT_START.exec(content);
    if (endMarker !== null) return contentStart + endMarker[0].length;
    if (!PEM_BODY_LINE.test(content)) break;
    if (!sawBody && content !== '') {
      weakStart = !PEM_FIRST_BODY_LINE.test(content);
      sawBody = true;
    }
    if (content !== '') end = contentEnd; // trailing blank lines stay outside the span
    pos = lineStop;
  }
  return weakStart ? spanEnd : end;
}

// --- rule 2: JWT (the signature segment is optional: unsigned "alg: none" tokens) ------------
const JWT =
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,8192}\.eyJ[A-Za-z0-9_-]{8,8192}(?:\.[A-Za-z0-9_-]{1,8192})?/g;

// --- rule 3: vendor key prefixes -----------------------------------------------------------
const API_KEY = new RegExp(
  '(?<![A-Za-z0-9_-])(?:' +
    [
      'sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,512}',
      'ya29\\.[A-Za-z0-9_-]{20,512}',
      '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,512}',
      'whsec_[A-Za-z0-9+/]{16,512}',
      'gh[pousr]_[A-Za-z0-9]{36,512}',
      'github_pat_[A-Za-z0-9_]{22,512}',
      'glpat-[A-Za-z0-9_-]{20,512}',
      'npm_[A-Za-z0-9]{30,512}',
      'hf_[A-Za-z0-9]{30,512}',
      'pypi-[A-Za-z0-9_-]{50,1024}',
      'SG\\.[A-Za-z0-9_-]{16,512}\\.[A-Za-z0-9_-]{16,512}',
      // trailing lowercase is allowed: only an upper/digit continuation means "longer token".
      '(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])',
      'xox[abprs]-[A-Za-z0-9-]{10,512}',
      'AIza[0-9A-Za-z_-]{35}',
      'https://hooks\\.slack\\.com/services/[A-Za-z0-9/_-]{20,512}',
    ].join('|') +
    ')',
  'g',
);

// --- rule 4: Authorization header (horizontal whitespace only: never crosses a newline) -----
// The scheme group carries its own mandatory whitespace so no two unbounded `[ \t]*` run adjacent.
// An optional `[` before the scheme covers Go's `map[Authorization:[Bearer x]]`; `]` and `}` never
// belong to the value. A forged `[REDACTED:..]` prefix is allowed inside the value so its suffix is
// still hidden (an exact placeholder is skipped by the callback).
const AUTH_HEADER = new RegExp(
  '\\b(authorization["\']?[ \\t]{0,32}[:=][ \\t]{0,32}["\']?(?:(?!\\[REDACTED:)\\[)?)(?:(bearer|basic|token|[A-Za-z][A-Za-z0-9-]{0,31}(?=[ \\t]+(?![A-Za-z][A-Za-z0-9_-]*(?::|=[^=\\s"\',;\\]}]))))([ \\t]+))?' +
    `(${PLACEHOLDER_RE}[^\\s"',;\\]}]*|[^\\s"',;\\]}]+)`,
  'gi',
);
const KNOWN_AUTH_SCHEME = /^(?:bearer|basic|token)$/i;
const UNKNOWN_SCHEME_TOKEN = /^[A-Za-z0-9._~+/-]{12,2048}=*$/;
// Words that follow `authorization:`/`token:`/`password:` in prose and error messages. A value that
// is exactly one of these is evidence ("authorization: denied"), not a secret.
const PROSE_WORDS = new Set(
  (
    'incorrect invalid expired missing required unauthorized forbidden denied rejected failed failure ' +
    'error unknown unset empty none null undefined disabled enabled loaded provided changed updated ' +
    'rotated mismatch mismatched revoked pending success successful ok redacted masked hidden omitted ' +
    'verified refreshed refresh valid found notfound present absent set true false yes no ' +
    'authentication authorization header bearer basic digest negotiate token secret password ' +
    'unavailable timeout timed exists accepted granted supplied received parsed checked skipped ' +
    'ignored default example placeholder unchanged configured cached created deleted removed ' +
    'generated exhausted locked wrong bad good short long weak strong used unused reused needed ' +
    'optional mandatory must should cannot could not be is was insufficient permission permissions ' +
    'anonymous expiry expiring renewed renewal retrieved resolved injected mounted available ' +
    'allowed blocked requested validated validation sufficient incomplete malformed'
  ).split(' '),
);
const isProse = (value: string): boolean => PROSE_WORDS.has(value.toLowerCase());

// --- rule 5: standalone bearer token (any case) --------------------------------------------
const BEARER = new RegExp(`\\b(Bearer[ \\t]+)(?:${PLACEHOLDER_RE})?([A-Za-z0-9._~+/-]{16,2048}=*)`, 'gi');
const HAS_DIGIT = /[0-9]/;
const MIXED_CASE = /[a-z].*[A-Z]|[A-Z].*[a-z]/;

// --- rule 6: password in URL userinfo ------------------------------------------------------
// Password may contain '/' (some generators do not encode it) and may be empty-user (`redis://:pw@`).
// A password that starts with a port-like number then '/' is a host:port/path, not credentials.
const URL_PASSWORD =
  /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:/@[\]]{0,128}):([^\s@]{1,128})@/gi;
// Scheme-less `user:pass@host:port` / `user:pass@tcp(`: only the unambiguous shapes (explicit port or
// a Go DSN), so `error:alice@example.com` is not mistaken for credentials.
const BARE_USERINFO =
  /(?<![A-Za-z0-9_.@/:+[-])([A-Za-z_][A-Za-z0-9_.-]{0,63}):([^\s@:/'"[\]]{3,128})@(?=tcp\(|[A-Za-z0-9.-]{1,253}:\d{2,5}(?![0-9]))/g;
const PORT_LIKE = /^\d{1,5}(?:\/|$)/;

// --- rule 7: Cookie / Set-Cookie header values (names kept) --------------------------------
// A JSON header map (Caddy/Envoy) writes `"Cookie":["session=..; theme=dark"]`: the bracket and quote
// belong to the head, not to the first cookie's name.
const COOKIE_HEADER =
  /(?<![A-Za-z0-9_-])((?:Set-)?Cookie["']?[ \t]{0,32}:[ \t]{0,32}(?:\[?["'])?)([^\r\n]{1,8192})/gi;
const COOKIE_PAIR = /(^|;[ \t]*)([^=;\s"']{1,256})=([^;"\r\n]{0,4096})/g;
const COOKIE_ATTRIBUTES =
  /^(?:path|domain|expires|max-age|samesite|secure|httponly|priority|partitioned)$/i;

// --- rule 8: signed-URL parameters ---------------------------------------------------------
const SIGNED_URL_PARAM = /(?<![A-Za-z0-9_-])(X-Amz-(?:Signature|Security-Token)=)([^\s&"']+)/gi;

// --- rule 9: secret-looking KEY=VALUE / KEY: VALUE / "key":"value" / CLI flags --------------
const KEY_CHARS = '[\\p{L}\\p{N}_.\\u200B-\\u200D\\u2060\\uFEFF-]';
// A key unit is a key character or a JSON unicode escape (a backslash, `u`, four hex digits). Only
// the key group itself pays for the alternation; the per-position lookbehind/lookahead stay
// single-class so a 10 MB scan does not slow down.
const KEY_UNIT = `(?:${KEY_CHARS}|\\\\u[0-9a-fA-F]{4})`;
const KEY_LOOKAHEAD_WINDOW = 160;
// Cheap quick filter only; the real decision is classifyKey() on the matched key.
const KEY_QUICK = 'pass|pwd|pw|secret|token|key|credential|auth|sig|contrase|honeycomb';
const SEP_SPACE = '[ \\t\\u200B-\\u200D\\u2060\\uFEFF]';
// A terminal colour reset between the key and its separator: `\x1b[36mpassword\x1b[0m=value`.
const ANSI_SGR = '(?:\\u001b\\[[0-9;]{0,16}m)?';
const KEY_HEAD = new RegExp(
  `(?<!${KEY_CHARS})((?:\\\\{1,8}["'\`]|["'\`])?)(?=${KEY_CHARS}{0,${KEY_LOOKAHEAD_WINDOW}}?(?:${KEY_QUICK}))(${KEY_UNIT}{1,200})` +
    `((?:\\\\{1,8}["'\`\\]]|["'\`]\\]|["'\`\\]])?)${ANSI_SGR}${SEP_SPACE}{0,32}(=>|[=:\\uFF1D\\uFF1A])(${SEP_SPACE}{0,32})`,
  'giu',
);

const STRONG_KEY =
  /passw(?:or)?d|passwort|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|contrase[nñ]a|honeycomb[_-]?team|sshpass|bindpw|rootpw/i;
const PASS_KEY = /(?:^|[_.-])(?:pass|pwd|pw)$/i;
const PASS_CAMEL_KEY = /[a-z](?:Pass|Pwd)$/;
// `X-Hub-Signature-256` carries the digest algorithm in its name.
const WEAK_KEY = /(?:^|[_.-])(?:auth|key|sig|signature)(?:[_-]\d+)?$/i;
// Vault AppRole `secret_id` is a credential; the generic `id` suffix below would hide it. Weak tier: only a
// credential-shaped value (a UUID, 10+ chars with digits) is hidden, so `secret_id=9f8e7d` stays readable.
const SECRET_ID_KEY = /(?:^|[_.-])secret[_-]?id$/i;
const WEAK_CAMEL_KEY = /[a-z](?:Key|Auth|Sig|Signature)$/;
const ZERO_WIDTH = /[​-‍⁠﻿]/g;
const UNICODE_ESCAPE = /\\u([0-9a-fA-F]{4})/g;
// Keys whose value is a reference, location or attribute rather than the secret itself.
const NON_SECRET_KEY_SUFFIX =
  /(?:name|ref|path|file|id|count|len|length|ttl|type|expiry|expires|expires_at|used|_size|namespace|version|header|source|provider|_at|izer|found|remaining|model|arn|policy|algorithm|dir|enabled|required|prefix|limit|manager|days|endpoint|url|uri|issuer|hash|digest)$/i;
const TOKEN_FAMILY_KEY = /tokens?$/i;
const ALL_DIGITS = /^[0-9]+$/;
const DIGIT_ARRAY = /^\[[\d\s,.]*\]$/;
const NON_SECRET_VALUE = /^(?:true|false|null|none|nil|undefined)$/i;
const MASKED_VALUE = /^[*xX.#•-]{3,}$/;
const TEMPLATE_VALUE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const STRUCTURAL_ONLY = /^[[\]{}(),<>|]+$/;
// Values a log framework or template already masked: `<redacted>`, `[FILTERED]`, `<your-token>`.
const MASK_WORD_VALUE =
  /^(?:\[(?:filtered|redacted|hidden|masked|removed|omitted|sensitive|protected|secret)\]|<[a-z][a-z0-9_ -]{0,40}>)$/i;
// Kubernetes object names are DNS-1123 (lowercase, digits, `-`, `.`), optionally `namespace/name`.
// Under the exact keys `secret` / `tls_secret` such a value NAMES a Secret object; it is not the secret.
const K8S_SECRET_REF_KEY = /^(?:tls[_-]?)?secret$/i;
const K8S_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)?$/;
const DIGIT_RUN_4 = /[0-9]{4}/;
const UUID_HEAD = /[0-9a-f]{8}-[0-9a-f]{4}-/;
// `secret_key=password`: a controller naming the key inside a Secret (lowercase log field).
const SECRET_KEY_FIELD = /^secret[_-]?key$/;
const KEY_NAME_WORD = /^(?:password|passwd|token|secret|username|user|apikey|api-key|tls\.crt|tls\.key|ca\.crt)$/;
// Cache / rate-limit keys (`key=user:4821:profile`, `"key":"ip:10.0.0.1"`): a lowercase namespace word,
// then `:`-joined segments. Only the bare name `key` gets this: `auth=` / `*_key=` keep the strict rule.
const CACHE_KEY_VALUE = /^[a-z][a-z0-9_-]{0,31}(?::[A-Za-z0-9_.-]{1,128}){1,8}$/;

function isK8sSecretRef(value: string): boolean {
  return (
    (value.includes('-') || value.includes('/')) &&
    K8S_NAME.test(value) &&
    !DIGIT_RUN_4.test(value) &&
    !UUID_HEAD.test(value)
  );
}
const PURE_HEX = /^[0-9a-fA-F]+$/;
const NUMERIC_COLONS = /^\d+(?::\d+)*$/;
const PORT_SPEC = /^\d+(?::\d+)?(?:\/[a-z]+)?$/;
const SECRETISH_CHARS = /[0-9!@#$%^&*+=~]/;
const CAMEL_INTERIOR = /[a-z][A-Z]/;
const PURE_LETTERS_8 = /^[A-Za-z]{8,}$/;
const PASSWORD_END_KEY = /(?:passw(?:or)?d|passwort|passphrase|pwd|pass)$/i;
// `key=`/`sig=`/`signature=` alone name digests and cache keys as often as secrets, and digest-style
// names carry hashes on purpose; a 32+ hex value under them stays readable.
const BARE_WEAK_KEY = /^(?:key|sig|signature)$/i;
const DIGEST_KEY = /sha\d*|digest|checksum|hash|commit|trace|span|etag|cache|revision|image|uuid|request|correlation/i;
const ARN_TAIL = /arn:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]*:\d*:$/i;
const MAX_QUOTED = 8192;
const MAX_BLOCK_LINES = 100;
const MAX_PATH_CHARS = 1024;
const MAX_TRIM_CHARS = 4096;

type KeyTier = 'strong' | 'weak' | null;

const KEY_NEEDS_DECODE = /[\\​-‍⁠﻿]/;

function decodeKey(rawKey: string): string {
  if (!KEY_NEEDS_DECODE.test(rawKey)) return rawKey;
  return rawKey
    .replace(ZERO_WIDTH, '')
    .replace(UNICODE_ESCAPE, (_m: string, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function classifyKeyUncached(key: string): KeyTier {
  if (SECRET_ID_KEY.test(key)) return 'weak';
  if (NON_SECRET_KEY_SUFFIX.test(key)) return null;
  if (STRONG_KEY.test(key) || PASS_KEY.test(key) || PASS_CAMEL_KEY.test(key)) return 'strong';
  if (WEAK_KEY.test(key) || WEAK_CAMEL_KEY.test(key)) return 'weak';
  return null;
}

// Log files repeat the same few key names millions of times. A pure function of the key, so the cache
// never changes a result; it is cleared when full so attacker-chosen unique keys cannot grow it.
const KEY_TIER_CACHE = new Map<string, KeyTier>();
const KEY_TIER_CACHE_MAX = 1024;

function classifyKey(rawKey: string): KeyTier {
  const cached = KEY_TIER_CACHE.get(rawKey);
  if (cached !== undefined) return cached;
  const tier = classifyKeyUncached(decodeKey(rawKey));
  if (KEY_TIER_CACHE.size >= KEY_TIER_CACHE_MAX) KEY_TIER_CACHE.clear();
  if (rawKey.length <= 64) KEY_TIER_CACHE.set(rawKey, tier);
  return tier;
}

// --- paths vs secrets ---------------------------------------------------------------------
// A leading `/` is a path only when it reads like one. A secret can start with `/` (AWS secret keys
// are base64: `/JalrX.../K7MDENG/...`), so a digit/`+`/`=`-bearing run whose first segment is not a
// plain lowercase word is NOT a path.
const URL_START = /^https?:\/\//i;
const REL_PATH_START = /^(?:\.\.?\/|~\/)/;
const SLASH_ROOT_WORD = /^\/[a-z][a-z._-]*(?:\/|$)/;
const SLASH_PLAIN_WORDS = /^\/[A-Za-z_.-]+(?:\/[A-Za-z_.-]+)*\/?$/;
const SLASH_FILE_EXT = /^\/[^\s+=]*\.[A-Za-z]{1,5}$/;

function isSlashPath(value: string): boolean {
  if (value.length > MAX_PATH_CHARS) return false;
  return SLASH_ROOT_WORD.test(value) || SLASH_PLAIN_WORDS.test(value) || SLASH_FILE_EXT.test(value);
}

/** A file-system path (not a URL). */
function isPathValue(value: string): boolean {
  return REL_PATH_START.test(value) || (value.startsWith('/') && isSlashPath(value));
}

function isUrlOrPath(value: string): boolean {
  return URL_START.test(value) || isPathValue(value);
}

/**
 * Secret-looking test for contexts where the separator alone is weak evidence (`key: value`,
 * `--flag value`, a value on the next line). Trade-off: a pure-letter password ("correcthorse") is
 * indistinguishable from prose ("expired", "Unauthorized"), so it is left alone here; digits, symbols
 * or inner camel-case mark a value as credential-shaped. Paths and URLs are never secrets here. (The
 * bare-colon rule below recovers pure-letter values when the value is the only token on its line.)
 */
function looksSecret(value: string, hadSpace: boolean): boolean {
  if (value.length < 6) return false;
  if (MASKED_VALUE.test(value)) return false;
  if (NUMERIC_COLONS.test(value)) return hadSpace && value.length >= 6 && !value.includes(':');
  if (isUrlOrPath(value)) return false;
  return SECRETISH_CHARS.test(value) || CAMEL_INTERIOR.test(value);
}

/** Stricter test for weak keys (`key=`, `auth=`, `*_key=`): 10+ chars, letters and digits, not a digest. */
function looksSecretStrict(value: string): boolean {
  return (
    value.length >= 10 &&
    HAS_DIGIT.test(value) &&
    /[A-Za-z]/.test(value) &&
    !PURE_HEX.test(value) &&
    !isUrlOrPath(value)
  );
}

const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\n';

/** Index of the closing `quote` on the same line, honouring backslash escapes; -1 if unterminated. */
function findClosingQuote(text: string, from: number, quote: string): number {
  const stop = Math.min(text.length, from + MAX_QUOTED);
  for (let i = from; i < stop; i++) {
    const c = text[i];
    if (c === quote) return i;
    if (c === '\n') return -1;
    if (c === '\\') i++;
  }
  return -1;
}

/**
 * Index of the closing escaped quote of a JSON-in-string value that was opened with `depth`
 * backslashes (`\"` = 1, `\\\"` = 2, ...); -1 if absent. Only a run of exactly `depth` backslashes
 * followed by `"` closes it.
 */
function findClosingEscapedQuote(text: string, from: number, depth: number): number {
  const stop = Math.min(text.length, from + MAX_QUOTED);
  let i = from;
  while (i < stop) {
    const c = text[i];
    if (c === '\n') return -1;
    if (c === '\\') {
      let run = 0;
      while (text[i + run] === '\\' && run < 16) run++;
      if (run === depth && text[i + run] === '"') return i;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

const isNameChar = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 95 || // _
    code === 46 || // .
    code === 45 // -
  );
};

/** True when a `,;&`-joined continuation segment is really the next `name=`/`name:` pair. */
function startsNewPair(text: string, from: number): boolean {
  let i = from;
  while (isNameChar(text[i]) && i - from < 200) i++;
  // a zero-length name (`migrating ====`) is not a pair
  return i > from && (text[i] === '=' || text[i] === ':');
}

/**
 * End of an unquoted value: up to whitespace or a quote. `,` `;` `&` end it only when what follows
 * is whitespace, a quote, nothing, or a new `name=value` pair, so `password=a;b` hides both halves
 * while `token=a&x=1` keeps `x=1`. A literal backslash escape (`\n`, `\"` in a JSON-encoded string)
 * also ends it: the value never swallows the encoding around it.
 */
function scanBare(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (isWs(c) || c === '"' || c === "'") break;
    if (c === '\\') {
      const next = text[i + 1];
      if (next === 'n' || next === 'r' || next === 't' || next === '"' || next === "'") break;
    }
    if (c === ',' || c === ';' || c === '&') {
      const next = text[i + 1];
      if (next === undefined || isWs(next) || next === '"' || next === "'") break;
      if (next === ',' || next === ';' || next === '&') break;
      if (startsNewPair(text, i + 1)) break;
    }
    i++;
  }
  return i;
}

/** Drop trailing `}`/`]` that close a structure the value did not open (`{"password":123456}`). */
function trimClosers(text: string, from: number, end: number): number {
  if (end - from > MAX_TRIM_CHARS) return end;
  // One pass counts both bracket kinds; stripping a trailing closer only ever lowers its own kind's
  // close count, so the whole trim is linear (it used to recount the value per stripped closer).
  let curlyOpens = 0;
  let curlyCloses = 0;
  let squareOpens = 0;
  let squareCloses = 0;
  for (let i = from; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 123) curlyOpens++;
    else if (c === 125) curlyCloses++;
    else if (c === 91) squareOpens++;
    else if (c === 93) squareCloses++;
  }
  let e = end;
  while (e > from + 1) {
    const c = text.charCodeAt(e - 1);
    if (c === 125 && curlyCloses > curlyOpens) curlyCloses--;
    else if (c === 93 && squareCloses > squareOpens) squareCloses--;
    else break;
    e--;
  }
  return e;
}

/** True when nothing but a closing delimiter or the end of the (possibly JSON-escaped) line follows. */
function atValueEnd(text: string, from: number): boolean {
  let i = from;
  while (i - from < 32 && (text[i] === ' ' || text[i] === '\t')) i++;
  const c = text[i];
  if (c === undefined || c === '\n' || c === '\r') return true;
  if (c === ',' || c === '}' || c === ']' || c === ')' || c === '"' || c === "'") return true;
  if (c === '\\') {
    const next = text[i + 1];
    return next === 'n' || next === 'r' || next === '"';
  }
  // Go `%+v` / logfmt-ish `Name:value Next:value`: the next pair begins right after the value.
  return i > from && startsNewPair(text, i);
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface ValueContext {
  /** the separator is `=`/`=>` (strong) rather than `:` (weak: prose is common after a colon) */
  strongSep: boolean;
  hadSpace: boolean;
  tier: 'strong' | 'weak';
  key: string;
  /** offset of the key in the text; its line indent is computed only for block scalars */
  keyIndex: number;
  /** the value is the only token left on its line (set by the bare-value scanner) */
  soleToken: boolean;
}

/** `password: correcthorsebatterystaple`: a pure-letter value alone on its line, not a prose word. */
function bareColonSecret(value: string, ctx: ValueContext): boolean {
  if (ctx.strongSep || !ctx.soleToken) return false;
  if (PURE_LETTERS_8.test(value)) return !isProse(value);
  return PASSWORD_END_KEY.test(ctx.key) && /^\d{4,}$/.test(value);
}

/** 32+ hex under a weak key (`RAILS_MASTER_KEY=<hex>`) is a key; bare `key=`/digest names are not. */
function weakHexSecret(value: string, quoted: boolean, ctx: ValueContext): boolean {
  return (
    value.length >= 32 &&
    PURE_HEX.test(value) &&
    (quoted || ctx.strongSep || ctx.soleToken) &&
    !BARE_WEAK_KEY.test(ctx.key) &&
    !DIGEST_KEY.test(ctx.key)
  );
}

// `[REDACTED:url-password]@host:5432/db` is a hidden userinfo password followed by its host.
const PLACEHOLDER_USERINFO = /^\[REDACTED:[a-z-]+\]@[A-Za-z0-9.-]{1,253}(?::\d{1,5})?(?:[/?#]\S*)?$/;

/** Decide whether a bare/quoted value is worth hiding. */
function worthRedacting(value: string, quoted: boolean, ctx: ValueContext): boolean {
  if (value === '') return false;
  if (value.startsWith(PLACEHOLDER_OPEN) && (isPlaceholder(value) || PLACEHOLDER_USERINFO.test(value))) {
    return false;
  }
  if (NON_SECRET_VALUE.test(value) || MASKED_VALUE.test(value) || TEMPLATE_VALUE.test(value)) {
    return false;
  }
  if (STRUCTURAL_ONLY.test(value) || MASK_WORD_VALUE.test(value)) return false;
  if (K8S_SECRET_REF_KEY.test(ctx.key) && isK8sSecretRef(value)) return false;
  if (SECRET_KEY_FIELD.test(ctx.key) && KEY_NAME_WORD.test(value)) return false;
  if (ctx.tier === 'weak' && ctx.key.toLowerCase() === 'key' && CACHE_KEY_VALUE.test(value)) return false;
  if (TOKEN_FAMILY_KEY.test(ctx.key) && (ALL_DIGITS.test(value) || DIGIT_ARRAY.test(value))) {
    return false;
  }
  // File-system paths are locations. (Also keeps PWD=/app and *_CREDENTIALS=/path readable.)
  if (!quoted && isPathValue(value)) return false;
  if (ctx.tier === 'weak') return looksSecretStrict(value) || weakHexSecret(value, quoted, ctx);
  if (quoted || ctx.strongSep) return true;
  return looksSecret(value, ctx.hadSpace) || bareColonSecret(value, ctx);
}

const ANSI_START = /\u001b\[[0-9;]{0,16}m/y;
const YAML_ANCHOR = /&[A-Za-z0-9_-]{1,64}[ \t]+(?=\S)/y;
// Terraform / plan output masks a value itself: `password = (sensitive value)`.
const PLAN_MASK = /\((?:sensitive value|sensitive|known after apply)\)/y;

function stickyLength(re: RegExp, text: string, pos: number): number {
  re.lastIndex = pos;
  const m = re.exec(text);
  re.lastIndex = 0;
  return m === null ? 0 : m[0].length;
}

// `?token=...&sig=...` inside a value that is itself skipped as a URL or path (`auth=https://x/cb?sig=..`).
const URL_QUERY_PARAM = /[?&;]([A-Za-z][A-Za-z0-9_.-]{0,63})=([^&;\s"'#]{1,2048})/g;
// `env('DB_PASSWORD', 'default')`: the first argument names an environment variable, it is not a value.
const ENV_NAME_ARG = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
// `input("Password: ")`: a prompt, not a value.
const PROMPT_ARG = /^[A-Za-z][A-Za-z ]{0,40}[:?] ?$/;
const CALL_WITH_STRING_ARG = /[A-Za-z_][A-Za-z0-9_.:>-]{0,60}\([ \t]*(?=["'`])/y;
const VALUE_WRAPPER = /\{[ \t]{0,8}["']?value["']?[ \t]{0,8}:[ \t]{0,8}/y;

/**
 * Hide `value` (at [start, end)) when it is worth hiding. A value skipped because it is a URL or a path
 * is still consumed by the caller (rescanning it would let `a=a=a=...` go quadratic), so credential
 * query parameters inside it are hidden here, in one pass over the value.
 */
function considerValue(
  text: string,
  start: number,
  end: number,
  quoted: boolean,
  ctx: ValueContext,
  edits: Edit[],
): void {
  const value = text.slice(start, end);
  if (worthRedacting(value, quoted, ctx)) {
    edits.push({ start, end, text: SECRET });
    return;
  }
  if (!isUrlOrPath(value) || !value.includes('=')) return;
  URL_QUERY_PARAM.lastIndex = 0;
  for (;;) {
    const m = URL_QUERY_PARAM.exec(value);
    if (m === null) break;
    const tier = classifyKey(m[1]);
    if (tier === null) continue;
    const inner: ValueContext = { ...ctx, strongSep: true, tier, key: decodeKey(m[1]), soleToken: false };
    if (!worthRedacting(m[2], false, inner)) continue;
    const valueStart = start + m.index + m[0].length - m[2].length;
    edits.push({ start: valueStart, end: valueStart + m[2].length, text: SECRET });
  }
  URL_QUERY_PARAM.lastIndex = 0;
}

/**
 * `env('A', 'default')` / `getenv("X")` after a key: hide the quoted arguments (a default is a real
 * credential), keep the function name and environment-variable names. Returns the index after the call.
 */
function redactCallArgs(text: string, argsStart: number, ctx: ValueContext, edits: Edit[]): number {
  let i = argsStart;
  for (let n = 0; n < 32; n++) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    const q = text[i];
    if (q !== '"' && q !== "'" && q !== '`') break;
    const close = findClosingQuote(text, i + 1, q);
    if (close === -1) break;
    const inner = text.slice(i + 1, close);
    if (!ENV_NAME_ARG.test(inner) && !PROMPT_ARG.test(inner) && worthRedacting(inner, true, ctx)) {
      edits.push({ start: i + 1, end: close, text: SECRET });
    }
    i = close + 1;
    while (text[i] === ' ' || text[i] === '\t') i++;
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === ')') i++;
    break;
  }
  return i;
}

/**
 * Parse the value that starts at `start` and push the edits that hide it. Returns the index to resume
 * scanning from. A skipped value is consumed too (see considerValue), never rescanned.
 */
function redactValueAt(text: string, start: number, ctx: ValueContext, edits: Edit[]): number {
  let from = start;
  // terminal colour resets and (colon form) YAML anchors sit between the separator and the value
  for (let n = 0; n < 4; n++) {
    const code = text.charCodeAt(from);
    let skip = 0;
    if (code === 27) skip = stickyLength(ANSI_START, text, from);
    else if (code === 38 && !ctx.strongSep) skip = stickyLength(YAML_ANCHOR, text, from);
    // Spring `/env` style `"DB_PASSWORD":{"value":"..."}`: the secret is the wrapped value
    else if (code === 123) skip = stickyLength(VALUE_WRAPPER, text, from);
    if (skip === 0) break;
    from += skip;
  }
  if (text.charCodeAt(from) === 40) {
    const masked = stickyLength(PLAN_MASK, text, from);
    if (masked > 0) return from + masked;
  }
  const c = text[from];
  if (c === undefined) return from;

  // JSON-in-a-string, at any escape depth: \"value\", \\\"value\\\"
  if (c === '\\') {
    let depth = 0;
    while (text[from + depth] === '\\' && depth < 8) depth++;
    if (text[from + depth] === '"') {
      const innerStart = from + depth + 1;
      const close = findClosingEscapedQuote(text, innerStart, depth);
      if (close !== -1) {
        considerValue(text, innerStart, close, true, ctx, edits);
        return close + depth + 1;
      }
      return innerStart;
    }
  }

  if (c === '"' || c === "'" || c === '`') {
    const close = findClosingQuote(text, from + 1, c);
    if (close !== -1) {
      considerValue(text, from + 1, close, true, ctx, edits);
      return close + 1;
    }
    // Unterminated quote: fall back to the bare run after it so the value is still hidden.
    const end = scanBare(text, from + 1);
    considerValue(text, from + 1, end, false, ctx, edits);
    return Math.max(end, from + 1);
  }

  // Array of strings: ["a","b"] keeps its structure, each element is hidden.
  if (c === '[') {
    let i = from + 1;
    while (i < text.length && isWs(text[i]) && text[i] !== '\n') i++;
    if (text[i] === '"' || text[i] === "'") {
      for (let n = 0; n < 1000; n++) {
        while (i < text.length && isWs(text[i]) && text[i] !== '\n') i++;
        const q = text[i];
        if (q !== '"' && q !== "'") break;
        const close = findClosingQuote(text, i + 1, q);
        if (close === -1) break;
        considerValue(text, i + 1, close, true, ctx, edits);
        i = close + 1;
        while (i < text.length && isWs(text[i]) && text[i] !== '\n') i++;
        if (text[i] !== ',') break;
        i++;
      }
      return i;
    }
  }

  // Block scalar (`password: |`) or empty value at end of line (`password=` / `password:`).
  if (c === '\n' || c === '\r' || c === '|' || c === '>') {
    let lineEnd = from;
    if (c === '|' || c === '>') {
      lineEnd = from + 1;
      while (lineEnd < text.length && /[-+0-9]/.test(text[lineEnd])) lineEnd++;
      while (lineEnd < text.length && (text[lineEnd] === ' ' || text[lineEnd] === '\t')) lineEnd++;
      if (lineEnd < text.length && text[lineEnd] !== '\n' && text[lineEnd] !== '\r') return from;
      return redactFollowingLines(text, lineEnd, ctx, edits, true);
    }
    return redactFollowingLines(text, lineEnd, ctx, edits, false);
  }

  // `env('DB_PASSWORD', 'default')`: break at the call's `(`, hide its quoted arguments
  CALL_WITH_STRING_ARG.lastIndex = from;
  const call = CALL_WITH_STRING_ARG.exec(text);
  CALL_WITH_STRING_ARG.lastIndex = 0;
  if (call !== null) return redactCallArgs(text, from + call[0].length, ctx, edits);

  const end = trimClosers(text, from, scanBare(text, from));
  // only the colon form (prose is common after a colon) needs to know whether the value stands alone
  ctx.soleToken = !ctx.strongSep && atValueEnd(text, end);
  considerValue(text, from, end, false, ctx, edits);
  return Math.max(end, from);
}

const VAR_DUMP_STRING = /^string\(\d{1,6}\) "(.{0,8192})"$/;
const KEBAB_IDENTIFIER = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}$/;

/**
 * Values that live on the following line(s). Each line may carry the kubelet's RFC3339 prefix, which
 * is skipped (and kept in the output). Block scalars hide the more-indented single-token lines that
 * follow, up to MAX_BLOCK_LINES (line count preserved; a line with spaces, such as an indented stack
 * frame, ends the block, so `password: |` cannot be used to blank evidence). A bare next line is
 * hidden only when it is a single credential-shaped token, so `password:` followed by a nested YAML
 * map is left alone.
 */
function redactFollowingLines(
  text: string,
  lineBreakAt: number,
  ctx: ValueContext,
  edits: Edit[],
  block: boolean,
): number {
  let pos = lineBreakAt;
  let resume = lineBreakAt;
  const keyIndent = block ? lineIndentOf(text, ctx.keyIndex) : 0;
  for (let n = 0; n < MAX_BLOCK_LINES; n++) {
    if (text[pos] === '\r') pos++;
    if (text[pos] !== '\n') break;
    const lineStart = pos + 1;
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = text.length;
    let contentEnd = lineEnd;
    if (text[contentEnd - 1] === '\r') contentEnd--;
    const bodyStart = Math.min(lineStart + tsPrefixLength(text, lineStart), contentEnd);
    let indent = bodyStart;
    while (indent < contentEnd && (text[indent] === ' ' || text[indent] === '\t')) indent++;
    if (indent === contentEnd) {
      // blank line: part of a block scalar, otherwise the value is not on the next line
      if (!block) break;
      pos = lineEnd;
      continue;
    }
    const content = text.slice(indent, contentEnd);
    if (block) {
      if (indent - bodyStart <= keyIndent) break;
      if (/\s/.test(content)) break;
      if (!isPlaceholder(content)) edits.push({ start: indent, end: contentEnd, text: SECRET });
    } else {
      // PHP var_dump: `["password"]=>` then `string(11) "value"` on the next line
      const dumped = VAR_DUMP_STRING.exec(content);
      if (dumped !== null) {
        const value = dumped[1];
        if (worthRedacting(value, true, ctx)) {
          const valueStart = indent + content.length - 1 - value.length;
          edits.push({ start: valueStart, end: valueStart + value.length, text: SECRET });
        }
        resume = contentEnd;
        break;
      }
      if (!/^[^\s:=#]{6,}$/.test(content) || isPlaceholder(content)) break;
      // a lowercase kebab-case identifier on its own line (`request-id-4821`, a pod name) is evidence
      if (KEBAB_IDENTIFIER.test(content)) break;
      if (ctx.tier === 'weak' ? !looksSecretStrict(content) : !looksSecret(content, true)) break;
      edits.push({ start: indent, end: contentEnd, text: SECRET });
      resume = contentEnd;
      break;
    }
    resume = contentEnd;
    pos = lineEnd;
  }
  return resume;
}

/** Indent of the line holding `index`; looks back at most 4 KiB so a newline-free input stays linear. */
function lineIndentOf(text: string, index: number): number {
  const floor = Math.max(0, index - MAX_QUOTED / 2);
  let lineStart = index;
  while (lineStart > floor && text[lineStart - 1] !== '\n') lineStart--;
  if (lineStart === floor && floor > 0) return 0;
  let i = lineStart + tsPrefixLength(text, lineStart);
  const bodyStart = i;
  while (i < index && (text[i] === ' ' || text[i] === '\t')) i++;
  return i - bodyStart;
}

function applyEdits(text: string, edits: Edit[]): string {
  if (edits.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const e of edits) {
    out += text.slice(cursor, e.start) + e.text;
    cursor = e.end;
  }
  return out + text.slice(cursor);
}

// Name/value indirection: the secret's key is DATA in a `name` field and the secret itself sits in a
// following `value` field: k8s `env:` lists (`- name: DB_PASSWORD` / `value: x`), their JSON form, ECS
// task definitions, Spring config (`{"name":"x.password","value":"y"}`), `name=API_KEY value=x`.
// The `value` must follow within one JSON object / the same line (<= 80 chars, no braces in between) or
// on the next line; the name value is classified exactly like a key.
const NAME_VALUE_GAP = `(?:[^\\n{}]{0,80}?|\\n(?:\\d{4}-\\d{2}-\\d{2}T[0-9:.]{8,18}(?:Z|[+-]\\d{2}:\\d{2}) )?[ \\t]{0,40})`;
const NAME_VALUE_PAIR = new RegExp(
  `(?<!${KEY_CHARS})["']?(?:name|key)["']?[ \\t]{0,8}[:=][ \\t]{0,8}["']?(${KEY_CHARS}{1,100})["']?${NAME_VALUE_GAP}` +
    `(?<!${KEY_CHARS})["']?value["']?[ \\t]{0,8}[:=][ \\t]{0,8}`,
  'giu',
);
const NAME_VALUE_GATE = /(?:name|key)["']?[ \t]*[:=]/i;

function redactNameValuePairs(text: string): string {
  if (!NAME_VALUE_GATE.test(text) || !/value/i.test(text)) return text;
  const edits: Edit[] = [];
  NAME_VALUE_PAIR.lastIndex = 0;
  for (;;) {
    const m = NAME_VALUE_PAIR.exec(text);
    if (m === null) break;
    const tier = classifyKey(m[1]);
    if (tier === null) continue;
    const valueStart = NAME_VALUE_PAIR.lastIndex;
    const ctx: ValueContext = {
      strongSep: true, // the name already says this is a credential
      hadSpace: true,
      tier,
      key: decodeKey(m[1]),
      keyIndex: m.index,
      soleToken: false,
    };
    const resume = redactValueAt(text, valueStart, ctx, edits);
    if (resume > valueStart) NAME_VALUE_PAIR.lastIndex = resume;
  }
  NAME_VALUE_PAIR.lastIndex = 0;
  return applyEdits(text, edits);
}

function redactKeyValues(text: string): string {
  const edits: Edit[] = [];
  KEY_HEAD.lastIndex = 0;
  for (;;) {
    const m = KEY_HEAD.exec(text);
    if (m === null) break;
    const key = m[2];
    const sep = m[4];
    const headEnd = KEY_HEAD.lastIndex;
    // The kind inside our own placeholder (`[REDACTED:secret]`, `url-password`) is not a key.
    if (m[3].includes(']') && m.index >= PLACEHOLDER_OPEN.length && text.startsWith(PLACEHOLDER_OPEN, m.index - PLACEHOLDER_OPEN.length)) continue;
    const tier = classifyKey(key);
    // A skipped key leaves its value to be scanned in place: `secret_name=a:password=b` still finds
    // `password=b`, and nothing is ever rescanned.
    if (tier === null) continue;
    // `arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/db-AbCdEf`: the resource type of an ARN.
    if (m.index > 0 && text[m.index - 1] === ':' && ARN_TAIL.test(text.slice(Math.max(0, m.index - 96), m.index))) continue;
    const ctx: ValueContext = {
      strongSep: sep !== ':' && sep !== '\uFF1A',
      hadSpace: m[5] !== '',
      tier,
      key: decodeKey(key),
      keyIndex: m.index,
      soleToken: false,
    };
    const resume = redactValueAt(text, headEnd, ctx, edits);
    if (resume > headEnd) KEY_HEAD.lastIndex = resume;
  }
  KEY_HEAD.lastIndex = 0;
  return applyEdits(text, edits);
}

// CLI flags: `--password hunter2`, `--token=abc`, `-p hunter2`, `-phunter2`. Only after whitespace /
// start, so `a--password` and `x-p` are not flags. Short `-p` is ambiguous (port, print, pretty), so
// it needs a credential-shaped value that is not a port spec.
const LONG_FLAG = /(?<!\S)--([A-Za-z][A-Za-z0-9-]{0,60})(=|[ \t]+)/g;
const SHORT_P_FLAG = /(?<!\S)-p(?:([ \t]+)|(?=[^\s=-]))/g;

function redactCliFlags(text: string): string {
  if (!text.includes(' -') && !text.startsWith('-')) return text;
  const edits: Edit[] = [];
  LONG_FLAG.lastIndex = 0;
  for (;;) {
    const m = LONG_FLAG.exec(text);
    if (m === null) break;
    const headEnd = LONG_FLAG.lastIndex;
    const name = m[1];
    const tier = classifyKey(name);
    if (tier !== 'strong') continue;
    const equals = m[2] === '=';
    const from0 = m.index;
    if (!equals && (text[headEnd] === '-' || text[headEnd] === undefined)) continue;
    const ctx: ValueContext = {
      // `--password hunter2` is explicit enough; other secret-ish flags need a credential-shaped value
      strongSep: equals || /passw/i.test(name),
      hadSpace: !equals,
      tier: 'strong',
      key: name,
      keyIndex: from0,
      soleToken: false,
    };
    const resume = redactFlagValue(text, headEnd, ctx, edits);
    if (resume > headEnd) LONG_FLAG.lastIndex = resume;
  }
  LONG_FLAG.lastIndex = 0;
  return redactCredentialCommands(redactShortPFlags(applyEdits(text, edits)));
}

// Credential-taking commands where a short flag is unambiguous because the tool is named on the same
// line (`-p` alone is a port or "print" elsewhere): sshpass/docker login/az login `-p <pw>`, mysql
// `-p<pw>` (attached only: `-p value` is a database name), redis-cli `-a <pw>`, openssl
// `-passin pass:<pw>`, curl/wget `-u user:<pw>` / `--user user:<pw>`. The head word and the flag sit
// within a bounded window of the same line so each rule stays linear.
const CMD_P_SPACED = new RegExp(
  '\\b(?:sshpass|(?:docker|podman|nerdctl|buildah|skopeo|crane|oc|helm)(?:[ \\t]+registry)?[ \\t]+login|az[ \\t]+(?:acr[ \\t]+)?login)\\b[^\\n]{0,100}?(?<=[ \\t])(-p(?:[ \\t]+|(?=[^\\s=-])))(\\S+)',
  'g',
);
const CMD_P_ATTACHED =
  /\b(?:mysql|mysqldump|mysqladmin|mysqlpump|mariadb)\b[^\n]{0,100}?(?<=[ \t])(-p)(?=[^\s=-])(\S+)/g;
const CMD_REDIS_A = /\bredis-cli\b[^\n]{0,100}?(?<=[ \t])(-a[ \t]+)(\S+)/g;
const CMD_OPENSSL_PASS = /(?<!\S)(-pass(?:in|out)?[ \t]+pass:)(\S+)/g;
const CMD_USER_PASS =
  /\b(?:curl|wget)\b[^\n]{0,160}?(?<=[ \t])(-u[ \t]*|--user[ \t]+|--user=)(["']?[^\s:"']{1,64}:)([^\s"']+)/g;
const CMD_GATE = /login|sshpass|mysql|mariadb|redis-cli|-pass|curl|wget/;

function redactCredentialCommands(text: string): string {
  if (!CMD_GATE.test(text)) return text;
  let out = text.replace(CMD_P_SPACED, hideTrailingValue);
  out = out.replace(CMD_P_ATTACHED, hideTrailingValue);
  out = out.replace(CMD_REDIS_A, hideTrailingValue);
  out = out.replace(CMD_OPENSSL_PASS, hideTrailingValue);
  return out.replace(
    CMD_USER_PASS,
    (match: string, flag: string, user: string, password: string) => {
      if (isPlaceholder(password) || ALL_DIGITS.test(password)) return match;
      return match.slice(0, match.length - password.length) + SECRET;
    },
  );
}

/** Replace the last capture group (the value) of a command match; skips flags, placeholders, empties. */
function hideTrailingValue(match: string, ...groups: unknown[]): string {
  const value = groups[groups.length - 3] as string; // [..., value, offset, input]
  if (value === '' || value.startsWith('-') || isPlaceholder(value)) return match;
  return match.slice(0, match.length - value.length) + SECRET;
}

function redactShortPFlags(text: string): string {
  const edits: Edit[] = [];
  SHORT_P_FLAG.lastIndex = 0;
  for (;;) {
    const m = SHORT_P_FLAG.exec(text);
    if (m === null) break;
    const headEnd = SHORT_P_FLAG.lastIndex;
    const end = scanFlagWord(text, headEnd);
    const value = text.slice(headEnd, end);
    if (
      value.length >= 3 &&
      !PORT_SPEC.test(value) &&
      !value.startsWith('-') &&
      !isPlaceholder(value) &&
      looksSecret(value, false)
    ) {
      edits.push({ start: headEnd, end, text: SECRET });
    }
    SHORT_P_FLAG.lastIndex = Math.max(end, headEnd);
  }
  SHORT_P_FLAG.lastIndex = 0;
  return applyEdits(text, edits);
}

function scanFlagWord(text: string, from: number): number {
  let i = from;
  while (i < text.length && !isWs(text[i])) i++;
  return i;
}

function redactFlagValue(text: string, from: number, ctx: ValueContext, edits: Edit[]): number {
  const c = text[from];
  if (c === undefined) return from;
  if (c === '"' || c === "'") return redactValueAt(text, from, ctx, edits);
  const end = scanFlagWord(text, from);
  const value = text.slice(from, end);
  const secret =
    value.length >= 3 &&
    !value.startsWith('-') &&
    !isPathValue(value) &&
    !NON_SECRET_VALUE.test(value) &&
    !isPlaceholder(value) &&
    (ctx.strongSep || looksSecret(value, ctx.hadSpace));
  if (secret) edits.push({ start: from, end, text: SECRET });
  return Math.max(end, from);
}

// --- rule 10: long mixed-case high-entropy tokens (RD6) ------------------------------------
const HIGH_ENTROPY_MIN_BITS = 4.5;
const HIGH_ENTROPY_MIN_LEN = 32;
const ENTROPY_SAMPLE = 4096;
const CONTEXT_WINDOW = 80;
// Identifiers that are long, mixed-case and random-looking but are not secrets: HTTP validators and
// request ids (prefix before the value) and image tags (`name:v1.2.3-<suffix>`).
const ID_HEADER_CONTEXT =
  /(?:etag|request[-_]?id|trace[-_]?id|span[-_]?id|correlation[-_]?id|cf[-_]?id|amz[-_]?id[-_]?2|traceparent|x-b3-\w+)["']?[ \t]*[:=][ \t]*(?:W\/)?["']?$/i;
const IMAGE_TAG_CONTEXT = /:v?\d[\d.]*$/;
// Fingerprints and integrity hashes are long random-looking public values: `SHA256:<fp>` (ssh, tls),
// go.sum `h1:<hash>`, and `sha512-<SRI>` (npm integrity; the run swallows its own prefix).
const FINGERPRINT_CONTEXT = /(?:\bSHA(?:1|224|256|384|512)|\bMD5|\bh1):$/i;
const SRI_HEAD = /^sha(?:1|256|384|512)-/i;

function isRunChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 43 || // +
    code === 47 || // /
    code === 95 || // _
    code === 45 // -
  );
}

// Runs are ASCII (isRunChar), so a 128-slot table replaces a per-call Map (393 ms/MiB of 33-char runs).
const ENTROPY_COUNTS = new Int32Array(128);

function entropy(s: string): number {
  const counts = ENTROPY_COUNTS;
  counts.fill(0);
  const n = s.length;
  for (let i = 0; i < n; i++) counts[s.charCodeAt(i) & 127]++;
  let bits = 0;
  for (let c = 0; c < 128; c++) {
    const k = counts[c];
    if (k === 0) continue;
    const p = k / n;
    bits -= p * Math.log2(p);
  }
  return bits;
}

// A run that starts `/api/...`, `/var/...`, `/subscriptions/...` is a path; a run that starts
// `/Zq8Lm3...` is a secret with a leading slash. Likewise `//host/...` is the authority of a URL only
// when a scheme colon precedes it; a `//` inside an arbitrary run is not evidence of a URL.
const LEADING_PATH_WORD = /^\/[a-z0-9][a-z0-9._-]*(?:\/|$)/;

function isSchemeAuthority(text: string, start: number, body: string): boolean {
  return body.startsWith('//') && start > 0 && text[start - 1] === ':';
}

function isHighEntropySecret(text: string, start: number, end: number): boolean {
  const body = text.slice(start, end);
  const sample = body.length > ENTROPY_SAMPLE ? body.slice(0, ENTROPY_SAMPLE) : body;
  if (
    !/[A-Z]/.test(sample) ||
    !/[a-z]/.test(sample) ||
    !/[0-9]/.test(sample) ||
    PURE_HEX.test(body) ||
    LEADING_PATH_WORD.test(body) ||
    SRI_HEAD.test(body) ||
    isSchemeAuthority(text, start, body) ||
    entropy(sample) < HIGH_ENTROPY_MIN_BITS
  ) {
    return false;
  }
  const before = text.slice(Math.max(0, start - CONTEXT_WINDOW), start);
  if (ID_HEADER_CONTEXT.test(before) || FINGERPRINT_CONTEXT.test(before)) return false;
  // `app:v1.2.3-<suffix>`: the run swallowed the tail of the version, so test the context too.
  if (/^\d{1,4}-/.test(body) && IMAGE_TAG_CONTEXT.test(before)) return false;
  return true;
}

/**
 * Hand-written scan (not a regex): V8's regex engine overflows its stack on multi-megabyte runs.
 * Maximal runs of `[A-Za-z0-9+/_-]` of at least 32 chars, plus up to two trailing `=`, are judged;
 * very long runs are judged on a 4 KiB sample and replaced whole.
 */
function redactHighEntropy(text: string): string {
  let out = '';
  let cursor = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (!isRunChar(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && isRunChar(text.charCodeAt(i))) i++;
    if (i - start < HIGH_ENTROPY_MIN_LEN) continue;
    let end = i;
    let eq = 0;
    while (eq < 2 && end < n && text[end] === '=') {
      end++;
      eq++;
    }
    if (isHighEntropySecret(text, start, i)) {
      out += text.slice(cursor, start) + placeholder('high-entropy');
      cursor = end;
      i = end;
    }
  }
  return out === '' && cursor === 0 ? text : out + text.slice(cursor);
}

// ------------------------------------------------------------------------------------------

function redactCookies(text: string): string {
  if (!/cookie/i.test(text)) return text;
  return text.replace(COOKIE_HEADER, (_m: string, head: string, value: string) => {
    const hidden = value.replace(
      COOKIE_PAIR,
      (pair: string, lead: string, name: string, val: string) => {
        if (COOKIE_ATTRIBUTES.test(name) || val === '' || isPlaceholder(val)) return pair;
        return `${lead}${name}=${SECRET}`;
      },
    );
    return head + hidden;
  });
}

function redactUserinfo(text: string): string {
  if (!text.includes('@')) return text; // cheap gate: both userinfo rules need an '@'
  const withScheme = text.replace(
    URL_PASSWORD,
    (match: string, scheme: string, user: string, password: string) => {
      if (isPlaceholder(password) || PORT_LIKE.test(password)) return match;
      return `${scheme}${user}:${placeholder('url-password')}@`;
    },
  );
  return withScheme.replace(BARE_USERINFO, (match: string, user: string, password: string) => {
    if (isPlaceholder(password) || user === 'REDACTED') return match;
    return `${user}:${placeholder('url-password')}@`;
  });
}

function redactCore(text: string): string {
  let out = redactPrivateKeys(text);
  out = out.replace(JWT, placeholder('jwt'));
  out = out.replace(API_KEY, placeholder('api-key'));
  out = out.replace(
    AUTH_HEADER,
    (
      match: string,
      head: string,
      scheme: string | undefined,
      gap: string | undefined,
      value: string,
    ) => {
      if (isPlaceholder(value)) return match;
      // An unknown scheme word (`Splunk <uuid>`, `ApiKey <b64>`, `Negotiate <b64>`): hide the token that
      // follows when it is token-shaped. Otherwise the word itself is the credential, judged as below.
      if (scheme !== undefined && !KNOWN_AUTH_SCHEME.test(scheme)) {
        if (UNKNOWN_SCHEME_TOKEN.test(value) && (HAS_DIGIT.test(value) || MIXED_CASE.test(value))) {
          return `${head}${scheme}${gap ?? ''}${placeholder('bearer')}`;
        }
        if (isProse(scheme) || NON_SECRET_VALUE.test(scheme) || MASKED_VALUE.test(scheme)) return match;
        if (/^[A-Za-z]{1,7}$/.test(scheme)) return match;
        return `${head}${placeholder('bearer')}${gap ?? ''}${value}`;
      }
      // No scheme: a prose word ("authorization: denied"), a literal null/false or a masked value is
      // evidence, and a lone scheme word (`Authorization: Bearer` at end of line) has no token yet.
      if (scheme === undefined) {
        if (isProse(value) || NON_SECRET_VALUE.test(value) || MASKED_VALUE.test(value)) return match;
        if (/^[A-Za-z]{1,7}$/.test(value)) return match;
      }
      const kind: RedactionKind = scheme?.toLowerCase() === 'basic' ? 'basic' : 'bearer';
      return `${head}${scheme ?? ''}${gap ?? ''}${placeholder(kind)}`;
    },
  );
  out = out.replace(BEARER, (match: string, head: string, value: string) => {
    // Case-insensitive match: prose like "bearer authentication-required-header" must survive, so a
    // lowercase/mixed spelling needs a digit or mixed-case token; the canonical `Bearer` does not.
    const canonical = head.startsWith('Bearer');
    if (!canonical && !HAS_DIGIT.test(value) && !MIXED_CASE.test(value)) return match;
    return `${head}${placeholder('bearer')}`;
  });
  out = redactUserinfo(out);
  out = redactCookies(out);
  out = out.replace(SIGNED_URL_PARAM, (match: string, head: string, value: string) =>
    isPlaceholder(value) ? match : `${head}${SECRET}`,
  );
  out = redactCliFlags(out);
  out = redactNameValuePairs(out);
  out = redactKeyValues(out);
  out = redactHighEntropy(out);
  return out;
}

export function redactSecrets(text: string): string {
  if (text === '') return text;
  try {
    return redactCore(text);
  } catch (err) {
    // Fail closed: if a regex engine limit is ever hit despite the bounds above, hide the whole
    // input rather than let the exception bubble up or leak the unredacted text. Anything else is a
    // real bug and must surface.
    if (err instanceof RangeError) return placeholder('high-entropy');
    throw err;
  }
}
