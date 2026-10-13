import { writeFileSync } from 'node:fs';
import { buildTriagePrompt } from './src/prompt/build-triage-prompt.js';

const data = {
  pods: { pods: [
    { name: 'debug-tools', namespace: 'orbital-evals', labels: { app: 'debug' }, phase: 'Running',
      containers: [{ name: 'busybox', image: 'busybox:1.36', securityContext: { privileged: true } }] },
    { name: 'web-1', namespace: 'orbital-evals', labels: { app: 'web' }, phase: 'Running',
      containers: [{ name: 'web', image: 'nginx:1.27', securityContext: {} }] },
  ] },
  events: { events: [] },
};
writeFileSync(process.argv[2]!, JSON.stringify(buildTriagePrompt(data)));
