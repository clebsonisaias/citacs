import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classificarCausaQueda,
  contagemVazia,
  decidirTipoIncidente,
  extrairHoraQueda,
  extrairMotivoQueda,
  mapComLimite,
} from '../src/modules/sgp/causa-queda.ts';

// Trecho no formato do "display ont info" da Huawei (valores inventados).
const huawei = `
  F/S/P                   : 0/1/3
  ONT-ID                  : 12
  Run state               : offline
  Last down cause         : dying-gasp
  Last up time            : 2026-12-13 18:02:11+08:00
  Last down time          : 2026-12-14 03:10:22+08:00 DST
  ONT online duration     : -
`;

test('extrai motivo e hora da queda no formato Huawei', () => {
  assert.equal(extrairMotivoQueda(huawei), 'dying-gasp');
  assert.equal(extrairHoraQueda(huawei), '2026-12-13T19:10:22.000Z');
});

test('extrai motivo em outros formatos de OLT', () => {
  assert.equal(extrairMotivoQueda('Last Down Reason: Dying Gasp\n'), 'Dying Gasp');
  assert.equal(extrairMotivoQueda('Offline reason = LOS\r\n'), 'LOS');
  assert.equal(extrairMotivoQueda('LastDownCause:LOSi'), 'LOSi');
  assert.equal(extrairMotivoQueda('Last down cause : -'), null);
  assert.equal(extrairMotivoQueda('Run state : online'), null);
  assert.equal(extrairMotivoQueda(null), null);
});

test('hora inválida ou ausente vira null', () => {
  assert.equal(extrairHoraQueda('Last down time : -'), null);
  assert.equal(extrairHoraQueda('Last down time : ontem'), null);
  assert.equal(extrairHoraQueda(''), null);
});

test('classifica causas de energia', () => {
  for (const m of ['dying-gasp', 'Dying Gasp', 'DyingGasp', 'DGi', 'power failure', 'Power off']) {
    assert.equal(classificarCausaQueda(m), 'energia', m);
  }
});

test('classifica causas ópticas', () => {
  for (const m of ['LOS', 'LOSi', 'LOFi', 'LOAMi', 'SFi', 'Loss of signal', 'LinkLoss', 'link down']) {
    assert.equal(classificarCausaQueda(m), 'fibra', m);
  }
});

test('ação do operador não conta como energia nem fibra', () => {
  for (const m of ['deactive ONT success', 'reset ONT', 're-register ONT', 'the ONT is deleted', 'power off by user', 'ring']) {
    assert.equal(classificarCausaQueda(m), 'manual', m);
  }
});

test('texto estranho ou vazio é desconhecido; "loss" sozinho não é LOS', () => {
  assert.equal(classificarCausaQueda(''), 'desconhecida');
  assert.equal(classificarCausaQueda(null), 'desconhecida');
  assert.equal(classificarCausaQueda('glossary'), 'desconhecida');
  assert.equal(classificarCausaQueda('unknown'), 'desconhecida');
});

const contar = (energia, fibra, manual = 0, desconhecida = 0) => ({ ...contagemVazia(), energia, fibra, manual, desconhecida });

test('maioria com dying gasp vira queda de energia, mesmo em várias CTOs', () => {
  const d = decidirTipoIncidente(contar(8, 1), 3);
  assert.equal(d.tipo, 'QUEDA_ENERGIA');
  assert.equal(d.probabilidade, 89);
  assert.equal(d.misto, false);
});

test('maioria com LOS segue o critério de CTOs', () => {
  assert.equal(decidirTipoIncidente(contar(0, 5), 3).tipo, 'ROMPIMENTO_CABO');
  assert.equal(decidirTipoIncidente(contar(1, 4), 1).tipo, 'FALHA_CTO');
});

test('energia e fibra juntas marcam misto', () => {
  const d = decidirTipoIncidente(contar(3, 3), 2);
  assert.equal(d.tipo, 'ROMPIMENTO_CABO');
  assert.equal(d.misto, true);
});

test('sem causa conhecida mantém o critério antigo com confiança menor', () => {
  const d = decidirTipoIncidente(contar(0, 0, 0, 4), 2);
  assert.equal(d.tipo, 'ROMPIMENTO_CABO');
  assert.equal(d.probabilidade, 80);
  assert.equal(decidirTipoIncidente(contar(0, 0, 1, 2), 1).tipo, 'FALHA_CTO');
});

test('um único dying gasp não basta para culpar a energia', () => {
  assert.notEqual(decidirTipoIncidente(contar(1, 0, 0, 3), 2).tipo, 'QUEDA_ENERGIA');
});

test('mapComLimite respeita o limite e mantém a ordem', async () => {
  let ativos = 0;
  let pico = 0;
  const r = await mapComLimite([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    ativos++;
    pico = Math.max(pico, ativos);
    await new Promise((ok) => setTimeout(ok, 5));
    ativos--;
    return n * 10;
  });
  assert.deepEqual(r, [10, 20, 30, 40, 50, 60, 70]);
  assert.ok(pico <= 3);
  assert.deepEqual(await mapComLimite([], 3, async (n) => n), []);
});

test('PON inteira por LOS aponta porta/SFP/tronco antes do splitter', async () => {
  const { refinarPorAlcance, ponInteira } = await import('../src/modules/sgp/causa-queda.ts');
  const base = decidirTipoIncidente(contar(0, 9), 3);
  assert.equal(refinarPorAlcance(base, { caidas: 10, totalNaPon: 10, ponsInteirasNaOlt: 1, totalPonsNaOlt: 4 }).tipo, 'FALHA_PORTA_PON');
  // Só parte da PON: segue rompimento de cabo.
  assert.equal(refinarPorAlcance(base, { caidas: 10, totalNaPon: 30, ponsInteirasNaOlt: 0, totalPonsNaOlt: 4 }).tipo, 'ROMPIMENTO_CABO');
  // Todas as PONs da OLT: a OLT ou o POP.
  assert.equal(refinarPorAlcance(base, { caidas: 10, totalNaPon: 10, ponsInteirasNaOlt: 3, totalPonsNaOlt: 3 }).tipo, 'FALHA_OLT');
  // Energia continua energia, mesmo com a PON inteira.
  const energia = decidirTipoIncidente(contar(9, 1), 3);
  assert.equal(refinarPorAlcance(energia, { caidas: 10, totalNaPon: 10, ponsInteirasNaOlt: 1, totalPonsNaOlt: 1 }).tipo, 'QUEDA_ENERGIA');
  // PON pequena (3 ONUs) não decide nada sozinha.
  assert.equal(ponInteira(3, 3), false);
});
