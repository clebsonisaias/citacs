import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diasRetencao, loginTitular, resumoLogin, viaFuncao } from '../src/modules/lgpd/lgpd-util.ts';
import { senhaWifiAleatoria } from '../src/modules/ztp/ztp-util.ts';

test('retenção: padrão 180, limites 30 e 3650', () => {
  assert.equal(diasRetencao(undefined), 180);
  assert.equal(diasRetencao('abc'), 180);
  assert.equal(diasRetencao('0'), 30);
  assert.equal(diasRetencao('90'), 90);
  assert.equal(diasRetencao('99999'), 3650);
});

test('login do titular: só login inteiro, nada de curinga', () => {
  assert.equal(loginTitular(' joao.silva '), 'joao.silva');
  assert.equal(loginTitular('ab'), null);
  assert.equal(loginTitular('a%'), null);
  assert.equal(loginTitular('jo*'), null);
  assert.equal(loginTitular('joao silva'), null);
  assert.equal(loginTitular(123), null);
  assert.equal(loginTitular('x'.repeat(65)), null);
});

test('resumo do login não guarda o login', () => {
  const r = resumoLogin('joao.silva');
  assert.match(r, /^sha256:[0-9a-f]{16}$/);
  assert.ok(!r.includes('joao'));
});

test('viaFuncao: usa a função; sem ela (42883) cai no SQL direto; outro erro sobe', async () => {
  const ok = { query: async (sql, p) => ({ rows: [{ n: '7' }], rowCount: 1, sql, p }) };
  assert.equal(await viaFuncao(ok, 'citacs_x', [30], async () => 99), 7);

  const sem = { query: async () => { throw Object.assign(new Error('function does not exist'), { code: '42883' }); } };
  assert.equal(await viaFuncao(sem, 'citacs_x', [30], async () => 5), 5);

  const negado = { query: async () => { throw Object.assign(new Error('permission denied'), { code: '42501' }); } };
  await assert.rejects(viaFuncao(negado, 'citacs_x', [30], async () => 5), /permission denied/);
});

test('senha de Wi-Fi do ZTP: aleatória, 12 caracteres, sem padrão previsível', () => {
  const a = senhaWifiAleatoria();
  const b = senhaWifiAleatoria();
  assert.equal(a.length, 12);
  assert.notEqual(a, b);
  assert.match(a, /^[a-km-zA-HJ-NP-Z2-9]{12}$/);
  assert.ok(!a.startsWith('maxxi'));
});
