import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analisarSaudeOnu, extrairBias } from '../src/modules/sgp/saude-onu.ts';
import { escalarFaixa, normalizarParams } from '../src/modules/genieacs/cpe-normalizer.ts';
import { diagnosticar } from '../src/modules/genieacs/diagnostico.ts';

test('ONU saudável não gera achado', () => {
  assert.deepEqual(analisarSaudeOnu({ temperaturaC: 45, voltagemV: 3.3, biasMa: 15, txDbm: 2 }), []);
  assert.deepEqual(analisarSaudeOnu({}), []);
});

test('temperatura alta pede para tirar a ONU do calor', () => {
  const [a] = analisarSaudeOnu({ temperaturaC: 78 });
  assert.equal(a.tipo, 'temperatura');
  assert.equal(a.gravidade, 'critica');
  assert.match(a.acao, /sol/);
});

test('tensão baixa aponta a fonte; leitura absurda (ONU caída) é ignorada', () => {
  const [a] = analisarSaudeOnu({ voltagemV: 3.05 });
  assert.equal(a.tipo, 'tensao');
  assert.match(a.acao, /fonte/);
  assert.deepEqual(analisarSaudeOnu({ voltagemV: 0.2 }), []);
});

test('laser com bias alto e Tx caindo está no fim da vida', () => {
  const [a] = analisarSaudeOnu({ biasMa: 45, txDbm: -0.5 });
  assert.equal(a.tipo, 'laser');
  assert.equal(a.gravidade, 'critica');
  assert.match(a.diagnostico, /fim da vida/);
  assert.equal(analisarSaudeOnu({ biasMa: 45, txDbm: 2 })[0].gravidade, 'alta');
});

test('lê a corrente do laser do texto da OLT', () => {
  assert.equal(extrairBias('  Laser bias current(mA)       : 14\n'), 14);
  assert.equal(extrairBias('Bias current(mA) = 7.5'), 7.5);
  assert.equal(extrairBias('nada'), null);
});

test('TR-069 da Huawei: temperatura, tensão (SupplyVottage) e bias em escalas diferentes', () => {
  const g = 'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.';
  const n = normalizarParams({ [g + 'TransceiverTemperature']: '52', [g + 'SupplyVottage']: '3285', [g + 'BiasCurrent']: '12000' });
  assert.equal(n.temperaturaC, 52);
  assert.equal(n.voltagemV, 3.29);
  assert.equal(n.biasMa, 12);
  assert.equal(escalarFaixa('0', 2.5, 4), null);
});

test('diagnóstico online mostra a ONU quente vinda do TR-069', () => {
  const g = 'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.';
  const d = diagnosticar({ [g + 'TransceiverTemperature']: '80' }, { online: true });
  assert.ok(d.achados.some((a) => /ONU quente/.test(a.mensagem)));
});
