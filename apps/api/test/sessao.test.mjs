import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidirSessao, opcoesCookie, SESSAO_INATIVIDADE_MIN, SESSAO_ROTACAO_MIN } from '../src/modules/auth/auth-util.ts';

const MIN = 60_000;
const agora = Date.parse('2026-12-10T12:00:00Z');
const sessao = (o = {}) => ({
  criadoEm: new Date(agora - 5 * MIN),
  ultimoUso: new Date(agora - 30_000),
  giradaEm: null,
  expiraEm: new Date(agora + 6 * 60 * MIN),
  ...o,
});

test('sessão: padrões de 60 min sem uso e rotação a cada 30 min', () => {
  assert.equal(SESSAO_INATIVIDADE_MIN, 60);
  assert.equal(SESSAO_ROTACAO_MIN, 30);
});

test('sessão: parada além do limite de inatividade cai', () => {
  assert.equal(decidirSessao(sessao({ ultimoUso: new Date(agora - 61 * MIN) }), agora), 'inativa');
  assert.notEqual(decidirSessao(sessao({ ultimoUso: new Date(agora - 59 * MIN) }), agora), 'inativa');
});

test('sessão: token com 30 min ou mais gira, uma vez só', () => {
  assert.equal(decidirSessao(sessao({ criadoEm: new Date(agora - 31 * MIN) }), agora), 'girar');
  assert.notEqual(decidirSessao(sessao({ criadoEm: new Date(agora - 31 * MIN), giradaEm: new Date(agora - 10_000) }), agora), 'girar');
});

test('sessão: token girado vale só na graça; depois disso é reúso (derruba a família)', () => {
  assert.notEqual(decidirSessao(sessao({ giradaEm: new Date(agora - 30_000) }), agora), 'reuso');
  assert.equal(decidirSessao(sessao({ giradaEm: new Date(agora - 61_000) }), agora), 'reuso');
});

test('sessão: perto do fim absoluto não gira (girar não estica a sessão)', () => {
  assert.notEqual(decidirSessao(sessao({ criadoEm: new Date(agora - 31 * MIN), expiraEm: new Date(agora + 30_000) }), agora), 'girar');
});

test('sessão: último uso só é gravado de minuto em minuto', () => {
  assert.equal(decidirSessao(sessao({ ultimoUso: new Date(agora - 10_000) }), agora), 'ok');
  assert.equal(decidirSessao(sessao({ ultimoUso: new Date(agora - 2 * MIN) }), agora), 'tocar');
});

test('cookie: HttpOnly e SameSite=Strict sempre; Secure em produção', () => {
  const antes = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  assert.deepEqual(opcoesCookie(1000), { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 1000 });
  assert.equal('maxAge' in opcoesCookie(), false);
  assert.equal(opcoesCookie(-5).maxAge, 0);
  process.env.NODE_ENV = antes;
});
