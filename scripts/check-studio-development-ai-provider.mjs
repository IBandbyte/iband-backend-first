import {verifyGatedConnectivity} from './check-studio-gated-connectivity.mjs';

try {
  await verifyGatedConnectivity();
  console.log('PASS Studio connectivity used durable loopback admission.');
} catch {
  console.error('HELD Studio connectivity requires the gated loopback fixture.');
  process.exitCode = 1;
}
