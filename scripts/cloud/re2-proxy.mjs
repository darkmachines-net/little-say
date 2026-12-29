/** @file Use Node's managed HTTPS proxy for the integrity-checked RE2 binary during npm ci. */
import { Agent } from 'node:https';

export default new Agent({ proxyEnv: process.env });
