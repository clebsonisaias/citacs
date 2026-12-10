import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conferirSenha, ehHashScrypt, gerarHash, hashToken, lerCookie, novoToken, podeEscrever, precisaRehash, senhaTemporaria, Tentativas, TEMPORARIA_MINUTOS } from '../src/modules/auth/auth-util.ts';

test('senha: confere a certa, recusa a errada e hash malformado', async () => {
  const h = await gerarHash('senha-forte-123');
  assert.match(h, /^scrypt\$/);
  assert.equal(await conferirSenha('senha-forte-123', h), true);
  assert.equal(await conferirSenha('senha-forte-124', h), false);
  assert.equal(await conferirSenha('x', 'lixo'), false);
  assert.equal(await conferirSenha('x', 'scrypt$YQ==$YQ=='), false);
  assert.notEqual(await gerarHash('a'), await gerarHash('a'), 'salt diferente a cada hash');
});

test('token: aleatório e o banco só vê o sha256', () => {
  const t = novoToken();
  assert.notEqual(t, novoToken());
  assert.equal(hashToken(t).length, 64);
  assert.notEqual(hashToken(t), t);
});

test('cookie: acha pelo nome exato', () => {
  assert.equal(lerCookie('a=1; citacs_sessao=abc%2Fd; b=2', 'citacs_sessao'), 'abc/d');
  assert.equal(lerCookie('xcitacs_sessao=1', 'citacs_sessao'), undefined);
  assert.equal(lerCookie(undefined, 'citacs_sessao'), undefined);
});

test('perfil: leitura não escreve', () => {
  assert.equal(podeEscrever('leitura'), false);
  assert.equal(podeEscrever('escrita'), true);
  assert.equal(podeEscrever('admin'), true);
});

test('tentativas: trava na 5ª falha e solta depois da janela', () => {
  const t = new Tentativas(5, 1000);
  for (let i = 0; i < 4; i++) t.falhou('ana', 0);
  assert.equal(t.bloqueado('ana', 10), false);
  t.falhou('ana', 20);
  assert.equal(t.bloqueado('ana', 30), true);
  assert.equal(t.bloqueado('bia', 30), false, 'outro login não é afetado');
  assert.equal(t.bloqueado('ana', 1100), false, 'janela venceu');
  t.falhou('ana', 1200);
  t.limpar('ana');
  assert.equal(t.bloqueado('ana', 1201), false);
});

test('senha: hash novo usa scrypt N=2^15 r=8 p=3 (OWASP) e não precisa de rehash', async () => {
  const h = await gerarHash('senha-forte-123');
  assert.match(h, /^scrypt\$ln=15,r=8,p=3\$[^$]+\$[^$]+$/);
  assert.equal(precisaRehash(h), false);
  assert.equal(ehHashScrypt(h), true);
});

test('senha: hash legado (N=2^14 r=8 p=1) ainda confere e pede rehash', async () => {
  const { scryptSync, randomBytes } = await import('node:crypto');
  const salt = randomBytes(16);
  const legado = `scrypt$${salt.toString('base64')}$${scryptSync('minha-senha-antiga', salt, 64).toString('base64')}`;
  assert.equal(await conferirSenha('minha-senha-antiga', legado), true);
  assert.equal(await conferirSenha('outra', legado), false);
  assert.equal(precisaRehash(legado), true);
  assert.equal(ehHashScrypt(legado), true);
});

test('senha: texto puro não é hash e nunca confere', async () => {
  assert.equal(ehHashScrypt('senha123'), false);
  assert.equal(ehHashScrypt(''), false);
  assert.equal(await conferirSenha('senha123', 'senha123'), false);
  assert.equal(precisaRehash('senha123'), true);
});

test('senha: parâmetros adulterados no banco são recusados (sem negação de serviço)', async () => {
  assert.equal(ehHashScrypt('scrypt$ln=30,r=8,p=3$YQ==$YQ=='), false);
  assert.equal(ehHashScrypt('scrypt$ln=15,r=99,p=3$YQ==$YQ=='), false);
  assert.equal(ehHashScrypt("scrypt$ln=17,r=8,p=3$YQ==$YQ=="), false);
  assert.equal(await conferirSenha('x', 'scrypt$ln=30,r=8,p=3$YQ==$YQ=='), false);
});

test('senha temporária: aleatória, 16+ caracteres, vale 1 hora', () => {
  const a = senhaTemporaria();
  assert.ok(a.length >= 16);
  assert.notEqual(a, senhaTemporaria());
  assert.equal(TEMPORARIA_MINUTOS, 60);
});
