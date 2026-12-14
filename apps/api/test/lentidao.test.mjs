import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vereditoLentidao } from '../src/modules/genieacs/lentidao.ts';
import { diagnosticar } from '../src/modules/genieacs/diagnostico.ts';

const est = (qualidade, banda = '2.4GHz') => ({ qualidade, banda });

test('problema no link vence: não oferecer repetidor', () => {
  const v = vereditoLentidao({ achados: [{ camada: 'fibra', gravidade: 'media', mensagem: 'Sinal no limite' }], estacoes: [est('ruim'), est('ruim')], tem5g: true, ativos: 3 });
  assert.equal(v.origem, 'link');
  assert.match(v.oferecer, /Não oferecer repetidor/);
});

test('maioria dos aparelhos com sinal fraco é alcance do Wi-Fi', () => {
  const v = vereditoLentidao({ achados: [], estacoes: [est('fraco'), est('ruim'), est('bom')], tem5g: true, ativos: 3 });
  assert.equal(v.origem, 'wifi_cobertura');
  assert.match(v.oferecer, /mesh/);
});

test('aparelhos com sinal bom presos no 2.4 com 5 GHz disponível', () => {
  const v = vereditoLentidao({ achados: [], estacoes: [est('otimo'), est('bom'), est('bom'), est('bom', '5GHz')], tem5g: true, ativos: 4 });
  assert.equal(v.origem, 'wifi_banda');
  assert.equal(vereditoLentidao({ achados: [], estacoes: [est('otimo'), est('bom'), est('bom')], tem5g: false, ativos: 3 }).origem, 'sem_evidencia');
});

test('sem sinal dos aparelhos e link bom pede teste de velocidade', () => {
  const v = vereditoLentidao({ achados: [], estacoes: [], tem5g: false, ativos: 2 });
  assert.equal(v.origem, 'sem_evidencia');
  assert.match(v.explicacao, /não informa/);
});

test('diagnóstico TR-098 identifica a banda de cada aparelho pelo WLANConfiguration', () => {
  const w = 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.';
  const params = {
    [w + '1.SSID']: 'NetGo_Casa', [w + '1.Channel']: '6',
    [w + '5.SSID']: 'NetGo_Casa_5G', [w + '5.Channel']: '149',
  };
  for (let i = 1; i <= 3; i++) {
    params[`${w}1.AssociatedDevice.${i}.AssociatedDeviceMACAddress`] = `AA:00:00:00:00:0${i}`;
    params[`${w}1.AssociatedDevice.${i}.AssociatedDeviceRssi`] = '-48';
  }
  const d = diagnosticar(params, { online: true });
  assert.equal(d.lentidao.origem, 'wifi_banda');
});
