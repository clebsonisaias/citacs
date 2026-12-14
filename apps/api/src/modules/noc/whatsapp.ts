/**
 * Envio de texto pelo WAHA (WhatsApp HTTP API): POST {WAHA_URL}/api/sendText.
 * Configuração: WAHA_URL, WAHA_API_KEY (cabeçalho X-Api-Key, se o WAHA exigir),
 * WAHA_SESSION (padrão "default").
 */
export interface ConfigWaha {
  url: string;
  apiKey?: string;
  sessao: string;
}

export function configWaha(env: Record<string, string | undefined> = process.env): ConfigWaha | null {
  const url = (env.WAHA_URL || '').trim().replace(/\/+$/, '');
  if (!url) return null;
  return { url, apiKey: env.WAHA_API_KEY || undefined, sessao: env.WAHA_SESSION || 'default' };
}

/** Grupo ("...@g.us") fica como está; número vira "<só dígitos>@c.us". */
export function chatIdWhatsapp(destino: string): string | null {
  const d = (destino || '').trim();
  if (!d) return null;
  if (/@(g|c)\.us$/.test(d)) return d;
  const digitos = d.replace(/\D/g, '');
  return digitos.length >= 10 ? `${digitos}@c.us` : null;
}

export async function enviarTextoWaha(cfg: ConfigWaha, chatId: string, texto: string): Promise<void> {
  const r = await fetch(`${cfg.url}/api/sendText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { 'X-Api-Key': cfg.apiKey } : {}) },
    body: JSON.stringify({ session: cfg.sessao, chatId, text: texto }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    const corpo = await r.text().catch(() => '');
    throw new Error(`WAHA respondeu ${r.status}${corpo ? `: ${corpo.slice(0, 200)}` : ''}`);
  }
}
