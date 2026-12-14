import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encontrarSumidosDoAcs, serialGponHex, vereditoSumido } from '../src/modules/sgp/sumido-acs.ts';
import { diagnosticar } from '../src/modules/genieacs/diagnostico.ts';

const agora = Date.parse('2026-12-14T12:00:00Z');
const horasAtras = (h) => new Date(agora - h * 3_600_000).toISOString();

test('serial GPON em texto e em hexadecimal casam', () => {
  assert.equal(serialGponHex('HWTC1A2B3C4D'), '485754431A2B3C4D');
  assert.equal(serialGponHex('HWTC-1a2b3c4d'), '485754431A2B3C4D');
  assert.equal(serialGponHex('485754431a2b3c4d'), '485754431A2B3C4D');
  assert.equal(serialGponHex('ABC123'), null);
});

test('acha roteador sem contato cuja ONU tem sinal na OLT, pelo serial ou pelo login', () => {
  const onus = [
    { id: 1, phy_addr: '485754431A2B3C4D', info_rx: '-21.5', service_login: 'ana' }, // ONT da Ana
    { id: 2, phy_addr: '49544253AAAAAAAA', info_rx: '-22.0', service_login: 'bia' }, // bridge + roteador da Bia
    { id: 3, phy_addr: '49544253BBBBBBBB', info_rx: '-40', service_login: 'caio' }, // ONU caída: é fibra/energia
    { id: 4, phy_addr: '49544253CCCCCCCC', info_rx: '-20', service_login: 'davi' }, // roteador online
    { id: 5, phy_addr: '49544253DDDDDDDD', info_rx: '-20', service_login: 'eva' }, // roteador sumido há 40 dias
  ];
  const cpes = [
    { id: 'a', serialNumber: 'HWTC1A2B3C4D', pppoeUsername: 'ana', online: false, lastInform: horasAtras(2) },
    { id: 'b', serialNumber: 'X1', pppoeUsername: 'BIA', online: false, lastInform: horasAtras(1) },
    { id: 'c', serialNumber: 'X2', pppoeUsername: 'caio', online: false, lastInform: horasAtras(1) },
    { id: 'd', serialNumber: 'X3', pppoeUsername: 'davi', online: true, lastInform: horasAtras(0) },
    { id: 'e', serialNumber: 'X4', pppoeUsername: 'eva', online: false, lastInform: horasAtras(24 * 40) },
  ];
  const r = encontrarSumidosDoAcs(onus, cpes, agora);
  assert.deepEqual(r.map((s) => [s.cpe.id, s.casouPor]), [['a', 'serial'], ['b', 'login']]);
});

test('PPPoE ativo: só o ACS perdeu contato, sem urgência', () => {
  const v = vereditoSumido('login', true);
  assert.equal(v.gravidade, 'media');
  assert.match(v.diagnostico, /navega/);
});

test('PPPoE caído com bridge: roteador travado ou cabo solto', () => {
  const v = vereditoSumido('login', false);
  assert.equal(v.gravidade, 'alta');
  assert.match(v.acao, /cabo/);
  assert.match(v.evitar, /técnico de fibra/);
  assert.match(vereditoSumido('serial', false).acao, /ONT/);
});

test('diagnóstico offline com a ONU online na OLT aponta o roteador, não a energia', () => {
  const d = diagnosticar({}, { online: false, onuOnlineNaOlt: true, pppoeAtivo: false, causaQueda: { causa: 'energia', motivo: 'dying-gasp' } });
  assert.match(d.achados[0].mensagem, /fibra está boa/);
  assert.doesNotMatch(d.achados[0].mensagem, /Dying Gasp/);
});
