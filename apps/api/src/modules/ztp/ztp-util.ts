import { randomInt } from 'node:crypto';

// Sem letras e números que se confundem (0/O, 1/l/I).
const ALFABETO = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Senha inicial do Wi-Fi quando o SGP não informa uma (F1).
 * Antes era 'maxxi' + contrato ou os 8 últimos dígitos do telefone: o código é
 * público, então quem soubesse o contrato ou o telefone do cliente acertava a
 * senha. Agora é aleatória (crypto), 12 caracteres, ~70 bits. Não é guardada nem
 * mostrada: o técnico define a senha do cliente pelo painel na instalação.
 */
export function senhaWifiAleatoria(tamanho = 12): string {
  let s = '';
  for (let i = 0; i < tamanho; i++) s += ALFABETO[randomInt(ALFABETO.length)];
  return s;
}
