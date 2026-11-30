'use strict';
const test = require('node:test');
const assert = require('node:assert');
const A = require('../src/auth');

test('Passwort-Hash prüft richtig und falsch', () => {
  const h = A.hashPassword('Geheim12345');
  assert.ok(A.verifyPassword('Geheim12345', h));
  assert.ok(!A.verifyPassword('geheim12345', h));
  assert.ok(!A.verifyPassword('Geheim12345', 'kaputt'));
});

test('Passwortregel', () => {
  assert.ok(A.passwordProblem('kurz1'));
  assert.ok(A.passwordProblem('nurbuchstabenhier'));
  assert.strictEqual(A.passwordProblem('Buchstaben123'), null);
});

test('Startpasswort erfüllt die Passwortregel', () => {
  for (let i = 0; i < 200; i++) assert.strictEqual(A.passwordProblem(A.tempPassword()), null);
});

test('TOTP entspricht RFC 6238', () => {
  const secret = A.base32Encode(Buffer.from('12345678901234567890'));
  assert.strictEqual(A.totp(secret, 59000), '287082');
  assert.strictEqual(A.totp(secret, 1111111109000), '081804');
  assert.ok(A.verifyTotp(secret, A.totp(secret)));
  assert.ok(!A.verifyTotp(secret, '000000') || A.totp(secret) === '000000');
});
