import { describe, expect, test } from 'vitest';
import { redactSecrets } from './redact-secrets.js';
import { TS } from './attack-corpus-2.js';

// Targeted regressions for the second review. The corpora (attack-corpus-2.spec.ts) prove recall and
// false-positive rates in bulk; these pin exact outputs for the behaviours the review called out.

const HEX32 = '3f9a1c7e5b2d8e0f4a6c9b1d7e3f5a2c';
const HEX64 = HEX32 + 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PURE = 'correcthorsebatterystaple';
const PEM_HEAD = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
const PEM_END = '-----END ' + 'RSA PRIVATE KEY-----';
const R = redactSecrets;

describe('1. private key without a matching END never blanks the evidence after it', () => {
  test('BEGIN inside a quoted user-agent: only the marker is hidden, every later line survives', () => {
    const input =
      `${TS(1)}GET / 200 ua="${PEM_HEAD}"\n` +
      `${TS(2)}GET /orders 200\n` +
      `${TS(3)}connect to 203.0.113.66:4444\n`;
    expect(R(input)).toBe(
      `${TS(1)}GET / 200 ua="[REDACTED:private-key]"\n` +
        `${TS(2)}GET /orders 200\n` +
        `${TS(3)}connect to 203.0.113.66:4444\n`,
    );
  });

  test('a far END marker does not wrap the evidence in between', () => {
    const input = `ua=${PEM_HEAD}\nGET /orders 200\nconnect 203.0.113.66:4444\nua=${PEM_END}\n`;
    const out = R(input);
    expect(out).toContain('GET /orders 200');
    expect(out).toContain('connect 203.0.113.66:4444');
    expect(out.split('\n')).toHaveLength(input.split('\n').length);
  });

  test('a real multi-line key with timestamps is hidden through its END and the next line stays', () => {
    const input =
      `${TS(1)}${PEM_HEAD}\n${TS(2)}MIIEowIBAAKCAQEA\n${TS(3)}Proc-Type: 4,ENCRYPTED\n` +
      `${TS(4)}${PEM_END}\n${TS(5)}next line\n`;
    expect(R(input)).toBe(`${TS(1)}[REDACTED:private-key]\n${TS(5)}next line\n`);
  });

  test('a truncated key (no END) hides the key lines and stops at the first other line', () => {
    const input = `${PEM_HEAD}\nMIIEowIBAAKCAQEA\nZmFrZWZha2U=\n${TS(9)}GET /orders 200\n`;
    expect(R(input)).toBe(`[REDACTED:private-key]\n${TS(9)}GET /orders 200\n`);
  });

  test('a truncated escaped one-line key is hidden to the end of its line only', () => {
    const input = `{"k":"${PEM_HEAD}\\nMIIEowIBAAKCAQEA\\nZmFr\n${TS(2)}later line\n`;
    const out = R(input);
    expect(out).not.toContain('MIIEow');
    expect(out).toContain(`${TS(2)}later line`);
  });
});

describe('2. hex under key-named variables', () => {
  test.each([
    ['RAILS_MASTER_KEY=' + HEX32, 'RAILS_MASTER_KEY=[REDACTED:secret]'],
    ['ENCRYPTION_KEY=' + HEX64, 'ENCRYPTION_KEY=[REDACTED:secret]'],
    ['SIGNING_KEY=' + HEX32, 'SIGNING_KEY=[REDACTED:secret]'],
    ['APP_KEY=' + HEX32, 'APP_KEY=[REDACTED:secret]'],
    [
      'OTEL_EXPORTER_OTLP_HEADERS=x-honeycomb-team=' + HEX32 + ',x-honeycomb-dataset=prod',
      'OTEL_EXPORTER_OTLP_HEADERS=x-honeycomb-team=[REDACTED:secret],x-honeycomb-dataset=prod',
    ],
  ])('%s is hidden', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test.each([
    'key=' + HEX32,
    'sig=' + HEX32,
    'signature=' + HEX32,
    'sha256=' + HEX64,
    'checksum=' + HEX32,
    'digest=' + HEX32,
    'trace_id=' + HEX32,
    'image: registry.example.com/app@sha256:' + HEX64,
    'commit ' + HEX32 + 'a1b2c3d4',
  ])('%s stays readable', (input) => {
    expect(R(input)).toBe(input);
  });

  test('a bare 32-hex run outside any key context stays readable', () => {
    expect(R('blob ' + HEX32 + ' end')).toBe('blob ' + HEX32 + ' end');
  });
});

describe('3. multi-line rules work on timestamp-prefixed lines', () => {
  test('block scalar hides its credential line and keeps every timestamp and the next key', () => {
    const input = `${TS(1)}password: |\n${TS(2)}  hunter2abc\n${TS(3)}next: 1\n`;
    expect(R(input)).toBe(`${TS(1)}password: |\n${TS(2)}  [REDACTED:secret]\n${TS(3)}next: 1\n`);
  });

  test('password= with the value on the next timestamped line', () => {
    const input = `${TS(1)}password=\n${TS(2)}ab12cd34ef56\n`;
    expect(R(input)).toBe(`${TS(1)}password=\n${TS(2)}[REDACTED:secret]\n`);
  });

  test('password: | cannot blank indented stack-trace evidence', () => {
    const input =
      `${TS(1)}password: |\n${TS(2)}  at com.example.Foo(Foo.java:12)\n` +
      `${TS(3)}  at com.example.Bar(Bar.java:7)\n`;
    expect(R(input)).toBe(input);
  });

  test('a block scalar never consumes more than a bounded number of lines', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `  tok${i}abcdef`);
    const out = R('password: |\n' + lines.join('\n') + '\nnext: 1');
    expect(out).toContain('tok299abcdef');
    expect(out.split('\n')).toHaveLength(302);
  });
});

describe('4. paths versus secrets with a leading slash', () => {
  test.each([
    ['AWS_SECRET_ACCESS_KEY=/JalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'AWS_SECRET_ACCESS_KEY=[REDACTED:secret]'],
    ['password=/Ab12Cd34Ef56Gh78', 'password=[REDACTED:secret]'],
    ['cred /Zq8Lm3Xv9Kp2Wd7Rt5Yb1Nc6Hf4Jg0SaEuIoPx end', 'cred [REDACTED:high-entropy] end'],
    ['cred Zq8Lm3Xv9Kp2//Wd7Rt5Yb1Nc6Hf4Jg0SaEuIoPx end', 'cred [REDACTED:high-entropy] end'],
  ])('%s', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test.each([
    '/app/dist/token.js:12:3',
    'at refresh (/app/dist/token.js:12:3)',
    'GOOGLE_APPLICATION_CREDENTIALS=/var/run/secrets/sa.json',
    'token_path=/var/run/secrets/kubernetes.io/serviceaccount/token',
    'tls_key=/etc/tls/v2/tls.key',
    'GET /api/v1/namespaces/Orbital/pods/Checkout7d9f8b6c5x2x4zAbcDefGhi',
  ])('%s stays readable', (input) => {
    expect(R(input)).toBe(input);
  });
});

describe('5. Authorization header', () => {
  test.each([
    [
      'headers: map[Authorization:[Bearer Ab12Ab12Ab12Ab12Ab12] Accept:[*/*]]',
      'headers: map[Authorization:[Bearer [REDACTED:bearer]] Accept:[*/*]]',
    ],
    ['Authorization: hunter2abcdefgh', 'Authorization: [REDACTED:bearer]'],
  ])('hides %s', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test.each([
    '{"authorization":null}',
    '{"authorization":null,"ok":true}',
    'authorization: denied for user bob',
    'Authorization: Bearer\nnext line',
    'authorization: Basic\n',
    'Authorization header missing',
  ])('keeps %j', (input) => {
    expect(R(input)).toBe(input);
  });
});

describe('6. bare-colon values', () => {
  test.each([
    ['DB_PASSWORD:  ' + PURE, 'DB_PASSWORD:  [REDACTED:secret]'],
    ['    password: ' + PURE + '\n', '    password: [REDACTED:secret]\n'],
    ['X-Api-Key: ' + PURE, 'X-Api-Key: [REDACTED:secret]'],
    ['x-honeycomb-team: ' + PURE, 'x-honeycomb-team: [REDACTED:secret]'],
    ['DbPassword: ' + PURE, 'DbPassword: [REDACTED:secret]'],
    ['DB.PASSWORD: ' + PURE, 'DB.PASSWORD: [REDACTED:secret]'],
    ['token: deadbeefcafebabe', 'token: [REDACTED:secret]'],
    ["'db.password': " + PURE, "'db.password': [REDACTED:secret]"],
    ['{user: app, password: ' + PURE + ', port: 5432}', '{user: app, password: [REDACTED:secret], port: 5432}'],
    ['cfg={Addr::8080 DBPassword:' + PURE + ' Debug:false}', 'cfg={Addr::8080 DBPassword:[REDACTED:secret] Debug:false}'],
    ['password: &pw ' + PURE, 'password: &pw [REDACTED:secret]'],
    ['password: 1234', 'password: [REDACTED:secret]'],
  ])('hides %j', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test.each([
    'password: incorrect',
    'token: expired',
    'secret: Unauthorized',
    'credentials: loaded',
    'Access denied for user app (using password: YES)',
    'password: incorrect for user bob',
    'password: must be at least 12 characters',
    'secret: not found',
    'token: invalid signature',
  ])('keeps %j', (input) => {
    expect(R(input)).toBe(input);
  });
});

describe('7. command-line credentials', () => {
  test.each([
    ['curl -u admin:Passw0rd! https://x', 'curl -u admin:[REDACTED:secret] https://x'],
    ['curl --user user:pass https://x', 'curl --user user:[REDACTED:secret] https://x'],
    ['redis-cli -a tranquilrose ping', 'redis-cli -a [REDACTED:secret] ping'],
    ['openssl rsa -in k.pem -passin pass:tranquilrose', 'openssl rsa -in k.pem -passin pass:[REDACTED:secret]'],
    ['docker login -u bob -p ' + PURE + ' reg', 'docker login -u bob -p [REDACTED:secret] reg'],
    ['sshpass -p ' + PURE + ' ssh host', 'sshpass -p [REDACTED:secret] ssh host'],
    ['mysql -uroot -p' + PURE + ' -e x', 'mysql -uroot -p[REDACTED:secret] -e x'],
    ['az login --service-principal -u 1 -p ' + PURE + ' --tenant t', 'az login --service-principal -u 1 -p [REDACTED:secret] --tenant t'],
  ])('hides %j', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test.each([
    'docker run -u 1000:1000 img',
    'docker run -p 8080:80 -p 8443:443 nginx',
    'mysql -u root -p mydb',
    'curl -u 1000:1000 https://x',
    'kubectl --token-file /var/run/t get pods',
  ])('keeps %j', (input) => {
    expect(R(input)).toBe(input);
  });
});

describe('8. false positives', () => {
  test.each([
    'secretsmanager:GetSecretValue',
    'AccessDeniedException: User is not authorized to perform: secretsmanager:GetSecretValue',
    'arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/db-AbCdEf',
    'password_rotation_days=90',
    'token_endpoint=https://auth.example.com/oauth/token',
    '  + password = (sensitive value)',
    '  ~ api_key  = (sensitive value)',
    '  + password = (known after apply)',
  ])('keeps %j', (input) => {
    expect(R(input)).toBe(input);
  });

  test('{"tokens":[1,2,3]} stays valid JSON, byte-identical', () => {
    const input = '{"level":"info","tokens":[1,2,3],"n":1}';
    expect(R(input)).toBe(input);
    expect(() => JSON.parse(R(input))).not.toThrow();
  });

  test('an unquoted JSON value hides itself without eating the closing brace', () => {
    expect(R('{"password":hunter2,"n":1}')).toBe('{"password":[REDACTED:secret],"n":1}');
    expect(R('{"password":123456}')).toBe('{"password":[REDACTED:secret]}');
  });
});

describe('9. a forged placeholder prefix does not shield the suffix', () => {
  test.each([
    ['password=[REDACTED:secret]ab12cd34ef56', 'password=[REDACTED:secret]'],
    ['Authorization: Bearer [REDACTED:bearer]Ab12Ab12Ab12Ab12', 'Authorization: Bearer [REDACTED:bearer]'],
    ['postgres://u:[REDACTED:url-password]ab12cd34ef56@h:5432/db', 'postgres://u:[REDACTED:url-password]@h:5432/db'],
    ['Cookie: sid=[REDACTED:secret]ab12cd34ef56', 'Cookie: sid=[REDACTED:secret]'],
  ])('%s', (input, expected) => {
    expect(R(input)).toBe(expected);
  });

  test('exact placeholders are left alone (idempotence)', () => {
    const input =
      'password=[REDACTED:secret] Authorization: Bearer [REDACTED:bearer] postgres://u:[REDACTED:url-password]@h:5432/db';
    expect(R(input)).toBe(input);
  });
});

describe('10. nesting beyond one escape level', () => {
  const BS = '\\';
  test('double-escaped JSON inside a JSON string', () => {
    const input = `{"body":"{${BS.repeat(3)}"password${BS.repeat(3)}":${BS.repeat(3)}"X1y2Z3${BS.repeat(3)}"}"}`;
    expect(R(input)).not.toContain('X1y2Z3');
    expect(R(input)).toContain('[REDACTED:secret]');
  });

  test('YAML inside a JSON string keeps the rest of the document', () => {
    const input = `{"config":"db:${BS}n  password: ${PURE}${BS}n  host: db${BS}n"}`;
    expect(R(input)).toBe(`{"config":"db:${BS}n  password: [REDACTED:secret]${BS}n  host: db${BS}n"}`);
  });

  test('single-escaped JSON', () => {
    const input = `{${BS}"password${BS}":${BS}"X1y2Z3${BS}"}`;
    expect(R(input)).toBe(`{${BS}"password${BS}":${BS}"[REDACTED:secret]${BS}"}`);
  });

  test('a unicode-escaped key name', () => {
    expect(R(`{"pass${BS}u0077ord":"${PURE}"}`)).toBe(`{"pass${BS}u0077ord":"[REDACTED:secret]"}`);
  });
});

describe('11. cheap extras', () => {
  test('nested pair after a value that looks like a path', () => {
    expect(R('password=/x?password=ab12cd34ef56')).not.toContain('ab12cd34ef56');
  });
  test('key name longer than 100 characters', () => {
    expect(R('a'.repeat(150) + '_password=' + PURE)).not.toContain(PURE);
  });
  test('ANSI-coloured key', () => {
    expect(R('\u001b[36mpassword\u001b[0m=' + PURE)).toBe('\u001b[36mpassword\u001b[0m=[REDACTED:secret]');
  });
  test('zero-width character after the colon', () => {
    expect(R('pass​word:​ ab12cd34ef56')).not.toContain('ab12cd34ef56');
  });
  test('google oauth access token', () => {
    expect(R('tok ya29.' + 'a0AfH6SMB'.repeat(4) + ' end')).toBe('tok [REDACTED:api-key] end');
  });
});

describe('performance of the new rules (2 MB single inputs)', () => {
  const MB2 = 2_000_000;
  const rep = (s: string, n: number): string => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const shapes: Array<[string, string]> = [
    ['pem begin lines', rep(PEM_HEAD + '\n', MB2)],
    ['pem begin on one line', rep(PEM_HEAD, MB2)],
    ['pem begin then key-looking lines', PEM_HEAD + '\n' + rep('QUJDREVGR0hJSktMTU5PUA==\n', MB2)],
    ['docker login repeated', rep('docker login -p ', MB2)],
    ['mysql attached repeated', rep('mysql -pabc ', MB2)],
    ['curl user repeated', rep('curl -u a:b ', MB2)],
    ['escaped quote runs after a key', 'password=' + rep('\\', MB2)],
    ['escaped quotes repeated', rep('{\\"password\\":\\"', MB2)],
    ['ansi after key', rep('password\u001b[0m=', MB2)],
    ['yaml anchors', rep('password: &a ', MB2)],
    ['timestamped block scalars', rep(TS(1) + 'password: |\n' + TS(2) + '  x\n', MB2)],
    ['closing braces after a value', 'password=' + rep('}', MB2)],
    ['colon values', rep('token: abcdefgh\n', MB2)],
  ];
  test.each(shapes)('%s completes in < 500 ms and is idempotent', (_name, input) => {
    const start = performance.now();
    const out = R(input);
    expect(performance.now() - start).toBeLessThan(500);
    expect(R(out)).toBe(out);
  });
});
