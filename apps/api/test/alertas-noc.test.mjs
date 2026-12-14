import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidirAvisos, textoAviso, textoNormalizado } from '../src/modules/noc/alertas-noc.ts';
import { chatIdWhatsapp, configWaha } from '../src/modules/noc/whatsapp.ts';

const MIN = 60_000;
const agora = Date.parse('2026-12-14T12:00:00Z');
const inc = (pon, tipo, clientes) => ({
  id: `x-${pon}`, oltNome: 'OLT1', slot: 0, pon, ctosAfetadas: ['CTO-1', 'CTO-2'], totalClientesAfetados: clientes, totalOnusNaPon: 20,
  clientes: [], tipo, probabilidadeRompimento: 90, contagemCausas: { energia: 0, fibra: clientes, manual: 0, desconhecida: 0 },
  horarioInicio: '2026-12-14T11:40:00Z', status: 'EM_ANDAMENTO', diagnosticoIa: '', acaoRecomendadaFusao: 'Mandar equipe com OTDR.',
});

test('incidente novo é avisado e guardado', () => {
  const d = decidirAvisos([], [inc(1, 'ROMPIMENTO_CABO', 8)], agora);
  assert.deepEqual(d.avisar.map((a) => a.motivo), ['novo']);
  assert.deepEqual(d.estado, [{ chave: 'OLT1__0__1', tipo: 'ROMPIMENTO_CABO', clientesAvisados: 8, ultimoVisto: agora }]);
});

test('mesmo incidente na próxima volta não repete; piora forte e mudança de tipo avisam', () => {
  const antes = [{ chave: 'OLT1__0__1', tipo: 'ROMPIMENTO_CABO', clientesAvisados: 8, ultimoVisto: agora - 5 * MIN }];
  assert.equal(decidirAvisos(antes, [inc(1, 'ROMPIMENTO_CABO', 10)], agora).avisar.length, 0);
  assert.equal(decidirAvisos(antes, [inc(1, 'ROMPIMENTO_CABO', 12)], agora).avisar[0].motivo, 'piorou');
  const mudou = decidirAvisos(antes, [inc(1, 'QUEDA_ENERGIA', 8)], agora);
  assert.equal(mudou.avisar[0].motivo, 'mudou');
  // Sem aviso, guarda o número do último aviso (não o atual), para medir a piora a partir dele.
  assert.equal(decidirAvisos(antes, [inc(1, 'ROMPIMENTO_CABO', 10)], agora).estado[0].clientesAvisados, 8);
});

test('só normaliza depois de 15 min sem ver o incidente (evita pisca-pisca)', () => {
  const recente = [{ chave: 'OLT1__0__1', tipo: 'FALHA_CTO', clientesAvisados: 4, ultimoVisto: agora - 5 * MIN }];
  const d1 = decidirAvisos(recente, [], agora);
  assert.equal(d1.normalizados.length, 0);
  assert.equal(d1.estado.length, 1);
  const velho = [{ ...recente[0], ultimoVisto: agora - 20 * MIN }];
  const d2 = decidirAvisos(velho, [], agora);
  assert.equal(d2.normalizados.length, 1);
  assert.equal(d2.estado.length, 0);
  assert.match(textoNormalizado(d2.normalizados[0], agora), /Normalizado.*OLT OLT1 · PON 0\/1/);
});

test('texto do aviso traz tipo, PON, clientes, causa, ação e link', () => {
  const t = textoAviso(inc(3, 'FALHA_PORTA_PON', 19), 'novo', 'https://acs.exemplo/radar');
  assert.match(t, /PON inteira sem sinal/);
  assert.match(t, /PON 0\/3/);
  assert.match(t, /\*19 clientes\* de 20 na PON · desde 08:40/);
  assert.match(t, /Ação:\* Mandar equipe/);
  assert.match(t, /acs\.exemplo\/radar$/);
});

test('destino do WhatsApp: grupo, número e config do WAHA', () => {
  assert.equal(chatIdWhatsapp('120363012345678901@g.us'), '120363012345678901@g.us');
  assert.equal(chatIdWhatsapp('+55 (84) 99999-0000'), '5584999990000@c.us');
  assert.equal(chatIdWhatsapp('123'), null);
  assert.equal(configWaha({}), null);
  assert.deepEqual(configWaha({ WAHA_URL: 'http://waha:3000/' }), { url: 'http://waha:3000', apiKey: undefined, sessao: 'default' });
});
