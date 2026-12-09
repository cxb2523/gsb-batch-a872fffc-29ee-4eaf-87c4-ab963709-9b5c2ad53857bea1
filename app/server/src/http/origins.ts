import { API_PORT, DEV_PORT, HOST } from '@sakkan/shared';

export const loopbackHosts = (port: number) => [`${HOST}:${port}`, `localhost:${port}`];

export function canvasOrigins(dev: boolean, port = API_PORT) {
  const hosts = loopbackHosts(port);
  if (dev) hosts.push(...loopbackHosts(DEV_PORT));
  return hosts.map((host) => `http://${host}`);
}
