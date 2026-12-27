import type { FastifyRequest } from 'fastify';
import { AppError } from '../../lib/errors.js';

// Lets a request through only when it looks like it came from an iPhone or iPad app.
//
// iOS apps make requests with the system's networking stack, which names itself in the
// User-Agent ("Liveazy/1 CFNetwork/1494.0.7 Darwin/23.4.0"); Android apps say "okhttp/…", and
// browsers send Origin or Sec-Fetch-* headers (and a Mozilla User-Agent). A script can send any
// User-Agent, so this keeps Android, browsers and mistakes out but is not a security check: the
// resident's sign-in token still decides who may ask, and what this returns is only links.
const IOS_AGENT = /CFNetwork\/[\d.]+.*Darwin\/[\d.]+/i;

export function requireIosClient(request: FastifyRequest) {
  const { origin, 'user-agent': agent } = request.headers;
  const fromBrowser =
    origin !== undefined || request.headers['sec-fetch-mode'] !== undefined;
  if (fromBrowser || !agent || !IOS_AGENT.test(agent)) {
    throw new AppError('FORBIDDEN');
  }
}
