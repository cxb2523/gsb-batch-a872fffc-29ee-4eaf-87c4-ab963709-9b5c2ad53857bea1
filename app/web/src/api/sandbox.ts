import { HTML_PORT } from '@sakkan/shared';

let sandboxPort = HTML_PORT;

export function setSandboxPort(port?: number) {
  sandboxPort = port && Number.isInteger(port) && port > 0 && port <= 65535 ? port : HTML_PORT;
}

export function getSandboxPort() {
  return sandboxPort;
}
