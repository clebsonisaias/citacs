import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analisarSentidoOptico, leituraDoSgp, ponsComDefeitoDeModulo } from '../src/modules/sgp/sentido-optico.ts';

test('sinal bom nos dois sentidos não gera alerta', () => {
  const a = analisarSentidoOptico({ rx: -20, oltRx: -22, tx: 2 });
  assert.equal(a.sentido, 'ok');
  assert.equal(a.comparado, true);
  assert.equal(a.gravidade, null);
});

test('perda nos dois sentidos aponta a fibra e dispensa ONU reserva', () => {
  const a = analisarSentidoOptico({ rx: -27.5, oltRx: -31, tx: 2 });
  assert.equal(a.sentido, 'ambos');
  assert.equal(a.gravidade, 'critica');
  assert.match(a.levar, /fusão/);
});

test('só a subida ruim com Tx baixo aponta laser gasto: trocar a ONU', () => {
  const a = analisarSentidoOptico({ rx: -21, oltRx: -29, tx: -1.2 });
  assert.equal(a.sentido, 'so_subida');
  assert.equal(a.gravidade, 'alta');
  assert.match(a.acao, /Trocar a ONU/);
  assert.match(a.levar, /ONU reserva/);
});

test('só a subida ruim com Tx normal sugere limpar o conector e depois trocar', () => {
  const a = analisarSentidoOptico({ rx: -21, oltRx: -30.5, tx: 2.1 });
  assert.equal(a.sentido, 'so_subida');
  assert.equal(a.gravidade, 'critica');
  assert.match(a.acao, /Limpar o conector/);
});

test('só a descida ruim aponta dobra no drop', () => {
  const a = analisarSentidoOptico({ rx: -26, oltRx: -24, tx: 2 });
  assert.equal(a.sentido, 'so_descida');
  assert.match(a.diagnostico, /dobra/);
  assert.match(a.levar, /não deve ser necessária/);
});

test('sem o Rx na OLT não afirma que é só a descida', () => {
  const a = analisarSentidoOptico({ rx: -26, oltRx: null });
  assert.equal(a.sentido, 'so_descida');
  assert.equal(a.comparado, false);
  assert.doesNotMatch(a.diagnostico, /dobra/);
});

test('ONU caída (0 ou -40 dBm) não conta como medida', () => {
  assert.equal(analisarSentidoOptico({ rx: -40, oltRx: 0 }).sentido, 'sem_dados');
  assert.deepEqual(leituraDoSgp({ info_rx: '-40.00', info_olt_rx: '', info_tx: '2.10' }), { rx: null, oltRx: null, tx: 2.1 });
  assert.deepEqual(leituraDoSgp({ info_rx: '-21.3', info_olt_rx: '-23.9' }), { rx: -21.3, oltRx: -23.9, tx: null });
});

test('PON com maioria só na subida ruim aponta o módulo da PON', () => {
  const sub = analisarSentidoOptico({ rx: -20, oltRx: -29 });
  const ok = analisarSentidoOptico({ rx: -20, oltRx: -22 });
  const semOlt = analisarSentidoOptico({ rx: -20, oltRx: null });
  const onus = [
    ...Array(4).fill({ chavePon: 'A', analise: sub }),
    ...Array(2).fill({ chavePon: 'A', analise: ok }),
    ...Array(5).fill({ chavePon: 'A', analise: semOlt }), // não comparadas: não contam
    ...Array(2).fill({ chavePon: 'B', analise: sub }),
    ...Array(8).fill({ chavePon: 'B', analise: ok }),
  ];
  assert.deepEqual(ponsComDefeitoDeModulo(onus), [{ chavePon: 'A', sentido: 'so_subida', afetadas: 4, medidas: 6 }]);
});
