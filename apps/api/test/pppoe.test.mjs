import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explicarErroPpp, contratoBloqueado } from '../src/modules/genieacs/pppoe.ts';
import { diagnosticar } from '../src/modules/genieacs/diagnostico.ts';

test('sem erro não diz nada', () => {
  assert.equal(explicarErroPpp('ERROR_NONE'), null);
  assert.equal(explicarErroPpp(''), null);
  assert.equal(explicarErroPpp('ERROR_INVENTADO'), null);
});

test('falha de autenticação com contrato ativo é senha', () => {
  const d = explicarErroPpp('ERROR_AUTHENTICATION_FAILURE', { contratoStatus: 'Ativo' });
  assert.equal(d.categoria, 'senha');
  assert.match(d.evitar, /técnico/);
});

test('falha de autenticação com contrato suspenso é bloqueio, não senha', () => {
  const d = explicarErroPpp('ERROR_AUTHENTICATION_FAILURE', { contratoStatus: 'Suspenso por débito' });
  assert.equal(d.categoria, 'bloqueio');
  assert.match(d.proximoTeste, /financeira/);
  assert.equal(contratoBloqueado('Ativo'), false);
  assert.equal(contratoBloqueado('Bloqueado'), true);
});

test('sem resposta do BRAS aponta VLAN, não senha', () => {
  const d = explicarErroPpp('ERROR_ISP_TIME_OUT');
  assert.equal(d.categoria, 'bras');
  assert.match(d.proximoTeste, /VLAN/);
});

test('sem IP aponta o pool do BRAS', () => {
  assert.equal(explicarErroPpp('ERROR_SERVER_OUT_OF_RESOURCES').categoria, 'pool');
  assert.equal(explicarErroPpp('ERROR_IP_CONFIGURATION').categoria, 'pool');
});

test('diagnóstico usa o último erro do PPPoE (TR-098) com o contrato do SGP', () => {
  const w = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.';
  const params = { [w + 'ConnectionStatus']: 'Disconnected', [w + 'Username']: 'joao', [w + 'LastConnectionError']: 'ERROR_AUTHENTICATION_FAILURE' };
  const d = diagnosticar(params, { online: true, contratoStatus: 'Suspenso' });
  const a = d.achados.find((x) => x.camada === 'wan');
  assert.match(a.mensagem, /contrato não está ativo/);
  assert.ok(a.evidencia.includes('último erro do PPPoE: ERROR_AUTHENTICATION_FAILURE'));
});

test('diagnóstico TR-181 lê PPP.Interface.LastConnectionError', () => {
  const params = { 'Device.PPP.Interface.1.Status': 'Down', 'Device.PPP.Interface.1.LastConnectionError': 'ERROR_ISP_TIME_OUT' };
  const d = diagnosticar(params, { online: true });
  assert.match(d.achados[0].mensagem, /ninguém responde/);
});
