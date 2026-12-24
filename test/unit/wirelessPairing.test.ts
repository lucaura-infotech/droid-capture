import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectSucceeded, pairSucceeded, validateHost, validatePairingCode, validatePort } from '../../src/adb/wirelessPairing';

test('validates the phone address, ports and pairing code', () => {
  assert.equal(validateHost('192.168.1.20'), undefined);
  assert.equal(validateHost(' 10.0.0.5 '), undefined);
  assert.ok(validateHost('192.168.1.20:37123'));
  assert.ok(validateHost('192.168.1.300'));
  assert.ok(validateHost('phone.local'));
  assert.equal(validatePort('37123'), undefined);
  assert.ok(validatePort('0'));
  assert.ok(validatePort('70000'));
  assert.ok(validatePort('12ab'));
  assert.equal(validatePairingCode('123456'), undefined);
  assert.ok(validatePairingCode('12345'));
  assert.ok(validatePairingCode('12345a'));
});

test('reads the result of adb pair and adb connect, which both exit with 0 on failure', () => {
  assert.equal(pairSucceeded('Successfully paired to 192.168.1.20:37123 [guid=adb-X]'), true);
  assert.equal(pairSucceeded('Failed: Wrong password or password and sync mismatch.'), false);
  assert.equal(pairSucceeded('error: protocol fault (couldn\'t read status message)'), false);
  assert.equal(connectSucceeded('connected to 192.168.1.20:41234'), true);
  assert.equal(connectSucceeded('already connected to 192.168.1.20:41234'), true);
  assert.equal(connectSucceeded('failed to connect to 192.168.1.20:41234'), false);
  assert.equal(connectSucceeded('cannot connect to 192.168.1.20:41234: No connection could be made'), false);
});
