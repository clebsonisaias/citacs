import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumirQuedas } from '../src/modules/sgp/quedas-repetidas.ts';

const H = 3_600_000;
const agora = Date.parse('2026-12-14T12:00:00Z');
const q = (onuId, horasAtras, causa, chavePon = 'OLT1__0__1') => ({ onuId, quando: agora - horasAtras * H, causa, chavePon });

test('três Dying Gasp isolados apontam a fonte/tomada do cliente', () => {
  const r = resumirQuedas([q('10', 2, 'energia'), q('10', 30, 'energia'), q('10', 50, 'energia'), q('99', 80, 'fibra')], agora).get('10');
  assert.equal(r.total, 3);
  assert.equal(r.isoladas, 3);
  assert.equal(r.repetida, true);
  assert.equal(r.veredito.causa, 'energia');
  assert.match(r.veredito.acao, /fonte/);
  assert.match(r.veredito.evitar, /técnico de fibra/);
});

test('quedas junto com vizinhos da mesma PON não contam como isoladas', () => {
  const quedas = [
    q('10', 2, 'energia'), q('11', 2.05, 'energia'),
    q('10', 30, 'energia'), q('12', 30.1, 'energia'),
    q('10', 50, 'energia'),
  ];
  const r = resumirQuedas(quedas, agora).get('10');
  assert.equal(r.total, 3);
  assert.equal(r.isoladas, 1);
  assert.equal(r.repetida, false);
  assert.equal(r.veredito, null);
});

test('vizinho de outra PON no mesmo horário não torna a queda coletiva', () => {
  const quedas = [q('10', 2, 'fibra'), q('20', 2, 'fibra', 'OLT1__0__2'), q('10', 10, 'fibra'), q('10', 20, 'fibra')];
  const r = resumirQuedas(quedas, agora).get('10');
  assert.equal(r.isoladas, 3);
  assert.equal(r.veredito.causa, 'fibra');
  assert.match(r.veredito.diagnostico, /mau contato/);
});

test('quedas fora da janela de 7 dias são ignoradas', () => {
  const r = resumirQuedas([q('10', 2, 'energia'), q('10', 24 * 8, 'energia'), q('10', 24 * 9, 'energia')], agora).get('10');
  assert.equal(r.total, 1);
  assert.equal(r.repetida, false);
});

test('energia e fibra misturadas viram veredito misto', () => {
  const r = resumirQuedas([q('10', 1, 'energia'), q('10', 5, 'fibra'), q('10', 9, 'energia'), q('10', 13, 'fibra')], agora).get('10');
  assert.equal(r.veredito.causa, 'mista');
});
